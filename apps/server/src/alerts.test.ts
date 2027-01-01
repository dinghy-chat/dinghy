import { spawn } from "node:child_process";
import { createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { and, eq, ne, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { until } from "../test/delivery.ts";
import { AUTH_SECRET, NODE_COMPILE_CACHE, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { lockWaiters, untilWaiting } from "../test/locks.ts";
import { deletedDuring, signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { claimDeliveries, finishDelivery } from "./alert-queue.ts";
import {
  fanOutAlerts,
  MAX_ATTEMPTS,
  planDelivery,
  pruneOnce,
  sendToOperator,
  testPayload,
} from "./alerts.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import {
  alertDelivery,
  chatLink,
  conversation,
  emailStop,
  event,
  ipBlock,
  message,
  nativePushDevice,
  operator,
  outboundMessage,
  pushSubscription,
  replyAddress,
  session,
  visitor,
  widgetSettings,
  workspace,
  workspaceMember,
} from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { retryEmail } from "./email-retry.ts";
import { emailAddressHash } from "./identity.ts";
import { findConversationDetail } from "./inbox-queries.ts";
import type { MailExtras, Mailer } from "./mailer.ts";
import { deleteMessage, editMessage, messageEmail, replyReceipts } from "./message-changes.ts";
import {
  appendMessage,
  listWorkspaceEvents,
  markConversationRead,
  markRead,
  setConversationStatus,
} from "./messages.ts";
import type { NativePush } from "./native-push.ts";
import { materializeOutbound } from "./outbound-delivery.ts";
import { createPush, isPushEndpoint } from "./push.ts";
import { retryDelayMs } from "./retry.ts";
import { MINUTE_MS } from "./time.ts";
import { queueTranscript, TRANSCRIPT_DELAY_MS } from "./transcripts.ts";
import {
  ADDRESS_EMAILS_PER_DAY,
  emailRoom,
  emailStopUrl,
  VISITOR_EMAILS_PER_DAY,
  WORKSPACE_EMAILS_PER_DAY,
} from "./visitor-email.ts";
import { startWorker, type Worker } from "./worker.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const REPLY_EMAIL_DELAY_MS = 5 * MINUTE_MS;
const logger = pino({ level: "silent" });
const keys = { ...generateVAPIDKeys(), subject: "mailto:hello@dinghy.chat" };
const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));

let database: TestDatabase;
let owner: Database;
let app: Database;
let workerDb: Database;
let space: NewWorkspace;

// A real HTTP server in the place of a push service. `answer` decides each response.
interface Received {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}
let received: Received[] = [];
let answer: (url: string) => number | "hold" = () => 201;
let held: http.ServerResponse[] = [];
const service = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const url = req.url ?? "";
    received.push({ url, headers: req.headers, body: Buffer.concat(chunks) });
    const result = answer(url);
    if (result === "hold") held.push(res);
    else res.writeHead(result).end();
  });
});
const serviceUrl = (path: string) =>
  `http://127.0.0.1:${(service.address() as AddressInfo).port}/${path}`;

const mails: ({ to: string; subject: string; text: string } & MailExtras)[] = [];
const mailer: Mailer = {
  async send(to, subject, text, extras) {
    mails.push({ to, subject, text, ...extras });
  },
};

const workers: Worker[] = [];
/** A worker with push on, and with the test mailer when `mail` is set. Options override both. */
function runWorker({
  mail,
  ...options
}: { mail?: boolean } & Partial<Parameters<typeof startWorker>[0]> = {}) {
  const worker = startWorker({
    db: workerDb,
    appDb: app,
    logger,
    push: createPush(keys),
    mailer: mail ? mailer : undefined,
    publicUrl: PUBLIC_URL,
    secret: AUTH_SECRET,
    pollMs: 20,
    retryMs: 1,
    ...options,
  });
  workers.push(worker);
  return worker;
}

async function addOperator(
  email: string,
  options: Pick<
    typeof workspaceMember.$inferInsert,
    "alertEmail" | "alertScope" | "alertPauseAway"
  > = {},
) {
  const [row] = await owner
    .insert(operator)
    .values({ name: email, email, emailVerified: true })
    .returning({ id: operator.id });
  const id = row?.id ?? "";
  await owner.insert(workspaceMember).values({
    workspaceId: space.id,
    operatorId: id,
    role: "member",
    ...options,
  });
  return id;
}

async function addSession(operatorId: string, expiresAt = new Date(Date.now() + 60_000)) {
  const [row] = await owner
    .insert(session)
    .values({ userId: operatorId, token: randomUUID(), expiresAt })
    .returning({ id: session.id });
  return row?.id ?? "";
}

function browserKeys() {
  const ecdh = createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, publicKey, auth };
}

async function addDevice(operatorId: string, path: string) {
  const browser = browserKeys();
  await owner.insert(pushSubscription).values({
    operatorId,
    endpoint: serviceUrl(path),
    p256dh: browser.publicKey.toString("base64url"),
    auth: browser.auth.toString("base64url"),
  });
  return browser;
}

/** Reads a push body as the browser does (RFC 8291), so the test proves the encryption works. */
function decrypt(body: Buffer, browser: ReturnType<typeof browserKeys>): unknown {
  const salt = body.subarray(0, 16);
  const idLength = body[20] ?? 0;
  const serverKey = body.subarray(21, 21 + idLength);
  const content = body.subarray(21 + idLength);
  const shared = browser.ecdh.computeSecret(serverKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), browser.publicKey, serverKey]);
  const secret = Buffer.from(hkdfSync("sha256", shared, browser.auth, info, 32));
  const derive = (label: string, length: number) =>
    Buffer.from(
      hkdfSync("sha256", secret, salt, Buffer.from(`Content-Encoding: ${label}\0`), length),
    );
  const decipher = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
  decipher.setAuthTag(content.subarray(-16));
  const plain = Buffer.concat([decipher.update(content.subarray(0, -16)), decipher.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}

async function addVisitor(email: string | null = null) {
  const id = randomUUID();
  await owner.insert(visitor).values({ workspaceId: space.id, id, tokenHash: randomUUID(), email });
  return id;
}

const visitorWrites = (visitorId: string, body: string) =>
  withWorkspace(app, space.id, (tx) =>
    appendMessage(tx, space.id, { kind: "visitor", visitorId }, { clientId: randomUUID(), body }),
  );

async function replyConversation() {
  const anna = await addOperator(`anna-${randomUUID()}@example.com`);
  const from = await addVisitor("v@example.com");
  const written = await visitorWrites(from, "Help");
  return { anna, from, written, conversationId: written.message.conversationId };
}

const operatorWrites = (operatorId: string, conversationId: string, body: string) =>
  withWorkspace(app, space.id, (tx) =>
    appendMessage(
      tx,
      space.id,
      { kind: "operator", operatorId, conversationId },
      { clientId: randomUUID(), body },
    ),
  );

// Oldest first, as a test reads [0] for the first delivery, and an unordered select has no order.
const deliveries = () =>
  owner.select().from(alertDelivery).orderBy(alertDelivery.eventSeq, alertDelivery.id);
const allFinished = async () => (await deliveries()).every((row) => row.finishedAt !== null);
const eventsToFanOut = () =>
  owner.$count(event, and(eq(event.workspaceId, space.id), eq(event.needsAlert, true)));
const planOptions = { publicUrl: PUBLIC_URL, secret: AUTH_SECRET, uploadsOrigin: PUBLIC_URL };
const fanOutAll = async (
  channels = { push: true, telegram: false, email: true },
  db = workerDb,
) => {
  while (await fanOutAlerts(db, channels));
};

/** The state a dead worker leaves behind, once its claim has run out. */
const expireClaims = () =>
  owner.execute(sql`update alert_delivery set claimed_until = now() - interval '1 second'
                    where finished_at is null and claimed_until is not null`);
const makeDue = () =>
  owner.execute(sql`update alert_delivery set next_attempt_at = now() where finished_at is null`);
/** Time passes: every waiting row comes due this much sooner, so they keep their real order. */
const passes = (ms: number) =>
  owner.execute(sql`update alert_delivery
                    set next_attempt_at = next_attempt_at - ${ms}::float8 * interval '1 millisecond'
                    where finished_at is null`);
/** Waits for a check, letting time pass on each try, so every row that waits comes due. */
const untilDue = (check: () => boolean | Promise<boolean>, what: string) =>
  until(async () => {
    await makeDue();
    return check();
  }, what);

beforeAll(async () => {
  database = await createTestDatabase();
  owner = database.connect("migrator").db;
  app = database.connect("app").db;
  workerDb = database.connect("worker").db;
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  service.closeAllConnections();
  await new Promise((resolve) => service.close(resolve));
  await database.drop();
});

beforeEach(async () => {
  received = [];
  held = [];
  mails.length = 0;
  answer = () => 201;
  space = await createWorkspace(app, "Acme", ["https://app.example.com"]);
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  for (const response of held) response.destroy();
  await owner.delete(alertDelivery);
  await owner.update(event).set({ needsAlert: false });
  await owner.delete(pushSubscription);
  await owner.delete(nativePushDevice);
});

test("a failed alert or file delete waits twice as long each time, up to an hour", () => {
  expect([1, 2, 3, 4].map((attempts) => retryDelayMs(30_000, attempts))).toEqual([
    30_000, 60_000, 120_000, 240_000,
  ]);
  expect(retryDelayMs(30_000, 8)).toBe(3_600_000);
  // A row that failed for days must not overflow to Infinity or NaN.
  expect(retryDelayMs(30_000, 5000)).toBe(3_600_000);
});

describe("web push", () => {
  test("a visitor message reaches each device, encrypted, tagged with its event", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    const annaPhone = await addDevice(anna, "anna-phone");
    const annaLaptop = await addDevice(anna, "anna-laptop");
    const benPhone = await addDevice(ben, "ben-phone");
    const written = await visitorWrites(await addVisitor(), "The import stops at 40%.");

    runWorker();
    await until(() => received.length === 3, "three pushes");
    await until(
      async () => (await deliveries()).every((row) => row.outcome === "sent"),
      "the rows to finish",
    );

    const seq = written.message.seq.toString();
    for (const [path, browser] of [
      ["anna-phone", annaPhone],
      ["anna-laptop", annaLaptop],
      ["ben-phone", benPhone],
    ] as const) {
      const push = received.find((one) => one.url === `/${path}`);
      expect(push?.headers["content-encoding"]).toBe("aes128gcm");
      expect(push?.headers.authorization).toMatch(/^vapid t=.+, k=.+/);
      expect(decrypt(push?.body ?? Buffer.alloc(0), browser)).toEqual({
        title: "Acme",
        body: "The import stops at 40%.",
        tag: `${space.id}:${seq}`,
        url: `/?workspace=${space.id}&conversation=${written.message.conversationId}`,
      });
    }
    // One row for each recipient and channel, however many devices the recipient has.
    expect(await deliveries()).toHaveLength(2);
  });

  test("a visitor message reaches a native device through the alert worker", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const sessionId = await addSession(anna);
    await owner.insert(nativePushDevice).values({
      operatorId: anna,
      sessionId,
      provider: "fcm",
      token: `native-${randomUUID()}`,
    });
    const sent: Parameters<NativePush["send"]>[] = [];
    const nativePush: NativePush = {
      providers: ["fcm"],
      async send(...args) {
        sent.push(args);
        return "sent";
      },
    };
    const written = await visitorWrites(await addVisitor(), "Open the native app.");

    runWorker({ push: undefined, nativePush });
    await until(() => sent.length === 1, "the native push");
    const [, payload] = sent[0] ?? [];
    expect(payload).toMatchObject({
      title: "Acme",
      body: "Open the native app.",
      workspaceId: space.id,
      conversationId: written.message.conversationId,
      url: `/?workspace=${space.id}&conversation=${written.message.conversationId}`,
      badge: 1,
      operatorId: anna,
      canReply: true,
    });
    expect(payload).not.toHaveProperty("details");
    await until(async () => (await deliveries())[0]?.outcome === "sent", "the delivery");
  });

  test("native delivery excludes expired and revoked sessions", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const live = await addSession(anna);
    const expired = await addSession(anna, new Date(Date.now() - 1000));
    const revoked = await addSession(anna);
    const awaitingTwoFactor = await addSession(anna);
    await owner.insert(nativePushDevice).values([
      { operatorId: anna, sessionId: live, provider: "fcm", token: "live-device-token" },
      { operatorId: anna, sessionId: expired, provider: "fcm", token: "expired-device-token" },
      { operatorId: anna, sessionId: revoked, provider: "fcm", token: "revoked-device-token" },
      {
        operatorId: anna,
        sessionId: awaitingTwoFactor,
        provider: "fcm",
        token: "two-factor-required-device-token",
      },
    ]);
    await owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, anna));
    await owner.update(session).set({ twoFactorAt: new Date() }).where(eq(session.id, live));
    await owner.delete(session).where(eq(session.id, revoked));
    expect((await owner.select().from(nativePushDevice)).map((row) => row.token).sort()).toEqual([
      "expired-device-token",
      "live-device-token",
      "two-factor-required-device-token",
    ]);
    const tokens: string[] = [];
    const nativePush: NativePush = {
      providers: ["fcm"],
      async send(target) {
        tokens.push(target.token);
        return "sent";
      },
    };

    await visitorWrites(await addVisitor(), "Only the signed-in app gets this.");
    runWorker({ push: undefined, nativePush });
    await until(() => tokens.length === 1, "the live native device");
    expect(tokens).toEqual(["live-device-token"]);
  });

  test("a native device awaiting two-factor does not make an operator reachable", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const sessionId = await addSession(anna);
    await owner.insert(nativePushDevice).values({
      operatorId: anna,
      sessionId,
      provider: "fcm",
      token: "two-factor-required-only-token",
    });
    await owner.update(operator).set({ twoFactorOn: true }).where(eq(operator.id, anna));
    await visitorWrites(await addVisitor(), "This preview stays private.");

    runWorker({
      push: undefined,
      nativePush: {
        providers: ["fcm"],
        async send() {
          throw new Error("A session awaiting two-factor must not receive a native push");
        },
      },
    });
    await until(async () => (await eventsToFanOut()) === 0, "fan-out");
    expect(await deliveries()).toEqual([]);
  });

  test("a gone result does not delete a token reassigned during its send", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    const annaSession = await addSession(anna);
    const benSession = await addSession(ben);
    const token = "reassigned-device-token";
    const [device] = await owner
      .insert(nativePushDevice)
      .values({ operatorId: anna, sessionId: annaSession, provider: "fcm", token })
      .returning({ id: nativePushDevice.id });
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const nativePush: NativePush = {
      providers: ["fcm"],
      async send() {
        started.resolve();
        await finish.promise;
        return "gone";
      },
    };

    const result = sendToOperator(app, { nativePush }, anna, testPayload(randomUUID()));
    await started.promise;
    await owner
      .update(nativePushDevice)
      .set({ operatorId: ben, sessionId: benSession })
      .where(eq(nativePushDevice.id, device?.id ?? ""));
    finish.resolve();
    await result;
    expect(await owner.select().from(nativePushDevice)).toMatchObject([
      { operatorId: ben, sessionId: benSession, token },
    ]);
  });

  test("a visitor's message deleted before its alert goes alerts nobody", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "anna-phone");
    const remove = (written: Awaited<ReturnType<typeof visitorWrites>>) =>
      withWorkspace(app, space.id, (tx) =>
        deleteMessage(tx, space.id, written.message.conversationId, written.message.id, {
          operatorId: anna,
          mayDeleteAnyone: true,
        }),
      );
    // Deleted before the fan-out: no row.
    const early = await visitorWrites(await addVisitor(), "My card is 4242 4242 4242 4242");
    await remove(early);
    await fanOutAll();
    expect(await deliveries()).toEqual([]);
    // Deleted while its row waits: the row sends nothing.
    const late = await visitorWrites(await addVisitor(), "My card is 4242 4242 4242 4242");
    await fanOutAll();
    expect(await deliveries()).toHaveLength(1);
    await remove(late);
    runWorker();
    await until(
      async () => (await deliveries()).every((row) => row.outcome === "skipped"),
      "the row to be skipped",
    );
    expect(received).toEqual([]);
  });

  test("an operator reply and an operator with no device send no push", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const written = await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    expect(await deliveries()).toEqual([]);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    await addDevice(ben, "ben-phone");
    await operatorWrites(anna, written.message.conversationId, "Hi");
    runWorker();
    await until(async () => (await eventsToFanOut()) === 0, "fan-out");
    expect(received).toEqual([]);
    expect(await deliveries()).toEqual([]);
  });

  test("a 404 or 410 deletes the subscription and ends the delivery", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "gone-404");
    await addDevice(anna, "gone-410");
    answer = (url) => (url.endsWith("404") ? 404 : 410);
    await visitorWrites(await addVisitor(), "Hello");
    runWorker();
    await until(
      async () => (await owner.select().from(pushSubscription)).length === 0,
      "the subscriptions to go",
    );
    await until(
      async () => (await deliveries())[0]?.outcome === "skipped",
      "the delivery to finish",
    );
    expect(received).toHaveLength(2);
  });

  test("a failed send retries, then stops at its limit", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "broken");
    answer = () => 500;
    await visitorWrites(await addVisitor(), "Hello");
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "failed", "the limit");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(MAX_ATTEMPTS);
    expect((await deliveries())[0]?.attempts).toBe(MAX_ATTEMPTS);
  });

  test("a failure that clears delivers on the retry", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "flaky");
    let calls = 0;
    answer = () => (++calls === 1 ? 503 : 201);
    await visitorWrites(await addVisitor(), "Hello");
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "sent", "the retry");
    expect(received).toHaveLength(2);
  });

  test("a failed alert to one operator does not alert the other four again", async () => {
    const paths = ["one", "two", "three", "four", "five"];
    for (const path of paths) {
      await addDevice(await addOperator(`${path}-${randomUUID()}@example.com`), path);
    }
    let failures = 0;
    answer = (url) => (url === "/three" && ++failures === 1 ? 500 : 201);
    await visitorWrites(await addVisitor(), "Hello");
    runWorker();
    await until(async () => {
      const rows = await deliveries();
      return rows.length === 5 && rows.every((row) => row.outcome === "sent");
    }, "all five");
    const count = (path: string) => received.filter((one) => one.url === `/${path}`).length;
    expect(paths.map(count)).toEqual([1, 1, 2, 1, 1]);
  });

  test("a removed operator gets no row from a later message", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    await addDevice(anna, "removed-later");
    await owner
      .update(workspaceMember)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMember.operatorId, anna));
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    expect(await deliveries()).toEqual([]);
  });

  test("a removed operator receives nothing, even from a row made before the removal", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "removed");
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    await owner
      .update(workspaceMember)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMember.operatorId, anna));
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "skipped", "the skip");
    expect(received).toEqual([]);
  });

  test("a device with a key it cannot use fails alone, and the others still get the alert", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "working");
    await owner.insert(pushSubscription).values({
      operatorId: anna,
      endpoint: serviceUrl("bad-key"),
      p256dh: "not-a-key",
      auth: "not-a-secret",
    });
    await visitorWrites(await addVisitor(), "Hello");
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "sent", "the delivery");
    expect(received.filter((one) => one.url === "/bad-key")).toEqual([]);
    // Once, because a retry for the other device would alert this one again.
    expect(received.filter((one) => one.url === "/working")).toHaveLength(1);
  });

  test("a delivery retries when no device accepted it", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await owner.insert(pushSubscription).values({
      operatorId: anna,
      endpoint: serviceUrl("only-bad-key"),
      p256dh: "not-a-key",
      auth: "not-a-secret",
    });
    await visitorWrites(await addVisitor(), "Hello");
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "failed", "the limit");
    expect((await deliveries())[0]?.attempts).toBe(MAX_ATTEMPTS);
  });

  test("a device that never answers does not hold up the other operators' alerts", async () => {
    await addDevice(await addOperator(`slow-${randomUUID()}@example.com`), "slow");
    for (let index = 0; index < 4; index++) {
      await addDevice(
        await addOperator(`fast-${index}-${randomUUID()}@example.com`),
        `fast-${index}`,
      );
    }
    answer = (url) => (url.includes("slow") ? "hold" : 201);
    runWorker();
    await visitorWrites(await addVisitor(), "First");
    await until(() => received.some((one) => one.url === "/slow"), "the slow send to start");
    // The slow send still holds, and a second message reaches the four others meanwhile.
    await visitorWrites(await addVisitor(), "Second");
    await until(
      () => received.filter((one) => one.url.startsWith("/fast")).length === 8,
      "both messages at the fast devices",
    );
  });

  test("a fan-out that fails every pass does not stop the deliveries behind it", async () => {
    await addDevice(await addOperator(`on-${randomUUID()}@example.com`), "after");
    await visitorWrites(await addVisitor(), "Delivered anyway");
    await fanOutAll();
    // The oldest event the fan-out takes, and one it fails on every time.
    await owner.insert(event).values({
      workspaceId: space.id,
      seq: 1_000_000n,
      kind: "message.created",
      payload: { messageId: "not-a-uuid", conversationId: "not-a-uuid" },
      needsAlert: true,
      createdAt: new Date(Date.now() - 60_000),
    });
    runWorker();
    await until(() => received.some((one) => one.url === "/after"), "the delivery");
  });

  test("the list of push services refuses a private or plain address", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/x")).toBe(true);
    expect(isPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/x",
      "https://169.254.169.254/latest",
      "https://localhost/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evil.example/fcm.googleapis.com",
      "not a url",
    ]) {
      expect(isPushEndpoint(bad)).toBe(false);
    }
  });
});

