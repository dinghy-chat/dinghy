import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { until } from "../test/delivery.ts";
import { AUTH_SECRET, DATABASE_URL, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { captureMail, signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { fanOutAlerts } from "./alerts.ts";
import { type App, createApp } from "./app.ts";
import { type Auth, createAuth } from "./auth.ts";
import { type Config, loadConfig, sendingFromConfig } from "./config.ts";
import { alertDelivery, event, message, senderAddress, visitor, workspace } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { appendMessage } from "./messages.ts";
import { checkSenders } from "./sender-address.ts";
import { allowEmails } from "./sender-events.ts";
import { createShipmailSending, type ShipmailSending } from "./shipmail-sending.ts";
import type { Role } from "./team.ts";
import { DAY_MS, HOUR_MS } from "./time.ts";
import { startWorker, type Worker } from "./worker.ts";
import { purgeDeletedWorkspaces } from "./workspace-delete.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });
const ok = async () => {};
const API_KEY = "sm_live_sending";
const WEBHOOK_SECRET = "a-shipmail-sender-webhook-secret";
const SERVER_ADDRESS = "support@dinghy.example.com";

interface FakeDomain {
  id: string;
  name: string;
  /** Whether each record is in DNS. Shipmail calls the domain verified when all are. */
  found: boolean[];
  senders: Record<string, unknown>[];
}

/** Shipmail's API for sending domains, as Dinghy uses it. `answers` replaces a path's answer. */
async function fakeShipmail() {
  const domains = new Map<string, FakeDomain>();
  const sent = new Map<string, Record<string, unknown>>();
  const answers = new Map<string, { status: number; code: string }>();
  const calls: string[] = [];
  const view = ({ id, name, found }: FakeDomain) => ({
    id,
    name,
    status: found.every(Boolean) ? "verified" : "pending",
    dns_records: [
      { type: "TXT", host: `shipmail._domainkey.${name}`, value: `p=${id}`, priority: null },
      { type: "MX", host: `bounce.${name}`, value: "feedback.example.net", priority: 10 },
      { type: "TXT", host: `bounce.${name}`, value: "v=spf1 -all", priority: null },
    ].map((record, at) => ({ ...record, status: found[at] ? "verified" : "pending" })),
  });
  const answer = (method: string, path: string, body: Record<string, unknown>) => {
    const [, resource, id, action] = path.split("/");
    if (resource === "messages") {
      const reference = String(body.client_reference);
      if (!sent.has(reference)) sent.set(reference, body);
      return { status: 202, json: { id: "msg_1" } };
    }
    if (resource === "transactional-senders") {
      const domain = domains.get(String(body.domain_id));
      if (domain === undefined || !domain.found.every(Boolean)) return { status: 422, json: {} };
      domain.senders.push(body);
      return { status: 201, json: {} };
    }
    if (id === undefined && method === "GET") {
      return { status: 200, json: { data: [...domains.values()].map(view) } };
    }
    if (id === undefined) {
      const name = String(body.root_domain);
      const made = { id: randomUUID(), name, found: [false, false, false], senders: [] };
      if ([...domains.values()].some((domain) => domain.name === name)) {
        return { status: 409, json: {} };
      }
      domains.set(made.id, made);
      return { status: 201, json: view(made) };
    }
    const domain = domains.get(id);
    if (domain === undefined) return { status: 404, json: {} };
    if (method === "DELETE") {
      domains.delete(id);
      return { status: 204, json: null };
    }
    return { status: action === "verify" ? 200 : 405, json: view(domain) };
  };
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const { method = "", url = "" } = request;
    calls.push(`${method} ${url}`);
    const path = url.split("?")[0] ?? "";
    const forced = answers.get(`${method} /${path.split("/")[1]}`);
    const { status, json } =
      request.headers.authorization !== `Bearer ${API_KEY}`
        ? { status: 401, json: {} }
        : forced !== undefined
          ? { status: forced.status, json: { error: { code: forced.code } } }
          : answer(method, path, text === "" ? {} : JSON.parse(text));
    response.writeHead(status, { "content-type": "application/json" });
    response.end(json === null ? undefined : JSON.stringify(json));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    apiBase: `http://127.0.0.1:${port}`,
    domains,
    sent,
    answers,
    calls,
    named: (name: string) => {
      const found = [...domains.values()].find((domain) => domain.name === name);
      if (found === undefined) throw new Error(`Shipmail has no domain ${name}`);
      return found;
    },
    reset() {
      domains.clear();
      sent.clear();
      answers.clear();
      calls.length = 0;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

interface View {
  isAvailable: boolean;
  isRestricted: boolean;
  sender: { address: string; name: string; status: string; records: { isFound: boolean }[] } | null;
}

let database: TestDatabase;
let owner: Database;
let db: Database;
let workerDb: Database;
let valkey: Redis;
let auth: Auth;
let app: App;
let shipmail: Awaited<ReturnType<typeof fakeShipmail>>;
let sending: ShipmailSending;
let space: NewWorkspace;
let boss: { id: string; email: string; cookie: string };
let worker: Worker | undefined;
const mailer = captureMail();

const join = (workspaceId: string, role: Role = "owner") =>
  signedInOperator({ app, auth, owner, name: "Maya", workspaceId, role });

const call = (
  method: string,
  path = "",
  body?: unknown,
  { cookie, id }: { cookie: string; id: string } = { cookie: boss.cookie, id: space.id },
) =>
  asOperator(
    app,
    cookie,
    method,
    `/v1/operator/workspaces/${id}/sender-address${path}`,
    body ?? (method === "POST" ? {} : undefined),
  );

const setUp = (address = "support@chat.acme.com", who?: { cookie: string; id: string }) =>
  call("POST", "", { address, name: "Acme" }, who);

const viewed = async (response: Response | Promise<Response>) => {
  const answer = await response;
  expect(answer.status).toBe(200);
  return (await answer.json()) as View;
};
const codeOf = async (response: Response) => [
  response.status,
  ((await response.json()) as { error: { code: string } }).error.code,
];

const check = () =>
  checkSenders({
    db: workerDb,
    shipmail: createShipmailSending(sending),
    mailer,
    logger,
    publicUrl: PUBLIC_URL,
  });

/** An address with its DNS records in place. */
async function readyAddress() {
  expect((await setUp()).status).toBe(200);
  shipmail.named("chat.acme.com").found.fill(true);
  await check();
  mailer.sent.length = 0;
}

async function addVisitor(email: string) {
  const id = randomUUID();
  await owner.insert(visitor).values({ workspaceId: space.id, id, tokenHash: randomUUID(), email });
  return id;
}

/** A visitor's question and the team's answer to it. */
async function answered(email: string) {
  const visitorId = await addVisitor(email);
  return withWorkspace(db, space.id, async (tx) => {
    const { conversationId } = (
      await appendMessage(
        tx,
        space.id,
        { kind: "visitor", visitorId },
        { clientId: randomUUID(), body: "Do you ship to Spain?" },
      )
    ).message;
    await appendMessage(
      tx,
      space.id,
      { kind: "operator", operatorId: boss.id, conversationId },
      { clientId: randomUUID(), body: "Yes, in 3 days" },
    );
  });
}

const runWorker = () =>
  startWorker({
    db: workerDb,
    appDb: db,
    logger,
    mailer,
    valkey,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    shipmail: createShipmailSending(sending),
    pollMs: 20,
    retryMs: 1,
  });

/** Runs the worker until every email that is due was sent or gave up. */
async function sendEmails() {
  while (await fanOutAlerts(workerDb, { push: false, telegram: false, email: true }, 50));
  await owner.execute(
    sql`update alert_delivery set next_attempt_at = now() where finished_at is null`,
  );
  worker = runWorker();
  await until(
    async () => (await owner.$count(alertDelivery, sql`${alertDelivery.finishedAt} is null`)) === 0,
    "the emails",
  );
  await worker.stop();
  worker = undefined;
}

const deliveries = () =>
  owner
    .select({
      id: alertDelivery.id,
      outcome: alertDelivery.outcome,
      own: alertDelivery.fromOwnAddress,
    })
    .from(alertDelivery);

/** Emails that went from the address before now. The first of them can fail. */
async function pastEmails(count: number): Promise<string[]> {
  await owner.delete(alertDelivery);
  const [first] = await owner
    .select({ id: message.id, seq: message.seq, conversationId: message.conversationId })
    .from(message)
    .where(eq(message.workspaceId, space.id))
    .limit(1);
  if (first === undefined) throw new Error("The workspace has no message");
  const visitors = await owner
    .insert(visitor)
    .values(
      Array.from({ length: count }, () => ({
        workspaceId: space.id,
        id: randomUUID(),
        tokenHash: randomUUID(),
      })),
    )
    .returning({ id: visitor.id });
  const { id: messageId, seq: eventSeq, conversationId } = first;
  const rows = await owner
    .insert(alertDelivery)
    .values(
      visitors.map(({ id: visitorId }) => ({
        workspaceId: space.id,
        eventSeq,
        messageId,
        conversationId,
        visitorId,
        channel: "email" as const,
        outcome: "sent" as const,
        finishedAt: new Date(),
        recipientHash: randomUUID(),
        fromOwnAddress: true,
      })),
    )
    .returning({ id: alertDelivery.id });
  return rows.map(({ id }) => id);
}

function report(
  type: "message.bounced" | "message.complained",
  deliveryId: string,
  { bounceType = "permanent", secret = WEBHOOK_SECRET } = {},
) {
  const body = JSON.stringify({
    event_type: type,
    data: { client_reference: `${space.id}/${deliveryId}/7`, bounce_type: bounceType },
  });
  const time = String(Math.floor(Date.now() / 1000));
  return app.request("/v1/sender-events/shipmail", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shipmail-timestamp": time,
      "x-shipmail-signature": createHmac("sha256", secret)
        .update(`v1=${time}\n${body}`)
        .digest("hex"),
    },
    body,
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  workerDb = database.connect("worker").db;
  owner = database.connect("migrator").db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  shipmail = await fakeShipmail();
  sending = {
    apiBase: shipmail.apiBase,
    apiKey: API_KEY,
    webhookSecret: WEBHOOK_SECRET,
    replyTo: SERVER_ADDRESS,
  };
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({
    db,
    logger,
    auth,
    valkey,
    mailer,
    shipmailSending: sending,
    checks: { postgres: ok, valkey: ok },
  });
}, 30_000);

beforeEach(async () => {
  space = await createWorkspace(db, "Acme", ["https://acme.com"]);
  boss = await join(space.id);
});

afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  await owner.delete(alertDelivery);
  await owner.delete(senderAddress);
  await owner.update(event).set({ needsAlert: false });
  shipmail.reset();
  mailer.sent.length = 0;
});

afterAll(async () => {
  valkey.disconnect();
  await shipmail.close();
  await database.drop();
});

test("a setup gives every DNS record at once, and the address works when all are found", async () => {
  expect(await viewed(call("GET"))).toEqual({
    isAvailable: true,
    isRestricted: false,
    sender: null,
  });
  const made = await viewed(setUp("Support@Chat.Acme.com"));
  expect(made.sender).toMatchObject({
    address: "support@chat.acme.com",
    name: "Acme",
    status: "waiting",
    records: [
      { type: "TXT", host: "shipmail._domainkey.chat.acme.com", isFound: false },
      { type: "MX", host: "bounce.chat.acme.com", priority: 10, isFound: false },
      { type: "TXT", host: "bounce.chat.acme.com", isFound: false },
    ],
  });

  // One of 3 records is not enough, and the page shows which one is there.
  const domain = shipmail.named("chat.acme.com");
  domain.found[1] = true;
  await check();
  const part = await viewed(call("GET"));
  expect(part.sender?.status).toBe("waiting");
  expect(part.sender?.records.map(({ isFound }) => isFound)).toEqual([false, true, false]);
  expect(domain.senders).toEqual([]);

  domain.found.fill(true);
  await check();
  await check();
  expect((await viewed(call("GET"))).sender?.status).toBe("ready");
  expect(domain.senders).toEqual([
    {
      domain_id: domain.id,
      local_part: "support",
      display_name: "Acme",
      reply_to: SERVER_ADDRESS,
    },
  ]);
  expect(mailer.sent.map(({ to }) => to)).toEqual([boss.email]);
  expect(mailer.sent[0]?.text).toContain("support@chat.acme.com");
});

test("a check on demand finds the records at once", async () => {
  await setUp();
  shipmail.named("chat.acme.com").found.fill(true);
  expect((await viewed(call("POST", "/check"))).sender?.status).toBe("ready");
  // Over Shipmail's limit, the answer is what the last check found.
  shipmail.answers.set("POST /transactional-domains", { status: 429, code: "rate_limited" });
  expect((await viewed(call("POST", "/check"))).sender?.status).toBe("ready");
});

test("a main domain works as well as a subdomain", async () => {
  const made = await viewed(setUp("support@acme.com"));
  expect(made.sender?.address).toBe("support@acme.com");
  expect(shipmail.named("acme.com").name).toBe("acme.com");
});

test("a workspace has one address, and an address needs a domain", async () => {
  expect((await setUp()).status).toBe(200);
  expect(await codeOf(await setUp("hi@chat.acme.org"))).toEqual([409, "sender_address_exists"]);
  expect(shipmail.domains.size).toBe(1);
  for (const address of ["support", "support@acme", "a b@acme.com", "support@acme.com, x@y.com"]) {
    expect((await setUp(address)).status, address).toBe(400);
  }
});

test("a domain that another workspace proved is taken, and one that nobody proved is not", async () => {
  const other = await createWorkspace(db, "Copycat", ["https://copycat.com"]);
  const { cookie } = await join(other.id);
  const them = { cookie, id: other.id };
  await viewed(setUp("support@chat.acme.com", them));
  const before = shipmail.named("chat.acme.com").id;

  // The records of the setup before prove nothing for this one.
  await viewed(setUp());
  expect(shipmail.named("chat.acme.com").id).not.toBe(before);
  expect(shipmail.domains.size).toBe(1);
  expect((await viewed(call("GET", "", undefined, them))).sender).toBeNull();

  shipmail.named("chat.acme.com").found.fill(true);
  await check();
  expect(await codeOf(await setUp("hi@chat.acme.com", them))).toEqual([409, "sender_domain_taken"]);
  expect((await viewed(call("GET"))).sender?.status).toBe("ready");
});

test("a setup that Shipmail refuses leaves nothing behind", async () => {
  for (const [status, code] of [
    [422, "sender_domain_invalid"],
    [409, "sender_domain_taken"],
    [500, "sender_unavailable"],
  ] as const) {
    shipmail.answers.set("POST /transactional-domains", { status, code: "no" });
    expect(await codeOf(await setUp())).toEqual([status === 500 ? 502 : 409, code]);
    expect((await viewed(call("GET"))).sender).toBeNull();
  }
  shipmail.answers.clear();
  expect((await setUp()).status).toBe(200);
});

test("only owners and admins read or change it", async () => {
  await readyAddress();
  const { cookie } = await join(space.id, "member");
  const them = { cookie, id: space.id };
  for (const [method, path] of [
    ["GET", ""],
    ["DELETE", ""],
    ["POST", "/check"],
    ["POST", "/test"],
  ] as const) {
    expect((await call(method, path, undefined, them)).status, `${method} ${path}`).toBe(403);
  }
  expect((await setUp("a@b.com", them)).status).toBe(403);
  expect(shipmail.domains.size).toBe(1);
});

test("a server without the settings says so", async () => {
  const plain = createApp({
    db,
    logger,
    auth,
    valkey,
    checks: { postgres: ok, valkey: ok },
  });
  const path = `/v1/operator/workspaces/${space.id}/sender-address`;
  expect(await viewed(asOperator(plain, boss.cookie, "GET", path))).toMatchObject({
    isAvailable: false,
    sender: null,
  });
  const body = { address: "support@chat.acme.com", name: "Acme" };
  expect(await codeOf(await asOperator(plain, boss.cookie, "POST", path, body))).toEqual([
    409,
    "email_not_available",
  ]);
});

test("a reply goes out from the team's address", async () => {
  await readyAddress();
  await answered("ada@example.com");
  await sendEmails();
  expect(mailer.sent).toEqual([]);
  const [row] = await deliveries();
  expect(row).toMatchObject({ outcome: "sent", own: true });
  const [[reference, mail] = []] = shipmail.sent;
  expect(reference).toMatch(new RegExp(`^${space.id}/${row?.id}/\\d+$`));
  expect(mail).toMatchObject({ from: "support@chat.acme.com", to: ["ada@example.com"] });
  expect(mail?.text).toContain("Yes, in 3 days");
  expect(mail?.headers).toContainEqual({
    name: "list-unsubscribe-post",
    value: "List-Unsubscribe=One-Click",
  });
});

test("before the address is ready, a reply goes out from the server's address", async () => {
  await setUp();
  await answered("ada@example.com");
  await sendEmails();
  expect(mailer.sent.map(({ to }) => to)).toEqual(["ada@example.com"]);
  expect(shipmail.sent.size).toBe(0);
  expect(await deliveries()).toMatchObject([{ outcome: "sent", own: false }]);
});

test("no reply is lost when Shipmail refuses it or is down", async () => {
  await readyAddress();
  await answered("ada@example.com");
  shipmail.answers.set("POST /messages", { status: 403, code: "sender_not_allowed" });
  await sendEmails();
  expect(mailer.sent.map(({ to }) => to)).toEqual(["ada@example.com"]);

  // Each try but the last goes to Shipmail, as the email may have gone.
  shipmail.calls.length = 0;
  shipmail.answers.set("POST /messages", { status: 503, code: "unavailable" });
  await answered("ben@example.com");
  await sendEmails();
  expect(shipmail.calls.filter((one) => one === "POST /messages").length).toBeGreaterThan(1);
  expect(mailer.sent.map(({ to }) => to)).toEqual(["ada@example.com", "ben@example.com"]);
  expect((await deliveries()).map(({ outcome, own }) => [outcome, own])).toEqual([
    ["sent", false],
    ["sent", false],
  ]);
});

test("over Shipmail's limit, an email waits for its turn, and an hour at most", async () => {
  await readyAddress();
  await answered("ada@example.com");
  while (await fanOutAlerts(workerDb, { push: false, telegram: false, email: true }, 50));
  await owner.update(alertDelivery).set({ nextAttemptAt: new Date() });
  shipmail.answers.set("POST /messages", { status: 429, code: "rate_limited" });
  worker = runWorker();
  const row = async () => (await owner.select().from(alertDelivery))[0];
  await until(
    async () => ((await row())?.nextAttemptAt.getTime() ?? 0) > Date.now() + 30_000,
    "the wait",
  );
  // Waiting is no failed try, and the email goes from no other address meanwhile.
  expect(await row()).toMatchObject({ attempts: 0, finishedAt: null });
  expect(mailer.sent).toEqual([]);

  await owner
    .update(alertDelivery)
    .set({ nextAttemptAt: new Date(), firstClaimedAt: new Date(Date.now() - 2 * HOUR_MS) });
  await until(() => mailer.sent.length > 0, "the email");
  expect(mailer.sent.map(({ to }) => to)).toEqual(["ada@example.com"]);
  // The worker asked Shipmail once, as it knew that it was busy.
  expect(shipmail.calls.filter((one) => one === "POST /messages")).toHaveLength(1);
});

test("an address that bounced before gets no second email from the server's address", async () => {
  await readyAddress();
  await answered("gone@example.com");
  shipmail.answers.set("POST /messages", { status: 422, code: "recipient_suppressed" });
  await sendEmails();
  expect(mailer.sent).toEqual([]);
  expect(await deliveries()).toMatchObject([{ outcome: "failed" }]);
});

test("when a DNS record is gone, emails go from the server's address and the owners hear it", async () => {
  await readyAddress();
  const domain = shipmail.named("chat.acme.com");
  domain.found[0] = false;
  await check();
  await check();
  const { sender } = await viewed(call("GET"));
  expect(sender?.status).toBe("broken");
  expect(sender?.records.map(({ isFound }) => isFound)).toEqual([false, true, true]);
  expect(mailer.sent.map(({ to }) => to)).toEqual([boss.email]);
  expect(mailer.sent[0]?.text).toContain(`workspace=${space.id}`);
  mailer.sent.length = 0;
  await answered("ada@example.com");
  await sendEmails();
  expect(mailer.sent.map(({ to }) => to)).toEqual(["ada@example.com"]);

  // Back again, with no second letter.
  domain.found.fill(true);
  await check();
  expect((await viewed(call("GET"))).sender?.status).toBe("ready");
  expect(mailer.sent).toHaveLength(1);
});

test("a setup that nobody finished goes away with Shipmail's domain", async () => {
  await setUp();
  shipmail.domains.clear();
  await check();
  expect((await viewed(call("GET"))).sender).toBeNull();
});

test("removing the address gives the domain back, and waits for Shipmail", async () => {
  await readyAddress();
  shipmail.answers.set("DELETE /transactional-domains", { status: 500, code: "no" });
  expect(await codeOf(await call("DELETE"))).toEqual([502, "sender_unavailable"]);
  expect((await viewed(call("GET"))).sender?.status).toBe("ready");
  shipmail.answers.clear();
  expect((await viewed(call("DELETE"))).sender).toBeNull();
  expect(shipmail.domains.size).toBe(0);
  expect(shipmail.calls.at(-1)).toContain("delete_senders=true");
  expect((await viewed(call("DELETE"))).sender).toBeNull();

  const path = `/v1/operator/workspaces/${space.id}/audit`;
  const history = (await (await asOperator(app, boss.cookie, "GET", path)).json()) as {
    entries: unknown[];
  };
  expect(history.entries).toMatchObject([
    { event: "sender_address.deleted", target: "support@chat.acme.com" },
    { event: "sender_address.created", target: "support@chat.acme.com" },
  ]);
});

test("a deleted workspace gives its domain back before its data goes", async () => {
  await readyAddress();
  const deletedAt = (at: Date) =>
    owner.update(workspace).set({ deletedAt: at }).where(eq(workspace.id, space.id));
  const isThereAfterPurge = async () => {
    while (await purgeDeletedWorkspaces(workerDb));
    return (await owner.$count(workspace, eq(workspace.id, space.id))) === 1;
  };
  await deletedAt(new Date());
  expect(await isThereAfterPurge()).toBe(true);
  await check();
  expect(shipmail.domains.size).toBe(0);
  expect(await isThereAfterPurge()).toBe(false);

  // While Shipmail is down, the data waits for 3 days at most.
  space = await createWorkspace(db, "Acme", ["https://acme.com"]);
  boss = await join(space.id);
  await readyAddress();
  await deletedAt(new Date(Date.now() - 4 * DAY_MS));
  expect(await isThereAfterPurge()).toBe(false);
});

test("a test email goes to the operator who asks, from the address", async () => {
  await setUp();
  expect(await codeOf(await call("POST", "/test"))).toEqual([409, "sender_not_ready"]);
  shipmail.named("chat.acme.com").found.fill(true);
  await check();
  expect((await call("POST", "/test")).status).toBe(200);
  expect([...shipmail.sent.values()]).toMatchObject([
    { from: "support@chat.acme.com", to: [boss.email] },
  ]);
});

test("too many bounces limit the workspace, until an operator of the server allows it", async () => {
  await readyAddress();
  await answered("ada@example.com");
  await owner.update(event).set({ needsAlert: false });
  const ids = await pastEmails(20);
  expect((await report("message.bounced", ids[0] ?? "", { secret: "wrong" })).status).toBe(401);
  // A mailbox that is full now is no bad address.
  await report("message.bounced", ids[19] ?? "", { bounceType: "transient" });
  for (const id of ids.slice(0, 9)) expect((await report("message.bounced", id)).status).toBe(200);
  // An event that comes twice counts once.
  await report("message.bounced", ids[0] ?? "");
  expect((await viewed(call("GET"))).isRestricted).toBe(false);
  await report("message.bounced", ids[9] ?? "");
  expect((await viewed(call("GET"))).isRestricted).toBe(true);
  await until(() => mailer.sent.length > 0, "the owner's email");
  expect(mailer.sent.map(({ to }) => to)).toEqual([boss.email]);
  expect(await codeOf(await call("POST", "/test"))).toEqual([409, "sender_not_ready"]);

  // An answer still goes out, from the server's address.
  mailer.sent.length = 0;
  await answered("ben@example.com");
  await sendEmails();
  expect(mailer.sent.map(({ to }) => to)).toEqual(["ben@example.com"]);
  expect(shipmail.sent.size).toBe(0);

  const { pool } = database.connect("migrator", 1);
  const client = await pool.connect();
  try {
    expect(await allowEmails(client, space.id)).toBe(true);
    expect(await allowEmails(client, randomUUID())).toBe(false);
  } finally {
    client.release();
  }
  expect((await viewed(call("GET"))).isRestricted).toBe(false);
  // The bounces before no longer count.
  await report("message.bounced", ids[10] ?? "");
  expect((await viewed(call("GET"))).isRestricted).toBe(false);
});

test("a few bounces among many emails limit nothing, and 2 spam reports do", async () => {
  await readyAddress();
  await answered("ada@example.com");
  const ids = await pastEmails(300);
  for (const id of ids.slice(0, 12)) await report("message.bounced", id);
  await report("message.complained", ids[20] ?? "");
  expect((await viewed(call("GET"))).isRestricted).toBe(false);
  await report("message.complained", ids[21] ?? "");
  expect((await viewed(call("GET"))).isRestricted).toBe(true);
});

test("the settings go together, with outgoing mail and reply addresses", () => {
  const settings = (more: Record<string, string>): Config =>
    loadConfig({
      DATABASE_URL,
      VALKEY_URL,
      PUBLIC_URL,
      AUTH_SECRET,
      SMTP_URL: "smtp://localhost:2525",
      MAIL_FROM: `Dinghy <${SERVER_ADDRESS}>`,
      INBOUND_EMAIL_DOMAIN: "reply.example.com",
      ...more,
    });
  const both = {
    SHIPMAIL_SENDER_API_KEY: API_KEY,
    SHIPMAIL_SENDER_WEBHOOK_SECRET: WEBHOOK_SECRET,
  };
  expect(sendingFromConfig(settings({}))).toBeUndefined();
  expect(sendingFromConfig(settings(both))).toMatchObject({
    apiKey: API_KEY,
    webhookSecret: WEBHOOK_SECRET,
    replyTo: SERVER_ADDRESS,
  });
  expect(() => sendingFromConfig(settings({ SHIPMAIL_SENDER_API_KEY: API_KEY }))).toThrow(
    "together",
  );
  expect(() => sendingFromConfig({ ...settings(both), SMTP_URL: undefined })).toThrow("SMTP_URL");
});