describe("which conversations alert a member", () => {
  const alerted = async () => (await deliveries()).map((row) => row.operatorId).sort();
  const assign = (conversationId: string, operatorId: string) =>
    owner
      .update(conversation)
      .set({ assigneeOperatorId: operatorId })
      .where(eq(conversation.id, conversationId));
  const member = async (options: Parameters<typeof addOperator>[1] = {}) => {
    const id = await addOperator(`${randomUUID()}@example.com`, options);
    await addDevice(id, id);
    return id;
  };

  test("an unassigned chat alerts everyone except a member who chose mentions only", async () => {
    const all = await member();
    const mine = await member({ alertScope: "mine" });
    await member({ alertScope: "mentions", alertEmail: true });
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    expect(await alerted()).toEqual([all, mine].sort());
  });

  test("a chat assigned to a teammate is quiet for a member who chose their own", async () => {
    const all = await member();
    const mine = await member({ alertScope: "mine" });
    const from = await addVisitor();
    const { message } = await visitorWrites(from, "Hello");
    await fanOutAll();
    await owner.delete(alertDelivery);

    await assign(message.conversationId, all);
    await visitorWrites(from, "Anyone?");
    await fanOutAll();
    expect(await alerted()).toEqual([all]);
    await owner.delete(alertDelivery);

    await assign(message.conversationId, mine);
    await visitorWrites(from, "Still here");
    await fanOutAll();
    expect(await alerted()).toEqual([all, mine].sort());
  });

  test("being away pauses alerts only for a member who chose that", async () => {
    const paused = await member({ alertPauseAway: true });
    const open = await member();
    await owner.update(operator).set({ away: true });
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    expect(await alerted()).toEqual([open]);
    await owner.delete(alertDelivery);

    await owner.update(operator).set({ away: false });
    await visitorWrites(await addVisitor(), "Hello again");
    await fanOutAll();
    expect(await alerted()).toEqual([paused, open].sort());
  });

  test("an alert waiting for a retry stops when the member chooses fewer, and a mention goes out", async () => {
    const quiet = await member();
    const away = await member();
    const open = await member();
    const { message } = await visitorWrites(await addVisitor(), "Hello");
    await withWorkspace(app, space.id, (tx) =>
      appendMessage(
        tx,
        space.id,
        { kind: "operator", operatorId: open, conversationId: message.conversationId },
        { clientId: randomUUID(), body: "@Quiet look", note: true, mentions: [quiet] },
      ),
    );
    await fanOutAll();
    const choose = (id: string, change: Partial<typeof workspaceMember.$inferInsert>) =>
      owner.update(workspaceMember).set(change).where(eq(workspaceMember.operatorId, id));
    await choose(quiet, { alertScope: "mentions" });
    await choose(away, { alertPauseAway: true });
    await owner.update(operator).set({ away: true }).where(eq(operator.id, away));
    runWorker();
    await until(allFinished, "the deliveries");
    const outcomes = (await deliveries()).map((row) => [row.operatorId, row.channel, row.outcome]);
    expect(outcomes.sort()).toEqual(
      [
        [quiet, "push", "skipped"],
        [quiet, "mention_push", "sent"],
        [away, "push", "skipped"],
        [open, "push", "sent"],
      ].sort(),
    );
  });
});

describe("claims", () => {
  test("a burst shares recipients but keeps each conversation's email gap and each message's push", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    const ben = await addOperator(`ben-${randomUUID()}@example.com`, { alertEmail: true });
    await addDevice(anna, "anna");
    const from = await addVisitor();
    const first = await visitorWrites(from, "First");
    const second = await visitorWrites(from, "Second");
    const third = await visitorWrites(await addVisitor(), "Another conversation");
    await operatorWrites(ben, first.message.conversationId, "Answer");
    const channels = { push: true, telegram: false, email: true };
    expect(await fanOutAlerts(workerDb, channels)).toBe(3);
    const rows = await deliveries();
    expect(
      rows.filter((row) => row.channel === "push").map((row) => [row.operatorId, row.messageId]),
    ).toEqual([
      [anna, first.message.id],
      [anna, second.message.id],
      [anna, third.message.id],
    ]);
    for (const id of [anna, ben]) {
      expect(
        rows
          .filter((row) => row.channel === "email" && row.operatorId === id)
          .map((row) => row.messageId),
      ).toEqual([first.message.id, third.message.id]);
    }
    // The operator's answer has a different audience and gets its own turn.
    expect(await fanOutAlerts(workerDb, channels)).toBe(1);
    expect(await fanOutAlerts(workerDb, channels)).toBe(0);
  });

  test("the last alert batch of a pass respects its remaining event budget", async () => {
    const from = await addVisitor();
    for (let i = 0; i < 4; i++) await visitorWrites(from, String(i));
    const channels = { push: true, telegram: false, email: false };
    expect(await fanOutAlerts(workerDb, channels, 3)).toBe(3);
    expect(await fanOutAlerts(workerDb, channels)).toBe(1);
  });

  test("two workers never hold the same claim", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "claims");
    const from = await addVisitor();
    for (let index = 0; index < 40; index++) await visitorWrites(from, `Message ${index}`);
    await fanOutAll();
    const second = database.connect("worker").db;
    const claims = await Promise.all([
      claimDeliveries(workerDb, 15, 60_000),
      claimDeliveries(second, 15, 60_000),
      claimDeliveries(workerDb, 15, 60_000),
      claimDeliveries(second, 15, 60_000),
    ]);
    const ids = claims.flat().map((row) => row.id);
    expect(ids.length).toBe(40);
    expect(new Set(ids).size).toBe(40);
  });

  test("two workers fanning out make one set of rows", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "fan");
    const from = await addVisitor();
    for (let index = 0; index < 20; index++) await visitorWrites(from, `Message ${index}`);
    const second = database.connect("worker").db;
    await Promise.all([fanOutAll(), fanOutAll(undefined, second)]);
    expect(await deliveries()).toHaveLength(20);
  });

  test("a live claim stays out of reach, and an expired claim returns", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "expiry");
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    expect(await claimDeliveries(workerDb, 10, 60_000)).toHaveLength(1);
    expect(await claimDeliveries(workerDb, 10, 60_000)).toHaveLength(0);
    await expireClaims();
    const [again] = await claimDeliveries(workerDb, 10, 60_000);
    expect(again?.attempts).toBe(2);
  });

  test("a worker that outlived its claim cannot finish the next worker's row", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "stale");
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    const [stale] = await claimDeliveries(workerDb, 10, 60_000);
    await expireClaims();
    await claimDeliveries(workerDb, 10, 60_000);
    if (stale === undefined) throw new Error("No claim");
    await finishDelivery(workerDb, stale, "failed");
    expect((await deliveries())[0]?.outcome).toBeNull();
  });

  test("a row that crashes every worker stops at the limit", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "crashes");
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    await owner.update(alertDelivery).set({ attempts: MAX_ATTEMPTS });
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "failed", "the limit");
    expect(received).toEqual([]);
  });

  test("stopping a worker with a claimed job releases it", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "stop");
    answer = () => "hold";
    await visitorWrites(await addVisitor(), "Hello");
    const worker = runWorker();
    await until(() => received.length === 1, "the send to start");
    await worker.stop();
    const [row] = await deliveries();
    expect(row?.claimedUntil).toBeNull();
    expect(row?.attempts).toBe(0);
    expect(row?.finishedAt).toBeNull();

    answer = () => 201;
    runWorker();
    await until(async () => (await deliveries())[0]?.outcome === "sent", "the next worker");
  });
});

describe("crashes of the real worker process", () => {
  function startProcess() {
    return spawn(process.execPath, [MAIN, "worker"], {
      env: {
        ...process.env,
        NODE_COMPILE_CACHE,
        DATABASE_URL: database.url("app"),
        WORKER_DATABASE_URL: database.url("worker"),
        VALKEY_URL,
        AUTH_SECRET,
        PUBLIC_URL,
        VAPID_PUBLIC_KEY: keys.publicKey,
        VAPID_PRIVATE_KEY: keys.privateKey,
        VAPID_SUBJECT: keys.subject,
        LOG_LEVEL: "silent",
      },
      stdio: "ignore",
    });
  }

  async function withWorkerProcess(check: () => Promise<void>) {
    const child = startProcess();
    try {
      await check();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }
    }
  }

  test("a crash before the send: the next worker sends it once", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "before");
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    // The claim committed, and then the worker died before it called the push service.
    expect(await claimDeliveries(workerDb, 10, 60_000)).toHaveLength(1);
    const control = await visitorWrites(await addVisitor(), "Unclaimed");
    await fanOutAll();
    await withWorkerProcess(async () => {
      await until(
        async () =>
          (await deliveries()).some(
            (row) => row.messageId === control.message.id && row.outcome === "sent",
          ),
        "the unclaimed alert",
      );
      expect((await deliveries())[0]?.outcome).toBeNull();
      expect(received).toHaveLength(1);
      await expireClaims();
      await until(async () => (await deliveries())[0]?.outcome === "sent", "the resend");
      expect(received).toHaveLength(2);
    });
  }, 20_000);

  test("a crash after the send: the alert repeats, with the same tag", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const phone = await addDevice(anna, "after");
    answer = () => "hold";
    await visitorWrites(await addVisitor(), "Hello");
    // The push service has the message, and the worker dies before it records that.
    await withWorkerProcess(() => until(() => received.length === 1, "the first send"));
    const [row] = await deliveries();
    expect(row?.outcome).toBeNull();

    answer = () => 201;
    await expireClaims();
    await withWorkerProcess(async () => {
      await until(async () => (await deliveries())[0]?.outcome === "sent", "the repeat");
      expect(received).toHaveLength(2);
      const tags = received.map((one) => (decrypt(one.body, phone) as { tag: string }).tag);
      expect(tags[0]).toBe(tags[1]);
    });
  }, 20_000);

  test("a crash during a fan-out: finished recipients do not get it again", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    await addDevice(anna, "partial-anna");
    await addDevice(ben, "partial-ben");
    answer = (url) => (url.includes("ben") ? "hold" : 201);
    await visitorWrites(await addVisitor(), "Hello");
    await withWorkerProcess(() =>
      until(async () => {
        const rows = await deliveries();
        return (
          rows.some((row) => row.outcome === "sent") &&
          received.some((one) => one.url.includes("ben"))
        );
      }, "Anna's alert to finish and Ben's to start"),
    );

    answer = () => 201;
    await expireClaims();
    await withWorkerProcess(async () => {
      await until(
        async () => (await deliveries()).every((row) => row.outcome === "sent"),
        "Ben's repeat",
      );
      expect(received.filter((one) => one.url.includes("anna"))).toHaveLength(1);
      expect(received.filter((one) => one.url.includes("ben"))).toHaveLength(2);
    });
  }, 20_000);
});

describe("email", () => {
  const replyRows = async () => (await deliveries()).filter((row) => row.channel === "email");

  test("an operator who chose email gets one per conversation in a burst", async () => {
    const email = `anna-${randomUUID()}@example.com`;
    await addOperator(email, { alertEmail: true });
    await addOperator(`quiet-${randomUUID()}@example.com`);
    const from = await addVisitor("visitor@example.com");
    const written = await visitorWrites(from, "First");
    await visitorWrites(from, "Second");
    runWorker({ mail: true });
    await until(() => mails.length === 1, "the email");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(mails).toHaveLength(1);
    expect(mails[0]?.to).toBe(email);
    // The operator's own name, which this test sets to their email.
    expect(mails[0]?.text.startsWith(`Hi ${email},\n\n`)).toBe(true);
    expect(mails[0]?.text).toContain("visitor@example.com wrote in Acme:");
    expect(mails[0]?.text).toContain("First");
    expect(mails[0]?.text).toContain("turn them off in Settings, under Alerts");
    expect(mails[0]?.text.endsWith("\n\nCheers,\nThe Dinghy team")).toBe(true);
    expect(mails[0]?.text).toContain(
      `${PUBLIC_URL}/?workspace=${space.id}&conversation=${written.message.conversationId}`,
    );
    // The HTML puts the message in a bubble under who wrote it, with a button to the conversation.
    expect(mails[0]?.html).toContain(">visitor@example.com wrote in Acme:</p>");
    expect(mails[0]?.html).toMatch(/border-radius:4px 18px 18px 18px[^>]*><p[^>]*>First<\/p>/);
    expect(mails[0]?.html).toContain(
      `href="${PUBLIC_URL}/?workspace=${space.id}&amp;conversation=${written.message.conversationId}"`,
    );
    expect(mails[0]?.html).toContain("under Alerts.");
  });

  test("a failed reply keeps the final reason and attempts without the server's private text", async () => {
    const { anna, from, conversationId } = await replyConversation();
    const { message: line } = await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    await makeDue();
    runWorker({
      mailer: {
        async send() {
          throw Object.assign(new Error("Private diagnostics"), {
            code: "EMESSAGE",
            responseCode: 451,
            response: "451 Try again for private@example.com",
          });
        },
      },
    });
    await until(async () => (await replyRows())[0]?.outcome === "failed", "the last attempt");
    const [delivery] = await replyRows();
    const receipt = await withWorkspace(app, space.id, (tx) =>
      messageEmail(tx, space.id, from, line),
    );
    expect(receipt).toEqual({
      emailedAt: null,
      emailFailure: {
        reason: "temporary",
        attempts: MAX_ATTEMPTS,
        failedAt: delivery?.finishedAt?.toISOString(),
        deliveryId: delivery?.id,
        isRetrying: false,
      },
    });
  });

  describe("a retry of a failed email", () => {
    const refusing: Mailer = {
      async send() {
        throw Object.assign(new Error("Refused"), { code: "EENVELOPE", responseCode: 550 });
      },
    };
    /** A reply whose email failed, with no worker running. */
    const failedReply = async () => {
      const chat = await replyConversation();
      const { message: line } = await operatorWrites(chat.anna, chat.conversationId, "Answer");
      await fanOutAll();
      await makeDue();
      const worker = runWorker({ mailer: refusing });
      await until(async () => (await replyRows())[0]?.outcome === "failed", "the failure");
      await worker.stop();
      const email = () =>
        withWorkspace(app, space.id, (tx) => messageEmail(tx, space.id, chat.from, line));
      const retry = () => retryEmail(app, space.id, chat.conversationId, line.id);
      return { ...chat, line, email, retry };
    };

    test("sends the reply once however often it is asked, and then nothing is left to retry", async () => {
      const { email, retry, line } = await failedReply();
      expect(await Promise.all([retry(), retry()])).toEqual(["queued", "queued"]);
      expect(await eventsToFanOut()).toBe(1);
      expect(await email()).toMatchObject({ emailFailure: { isRetrying: true } });
      await fanOutAll();
      expect(await retry()).toBe("queued");
      expect(await email()).toMatchObject({ emailFailure: { isRetrying: true } });
      expect(await replyRows()).toHaveLength(2);
      runWorker({ mail: true });
      // It does not wait for the delay of a new reply.
      await until(async () => (await replyRows())[1]?.outcome === "sent", "the retry");
      expect(mails).toHaveLength(1);
      expect(mails[0]?.text).toContain("Answer");
      expect(await email()).toEqual({ emailedAt: expect.any(String) });
      expect(await retry()).toBe("email_not_failed");
      expect((await replyRows())[1]?.messageId).toBe(line.id);
    });

    test("that fails shows the new failure, and can be asked again", async () => {
      const { email, retry } = await failedReply();
      expect(await retry()).toBe("queued");
      const worker = runWorker({ mailer: refusing });
      await until(async () => (await replyRows())[1]?.outcome === "failed", "the second failure");
      await worker.stop();
      expect(await email()).toMatchObject({
        emailFailure: { deliveryId: (await replyRows())[1]?.id, isRetrying: false },
      });
      expect(await retry()).toBe("queued");
    });

    test("adds no second email while one for a later reply waits", async () => {
      const { anna, conversationId, retry } = await failedReply();
      await operatorWrites(anna, conversationId, "One more thing");
      await fanOutAll();
      expect(await retry()).toBe("queued");
      await fanOutAll();
      expect(await replyRows()).toHaveLength(2);
    });

    test("says why nothing would go out", async () => {
      const { conversationId, from, line, retry } = await failedReply();
      const other = await createWorkspace(app, "Other", ["https://other.example.com"]);
      expect(await retryEmail(app, other.id, conversationId, line.id)).toBe("missing");
      const setDelay = (minutes: 0 | 5) =>
        owner
          .update(workspace)
          .set({ replyEmailDelayMinutes: minutes })
          .where(eq(workspace.id, space.id));
      await setDelay(0);
      expect(await retry()).toBe("reply_emails_off");
      await setDelay(5);
      const [failed] = await replyRows();
      if (failed === undefined) throw new Error("No failed delivery");
      await owner.insert(alertDelivery).values(
        Array.from({ length: VISITOR_EMAILS_PER_DAY }, (_, index) => ({
          ...failed,
          id: randomUUID(),
          eventSeq: failed.eventSeq + BigInt(index + 1),
          coveredFromSeq: null,
          coveredToSeq: null,
          emailFailure: null,
          outcome: "sent" as const,
        })),
      );
      expect(await retry()).toBe("email_limit");
      await owner
        .insert(emailStop)
        .values({ workspaceId: space.id, addressHash: emailAddressHash("v@example.com") });
      expect(await retry()).toBe("email_stopped");
      const setVisitor = (values: Partial<typeof visitor.$inferInsert>) =>
        owner.update(visitor).set(values).where(eq(visitor.id, from));
      await setVisitor({ email: null });
      expect(await retry()).toBe("no_email");
      await owner.update(message).set({ readAt: new Date() }).where(eq(message.id, line.id));
      expect(await retry()).toBe("email_not_failed");
      expect(await eventsToFanOut()).toBe(0);
    });

    test("of a transcript sends the transcript again", async () => {
      const { anna, conversationId } = await replyConversation();
      const { message: line } = await operatorWrites(anna, conversationId, "Answer");
      await queueTranscript(app, space.id, conversationId);
      const transcripts = async () =>
        (await deliveries()).filter((row) => row.channel === "transcript");
      const worker = runWorker({ mailer: refusing });
      await until(async () => (await transcripts())[0]?.outcome === "failed", "the failure");
      await worker.stop();
      await owner.delete(alertDelivery).where(eq(alertDelivery.channel, "email"));
      expect(await retryEmail(app, space.id, conversationId, line.id)).toBe("queued");
      await fanOutAll();
      expect((await transcripts()).map((row) => row.outcome)).toEqual(["failed", null]);
    });
  });

  test("an address that refuses mail fails at once, without retries", async () => {
    await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    let sends = 0;
    const refusing: Mailer = {
      async send() {
        sends += 1;
        throw Object.assign(new Error("Message failed"), {
          code: "EMESSAGE",
          responseCode: 550,
          response: "550 Reserved test domains cannot receive live email.",
        });
      },
    };
    await visitorWrites(await addVisitor(), "Hello");
    runWorker({ mailer: refusing });
    await until(async () => (await replyRows())[0]?.outcome === "failed", "the failure");
    expect(sends).toBe(1);
    expect((await replyRows())[0]?.attempts).toBe(1);
  });

  test("a mail server that never answers becomes a retry, and push alerts still go out", async () => {
    const stalled: Mailer = { send: () => new Promise(() => {}) };
    const emailer = await addOperator(`mail-${randomUUID()}@example.com`, { alertEmail: true });
    await addDevice(await addOperator(`push-${randomUUID()}@example.com`), "pushed");
    runWorker({ mailer: stalled, retryMs: 60_000, mailTimeoutMs: 200 });
    await visitorWrites(await addVisitor("v@example.com"), "Hello");
    await until(() => received.some((one) => one.url === "/pushed"), "the push");
    await until(
      async () =>
        (await deliveries()).some(
          (row) =>
            row.operatorId === emailer &&
            row.attempts === 1 &&
            row.finishedAt === null &&
            row.claimedUntil === null,
        ),
      "the email's retry",
    );
  });

  test("emails waiting for an SMTP connection do not time out there and go out twice", async () => {
    // Like nodemailer's pool: three connections, and the rest of the emails wait in a queue.
    const delivered: string[] = [];
    let busy = 0;
    const queue: (() => void)[] = [];
    const pooled: Mailer = {
      async send(to) {
        if (busy >= 3) await new Promise<void>((resolve) => queue.push(resolve));
        busy += 1;
        await new Promise((resolve) => setTimeout(resolve, 100));
        delivered.push(to);
        busy -= 1;
        queue.shift()?.();
      },
    };
    for (let n = 0; n < 9; n++) {
      await addOperator(`pool-${n}-${randomUUID()}@example.com`, { alertEmail: true });
    }
    runWorker({ push: undefined, mailer: pooled, retryMs: 60_000, mailTimeoutMs: 250 });
    await visitorWrites(await addVisitor("v@example.com"), "Hello");
    await until(async () => {
      const rows = await deliveries();
      return rows.length === 9 && rows.every((row) => row.finishedAt !== null);
    }, "every email finished");
    expect(delivered).toHaveLength(9);
  });

  test("an email that gave up waiting does not take a free connection from the next one", async () => {
    let delivered = 0;
    const slow: Mailer = {
      async send() {
        await new Promise((resolve) => setTimeout(resolve, 400));
        delivered += 1;
      },
    };
    for (let n = 0; n < 25; n++) {
      await addOperator(`wait-${n}-${randomUUID()}@example.com`, { alertEmail: true });
    }
    runWorker({ push: undefined, mailer: slow, retryMs: 60_000, mailTimeoutMs: 500 });
    await visitorWrites(await addVisitor("v@example.com"), "Hello");
    // Three send, three more start at 400 ms and the other waiters give up at 500 ms.
    // Newly claimed emails must get the connections that free up at 800 ms.
    await until(async () => {
      const rows = await deliveries();
      return (
        rows.length === 25 &&
        rows.every(
          (row) => row.finishedAt !== null || (row.attempts > 0 && row.claimedUntil === null),
        )
      );
    }, "every email sent or waiting for its retry");
    await expect.poll(() => delivered, { timeout: 500 }).toBeGreaterThanOrEqual(9);
  });

  test("with no mail server, email creates no rows", async () => {
    await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    await visitorWrites(await addVisitor("v@example.com"), "Hello");
    await fanOutAll({ push: true, telegram: false, email: false });
    expect(await deliveries()).toEqual([]);
  });

  test("a reply email waits, then carries every unread reply and a stop link", async () => {
    const { anna, from, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "First answer");
    await operatorWrites(anna, conversationId, "**Second** answer <b>");
    await fanOutAll();
    const rows = await replyRows();
    // The second reply joins the pending email.
    expect(rows).toHaveLength(1);
    const wait = (rows[0]?.nextAttemptAt.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(REPLY_EMAIL_DELAY_MS - 5000);

    const told: unknown[] = [];
    runWorker({
      mail: true,
      signals: {
        wake() {},
        revoke() {},
        tell: (_workspaceId, notice) => told.push(notice),
        tellVisitor() {},
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(mails).toEqual([]);

    await makeDue();
    await until(() => mails.length === 1, "the email");
    // The operators' threads learn that the email went, so they show "Sent by email".
    await until(() => told.length === 1, "the receipts notice");
    expect(told).toEqual([{ kind: "receipts", visitorId: from }]);
    const mail = mails[0];
    expect(mail?.to).toBe("v@example.com");
    expect(mail?.subject).toBe("Acme replied to your message");
    const stop = emailStopUrl(PUBLIC_URL, AUTH_SECRET, space.id, "v@example.com");
    // A link to this server's own page for the conversation, made for this email.
    const chat = mail?.text.match(/\/chat\/(dcl_[A-Za-z0-9_-]+)/)?.[0];
    expect(chat).toBeDefined();
    // Nobody proved the visitor's address, so it greets no name. The workspace signs it.
    expect(mail?.text).toBe(
      [
        "Hi,",
        "Acme replied to your message:",
        "First answer\n\n**Second** answer <b>",
        `Read the conversation and answer here: ${new URL(chat ?? "", PUBLIC_URL).href}`,
        "The link works for 30 days. Anyone who has it can read and reply, so don't forward this email.",
        "You got this email because someone used this address in a conversation with Acme. If that wasn't you, " +
          `or you'd rather not get these emails, stop them here: ${stop}`,
        "Cheers,\nThe Acme team",
      ].join("\n\n"),
    );
    expect(mail?.headers?.["list-unsubscribe"]).toBe(`<${stop}>`);
    expect(mail?.headers?.["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
    // The HTML version shows the Markdown as formatting, and escapes everything else.
    // Each reply in its bubble, and one line with the author's first name over both, as a chat
    // groups one person's messages.
    expect(mail?.html).toContain('<p style="margin:0 0 8px">First answer</p>');
    expect(mail?.html).toContain(
      '<p style="margin:0 0 8px"><strong>Second</strong> answer &lt;b&gt;</p>',
    );
    expect(mail?.html?.match(/>anna-[^<@]* replied<\/p>/g)).toHaveLength(1);
    expect(mail?.html?.match(/border-radius:4px 18px 18px 18px/g)).toHaveLength(2);
    expect(mail?.html).toContain(`href="${new URL(chat ?? "", PUBLIC_URL).href}"`);
    expect(mail?.html).toContain(`href="${stop}"`);
    expect(mail?.html).not.toContain("<b>");
  });

  test("with replies by email on, a reply email asks for a reply above its first line", async () => {
    const { anna, from, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    await makeDue();
    runWorker({ mail: true, inboundDomain: "reply.example.com" });
    await until(() => mails.length === 1, "the email");
    const mail = mails[0];
    expect(mail?.text).toMatch(/^Write your reply above this line\n\nHi,\n\n/);
    expect(mail?.html).toMatch(/<body[^>]*>.*?>Write your reply above this line</);
    // The workspace's name, so the visitor's mail app shows who the answer goes to.
    expect(mail?.replyTo?.name).toBe("Acme");
    const replyTo = mail?.replyTo?.address ?? "";
    expect(replyTo).toMatch(/^reply\+[0-9a-f]{32}\.[0-9a-z]{25}@reply\.example\.com$/);
    const [address] = await owner
      .select()
      .from(replyAddress)
      .where(eq(replyAddress.visitorId, from));
    expect(address?.conversationId).toBe(conversationId);
  });

  test("a reply email that carries two conversations links and takes replies for the newest reply's", async () => {
    const { anna, from, conversationId } = await replyConversation();
    const [second] = await owner
      .insert(conversation)
      .values({ workspaceId: space.id, visitorId: from })
      .returning({ id: conversation.id });
    await operatorWrites(anna, conversationId, "Answer to the first");
    await operatorWrites(anna, second?.id ?? "", "Answer to the second");
    await fanOutAll();
    await makeDue();
    runWorker({ mail: true, inboundDomain: "reply.example.com" });
    await until(() => mails.length === 1, "the email");
    expect(mails[0]?.text).toContain("Answer to the first");
    expect(mails[0]?.text).toContain("Answer to the second");
    const addresses = await owner
      .select({ conversationId: replyAddress.conversationId })
      .from(replyAddress)
      .where(eq(replyAddress.visitorId, from));
    expect(addresses).toEqual([{ conversationId: second?.id }]);
    const links = await owner
      .select({ conversationId: chatLink.conversationId })
      .from(chatLink)
      .where(eq(chatLink.visitorId, from));
    expect(links).toEqual([{ conversationId: second?.id }]);
  });

  test("a visitor whose chat spoke Spanish gets the reply email in Spanish", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const from = await addVisitor("v@example.com");
    await owner.update(visitor).set({ locale: "es" }).where(eq(visitor.id, from));
    const written = await visitorWrites(from, "Ayuda");
    await operatorWrites(anna, written.message.conversationId, "Claro que sí");
    await fanOutAll();
    await makeDue();
    runWorker({ mail: true });
    await until(() => mails.length === 1, "the email");
    const mail = mails[0];
    expect(mail?.subject).toBe("Acme respondió a tu mensaje");
    expect(mail?.text).toMatch(/^Hola:\n\nAcme respondió a tu mensaje:\n\nClaro que sí\n\n/);
    expect(mail?.text).toContain("Lee la conversación y responde aquí: ");
    expect(mail?.text).toMatch(/Un saludo,\nEl equipo de Acme$/);
    expect(mail?.html).toContain(">Responder en el chat</a>");
    expect(mail?.html).toContain(">Dejar de recibir estos correos</a>");
  });

  test("a reply email quotes what the reply answers, and carries an edit made while it waited", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const from = await addVisitor("v@example.com");
    const written = await visitorWrites(from, "Do you have a **yearly** plan?");
    const conversationId = written.message.conversationId;
    const reply = await withWorkspace(app, space.id, (tx) =>
      appendMessage(
        tx,
        space.id,
        { kind: "operator", operatorId: anna, conversationId },
        {
          clientId: randomUUID(),
          body: "Yes, tw months free.",
          replyToMessageId: written.message.id,
        },
      ),
    );
    await fanOutAll();
    const edited = await withWorkspace(app, space.id, (tx) =>
      editMessage(tx, space.id, conversationId, reply.message.id, anna, {
        body: "Yes, two months free.",
        mentions: [],
      }),
    );
    expect(edited.kind).toBe("edited");
    runWorker({ mail: true });
    await makeDue();
    await until(() => mails.length === 1, "the email");
    expect(mails[0]?.text).toContain(
      "> You:\n> Do you have a yearly plan?\n\nYes, two months free.",
    );
    expect(mails[0]?.text).not.toContain("tw months");
    expect(mails[0]?.html).toContain("<strong>You</strong><br>Do you have a yearly plan?</div>");
  });

  test("a visitor who read the reply gets no email", async () => {
    const { anna, from, conversationId } = await replyConversation();
    const reply = await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    await owner
      .update(visitor)
      .set({ lastReadSeq: BigInt(reply.message.seq) })
      .where(and(eq(visitor.workspaceId, space.id), eq(visitor.id, from)));
    await makeDue();
    runWorker({ mail: true });
    await until(async () => (await replyRows())[0]?.outcome === "skipped", "the skip");
    expect(mails).toEqual([]);
  });

  test("a stopped address gets no email, including one already waiting", async () => {
    const { anna, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    await owner
      .insert(emailStop)
      .values({ workspaceId: space.id, addressHash: emailAddressHash(" V@example.com") });
    await makeDue();
    runWorker({ mail: true });
    await until(async () => (await replyRows())[0]?.outcome === "skipped", "the skip");
    // With nothing pending, a new reply reaches the stop check and creates no row.
    await operatorWrites(anna, conversationId, "Another");
    await until(async () => (await eventsToFanOut()) === 0, "fan-out");
    expect(await replyRows()).toHaveLength(1);
    expect(mails).toEqual([]);
  });

  test("a stop follows the address: a new visitor is stopped, a corrected address is not", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await owner
      .insert(emailStop)
      .values({ workspaceId: space.id, addressHash: emailAddressHash("stranger@example.com") });
    const repeat = await addVisitor("Stranger@example.com");
    const first = await visitorWrites(repeat, "Help");
    await operatorWrites(anna, first.message.conversationId, "Answer");
    await fanOutAll();
    expect(await replyRows()).toEqual([]);

    await owner.update(visitor).set({ email: "me@example.com" }).where(eq(visitor.id, repeat));
    await operatorWrites(anna, first.message.conversationId, "Answer again");
    await fanOutAll();
    await makeDue();
    runWorker({ mail: true });
    await until(() => mails.length === 1, "the email");
    expect(mails[0]?.to).toBe("me@example.com");
  });

  test("a new reply after the first was read still gets its email", async () => {
    const { anna, from, conversationId } = await replyConversation();
    const first = await operatorWrites(anna, conversationId, "First answer");
    await fanOutAll();
    await owner
      .update(visitor)
      .set({ lastReadSeq: BigInt(first.message.seq) })
      .where(eq(visitor.id, from));
    await operatorWrites(anna, conversationId, "Second answer");
    await fanOutAll();
    await makeDue();
    runWorker({ mail: true });
    await until(() => mails.length === 1, "the email");
    expect(mails[0]?.text).toContain("Second answer");
    expect(mails[0]?.text).not.toContain("First answer");
  });

  test("a waiting email carries a reply from the visitor's other conversation", async () => {
    const { anna, from, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "Answer in the first");
    await fanOutAll();
    await withWorkspace(app, space.id, (tx) =>
      setConversationStatus(tx, space.id, conversationId, "closed", {
        kind: "operator",
        operatorId: anna,
      }),
    );
    // A second conversation, as a visitor has from before a message reopened a closed one.
    await withWorkspace(app, space.id, (tx) =>
      tx.insert(conversation).values({ workspaceId: space.id, visitorId: from }),
    );
    const next = await visitorWrites(from, "One more thing");
    expect(next.message.conversationId).not.toBe(conversationId);
    await operatorWrites(anna, next.message.conversationId, "Answer in the second");
    await fanOutAll();
    expect(await replyRows()).toHaveLength(1);
    runWorker({ mail: true });
    // The first conversation's transcript goes first and carries its reply, so the reply email
    // carries only the reply from the second conversation.
    const replyMail = () => mails.find((one) => one.subject === "Acme replied to your message");
    await untilDue(() => replyMail() !== undefined, "the email");
    expect(mails[0]?.subject).toBe("Your conversation with Acme");
    expect(mails[0]?.text).toContain("Answer in the first");
    expect(replyMail()?.text).not.toContain("Answer in the first");
    expect(replyMail()?.text).toContain("Answer in the second");
  });

  test("a reply during a send gets its own later email", async () => {
    const { anna, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "First");
    await fanOutAll();
    await makeDue();
    await claimDeliveries(workerDb, 1, 60_000);
    await operatorWrites(anna, conversationId, "Second");
    await fanOutAll();
    const rows = await replyRows();
    expect(rows).toHaveLength(2);
    const later = rows.find((row) => row.attempts === 0);
    expect((later?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(
      REPLY_EMAIL_DELAY_MS + 60_000,
    );
  });

  test("a due email waits for the gap after a send it did not know about", async () => {
    const { anna, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "First");
    await fanOutAll();
    await makeDue();
    const [slow] = await claimDeliveries(workerDb, 1, 60_000);
    await operatorWrites(anna, conversationId, "Second");
    await fanOutAll();
    // The first row's slow retry succeeds just before the second row comes due.
    if (slow === undefined) throw new Error("No claim");
    await finishDelivery(workerDb, slow, "sent");
    await makeDue();
    runWorker({ mail: true });
    await until(async () => {
      const waiting = (await replyRows()).find((row) => row.finishedAt === null);
      return (
        (waiting?.nextAttemptAt.getTime() ?? 0) > Date.now() + REPLY_EMAIL_DELAY_MS &&
        waiting?.claimedUntil === null
      );
    }, "the row to move later");
    expect(mails).toEqual([]);
    expect((await replyRows()).find((row) => row.finishedAt === null)?.attempts).toBe(0);
  });

  test("a due email stops if the daily limit was reached while it waited", async () => {
    const { anna, from, written, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    const old = new Date(Date.now() - 3_600_000);
    await owner.insert(alertDelivery).values(
      Array.from({ length: VISITOR_EMAILS_PER_DAY }, (_, index) => ({
        workspaceId: space.id,
        eventSeq: BigInt(1000 + index),
        conversationId,
        messageId: written.message.id,
        visitorId: from,
        channel: "email" as const,
        finishedAt: old,
        outcome: "sent" as const,
      })),
    );
    await makeDue();
    runWorker({ mail: true });
    await until(
      async () => (await replyRows()).some((row) => row.outcome === "skipped"),
      "the skip",
    );
    expect(mails).toEqual([]);
  });

  test("a workspace can disable new and pending reminders without stopping transcripts", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const first = await visitorWrites(await addVisitor("first@example.com"), "Help");
    await operatorWrites(anna, first.message.conversationId, "First reply");
    await fanOutAll();
    expect(await replyRows()).toHaveLength(1);
    await owner
      .update(workspace)
      .set({ replyEmailDelayMinutes: 0 })
      .where(eq(workspace.id, space.id));
    const second = await visitorWrites(await addVisitor("second@example.com"), "Help");
    await operatorWrites(anna, second.message.conversationId, "Second reply");
    await queueTranscript(app, space.id, second.message.conversationId);
    await fanOutAll();
    expect(await replyRows()).toHaveLength(1);
    await makeDue();
    runWorker({ mail: true });
    await until(
      async () => (await replyRows())[0]?.outcome === "skipped" && mails.length > 0,
      "the skip and transcript",
    );
    expect(mails.map((mail) => mail.to)).toEqual(["second@example.com"]);
  });

  test.each([1, 30] as const)("new and grouped replies wait %i minutes", async (minutes) => {
    await owner
      .update(workspace)
      .set({ replyEmailDelayMinutes: minutes })
      .where(eq(workspace.id, space.id));
    const { anna, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "First");
    await fanOutAll();
    const checkWait = async () => {
      const rows = await replyRows();
      expect(rows).toHaveLength(1);
      const wait = (rows[0]?.nextAttemptAt.getTime() ?? 0) - Date.now();
      expect(wait).toBeGreaterThan(minutes * MINUTE_MS - 5000);
      expect(wait).toBeLessThanOrEqual(minutes * MINUTE_MS);
    };
    await checkWait();
    await owner.update(alertDelivery).set({ nextAttemptAt: new Date(Date.now() + 10_000) });
    await operatorWrites(anna, conversationId, "Second");
    await fanOutAll();
    await checkWait();
  });

  test("an email waiting for a retry stops when the operator turns email off", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    await owner
      .update(workspaceMember)
      .set({ alertEmail: false })
      .where(eq(workspaceMember.operatorId, anna));
    runWorker({ mail: true });
    await until(async () => (await deliveries())[0]?.outcome === "skipped", "the skip");
    expect(mails).toEqual([]);
  });

  test("workers fanning out at once still send one email for a burst", async () => {
    await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    const from = await addVisitor();
    for (let index = 0; index < 30; index++) await visitorWrites(from, `Message ${index}`);
    const others = [database.connect("worker").db, database.connect("worker").db];
    await Promise.all([workerDb, ...others].map((db) => fanOutAll(undefined, db)));
    expect(await deliveries()).toHaveLength(1);
  });

  test("reply emails keep a gap and stop at the daily limit", async () => {
    const { anna, conversationId } = await replyConversation();
    const sendOne = async () => {
      await operatorWrites(anna, conversationId, "Answer");
      await fanOutAll();
      await makeDue();
      const [row] = await claimDeliveries(workerDb, 1, 60_000);
      if (row !== undefined) await finishDelivery(workerDb, row, "sent");
    };
    await sendOne();
    // The next one waits for the gap after the last one sent, which is longer than the delay.
    await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    const pending = (await replyRows()).find((row) => row.finishedAt === null);
    expect((pending?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(
      REPLY_EMAIL_DELAY_MS + 60_000,
    );
    await makeDue();
    const [row] = await claimDeliveries(workerDb, 1, 60_000);
    if (row !== undefined) await finishDelivery(workerDb, row, "sent");
    for (let index = 2; index < VISITOR_EMAILS_PER_DAY; index++) await sendOne();
    expect(await replyRows()).toHaveLength(VISITOR_EMAILS_PER_DAY);
    await operatorWrites(anna, conversationId, "Over the limit");
    await fanOutAll();
    expect(await replyRows()).toHaveLength(VISITOR_EMAILS_PER_DAY);
  });

  test("the daily limit counts emails sent in the last day, however long ago they were queued", async () => {
    const { anna, from, written, conversationId } = await replyConversation();
    const hours = (count: number) => new Date(Date.now() - count * 3_600_000);
    // Each queued more than a day ago, and sent within the last day, as the planner counts them.
    await owner.insert(alertDelivery).values(
      Array.from({ length: VISITOR_EMAILS_PER_DAY }, (_, index) => ({
        workspaceId: space.id,
        eventSeq: BigInt(1000 + index),
        conversationId,
        messageId: written.message.id,
        visitorId: from,
        channel: "email" as const,
        outcome: "sent" as const,
        createdAt: hours(26),
        finishedAt: hours(23),
      })),
    );
    await operatorWrites(anna, conversationId, "Over the limit");
    await fanOutAll();
    expect(await replyRows()).toHaveLength(VISITOR_EMAILS_PER_DAY);
  });

  test("one address has a daily limit across visitors, and a full workspace waits", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const from = await addVisitor("Shared@example.com");
    const written = await visitorWrites(from, "Help");
    const conversationId = written.message.conversationId;
    const sentAt = new Date(Date.now() - 3_600_000);
    const sent = (total: number, address: string, first: number) =>
      Array.from({ length: total }, (_, index) => ({
        workspaceId: space.id,
        eventSeq: BigInt(first + index),
        conversationId,
        messageId: written.message.id,
        visitorId: other,
        channel: "email" as const,
        finishedAt: sentAt,
        outcome: "sent" as const,
        recipientHash: emailAddressHash(address),
      }));
    const other = await addVisitor("someone@example.com");
    // Another visitor's emails to the same address, typed another way.
    await owner
      .insert(alertDelivery)
      .values(sent(ADDRESS_EMAILS_PER_DAY, "shared@example.com", 1000));
    await operatorWrites(anna, conversationId, "Answer");
    await fanOutAll();
    await makeDue();
    runWorker({ mail: true });
    await until(
      async () => (await replyRows()).some((row) => row.outcome === "skipped"),
      "the skip",
    );
    expect(mails).toEqual([]);

    const room = (address: string) =>
      withWorkspace(workerDb, space.id, (tx) => emailRoom(tx, space.id, emailAddressHash(address)));
    expect(await room("free@example.com")).toBeNull();
    const rest = WORKSPACE_EMAILS_PER_DAY - ADDRESS_EMAILS_PER_DAY;
    for (let done = 0; done < rest; done += 1000) {
      const batch = sent(Math.min(1000, rest - done), "many@example.com", 5000 + done);
      await owner.insert(alertDelivery).values(batch);
    }
    expect(await room("free@example.com")).toEqual({
      isAddressFull: false,
      until: new Date(sentAt.getTime() + 24 * 3_600_000),
    });
  });

  test("transcripts count toward the daily limit", async () => {
    const { anna, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "Answer");
    for (let sent = 0; sent < VISITOR_EMAILS_PER_DAY; sent++) {
      expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
      await fanOutAll();
      const [row] = await claimDeliveries(workerDb, 1, 60_000);
      if (row !== undefined) await finishDelivery(workerDb, row, "sent");
      await operatorWrites(anna, conversationId, `Answer ${sent}`);
      await fanOutAll();
    }
    // The reply emails that waited, and a new transcript, all stop at the limit.
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await fanOutAll();
    runWorker({ mail: true });
    await untilDue(allFinished, "every row to finish");
    expect(mails).toEqual([]);
  });

  test("an email's receipt, edit lock and info cover exactly the replies it carried", async () => {
    const { anna, from, conversationId } = await replyConversation();
    const replies = [];
    for (let index = 1; index <= 6; index++) {
      replies.push((await operatorWrites(anna, conversationId, `Answer ${index}`)).message);
    }
    await fanOutAll();
    // The mail server holds the email, so a reply written during the send is not in it.
    const sending = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holding: Mailer = {
      async send(to, subject, text) {
        sending.resolve();
        await release.promise;
        mails.push({ to, subject, text });
      },
    };
    runWorker({ mailer: holding });
    await makeDue();
    let during: Awaited<ReturnType<typeof operatorWrites>>["message"];
    try {
      // The plan, with its range, commits before the send starts.
      await sending.promise;
      during = (await operatorWrites(anna, conversationId, "Answer 7")).message;
    } finally {
      release.resolve();
    }
    await until(async () => (await replyRows())[0]?.outcome === "sent", "the email");
    expect(mails[0]?.text).toContain("Answer 6");
    expect(mails[0]?.text).not.toContain("Answer 1");
    const [first, sixth] = [replies[0], replies[5]];
    if (first === undefined || sixth === undefined) throw new Error("No replies");
    const seen = await withWorkspace(app, space.id, async (tx) => ({
      receipts: await replyReceipts(tx, space.id, conversationId, from),
      first: await messageEmail(tx, space.id, from, first),
      sixth: await messageEmail(tx, space.id, from, sixth),
      during: await messageEmail(tx, space.id, from, during),
    }));
    expect(seen.receipts.emails).toEqual([
      { fromSeq: replies[1]?.seq, toSeq: sixth.seq, sent: true },
    ]);
    expect(seen.first).toEqual({ emailedAt: null });
    expect(seen.sixth).toEqual({ emailedAt: expect.any(String) });
    expect(seen.during).toEqual({ emailedAt: null });
    const edit = (id: string, body: string) =>
      withWorkspace(app, space.id, (tx) =>
        editMessage(tx, space.id, conversationId, id, anna, { body, mentions: [] }),
      );
    expect((await edit(first.id, "Answer one")).kind).toBe("edited");
    expect((await edit(during.id, "Answer seven")).kind).toBe("edited");
    expect((await edit(sixth.id, "Answer six")).kind).toBe("seen");
  });

  test("an outbound message sent with email off stays out of the email, its receipt and its lock", async () => {
    const { anna, from, conversationId } = await replyConversation();
    await operatorWrites(anna, conversationId, "Answer 1");
    const [row] = await owner
      .insert(outboundMessage)
      .values({
        workspaceId: space.id,
        visitorId: from,
        authorOperatorId: anna,
        senderKind: "member",
        senderOperatorId: anna,
        body: "Not by email",
        startConversation: "now",
        show: "badge",
        ifConversationOpen: "join",
        assignOnReply: false,
        sendEmail: false,
        clientId: randomUUID(),
        status: "sent",
      })
      .returning({ id: outboundMessage.id });
    const put = await withWorkspace(app, space.id, (tx) =>
      materializeOutbound(tx, space.id, row?.id ?? "", from, { answer: false }),
    );
    if (put === null) throw new Error("The outbound message did not go in");
    const outbound = put.message;
    await operatorWrites(anna, conversationId, "Answer 2");
    await fanOutAll();
    runWorker({ mail: true });
    await makeDue();
    await until(async () => (await replyRows())[0]?.outcome === "sent", "the email");
    expect(mails[0]?.text).toContain("Answer 1");
    expect(mails[0]?.text).toContain("Answer 2");
    expect(mails[0]?.text).not.toContain("Not by email");
    const seen = await withWorkspace(app, space.id, async (tx) => ({
      receipts: await replyReceipts(tx, space.id, conversationId, from),
      emailed: await messageEmail(tx, space.id, from, outbound),
    }));
    expect(seen.receipts.notEmailed).toEqual([outbound.seq]);
    expect(seen.emailed).toEqual({ emailedAt: null });
    const edited = await withWorkspace(app, space.id, (tx) =>
      editMessage(tx, space.id, conversationId, outbound.id, anna, {
        body: "Changed",
        mentions: [],
      }),
    );
    expect(edited.kind).toBe("edited");
  });

  test("an email planned while an edit commits carries the edited text", async () => {
    const { anna, conversationId } = await replyConversation();
    const reply = await operatorWrites(anna, conversationId, "Teh answer");
    await fanOutAll();
    await makeDue();
    const edited = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const editing = withWorkspace(app, space.id, async (tx) => {
      const outcome = await editMessage(tx, space.id, conversationId, reply.message.id, anna, {
        body: "The answer",
        mentions: [],
      });
      edited.resolve();
      await commit.promise;
      return outcome;
    });
    try {
      await edited.promise;
      const [row] = await claimDeliveries(workerDb, 1, 60_000);
      if (row === undefined) throw new Error("No claim");
      const planning = planDelivery(workerDb, row, planOptions);
      // The plan must wait for the edit's lock, not read the old text.
      await untilWaiting(owner);
      commit.resolve();
      expect((await editing).kind).toBe("edited");
      const plan = await planning;
      expect(plan?.channel === "email" && plan.text).toContain("The answer");
    } finally {
      commit.resolve();
    }
  });
});

describe("a plan and a change to its messages at once", () => {
  type Change = "edit" | "delete" | "read";
  const CHANGES: Change[] = ["edit", "delete", "read"];
  const CHANNELS = ["email", "transcript"] as const;
  const NAMES = { email: "an email", transcript: "a transcript" };
  const ACTS = { edit: "an edit", delete: "a delete", read: "a read" };

  /**
   * A visitor with an email and two replies, with this channel's row claimed and ready to plan. The
   * change acts on the newer reply.
   */
  async function ready(channel: (typeof CHANNELS)[number]) {
    const { anna, from, conversationId } = await replyConversation();
    const older = (await operatorWrites(anna, conversationId, "First")).message;
    const reply = (await operatorWrites(anna, conversationId, "Teh answer")).message;
    if (channel === "transcript") {
      expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    }
    await fanOutAll();
    await owner.delete(alertDelivery).where(ne(alertDelivery.channel, channel));
    await makeDue();
    const [row] = await claimDeliveries(workerDb, 1, 60_000);
    if (row?.channel !== channel) throw new Error(`No ${channel} row to plan`);
    const change = (tx: Transaction, kind: Change): Promise<unknown> => {
      if (kind === "read") return markRead(tx, space.id, from, reply.seq);
      if (kind === "edit") {
        return editMessage(tx, space.id, conversationId, reply.id, anna, {
          body: "The answer",
          mentions: [],
        });
      }
      return deleteMessage(tx, space.id, conversationId, reply.id, {
        operatorId: anna,
        mayDeleteAnyone: false,
      });
    };
    return { row, olderId: older.id, newerId: reply.id, change };
  }

  /** Holds a reply's row FOR UPDATE until released. */
  async function holdMessage(messageId: string) {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const done = owner.transaction(async (tx) => {
      await tx.execute(sql`select 1 from message
        where workspace_id = ${space.id} and id = ${messageId} for update`);
      held.resolve();
      await release.promise;
    });
    await held.promise;
    return { done, release: release.resolve };
  }

  /** Waits until the promise settles or this many connections wait on a lock. */
  async function settledOrWaiting(promise: Promise<unknown>, count: number) {
    let settled = false;
    void promise.then(
      () => (settled = true),
      () => (settled = true),
    );
    await until(async () => settled || (await lockWaiters(owner)) >= count, "a lock wait");
  }

  for (const channel of CHANNELS) {
    for (const kind of CHANGES) {
      test(`${NAMES[channel]} plan that holds its messages, then ${ACTS[kind]}: both finish`, async () => {
        const { row, olderId, change } = await ready(channel);
        // A lock on the older reply stops the plan after it locked the newer one, which it reads
        // first, and before its chat link checks the visitor's row.
        const gate = await holdMessage(olderId);
        try {
          const planning = planDelivery(workerDb, row, planOptions);
          await untilWaiting(owner);
          const changing = withWorkspace(app, space.id, (tx) => change(tx, kind));
          await settledOrWaiting(changing, 2);
          gate.release();
          await Promise.all([gate.done, planning, changing]);
        } finally {
          gate.release();
        }
      });

      test(`${ACTS[kind]} that holds its rows, then ${NAMES[channel]} plan: both finish`, async () => {
        const { row, change } = await ready(channel);
        const changed = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const changing = withWorkspace(app, space.id, async (tx) => {
          await change(tx, kind);
          changed.resolve();
          await release.promise;
        });
        try {
          await changed.promise;
          const planning = planDelivery(workerDb, row, planOptions);
          await settledOrWaiting(planning, 1);
          release.resolve();
          await Promise.all([changing, planning]);
        } finally {
          release.resolve();
        }
      });
    }
  }

  test(`${NAMES.email} plan and a read that lock the replies in opposite orders both finish`, async () => {
    const { row, newerId, change } = await ready("email");
    // Both wait for the newer reply. The plan, first in line, then wants the older one, which the
    // read has updated by then.
    const gate = await holdMessage(newerId);
    try {
      const planning = planDelivery(workerDb, row, planOptions);
      await untilWaiting(owner);
      const reading = withWorkspace(app, space.id, (tx) => change(tx, "read"));
      await untilWaiting(owner, 2);
      gate.release();
      await Promise.all([gate.done, planning, reading]);
    } finally {
      gate.release();
    }
  });
});

describe("retention", () => {
  const feed = (cursor: Awaited<ReturnType<typeof listWorkspaceEvents>>["cursor"] | undefined) =>
    withWorkspace(app, space.id, (tx) => listWorkspaceEvents(tx, space.id, cursor, 10));

  test("pruning removes old events, and a cursor older than them gets resync", async () => {
    const start = (await feed(undefined)).cursor;
    const from = await addVisitor();
    await visitorWrites(from, "Old");
    await visitorWrites(from, "Also old");
    await owner.update(event).set({ needsAlert: false }).where(eq(event.workspaceId, space.id));
    const { cursor: middle, events } = await feed(start);
    expect(events).toHaveLength(2);

    await owner
      .update(event)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(event.workspaceId, space.id));
    expect(await pruneOnce(workerDb, new Date())).toBeGreaterThanOrEqual(2);
    expect((await feed(start)).resync).toBe(true);
    // A client that has everything is still current, with nothing left in the table.
    expect((await feed(middle)).resync).toBe(false);

    await visitorWrites(from, "New");
    expect((await feed(start)).resync).toBe(true);
    const next = await feed(middle);
    expect(next.resync).toBe(false);
    expect(next.events).toHaveLength(1);
  });

  test("pruning keeps an event that still waits for fan-out, and recent events", async () => {
    await visitorWrites(await addVisitor(), "Waiting");
    await owner
      .update(event)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(event.workspaceId, space.id));
    await pruneOnce(workerDb, new Date());
    expect(await owner.select().from(event).where(eq(event.workspaceId, space.id))).toHaveLength(1);
    await owner.update(event).set({ needsAlert: false });
    await pruneOnce(workerDb, new Date(Date.now() - 7_200_000));
    expect(await owner.select().from(event).where(eq(event.workspaceId, space.id))).toHaveLength(1);
  });

  test("pruning never leaves a gap after an event it had to keep", async () => {
    const start = (await feed(undefined)).cursor;
    const from = await addVisitor();
    const written = await visitorWrites(from, "Waiting");
    const kept = (await feed(start)).cursor;
    await withWorkspace(app, space.id, (tx) =>
      setConversationStatus(tx, space.id, written.message.conversationId, "closed", {
        kind: "visitor",
        visitorId: from,
      }),
    );
    await owner
      .update(event)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(event.workspaceId, space.id));
    await pruneOnce(workerDb, new Date());
    // The close comes after an event still waiting for fan-out, so it stays.
    const after = await feed(kept);
    expect(after.resync).toBe(false);
    expect(after.events.map((one) => one.kind)).toEqual(["conversation.closed"]);
    await owner.update(event).set({ needsAlert: false }).where(eq(event.workspaceId, space.id));
    await pruneOnce(workerDb, new Date());
    expect((await feed(kept)).resync).toBe(true);
  });

  test("pruning works out where to stop in each workspace on its own", async () => {
    const waiting = await createWorkspace(app, "Waiting", ["https://waiting.example.com"]);
    const idle = await createWorkspace(app, "Idle", ["https://idle.example.com"]);
    const old = new Date(Date.now() - 3_600_000);
    const rows = (workspaceId: string, needsAlert: (seq: number) => boolean) =>
      [1, 2, 3, 4, 5].map((seq) => ({
        workspaceId,
        seq: BigInt(seq),
        kind: "conversation.closed" as const,
        needsAlert: needsAlert(seq),
        createdAt: old,
      }));
    await owner
      .insert(event)
      .values([...rows(waiting.id, (seq) => seq === 3), ...rows(idle.id, () => false)]);
    await pruneOnce(workerDb, new Date());
    const left = async (workspaceId: string) =>
      (await owner.select({ seq: event.seq }).from(event).where(eq(event.workspaceId, workspaceId)))
        .map((row) => Number(row.seq))
        .sort();
    // The event that waits for fan-out stops the prune in its own workspace only.
    expect(await left(waiting.id)).toEqual([3, 4, 5]);
    expect(await left(idle.id)).toEqual([]);
  });

  test("pruning removes every expired address block, past one batch", async () => {
    const blocked = await addVisitor();
    const expiresAt = new Date(Date.now() - 1000);
    await owner.insert(ipBlock).values(
      Array.from({ length: 1001 }, (_, index) => ({
        workspaceId: space.id,
        ipHash: `hash-${index}`,
        visitorId: blocked,
        expiresAt,
      })),
    );
    expect(await pruneOnce(workerDb, new Date(0))).toBeGreaterThanOrEqual(1001);
    expect(await owner.select().from(ipBlock).where(eq(ipBlock.workspaceId, space.id))).toEqual([]);
  });

  test("pruning removes finished deliveries and keeps pending ones", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "prune");
    const from = await addVisitor();
    await visitorWrites(from, "One");
    await visitorWrites(from, "Two");
    await fanOutAll();
    const [row] = await claimDeliveries(workerDb, 1, 60_000);
    if (row === undefined) throw new Error("No claim");
    await finishDelivery(workerDb, row, "sent");
    await pruneOnce(workerDb, new Date(Date.now() + 1000));
    const left = await deliveries();
    expect(left).toHaveLength(1);
    expect(left[0]?.finishedAt).toBeNull();
  });
});

describe("the roles", () => {
  test("the app role cannot read deliveries or delete events", async () => {
    await expect(app.select().from(alertDelivery)).rejects.toThrow();
    await expect(
      withWorkspace(app, space.id, (tx) => tx.delete(event).where(eq(event.workspaceId, space.id))),
    ).rejects.toThrow();
  });

  test("the worker can change only the alert flag on an event", async () => {
    await visitorWrites(await addVisitor(), "Hello");
    await expect(
      withWorkspace(workerDb, space.id, (tx) => tx.update(event).set({ kind: "team.changed" })),
    ).rejects.toThrow();
  });

  test("the worker cannot read another workspace's messages while it fans out", async () => {
    const other = await createWorkspace(app, "Other", ["https://other.example.com"]);
    const [secret] = await withWorkspace(workerDb, other.id, (tx) =>
      tx.execute(sql`select current_setting('app.workspace_id', true) as id`).then((r) => r.rows),
    );
    expect(secret?.id).toBe(other.id);
    await visitorWrites(await addVisitor(), "Hello");
    const rows = await withWorkspace(workerDb, other.id, (tx) =>
      tx.execute(sql`select id from message`).then((r) => r.rows),
    );
    expect(rows).toEqual([]);
  });
});

describe("the routes", () => {
  let server: App;
  let cookie: string;
  let operatorId: string;
  const sends: string[] = [];
  const push = createPush(keys, (async (url: string) => {
    sends.push(String(url));
    return new Response(null, { status: url.toString().includes("gone") ? 410 : 201 });
  }) as typeof fetch);
  const nativePush: NativePush = {
    providers: ["apns", "fcm"],
    async send() {
      return "sent";
    },
  };

  const request = (method: string, path: string, body?: unknown, as = cookie) =>
    asOperator(server, as, method, path, body);
  const device = (endpoint: string) => {
    const browser = browserKeys();
    return {
      endpoint,
      keys: {
        p256dh: browser.publicKey.toString("base64url"),
        auth: browser.auth.toString("base64url"),
      },
    };
  };

  beforeEach(async () => {
    sends.length = 0;
    const auth = createAuth({ db: app, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    server = createApp({
      alerts: { push, nativePush, emailAvailable: true, secret: AUTH_SECRET },
      auth,
      checks: { postgres: async () => {}, valkey: async () => {} },
      db: app,
      logger,
      valkey: null,
    });
    ({ id: operatorId, cookie } = await signedInOperator({
      app: server,
      auth,
      owner,
      email: `route-${randomUUID()}@example.com`,
      workspaceId: space.id,
      role: "member",
    }));
  });

  test("alert and push writes reject missing bodies before changing settings", async () => {
    for (const [method, path] of [
      ["PATCH", `/v1/operator/workspaces/${space.id}/alerts`],
      ["PUT", "/v1/operator/push-subscription"],
      ["DELETE", "/v1/operator/push-subscription"],
      ["PUT", "/v1/operator/push-device"],
      ["DELETE", "/v1/operator/push-device"],
    ] as const) {
      const response = await server.request(path, {
        method,
        headers: { cookie, origin: PUBLIC_URL },
      });
      expect(response.status, path).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
  });

  test("settings read and change for a member, and stay hidden from others", async () => {
    const path = `/v1/operator/workspaces/${space.id}/alerts`;
    expect(await (await request("GET", path)).json()).toEqual({
      email: false,
      scope: "all",
      pauseAway: false,
      replyEmailDelayMinutes: 5,
      pushKey: keys.publicKey,
      nativePushProviders: ["apns", "fcm"],
      telegramAvailable: false,
      emailAvailable: true,
    });
    expect((await request("PATCH", path, { productUpdates: true })).status).toBe(403);
    expect((await request("PATCH", path, { replyEmailDelayMinutes: 0 })).status).toBe(403);
    const changed = await request("PATCH", path, { email: true });
    expect(((await changed.json()) as { email: boolean }).email).toBe(true);
    await request("PATCH", path, { scope: "mine" });
    const answer = await request("PATCH", path, { pauseAway: true });
    expect(await answer.json()).toMatchObject({ email: true, scope: "mine", pauseAway: true });
    expect((await request("PATCH", path, { scope: "none" })).status).toBe(400);
    const other = await createWorkspace(app, "Other", ["https://other.example.com"]);
    expect((await request("GET", `/v1/operator/workspaces/${other.id}/alerts`)).status).toBe(404);
    expect((await request("GET", path, undefined, "")).status).toBe(401);
  });

  test("an admin sets the visitor delay independently of personal alerts", async () => {
    const path = `/v1/operator/workspaces/${space.id}/alerts`;
    await owner
      .update(workspaceMember)
      .set({ role: "admin" })
      .where(eq(workspaceMember.operatorId, operatorId));
    for (const delay of [1, 5, 15, 30, 0]) {
      const changed = await request("PATCH", path, { replyEmailDelayMinutes: delay });
      expect(await changed.json()).toMatchObject({ email: false, replyEmailDelayMinutes: delay });
    }
    for (const delay of [2, -1, "5", null]) {
      expect((await request("PATCH", path, { replyEmailDelayMinutes: delay })).status).toBe(400);
    }
    expect(await (await request("PATCH", path, { email: true })).json()).toMatchObject({
      email: true,
      replyEmailDelayMinutes: 0,
    });
  });

  test("a device saves once per browser, and a private address is refused", async () => {
    const good = device("https://fcm.googleapis.com/fcm/send/abc");
    expect((await request("PUT", "/v1/operator/push-subscription", good)).status).toBe(200);
    expect((await request("PUT", "/v1/operator/push-subscription", good)).status).toBe(200);
    const mine = () =>
      owner.select().from(pushSubscription).where(eq(pushSubscription.operatorId, operatorId));
    expect(await mine()).toHaveLength(1);
    const bad = device("https://169.254.169.254/latest/meta-data");
    expect((await request("PUT", "/v1/operator/push-subscription", bad)).status).toBe(400);
    expect(await mine()).toHaveLength(1);
  });

  test("a native device saves once, moves with sign-in and deletes only for its operator", async () => {
    const token = "a".repeat(64);
    const device = { provider: "apns", token } as const;
    expect((await request("PUT", "/v1/operator/push-device", device)).status).toBe(200);
    expect((await request("PUT", "/v1/operator/push-device", device)).status).toBe(200);
    expect(await owner.select().from(nativePushDevice)).toHaveLength(1);

    const anna = await addOperator(`native-${randomUUID()}@example.com`);
    await owner
      .update(nativePushDevice)
      .set({ operatorId: anna })
      .where(eq(nativePushDevice.token, token));
    expect((await request("DELETE", "/v1/operator/push-device", device)).status).toBe(200);
    expect(await owner.select().from(nativePushDevice)).toHaveLength(1);
    expect((await request("PUT", "/v1/operator/push-device", device)).status).toBe(200);
    expect((await owner.select().from(nativePushDevice))[0]?.operatorId).toBe(operatorId);
    expect((await request("DELETE", "/v1/operator/push-device", device)).status).toBe(200);
    expect(await owner.select().from(nativePushDevice)).toEqual([]);
  });

  test("a device is not saved for an account deleted while the request ran", async () => {
    const answer = await deletedDuring(owner, operatorId, () =>
      request(
        "PUT",
        "/v1/operator/push-subscription",
        device(`https://fcm.googleapis.com/fcm/send/${randomUUID()}`),
      ),
    );
    expect(answer.status).toBe(401);
    expect(
      await owner
        .select()
        .from(pushSubscription)
        .where(eq(pushSubscription.operatorId, operatorId)),
    ).toEqual([]);
  });

  test("a device with keys of the wrong size is refused", async () => {
    const bad = {
      endpoint: "https://fcm.googleapis.com/fcm/send/bad",
      keys: { p256dh: "short", auth: "short" },
    };
    expect((await request("PUT", "/v1/operator/push-subscription", bad)).status).toBe(400);
  });

  test("an operator cannot delete someone else's device", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await addDevice(anna, "not-yours");
    const body = { endpoint: serviceUrl("not-yours") };
    expect((await request("DELETE", "/v1/operator/push-subscription", body)).status).toBe(200);
    expect(await owner.select().from(pushSubscription)).toHaveLength(1);
  });

  test("an operator keeps at most ten devices, the newest ones", async () => {
    for (let index = 0; index < 12; index++) {
      const saved = await request(
        "PUT",
        "/v1/operator/push-subscription",
        device(`https://fcm.googleapis.com/fcm/send/${index}`),
      );
      expect(saved.status).toBe(200);
    }
    const rows = await owner
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.operatorId, operatorId));
    expect(rows).toHaveLength(10);
    expect(rows.map((row) => row.endpoint)).toContain("https://fcm.googleapis.com/fcm/send/11");
  });

  test("moving an older browser and phone to a full device list keeps both registrations", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const endpoint = "https://fcm.googleapis.com/fcm/send/moved";
    const phone = { provider: "apns", token: "b".repeat(64) } as const;
    const createdAt = new Date(0);
    await owner
      .insert(pushSubscription)
      .values({ operatorId: anna, endpoint, ...device(endpoint).keys, createdAt });
    await owner
      .insert(nativePushDevice)
      .values({ operatorId: anna, sessionId: await addSession(anna), ...phone, createdAt });
    const sessionId = await addSession(operatorId);
    const slots = Array.from({ length: 10 }, (_, index) => String(index));
    await owner.insert(pushSubscription).values(
      slots.map((slot) => ({
        operatorId,
        endpoint: serviceUrl(slot),
        ...device(endpoint).keys,
      })),
    );
    await owner.insert(nativePushDevice).values(
      slots.map((slot) => ({
        operatorId,
        sessionId,
        provider: "apns" as const,
        token: slot.repeat(64),
      })),
    );

    expect((await request("PUT", "/v1/operator/push-subscription", device(endpoint))).status).toBe(
      200,
    );
    expect((await request("PUT", "/v1/operator/push-device", phone)).status).toBe(200);
    const browsers = await owner.select().from(pushSubscription);
    const phones = await owner.select().from(nativePushDevice);
    expect(browsers).toHaveLength(10);
    expect(phones).toHaveLength(10);
    expect(browsers).toContainEqual(expect.objectContaining({ operatorId, endpoint }));
    expect(phones).toContainEqual(expect.objectContaining({ operatorId, ...phone }));
  });

  test("the test notification reaches each device and removes a dead one", async () => {
    await request(
      "PUT",
      "/v1/operator/push-subscription",
      device("https://fcm.googleapis.com/fcm/send/live"),
    );
    await request(
      "PUT",
      "/v1/operator/push-subscription",
      device("https://fcm.googleapis.com/fcm/send/gone"),
    );
    const response = await request("POST", "/v1/operator/push-test", {});
    expect(await response.json()).toEqual({ sent: 1, failed: 0 });
    expect(sends).toHaveLength(2);
    const rows = await owner
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.operatorId, operatorId));
    expect(rows.map((row) => row.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/live"]);
  });

  test("the stop link asks first, stops on POST, and needs its signature", async () => {
    const email = `stop-${randomUUID()}@example.com`;
    const url = new URL(emailStopUrl(PUBLIC_URL, AUTH_SECRET, space.id, email));
    const path = `${url.pathname}${url.search}`;
    const stops = () => owner.select().from(emailStop).where(eq(emailStop.workspaceId, space.id));
    expect(path).not.toContain(email);

    const asked = await server.request(path);
    expect(asked.status).toBe(200);
    expect(await asked.text()).toContain("<form");
    // A mail scanner opens the link, and that must not stop the emails.
    expect(await stops()).toEqual([]);

    const forged = await server.request(`${url.pathname}?signature=forged`, { method: "POST" });
    expect(forged.status).toBe(404);
    expect(await stops()).toEqual([]);
    const moved = await server.request(
      `${url.pathname.replace(emailAddressHash(email), emailAddressHash("other@example.com"))}${url.search}`,
      { method: "POST" },
    );
    expect(moved.status).toBe(404);

    expect((await server.request(path, { method: "POST" })).status).toBe(200);
    expect((await server.request(path, { method: "POST" })).status).toBe(200);
    expect(await stops()).toEqual([
      expect.objectContaining({ addressHash: emailAddressHash(email) }),
    ]);
  });
});

describe("transcripts", () => {
  const setStatus = (conversationId: string, operatorId: string, status: "open" | "closed") =>
    withWorkspace(app, space.id, (tx) =>
      setConversationStatus(tx, space.id, conversationId, status, { kind: "operator", operatorId }),
    );
  const transcripts = async () =>
    (await deliveries()).filter((row) => row.channel === "transcript");
  async function chat(email: string | null = "visitor@example.com") {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const from = await addVisitor(email);
    const written = await visitorWrites(from, "How do I export my data?");
    const conversationId = written.message.conversationId;
    await operatorWrites(anna, conversationId, "Open **Settings**, then Export.");
    return { anna, from, conversationId };
  }

  /**
   * The reply's email is due at t0 + 5 minutes, and the close 30 seconds later makes the transcript
   * due at t0 + 5:30, so the reply email comes due first, as it does for real.
   */
  async function replyThenClose() {
    const conversation = await chat();
    await fanOutAll();
    await passes(30_000);
    await setStatus(conversation.conversationId, conversation.anna, "closed");
    await fanOutAll();
    const replyEmail = await replyEmailRow();
    const [transcript] = await transcripts();
    expect(transcript?.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + TRANSCRIPT_DELAY_MS - 60_000,
    );
    expect(
      (transcript?.nextAttemptAt.getTime() ?? 0) - (replyEmail?.nextAttemptAt.getTime() ?? 0),
    ).toBeGreaterThan(25_000);
    return conversation;
  }
  const replyEmailRow = async () => (await deliveries()).find((row) => row.channel === "email");

  test("a reply email due before the close's transcript waits for it, and the reply goes once", async () => {
    await replyThenClose();
    runWorker({ mail: true });
    // The reply email is due, and the transcript 30 seconds later.
    await passes(REPLY_EMAIL_DELAY_MS - 30_000);
    await until(async () => {
      const row = await replyEmailRow();
      return row?.claimedUntil === null && (row?.nextAttemptAt.getTime() ?? 0) > Date.now();
    }, "the reply email to wait for the transcript");
    expect(mails).toEqual([]);
    await untilDue(allFinished, "both rows to finish");
    expect(mails.map((mail) => mail.subject)).toEqual(["Your conversation with Acme"]);
    const [mail] = mails;
    expect(mail?.text).toMatch(
      /You, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M UTC:\nHow do I export my data\?/,
    );
    expect(mail?.text).toContain("anna-");
    expect(mail?.text).toContain("Continue the chat: ");
    expect(mail?.html).toContain("<strong>Settings</strong>");
    expect((await replyEmailRow())?.outcome).toBe("skipped");
  });

  test("a visitor whose chat spoke French gets the transcript in French", async () => {
    const { from } = await replyThenClose();
    await owner.update(visitor).set({ locale: "fr" }).where(eq(visitor.id, from));
    runWorker({ mail: true });
    await untilDue(allFinished, "both rows to finish");
    expect(mails.map((mail) => mail.subject)).toEqual(["Votre conversation avec Acme"]);
    expect(mails[0]?.text).toMatch(
      /^Bonjour,\n\nVoici votre conversation avec Acme, pour vos archives\.\n\nVous, \d{1,2} [a-zéû.]+ \d{4}, \d{2}:\d{2} UTC\u00a0:\nHow do I export my data\?/,
    );
    expect(mails[0]?.text).toContain("Continuer la conversation\u00a0: ");
    expect(mails[0]?.text).toMatch(/À bientôt,\nL'équipe Acme$/);
  });

  test("a transcript says when an image or a file is gone, and offers no download", async () => {
    const { from, conversationId } = await replyThenClose();
    const uploads = [
      { kind: "image", metadata: { image: { id: randomUUID(), width: 1, height: 1 } } },
      { kind: "image", metadata: { imageRemoved: true } },
      { kind: "file", metadata: { fileRemoved: true } },
    ] as const;
    await owner.insert(message).values(
      uploads.map((upload, index) => ({
        workspaceId: space.id,
        conversationId,
        authorVisitorId: from,
        seq: sql`(select max(seq) + ${index + 1}::int from message where conversation_id = ${conversationId})`,
        clientId: randomUUID(),
        ...upload,
      })),
    );
    runWorker({ mail: true });
    await untilDue(allFinished, "both rows to finish");
    const text = mails[0]?.text ?? "";
    expect(text.match(/Open the chat to see it/g)).toHaveLength(1);
    expect(text).toContain("This image is no longer available.");
    expect(text).toContain("This file is no longer available.");
  });

  test("with replies by email on, a transcript's Reply-To has the workspace's name", async () => {
    const { conversationId } = await replyThenClose();
    runWorker({ mail: true, inboundDomain: "reply.example.com" });
    await untilDue(allFinished, "both rows to finish");
    expect(mails[0]?.replyTo).toEqual({
      name: "Acme",
      address: expect.stringMatching(/^reply\+[0-9a-f]{32}\.[0-9a-z]{25}@reply\.example\.com$/),
    });
    const addresses = await owner
      .select({ conversationId: replyAddress.conversationId })
      .from(replyAddress)
      .where(eq(replyAddress.conversationId, conversationId));
    expect(addresses).toHaveLength(1);
  });

  test("a transcript that fails or is cancelled leaves the reply email to carry the reply", async () => {
    const failing: Mailer = {
      async send(to, subject, text) {
        if (subject.startsWith("Your conversation")) throw new Error("The mail server refused");
        mails.push({ to, subject, text });
      },
    };
    await replyThenClose();
    runWorker({ mailer: failing });
    await untilDue(allFinished, "both rows to finish");
    expect((await transcripts())[0]?.outcome).toBe("failed");
    expect(mails.map((mail) => mail.subject)).toEqual(["Acme replied to your message"]);
    expect(mails[0]?.text).toContain("Open **Settings**, then Export.");
  });

  test("a reopen within the delay cancels it, and the reply email still goes", async () => {
    const { anna, conversationId } = await replyThenClose();
    await setStatus(conversationId, anna, "open");
    runWorker({ mail: true });
    await untilDue(allFinished, "both rows to finish");
    expect((await transcripts())[0]?.outcome).toBe("skipped");
    expect(mails.map((mail) => mail.subject)).toEqual(["Acme replied to your message"]);
  });

  test("a new close sends another only after new messages", async () => {
    const { anna, conversationId } = await chat();
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    await setStatus(conversationId, anna, "open");
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    // The first close's transcript still waits, and holds every message.
    expect(await transcripts()).toHaveLength(1);
    await setStatus(conversationId, anna, "open");
    await operatorWrites(anna, conversationId, "One more thing.");
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    expect(await transcripts()).toHaveLength(2);
  });

  test("a later close sends only what came after the last sent transcript", async () => {
    const { anna, from, conversationId } = await chat();
    const transcriptMails = () =>
      mails.filter((mail) => mail.subject.startsWith("Your conversation"));
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    runWorker({ mail: true });
    await untilDue(() => transcriptMails().length === 1, "the first transcript");
    await untilDue(allFinished, "the first transcript to finish");
    await setStatus(conversationId, anna, "open");
    await visitorWrites(from, "And my invoices?");
    // A visitor's message alone sends none: the team has not answered it.
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    await untilDue(allFinished, "every row to finish");
    expect(transcriptMails()).toHaveLength(1);
    await setStatus(conversationId, anna, "open");
    await operatorWrites(anna, conversationId, "Open Billing, then Invoices.");
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    await untilDue(() => transcriptMails().length === 2, "the second transcript");
    const second = transcriptMails()[1]?.text ?? "";
    expect(second).toContain("Here is your conversation with Acme since the last transcript");
    expect(second).toContain("And my invoices?");
    expect(second).toContain("Open Billing, then Invoices.");
    expect(second).not.toContain("How do I export my data?");
    // The anchor outlives the deliveries, which are deleted after 30 days. A sent transcript moves
    // it when its row finishes, just after the mail goes.
    await untilDue(allFinished, "the second transcript to finish");
    await owner.delete(alertDelivery);
    await setStatus(conversationId, anna, "open");
    await operatorWrites(anna, conversationId, "Anything else?");
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    await untilDue(() => transcriptMails().length === 3, "the third transcript");
    const third = transcriptMails()[2]?.text ?? "";
    expect(third).toContain("Anything else?");
    expect(third).not.toContain("Open Billing, then Invoices.");
    // An operator still sends the whole conversation after a close sent part of it.
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await untilDue(() => transcriptMails().length === 4, "the whole conversation");
    const whole = transcriptMails()[3]?.text ?? "";
    expect(whole).toContain("Here is your conversation with Acme, for your records.");
    expect(whole).toContain("How do I export my data?");
    expect(whole).toContain("Anything else?");
  });

  test("none goes with the setting off, with no email, with no reply or with no mail server", async () => {
    const off = await chat();
    await owner
      .update(widgetSettings)
      .set({ transcript: false })
      .where(eq(widgetSettings.workspaceId, space.id));
    await setStatus(off.conversationId, off.anna, "closed");
    await fanOutAll();
    await owner
      .update(widgetSettings)
      .set({ transcript: true })
      .where(eq(widgetSettings.workspaceId, space.id));
    const noEmail = await chat(null);
    await setStatus(noEmail.conversationId, noEmail.anna, "closed");
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const silent = await visitorWrites(await addVisitor("quiet@example.com"), "Hello?");
    await setStatus(silent.message.conversationId, anna, "closed");
    await fanOutAll();
    const noServer = await chat();
    await setStatus(noServer.conversationId, noServer.anna, "closed");
    await fanOutAll({ push: true, telegram: false, email: false });
    expect(await transcripts()).toEqual([]);
  });

  test("a close alerts no operator", async () => {
    const { anna, conversationId } = await chat(null);
    await addDevice(anna, "anna-phone");
    await fanOutAll();
    const before = (await deliveries()).length;
    await setStatus(conversationId, anna, "closed");
    await fanOutAll();
    expect(await deliveries()).toHaveLength(before);
  });

  test("an operator sends one by hand, even while the conversation is open", async () => {
    const { anna, conversationId } = await chat();
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    // A second click while the first waits adds nothing.
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await fanOutAll();
    expect(await transcripts()).toHaveLength(1);
    runWorker({ mail: true });
    await until(async () => (await transcripts())[0]?.outcome === "sent", "it");
    // A retry of the click after it went sends nothing new.
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await until(async () => (await eventsToFanOut()) === 0, "the fan-out");
    expect(await transcripts()).toHaveLength(1);
    // A reply written and deleted since then adds nothing to send either.
    const gone = await operatorWrites(anna, conversationId, "Wrong chat");
    await withWorkspace(app, space.id, (tx) =>
      deleteMessage(tx, space.id, conversationId, gone.message.id, {
        operatorId: anna,
        mayDeleteAnyone: false,
      }),
    );
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await until(async () => (await eventsToFanOut()) === 0, "the fan-out");
    expect(await transcripts()).toHaveLength(1);
    expect(mails.filter((one) => one.subject === "Your conversation with Acme")).toHaveLength(1);
  });

  test("a hand-sent one that failed can be sent again", async () => {
    const { conversationId } = await chat();
    const refusing: Mailer = {
      async send() {
        throw new Error("The mail server refused");
      },
    };
    const worker = runWorker({ mailer: refusing });
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await until(async () => (await transcripts())[0]?.outcome === "failed", "the failure");
    await worker.stop();
    expect(await queueTranscript(app, space.id, conversationId)).toBe("queued");
    await fanOutAll();
    expect(await transcripts()).toHaveLength(2);
  });

  test("a hand-sent one needs an email, and stays in its workspace", async () => {
    const { conversationId } = await chat(null);
    expect(await queueTranscript(app, space.id, conversationId)).toBe("no_email");
    const other = await createWorkspace(app, "Other", ["https://other.example.com"]);
    const theirs = await chat();
    expect(await queueTranscript(app, other.id, theirs.conversationId)).toBe("missing");
    await fanOutAll();
    expect(await transcripts()).toEqual([]);
  });
});

describe("notes", () => {
  const noteWrites = (
    operatorId: string,
    conversationId: string,
    body: string,
    mentions: string[] = [],
  ) =>
    withWorkspace(app, space.id, (tx) =>
      appendMessage(
        tx,
        space.id,
        { kind: "operator", operatorId, conversationId },
        { clientId: randomUUID(), body, note: true, mentions },
      ),
    );
  const noteEdits = (
    operatorId: string,
    conversationId: string,
    noteId: string,
    mentions: string[] | undefined,
  ) =>
    withWorkspace(app, space.id, (tx) =>
      editMessage(tx, space.id, conversationId, noteId, operatorId, { body: "Look", mentions }),
    );
  const recipients = async () =>
    (await deliveries()).map((row) => `${row.operatorId} ${row.channel}`).sort();
  /** A conversation whose visitor message's alerts are out of the way. */
  async function quietConversation() {
    const written = await visitorWrites(await addVisitor(), "Hello");
    await fanOutAll();
    await owner.delete(alertDelivery);
    return written.message;
  }

  test("a note alerts nobody: no push, no email to the team, no reply email to the visitor", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`, { alertEmail: true });
    await addDevice(anna, "anna-phone");
    const written = await visitorWrites(await addVisitor("visitor@example.com"), "Hello");
    await fanOutAll();
    const before = await deliveries();
    await noteWrites(anna, written.message.conversationId, "Refund approved");
    await fanOutAll();
    expect(await deliveries()).toEqual(before);
  });

  test("a reply email and a transcript carry the replies and never a note", async () => {
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const from = await addVisitor("visitor@example.com");
    const written = await visitorWrites(from, "How do I export my data?");
    const { conversationId } = written.message;
    await operatorWrites(anna, conversationId, "Open Settings, then Export.");
    await noteWrites(anna, conversationId, "SECRET: customer is on a legacy plan");
    await operatorWrites(anna, conversationId, "Anything else?");
    await fanOutAll();
    runWorker({ mail: true });
    await untilDue(allFinished, "the reply email");
    await withWorkspace(app, space.id, (tx) =>
      setConversationStatus(tx, space.id, conversationId, "closed", {
        kind: "operator",
        operatorId: anna,
      }),
    );
    await fanOutAll();
    await untilDue(
      async () => mails.some((mail) => mail.subject.startsWith("Your conversation")),
      "the transcript",
    );
    expect(mails.map((mail) => mail.subject)).toEqual([
      "Acme replied to your message",
      "Your conversation with Acme",
    ]);
    for (const mail of mails) {
      expect(mail.text).toContain("Anything else?");
      expect(mail.text).not.toContain("SECRET");
      expect(mail.html ?? "").not.toContain("SECRET");
    }
  });

  test("a mention alerts only that member, by push and by email as they chose, with the note's text", async () => {
    const authorEmail = `author-${randomUUID()}@example.com`;
    const annaEmail = `anna-${randomUUID()}@example.com`;
    const author = await addOperator(authorEmail, { alertEmail: true });
    const anna = await addOperator(annaEmail, { alertEmail: true });
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    const quiet = await addOperator(`quiet-${randomUUID()}@example.com`, { alertEmail: true });
    const gone = await addOperator(`gone-${randomUUID()}@example.com`, { alertEmail: true });
    await owner
      .update(workspaceMember)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMember.operatorId, gone));
    await addDevice(author, "author-phone");
    const annaPhone = await addDevice(anna, "anna-phone");
    await addDevice(ben, "ben-phone");
    await addDevice(quiet, "quiet-phone");
    const { conversationId } = await quietConversation();
    // The author, a removed member and a stranger are dropped.
    const note = await noteWrites(author, conversationId, "@Anna @Ben can you refund it?", [
      anna,
      ben,
      author,
      gone,
      randomUUID(),
    ]);
    expect(note.message.mentions).toEqual([anna, ben]);

    runWorker({ mail: true });
    await until(() => received.length === 2 && mails.length === 1, "the alerts");
    await until(
      async () => (await deliveries()).every((row) => row.outcome === "sent"),
      "the rows to finish",
    );
    expect(await recipients()).toEqual(
      [`${anna} mention_email`, `${anna} mention_push`, `${ben} mention_push`].sort(),
    );
    const push = received.find((one) => one.url === "/anna-phone");
    expect(decrypt(push?.body ?? Buffer.alloc(0), annaPhone)).toEqual({
      title: "Acme",
      body: `${authorEmail} mentioned you: @Anna @Ben can you refund it?`,
      tag: `${space.id}:${note.message.seq}`,
      url: `/?workspace=${space.id}&conversation=${conversationId}`,
    });
    expect(mails[0]?.to).toBe(annaEmail);
    expect(mails[0]?.subject).toBe(`${authorEmail} mentioned you in Acme`);
    expect(mails[0]?.text).toContain(`${authorEmail} mentioned you in a note in Acme:`);
    expect(mails[0]?.text).toContain("@Anna @Ben can you refund it?");
  });

  test("a mention on a phone takes no reply, which would go to the visitor", async () => {
    const author = await addOperator(`author-${randomUUID()}@example.com`);
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    await owner.insert(nativePushDevice).values({
      operatorId: anna,
      sessionId: await addSession(anna),
      provider: "fcm",
      token: `native-${randomUUID()}`,
    });
    const { conversationId } = await quietConversation();
    await noteWrites(author, conversationId, "@Anna can you refund it?", [anna]);
    const sent: Parameters<NativePush["send"]>[1][] = [];
    const nativePush: NativePush = {
      providers: ["fcm"],
      async send(_target, payload) {
        sent.push(payload);
        return "sent";
      },
    };
    runWorker({ push: undefined, nativePush });
    await until(() => sent.length === 1, "the mention");
    expect(sent[0]).toMatchObject({ conversationId, operatorId: anna, canReply: false });
  });

  test("an edit alerts only the members it newly mentions, and removing a mention sends nothing", async () => {
    const author = await addOperator(`author-${randomUUID()}@example.com`);
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    await addDevice(anna, "anna-phone");
    await addDevice(ben, "ben-phone");
    const { conversationId } = await quietConversation();
    const note = await noteWrites(author, conversationId, "@Anna look", [anna]);
    await fanOutAll();
    expect(await recipients()).toEqual([`${anna} mention_push`]);

    const edited = await noteEdits(author, conversationId, note.message.id, [anna, ben]);
    await fanOutAll();
    expect(await recipients()).toEqual([`${anna} mention_push`, `${ben} mention_push`].sort());
    expect(edited.kind === "edited" && edited.message.mentions).toEqual([anna, ben]);

    const trimmed = await noteEdits(author, conversationId, note.message.id, [ben]);
    await fanOutAll();
    expect(await deliveries()).toHaveLength(2);
    expect(trimmed.kind === "edited" && trimmed.message.mentions).toEqual([ben]);

    const kept = await noteEdits(author, conversationId, note.message.id, undefined);
    await fanOutAll();
    expect(await deliveries()).toHaveLength(2);
    expect(kept.kind === "edited" && kept.message.mentions).toEqual([ben]);
  });

  test("a note is unread for the members it mentions, and only for them", async () => {
    const author = await addOperator(`author-${randomUUID()}@example.com`);
    const anna = await addOperator(`anna-${randomUUID()}@example.com`);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    const written = await quietConversation();
    const detail = (operatorId: string) =>
      withWorkspace(app, space.id, (tx) =>
        findConversationDetail(tx, space.id, written.conversationId, operatorId),
      );
    await withWorkspace(app, space.id, async (tx) => {
      for (const reader of [author, anna, ben]) {
        await markConversationRead(tx, space.id, written.conversationId, reader, written.seq);
      }
    });
    await noteWrites(author, written.conversationId, "@Anna see this", [anna]);
    expect((await detail(anna))?.unread).toBe(true);
    expect((await detail(ben))?.unread).toBe(false);
    expect((await detail(author))?.unread).toBe(false);
  });

  test("an edit that mentions a member leaves what they read as read", async () => {
    const author = await addOperator(`author-${randomUUID()}@example.com`);
    const ben = await addOperator(`ben-${randomUUID()}@example.com`);
    const { conversationId } = await quietConversation();
    const note = await noteWrites(author, conversationId, "Look at this");
    await withWorkspace(app, space.id, (tx) =>
      markConversationRead(tx, space.id, conversationId, ben, note.message.seq),
    );

    await noteEdits(author, conversationId, note.message.id, [ben]);
    const detail = await withWorkspace(app, space.id, (tx) =>
      findConversationDetail(tx, space.id, conversationId, ben),
    );
    expect(detail?.unread).toBe(false);
  });
});
