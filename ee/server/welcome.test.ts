// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fanOutAlerts } from "../../apps/server/src/alerts.ts";
import { type App, createApp } from "../../apps/server/src/app.ts";
import { createAuth } from "../../apps/server/src/auth.ts";
import * as schema from "../../apps/server/src/db/schema.ts";
import {
  alertDelivery,
  attachment,
  conversation,
  event,
  message,
  operator,
  subscription,
  visitor,
  welcomeLink,
  workspace,
  workspaceMember,
} from "../../apps/server/src/db/schema.ts";
import { type Database, withWorkspace } from "../../apps/server/src/db/tenant.ts";
import { verifyHostToken } from "../../apps/server/src/identity.ts";
import { appendMessage } from "../../apps/server/src/messages.ts";
import { createRateLimit } from "../../apps/server/src/rate-limit.ts";
import { localStore, type ObjectStore, smallKey } from "../../apps/server/src/storage.ts";
import { exportArchive, importArchive } from "../../apps/server/src/transfer.ts";
import { createUploads } from "../../apps/server/src/uploads.ts";
import { purgeDeletedWorkspaces } from "../../apps/server/src/workspace-delete.ts";
import { createWorkspace, type NewWorkspace } from "../../apps/server/src/workspaces.ts";
import { createTestDatabase, type TestDatabase } from "../../apps/server/test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../../apps/server/test/env.ts";
import { noise } from "../../apps/server/test/images.ts";
import { setReplyMode } from "../../apps/server/test/keys.ts";
import { signedInOperator } from "../../apps/server/test/operators.ts";
import { callTool, ORIGIN, withKey } from "../../apps/server/test/requests.ts";
import { cloudProblem } from "./index.ts";
import { startFakeStripe } from "./test/fake-stripe.ts";
import { cloudRequests } from "./test/requests.ts";
import type { WelcomeSettings } from "./welcome.ts";

const WELCOME =
  "Hi, I'm Julien, the founder of Dinghy. Messages from your website visitors will arrive in " +
  "your inbox, like this one. Reply and it comes to my own Dinghy inbox. I read every reply, so " +
  "tell me what you need or what feels confusing.";
/** Room for a small image and not much more, so the image limit can refuse a copy. */
const MAX_STORED_BYTES = 10_000;
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let owner: Database;
let workerDb: Database;
let valkey: Redis;
let stripe: Awaited<ReturnType<typeof startFakeStripe>>;
let directory: string;
let store: ObjectStore;
let auth: ReturnType<typeof createAuth>;
let dinghy: NewWorkspace;
let julien: { id: string; email: string; cookie: string };
let settings: WelcomeSettings;
let early: App;
let paying: App;
let shared: Parameters<typeof createApp>[0];
/** A page with a link card and its picture, which every name reaches. */
let site: Server;

const request = cloudRequests();
const inWorkspace = (id: string, path: string) => `/v1/operator/workspaces/${id}${path}`;

interface Customer {
  workspaceId: string;
  cookie: string;
  operatorId: string;
}

/** A new account names itself and creates a cloud workspace, as the onboarding does. */
async function signUp(server: App, workspaceName = "Acme"): Promise<Customer> {
  const ana = await signedInOperator({ app: server, auth, owner, name: "Ana" });
  const response = await request(server, "POST", "/v1/operator/workspaces", {
    cookie: ana.cookie,
    body: { name: "Ana", workspaceName, discovery: { source: "friend" } },
  });
  expect(response.status).toBe(200);
  const { workspaceId } = (await response.json()) as { workspaceId: string };
  return { workspaceId, cookie: ana.cookie, operatorId: ana.id };
}

/** Both sides of a customer's welcome chat. */
async function linkOf(customerWorkspaceId: string) {
  const [link] = await owner
    .select()
    .from(welcomeLink)
    .where(eq(welcomeLink.customerWorkspaceId, customerWorkspaceId));
  if (link === undefined) throw new Error("No welcome link");
  return link;
}

/** A conversation's messages, oldest first, as the owner sees them. */
const messagesIn = (workspaceId: string, conversationId: string) =>
  owner
    .select()
    .from(message)
    .where(and(eq(message.workspaceId, workspaceId), eq(message.conversationId, conversationId)))
    .orderBy(message.seq);

const reply = (server: App, cookie: string, workspaceId: string, chatId: string, body: string) =>
  request(server, "POST", inWorkspace(workspaceId, `/conversations/${chatId}/messages`), {
    cookie,
    body: { clientId: randomUUID(), body },
  });

/** A valid one-pixel PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const replyImage = (
  server: App,
  cookie: string,
  workspaceId: string,
  chatId: string,
  image: Uint8Array = PNG,
) =>
  server.request(
    inWorkspace(workspaceId, `/conversations/${chatId}/uploads?clientId=${randomUUID()}`),
    {
      method: "POST",
      headers: { origin: ORIGIN, cookie, "content-type": "image/png" },
      body: image as Uint8Array<ArrayBuffer>,
    },
  );

const readChat = async (server: App, cookie: string, workspaceId: string, chatId: string) => {
  const response = await request(
    server,
    "GET",
    inWorkspace(workspaceId, `/conversations/${chatId}/messages`),
    { cookie },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as {
    welcome: unknown;
    visitorPages: unknown[];
    conversation: { visitor: { pictureUrl: string | null } };
  };
};

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 20).db;
  owner = database.connect("migrator").db;
  workerDb = database.connect("worker", 2).db;
  valkey = new Redis(VALKEY_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  stripe = await startFakeStripe();
  directory = await mkdtemp(join(tmpdir(), "dinghy-welcome-"));
  store = localStore(join(directory, "uploads"));
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  site = createServer((incoming, response) => {
    if (incoming.url === "/picture.png") {
      response.writeHead(200, { "content-type": "image/png" }).end(PNG);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end('<title>Reset</title><meta property="og:image" content="/picture.png">');
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  const toSite = ((_host, options, callback) =>
    options.all === true
      ? callback(null, [{ address: "127.0.0.1", family: 4 }])
      : callback(null, "127.0.0.1", 4)) as LookupFunction;
  shared = {
    auth,
    db,
    logger,
    valkey,
    publicUrl: PUBLIC_URL,
    trustedProxyHops: 1,
    limitScale: 100,
    alerts: { emailAvailable: true, secret: AUTH_SECRET },
    uploads: createUploads({ store, secret: AUTH_SECRET, publicUrl: PUBLIC_URL }),
    checks: { postgres: ok, valkey: ok },
    linkPreviewNetwork: {
      lookup: toSite,
      port: typeof address === "object" && address !== null ? address.port : 0,
    },
  };
  dinghy = await createWorkspace(db, "Dinghy", [PUBLIC_URL]);
  const bootstrap = createApp(shared);
  julien = await signedInOperator({
    app: bootstrap,
    auth,
    owner,
    name: "Julien",
    workspaceId: dinghy.id,
  });
  settings = { workspaceId: dinghy.id, operatorEmail: julien.email };
  const limits = { maxStoredBytes: MAX_STORED_BYTES };
  early = createApp({ ...shared, cloud: { signup: "early", welcome: settings, limits } });
  paying = createApp({
    ...shared,
    cloud: {
      welcome: settings,
      limits,
      billing: stripe.billing,
    },
  });
}, 30_000);

afterAll(async () => {
  site.close();
  valkey.disconnect();
  await stripe.stop();
  await rm(directory, { recursive: true, force: true });
  await database.drop();
});

describe("a new workspace's welcome chat", () => {
  test.each([
    ["early", () => early, "waiting_cloud"],
    ["payment", () => paying, "waiting_payment"],
  ] as const)("starts at signup in %s mode", async (_mode, server, access) => {
    const acme = await signUp(server(), `Acme ${randomUUID()}`);
    const link = await linkOf(acme.workspaceId);
    expect(link.founderWorkspaceId).toBe(dinghy.id);

    const [customerSide] = await owner
      .select({ chat: conversation, guest: visitor })
      .from(conversation)
      .innerJoin(
        visitor,
        and(
          eq(visitor.workspaceId, conversation.workspaceId),
          eq(visitor.id, conversation.visitorId),
        ),
      )
      .where(eq(conversation.workspaceId, acme.workspaceId));
    expect(customerSide?.chat).toMatchObject({
      id: link.customerConversationId,
      welcome: true,
      status: "open",
    });
    // No widget reports for either visitor, so the contacts list gets these from the welcome.
    expect(customerSide?.guest).toMatchObject({
      name: "Julien from Dinghy",
      email: null,
      attributes: { company: "Dinghy" },
      country: "FR",
      timeZone: "Europe/Paris",
    });
    expect(customerSide?.guest.lastSeenAt).toBeInstanceOf(Date);
    expect(await messagesIn(acme.workspaceId, link.customerConversationId)).toMatchObject([
      { body: WELCOME, authorVisitorId: customerSide?.guest.id },
    ]);

    const [founderSide] = await owner
      .select({ chat: conversation, guest: visitor })
      .from(conversation)
      .innerJoin(
        visitor,
        and(
          eq(visitor.workspaceId, conversation.workspaceId),
          eq(visitor.id, conversation.visitorId),
        ),
      )
      .where(
        and(
          eq(conversation.workspaceId, dinghy.id),
          eq(conversation.id, link.founderConversationId),
        ),
      );
    expect(founderSide?.chat).toMatchObject({ welcome: true, assigneeOperatorId: julien.id });
    expect(founderSide?.guest.name).toMatch(/^Ana, Acme /);
    expect(founderSide?.guest.email).toBeNull();
    expect(founderSide?.guest.attributes).toEqual({ company: expect.stringMatching(/^Acme /) });
    expect(founderSide?.guest.lastSeenAt).toBeInstanceOf(Date);
    expect(await messagesIn(dinghy.id, link.founderConversationId)).toMatchObject([
      { body: WELCOME, authorOperatorId: julien.id },
    ]);

    // Nobody hears about the welcome itself: the new owner is in the app already.
    const events = await owner.select().from(event).where(eq(event.workspaceId, acme.workspaceId));
    expect(events.map((one) => [one.kind, one.needsAlert])).toEqual([["message.created", false]]);
    // The workspace still waits, for the cloud or for its payment.
    const state = await owner.execute<{ access: string }>(
      sql`select workspace_access(${acme.workspaceId}) as access`,
    );
    expect(state.rows[0]?.access).toBe(access);

    // Julien's side names the new workspace and says it takes his replies, or not yet.
    expect(
      (await readChat(server(), julien.cookie, dinghy.id, link.founderConversationId)).welcome,
    ).toMatchObject({ with: "workspace", access });
  });

  test("the server refuses to start unless the operator is an active member", async () => {
    expect(await cloudProblem(undefined, db)).toBeNull();
    expect(await cloudProblem({ signup: "early", welcome: settings }, db)).toBeNull();
    const elsewhere = await createWorkspace(db, "Elsewhere", []);
    expect(
      await cloudProblem(
        { signup: "early", welcome: { ...settings, workspaceId: elsewhere.id } },
        db,
      ),
    ).toBe("CLOUD_WELCOME_OPERATOR_EMAIL is not an active member of CLOUD_WELCOME_WORKSPACE_ID");
    expect(
      await cloudProblem(
        { signup: "early", welcome: { ...settings, operatorEmail: "nobody@example.com" } },
        db,
      ),
    ).not.toBeNull();
    const leaver = await signedInOperator({ app: early, auth, owner, workspaceId: dinghy.id });
    await owner
      .update(workspaceMember)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMember.operatorId, leaver.id));
    expect(
      await cloudProblem(
        { signup: "early", welcome: { ...settings, operatorEmail: leaver.email } },
        db,
      ),
    ).not.toBeNull();
  });
});

describe("the founder's picture", () => {
  const expectNoWelcomeFields = (data: unknown) =>
    expect(JSON.stringify(data)).not.toMatch(/"(welcome|hasWelcomeChat)":/);

  test("the new workspace's chat carries it, its list too, and the founder's side does not", async () => {
    await owner.update(operator).set({ pictureUpdatedAt: null }).where(eq(operator.id, julien.id));
    const acme = await signUp(early, `Acme ${randomUUID()}`);
    const { customerConversationId: chat, founderConversationId } = await linkOf(acme.workspaceId);
    const before = await readChat(early, acme.cookie, acme.workspaceId, chat);
    expect(before.welcome).toEqual({ with: "founder", pictureUrl: null });

    const at = new Date("2026-11-11T10:00:00Z");
    await owner.update(operator).set({ pictureUpdatedAt: at }).where(eq(operator.id, julien.id));
    const after = await readChat(early, acme.cookie, acme.workspaceId, chat);
    const pictureUrl = after.conversation.visitor.pictureUrl;
    expect(after.welcome).toEqual({ with: "founder", pictureUrl });
    // The operator picture route's own address, so no new image route is needed.
    expect(pictureUrl).toMatch(new RegExp(`^${PUBLIC_URL}/v1/pictures/${julien.id}\\?v=\\d+$`));
    const list = await request(early, "GET", inWorkspace(acme.workspaceId, "/conversations"), {
      cookie: acme.cookie,
    });
    const listed = (await list.json()) as {
      conversations: { id: string; visitor: { pictureUrl: string | null } }[];
    };
    expect(listed.conversations.find((one) => one.id === chat)?.visitor.pictureUrl).toBe(
      pictureUrl,
    );
    // Dinghy's side shows the new workspace, which has no picture.
    const founderList = await request(early, "GET", inWorkspace(dinghy.id, "/conversations"), {
      cookie: julien.cookie,
    });
    const founderRows = (await founderList.json()) as {
      conversations: { id: string; visitor: { id: string; pictureUrl: string | null } }[];
    };
    const customer = founderRows.conversations.find((one) => one.id === founderConversationId);
    expect(customer).toBeDefined();
    expect(founderRows.conversations.every((one) => one.visitor.pictureUrl === null)).toBe(true);
    // The founder's contact in the new workspace carries it too, in the list and on its page.
    const contacts = await request(early, "GET", inWorkspace(acme.workspaceId, "/contacts"), {
      cookie: acme.cookie,
    });
    const [founder] = (
      (await contacts.json()) as {
        contacts: { id: string; pictureUrl: string | null }[];
      }
    ).contacts;
    expect(founder?.pictureUrl).toBe(pictureUrl);
    const page = await request(
      early,
      "GET",
      inWorkspace(acme.workspaceId, `/contacts/${founder?.id}`),
      { cookie: acme.cookie },
    );
    const detail = await page.json();
    expect(detail).toMatchObject({ pictureUrl });
    expectNoWelcomeFields(detail);
    // Dinghy's own contacts are new workspaces, with no picture.
    const founderContacts = await request(early, "GET", inWorkspace(dinghy.id, "/contacts"), {
      cookie: julien.cookie,
    });
    const theirs = (await founderContacts.json()) as {
      contacts: { id: string; pictureUrl: string | null }[];
    };
    expect(theirs.contacts.some((one) => one.id === customer?.visitor.id)).toBe(true);
    expect(theirs.contacts.every((one) => one.pictureUrl === null)).toBe(true);
    const customerPage = await request(
      early,
      "GET",
      inWorkspace(dinghy.id, `/contacts/${customer?.visitor.id}`),
      { cookie: julien.cookie },
    );
    const customerDetail = await customerPage.json();
    expect(customerDetail).toMatchObject({ pictureUrl: null });
    expectNoWelcomeFields(customerDetail);
  });

  test("only checks the picture for a contact's own welcome chat", async () => {
    const { workspaceId, cookie } = await signUp(early);
    const { customerConversationId } = await linkOf(workspaceId);
    const email = "shared@example.com";
    await owner.update(visitor).set({ email }).where(eq(visitor.workspaceId, workspaceId));
    const id = randomUUID();
    await owner.insert(visitor).values({ workspaceId, id, userId: "other", email });
    await owner.insert(conversation).values({ workspaceId, visitorId: id });

    const queries: string[] = [];
    const server = createApp({
      ...shared,
      db: drizzle(db.$client, { schema, logger: { logQuery: (query) => queries.push(query) } }),
      cloud: { signup: "early", welcome: settings },
    });
    const expected = {
      id,
      conversations: [{ status: "open" }],
      sameEmail: [{ id: customerConversationId }],
    };
    for (const [method, suffix, body] of [
      ["GET", id],
      ["PATCH", id, { note: "Hello" }],
      ["PUT", "by-user/other", { name: "Sam" }],
    ] as const) {
      queries.length = 0;
      const response = await request(
        server,
        method,
        inWorkspace(workspaceId, `/contacts/${suffix}`),
        { cookie, body },
      );
      expect(response.status).toBe(200);
      const detail = await response.json();
      expect(detail).toMatchObject({ ...expected, pictureUrl: null });
      expectNoWelcomeFields(detail);
      expect(queries.join("\n")).not.toMatch(/welcome_link|picture_updated_at/);
    }

    const made = await request(early, "POST", inWorkspace(workspaceId, "/api-keys"), {
      cookie,
      body: { name: "Reader" },
    });
    const { token } = (await made.json()) as { token: string };
    const answer = await callTool(server, token, "get_contact", { visitorId: id });
    expect(answer.structuredContent).toMatchObject({ contact: expected });
    expectNoWelcomeFields(answer.structuredContent);
  });
});

describe("copies between the two sides", () => {
  test("a reply goes each way as a visitor message, and a copy is never copied back", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const customerChat = link.customerConversationId;
    const founderChat = link.founderConversationId;

    const fromAna = await reply(early, acme.cookie, acme.workspaceId, customerChat, "Hi Julien!");
    expect(fromAna.status).toBe(201);
    const founderMessages = await messagesIn(dinghy.id, founderChat);
    expect(founderMessages.map((one) => [one.body, one.authorVisitorId !== null])).toEqual([
      [WELCOME, false],
      ["Hi Julien!", true],
    ]);

    // A reply makes its sender seen on the other side.
    const seenBefore = new Date("2026-01-01T00:00:00Z");
    await owner
      .update(visitor)
      .set({ lastSeenAt: seenBefore })
      .where(eq(visitor.workspaceId, acme.workspaceId));
    const fromJulien = await reply(early, julien.cookie, dinghy.id, founderChat, "Hi Ana!");
    expect(fromJulien.status).toBe(201);
    const [founderSeen] = await owner
      .select({ at: visitor.lastSeenAt })
      .from(visitor)
      .where(eq(visitor.workspaceId, acme.workspaceId));
    expect(founderSeen?.at?.getTime()).toBeGreaterThan(seenBefore.getTime());
    const customerMessages = await messagesIn(acme.workspaceId, customerChat);
    expect(customerMessages.map((one) => [one.body, one.authorVisitorId !== null])).toEqual([
      [WELCOME, true],
      ["Hi Julien!", false],
      ["Hi Ana!", true],
    ]);
    // Each copy happened once, and no copy made another.
    expect(await messagesIn(dinghy.id, founderChat)).toHaveLength(3);

    // The panel names the other side, and has no visit or pages.
    const customerView = await readChat(early, acme.cookie, acme.workspaceId, customerChat);
    expect(customerView).toMatchObject({ welcome: { with: "founder" }, visitorPages: [] });
    const founderView = await readChat(early, julien.cookie, dinghy.id, founderChat);
    expect(founderView.welcome).toEqual({
      with: "workspace",
      name: "Acme",
      access: "waiting_cloud",
    });
  });

  test("replies that cross, one on each side, all go and are all copied", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const rounds = Array.from({ length: 8 }, (_, i) => i);
    const sent = await Promise.all(
      rounds.flatMap((i) => [
        reply(early, acme.cookie, acme.workspaceId, link.customerConversationId, `Ana ${i}`),
        reply(early, julien.cookie, dinghy.id, link.founderConversationId, `Julien ${i}`),
      ]),
    );
    expect(sent.map((one) => one.status)).toEqual(sent.map(() => 201));
    expect(await messagesIn(dinghy.id, link.founderConversationId)).toHaveLength(1 + 16);
    expect(await messagesIn(acme.workspaceId, link.customerConversationId)).toHaveLength(1 + 16);
  });

  /** A key of a workspace, which sends directly or writes drafts. */
  async function keyOf(workspaceId: string, cookie: string, replyMode: "send" | "draft") {
    const made = await request(early, "POST", inWorkspace(workspaceId, "/api-keys"), {
      cookie,
      body: { name: "Helper" },
    });
    const { id, token } = (await made.json()) as { id: string; token: string };
    await setReplyMode(owner, id, replyMode);
    return token;
  }

  test("an API key's reply is copied", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const token = await keyOf(acme.workspaceId, acme.cookie, "send");
    const sent = await early.request(
      inWorkspace(acme.workspaceId, `/conversations/${link.customerConversationId}/messages`),
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ clientId: "key-1", body: "From a script" }),
      },
    );
    expect(sent.status).toBe(201);
    const founderMessages = await messagesIn(dinghy.id, link.founderConversationId);
    expect(founderMessages.at(-1)).toMatchObject({ body: "From a script" });
    expect(founderMessages.at(-1)?.authorVisitorId).not.toBeNull();
  });

  /** A draft that a key of Dinghy's own workspace wrote in the customer's welcome chat. */
  async function draftFor(founderChat: string, body: string) {
    const token = await keyOf(dinghy.id, julien.cookie, "draft");
    const drafted = await withKey(
      early,
      token,
      "POST",
      inWorkspace(dinghy.id, `/conversations/${founderChat}/messages`),
      { clientId: randomUUID(), body },
    );
    expect(drafted.status).toBe(202);
    return ((await drafted.json()) as { draft: { id: string } }).draft.id;
  }

  const sendDraft = (founderChat: string, draftId: string, body?: string) =>
    request(
      early,
      "POST",
      inWorkspace(dinghy.id, `/conversations/${founderChat}/drafts/${draftId}/send`),
      { cookie: julien.cookie, body: { body } },
    );

  test.each([
    ["as the key wrote it", undefined, "Open Settings."],
    ["edited", "Open Settings > Sites.", "Open Settings > Sites."],
  ])("a draft sent %s is copied once, also when it is sent again", async (_how, edit, body) => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const founderChat = link.founderConversationId;
    const draftId = await draftFor(founderChat, "Open Settings.");
    // A draft alone reaches nobody.
    expect(await messagesIn(acme.workspaceId, link.customerConversationId)).toHaveLength(1);
    const sent = await sendDraft(founderChat, draftId, edit);
    expect(sent.status).toBe(201);
    expect(await sent.json()).toMatchObject({ body, via: "draft" });
    expect((await sendDraft(founderChat, draftId, edit)).status).toBe(200);

    const founderMessages = await messagesIn(dinghy.id, founderChat);
    expect(founderMessages).toHaveLength(2);
    expect(founderMessages[1]).toMatchObject({ body, authorOperatorId: julien.id });
    const customerMessages = await messagesIn(acme.workspaceId, link.customerConversationId);
    expect(customerMessages).toHaveLength(2);
    expect(customerMessages[1]?.body).toBe(body);
    expect(customerMessages[1]?.authorVisitorId).not.toBeNull();
  });

  test("a bot's last message of a handoff is copied once, and its note stays", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const token = await keyOf(acme.workspaceId, acme.cookie, "send");
    const handoff = {
      clientId: "handoff-1",
      reason: "A refund",
      visitorMessage: "A person is next",
    };
    const path = `/conversations/${link.customerConversationId}/handoff`;
    for (const status of [201, 200]) {
      const sent = await withKey(
        early,
        token,
        "POST",
        inWorkspace(acme.workspaceId, path),
        handoff,
      );
      expect(sent.status).toBe(status);
    }
    const founderMessages = await messagesIn(dinghy.id, link.founderConversationId);
    expect(founderMessages).toHaveLength(2);
    expect(founderMessages[1]?.body).toBe("A person is next");
    expect(founderMessages[1]?.authorVisitorId).not.toBeNull();
  });

  test("a handoff that reuses the client ID of a note copies nothing", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const token = await keyOf(acme.workspaceId, acme.cookie, "send");
    const chat = inWorkspace(acme.workspaceId, `/conversations/${link.customerConversationId}`);
    const clientId = "reused";
    const noted = await withKey(early, token, "POST", `${chat}/messages`, {
      clientId,
      body: "Private: this customer is late with a payment",
      note: true,
    });
    expect(noted.status).toBe(201);
    await withKey(early, token, "POST", `${chat}/handoff`, {
      clientId,
      reason: "A refund",
      visitorMessage: "A person is next",
    });
    expect(await messagesIn(dinghy.id, link.founderConversationId)).toHaveLength(1);
  });

  test("keys' replies that cross, one on each side, all go and are all copied", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const sides = await Promise.all(
      [
        { id: acme.workspaceId, cookie: acme.cookie, chat: link.customerConversationId },
        { id: dinghy.id, cookie: julien.cookie, chat: link.founderConversationId },
      ].map(async (one) => ({ ...one, token: await keyOf(one.id, one.cookie, "send") })),
    );
    const sent = await Promise.all(
      Array.from({ length: 8 }).flatMap(() =>
        sides.map(({ id, token, chat }) =>
          withKey(early, token, "POST", inWorkspace(id, `/conversations/${chat}/messages`), {
            clientId: randomUUID(),
            body: "Crossing",
          }),
        ),
      ),
    );
    expect(sent.map((one) => one.status)).toEqual(sent.map(() => 201));
    for (const { id, chat } of sides) expect(await messagesIn(id, chat)).toHaveLength(1 + 16);
  });

  test("a handoff through MCP is copied too, from Dinghy's side", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const token = await keyOf(dinghy.id, julien.cookie, "send");
    await callTool(early, token, "hand_off", {
      conversationId: link.founderConversationId,
      clientId: randomUUID(),
      reason: "A refund",
      visitorMessage: "Julien takes over",
    });
    const customerMessages = await messagesIn(acme.workspaceId, link.customerConversationId);
    expect(customerMessages).toHaveLength(2);
    expect(customerMessages[1]?.body).toBe("Julien takes over");
  });

  test.each([
    ["with its message as a draft", "draft", "Not sent yet"],
    ["with no message", "send", undefined],
  ] as const)("a handoff %s copies nothing", async (_how, replyMode, visitorMessage) => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const token = await keyOf(acme.workspaceId, acme.cookie, replyMode);
    const path = `/conversations/${link.customerConversationId}/handoff`;
    const sent = await withKey(early, token, "POST", inWorkspace(acme.workspaceId, path), {
      clientId: "handoff-1",
      reason: "A refund",
      visitorMessage,
    });
    expect(sent.status).toBe(201);
    expect(await messagesIn(dinghy.id, link.founderConversationId)).toHaveLength(1);
  });

  async function copiedAttachment(workspaceId: string, messageId: string | undefined) {
    if (!messageId) throw new Error("The copied message is missing");
    const [file] = await owner
      .select({ storageKey: attachment.storageKey })
      .from(attachment)
      .where(and(eq(attachment.workspaceId, workspaceId), eq(attachment.messageId, messageId)));
    if (!file) throw new Error("The copied attachment is missing");
    expect(file.storageKey.startsWith(`${workspaceId}/`)).toBe(true);
    const stored = await store.get(file.storageKey);
    expect(stored).not.toBeNull();
    await stored?.cancel();
    return file.storageKey;
  }

  test("an image goes each way as a file of the receiving workspace", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    expect(
      (await replyImage(early, acme.cookie, acme.workspaceId, link.customerConversationId)).status,
    ).toBe(201);
    expect(
      (await replyImage(early, julien.cookie, dinghy.id, link.founderConversationId)).status,
    ).toBe(201);
    for (const [workspaceId, chatId] of [
      [dinghy.id, link.founderConversationId],
      [acme.workspaceId, link.customerConversationId],
    ] as const) {
      const copy = (await messagesIn(workspaceId, chatId)).find(
        (one) => one.kind === "image" && one.authorVisitorId !== null,
      );
      await copiedAttachment(workspaceId, copy?.id);
    }
  });

  test("a picture's small copy goes along", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    // Under this server's limit of 10 KB, and its WebP copy is far smaller.
    const photo = await noise(60, 40).blur(1).png().toBuffer();
    const chat = link.founderConversationId;
    expect((await replyImage(early, julien.cookie, dinghy.id, chat, photo)).status).toBe(201);
    const copy = (await messagesIn(acme.workspaceId, link.customerConversationId)).at(-1);
    expect(copy?.metadata).toMatchObject({ image: { width: 60, hasSmall: true } });
    const key = await copiedAttachment(acme.workspaceId, copy?.id);
    const small = await store.get(smallKey(key));
    expect(small).not.toBeNull();
    await small?.cancel();
  });

  test("a link's card goes with the copy, its thumbnail stored under the other workspace", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const chat = inWorkspace(dinghy.id, `/conversations/${link.founderConversationId}`);
    const asked = await request(early, "POST", `${chat}/link-preview`, {
      cookie: julien.cookie,
      body: { url: "http://docs.example/reset" },
    });
    const { preview } = (await asked.json()) as {
      preview: { token: string; image: { data: string } | null };
    };
    expect(preview.image).not.toBeNull();
    const sent = await request(early, "POST", `${chat}/messages`, {
      cookie: julien.cookie,
      body: {
        clientId: randomUUID(),
        body: "See http://docs.example/reset",
        linkPreview: { token: preview.token, image: preview.image?.data ?? null },
      },
    });
    expect(sent.status).toBe(201);
    const copy = (await messagesIn(acme.workspaceId, link.customerConversationId)).at(-1);
    expect(copy?.authorVisitorId).not.toBeNull();
    expect(copy?.metadata).toMatchObject({
      link: { url: "http://docs.example/reset", title: "Reset", image: { width: 112 } },
    });
    await copiedAttachment(acme.workspaceId, copy?.id);
  });

  test("an edit or a delete of a reply reaches its copy", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const customerChat = link.customerConversationId;
    const sent = await reply(early, acme.cookie, acme.workspaceId, customerChat, "Hi Julin!");
    const { id } = (await sent.json()) as { id: string };
    const line = inWorkspace(acme.workspaceId, `/conversations/${customerChat}/messages/${id}`);
    const copyOf = async () =>
      (await messagesIn(dinghy.id, link.founderConversationId)).find(
        (one) => one.clientId === `copy-${id}`,
      );

    const edited = await request(early, "PATCH", line, {
      cookie: acme.cookie,
      body: { body: "Hi Julien!" },
    });
    expect(edited.status).toBe(200);
    expect(await copyOf()).toMatchObject({ body: "Hi Julien!", editedAt: expect.any(Date) });

    const deleted = await request(early, "DELETE", line, { cookie: acme.cookie });
    expect(deleted.status).toBe(200);
    expect(await copyOf()).toMatchObject({ body: null, deletedAt: expect.any(Date) });
  });

  test("an edit, a block and a reply from the other side all go when they cross", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const chat = link.customerConversationId;
    const sent = await reply(early, acme.cookie, acme.workspaceId, chat, "Helo");
    const { id } = (await sent.json()) as { id: string };
    const path = inWorkspace(acme.workspaceId, `/conversations/${chat}`);
    const { cookie } = acme;
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) => i).flatMap((i) => [
        request(early, "PATCH", `${path}/messages/${id}`, { cookie, body: { body: `Hello ${i}` } }),
        request(early, "POST", `${path}/block`, { cookie }),
        reply(early, julien.cookie, dinghy.id, link.founderConversationId, `Julien ${i}`),
      ]),
    );
    expect(answers.map((one) => one.status)).toEqual(
      answers.map((_, i) => (i % 3 === 2 ? 201 : 200)),
    );
  });

  test("a reply waits while the other side's workspace is purged", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    // The purge holds the workspace, and then takes its visitors.
    const { sent } = await owner.transaction(async (tx) => {
      await tx.execute(sql`select 1 from workspace where id = ${acme.workspaceId} for update`);
      const sent = reply(early, julien.cookie, dinghy.id, link.founderConversationId, "Bye");
      await delay(300);
      await tx.execute(
        sql`update visitor set name = 'Gone' where workspace_id = ${acme.workspaceId}`,
      );
      return { sent };
    });
    expect((await sent).status).toBe(201);
  });

  test("an image stays when the reply's commit is lost, since the reply may have committed", async () => {
    let loseCommit = false;
    // Postgres commits the reply, and the connection drops before its answer arrives.
    const lossy = new Proxy(db, {
      get(target, key) {
        if (key !== "transaction") return Reflect.get(target, key);
        return async (...args: Parameters<Database["transaction"]>) => {
          const result: unknown = await target.transaction(...args);
          if (
            loseCommit &&
            typeof result === "object" &&
            result !== null &&
            "visitorId" in result
          ) {
            loseCommit = false;
            throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "08006" });
          }
          return result;
        };
      },
    });
    const server = createApp({
      ...shared,
      db: lossy,
      cloud: { signup: "early", welcome: settings, limits: { maxStoredBytes: MAX_STORED_BYTES } },
    });
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    loseCommit = true;
    expect(
      (await replyImage(server, julien.cookie, dinghy.id, link.founderConversationId)).status,
    ).toBe(500);
    const copy = (await messagesIn(acme.workspaceId, link.customerConversationId)).find(
      (one) => one.kind === "image",
    );
    await copiedAttachment(acme.workspaceId, copy?.id);
  });

  test("an image over the receiving workspace's limit is skipped, and the reply still goes", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    // Acme's storage is full, from an image a visitor sent.
    const guest = await owner
      .insert(visitor)
      .values({ workspaceId: acme.workspaceId, tokenHash: randomUUID() })
      .returning({ id: visitor.id });
    await withWorkspace(db, acme.workspaceId, (tx) =>
      appendMessage(
        tx,
        acme.workspaceId,
        { kind: "visitor", visitorId: guest[0]?.id ?? "" },
        {
          clientId: randomUUID(),
          attachment: {
            type: "image",
            attachmentId: randomUUID(),
            storageKey: `${acme.workspaceId}/full`,
            byteSize: MAX_STORED_BYTES,
            contentType: "image/png",
            width: 1,
            height: 1,
          },
        },
      ),
    );
    const before = await messagesIn(acme.workspaceId, link.customerConversationId);
    expect(
      (await replyImage(early, julien.cookie, dinghy.id, link.founderConversationId)).status,
    ).toBe(201);
    expect(await messagesIn(acme.workspaceId, link.customerConversationId)).toHaveLength(
      before.length,
    );
  });

  test("past the limits a reply still goes, without its copy or without the copy's file", async () => {
    const acme = await signUp(early);
    const { customerConversationId, founderConversationId } = await linkOf(acme.workspaceId);
    const copies = async () => (await messagesIn(dinghy.id, founderConversationId)).length;
    const before = await copies();
    // 60 copies a minute become 3.
    const limited = createApp({
      ...shared,
      limitScale: 0.05,
      cloud: { signup: "early", welcome: settings },
    });
    // A day's bytes are spent, so an image goes and its copy does not. It counts as a copy.
    await createRateLimit(valkey, logger).hit(
      "welcome-copy-bytes",
      customerConversationId,
      Number.MAX_SAFE_INTEGER,
      60,
      100 * 1024 * 1024,
    );
    expect(
      (await replyImage(limited, acme.cookie, acme.workspaceId, customerConversationId)).status,
    ).toBe(201);
    expect(await copies()).toBe(before);
    for (const body of ["One", "Two", "Three"]) {
      expect(
        (await reply(limited, acme.cookie, acme.workspaceId, customerConversationId, body)).status,
      ).toBe(201);
    }
    expect(await copies()).toBe(before + 2);
  });

  test("a closed chat reopens with the copy", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const closing = await request(
      early,
      "PATCH",
      inWorkspace(dinghy.id, `/conversations/${link.founderConversationId}`),
      { cookie: julien.cookie, body: { status: "closed" } },
    );
    expect(closing.status).toBe(200);
    await reply(early, acme.cookie, acme.workspaceId, link.customerConversationId, "Still there?");
    const [chat] = await owner
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, link.founderConversationId));
    expect(chat?.status).toBe("open");
    expect((await messagesIn(dinghy.id, link.founderConversationId)).at(-1)?.body).toBe(
      "Still there?",
    );
  });

  test.each(["founder", "customer"])("a block by the %s stops copies both ways", async (side) => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const [workspaceId, chatId, cookie] =
      side === "founder"
        ? ([dinghy.id, link.founderConversationId, julien.cookie] as const)
        : ([acme.workspaceId, link.customerConversationId, acme.cookie] as const);
    const blocked = await request(
      early,
      "POST",
      inWorkspace(workspaceId, `/conversations/${chatId}/block`),
      { cookie },
    );
    expect(blocked.status).toBe(200);
    const founderBefore = await messagesIn(dinghy.id, link.founderConversationId);
    const customerBefore = await messagesIn(acme.workspaceId, link.customerConversationId);
    expect(
      (await reply(early, acme.cookie, acme.workspaceId, link.customerConversationId, "Hello?"))
        .status,
    ).toBe(201);
    expect(
      (await reply(early, julien.cookie, dinghy.id, link.founderConversationId, "Bye")).status,
    ).toBe(201);
    expect(await messagesIn(dinghy.id, link.founderConversationId)).toHaveLength(
      founderBefore.length + 1,
    );
    expect(await messagesIn(acme.workspaceId, link.customerConversationId)).toHaveLength(
      customerBefore.length + 1,
    );
  });
});

describe("alerts and analytics", () => {
  test("the bridged visitors get no email, and each side's operators get their usual alerts", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    await owner
      .update(workspaceMember)
      .set({ alertEmail: true })
      .where(inArray(workspaceMember.workspaceId, [acme.workspaceId, dinghy.id]));
    await reply(early, acme.cookie, acme.workspaceId, link.customerConversationId, "Question");
    await reply(early, julien.cookie, dinghy.id, link.founderConversationId, "Answer");
    while (await fanOutAlerts(workerDb, { push: true, telegram: false, email: true }));
    const deliveries = await owner
      .select()
      .from(alertDelivery)
      .where(
        inArray(alertDelivery.conversationId, [
          link.customerConversationId,
          link.founderConversationId,
        ]),
      );
    expect(deliveries.map((one) => [one.conversationId, one.operatorId, one.channel])).toEqual(
      expect.arrayContaining([
        [link.customerConversationId, acme.operatorId, "email"],
        [link.founderConversationId, julien.id, "email"],
      ]),
    );
    expect(deliveries).toHaveLength(2);
    const toVisitors = await owner
      .select()
      .from(alertDelivery)
      .where(isNotNull(alertDelivery.visitorId));
    expect(toVisitors).toEqual([]);
  });

  test("analytics leave welcome chats out on both sides", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    await reply(early, julien.cookie, dinghy.id, link.founderConversationId, "Any questions?");
    for (const [workspaceId, cookie] of [
      [acme.workspaceId, acme.cookie],
      [dinghy.id, julien.cookie],
    ] as const) {
      const response = await request(
        early,
        "GET",
        inWorkspace(workspaceId, "/analytics?days=7&tz=UTC"),
        { cookie },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ started: 0, answered: 0, repliers: [] });
    }
  });
});

/** The subscription ended: the workspace is read-only. */
const endSubscription = (workspaceId: string) =>
  owner
    .insert(subscription)
    .values({ workspaceId, stripeCustomerId: "cus_test", readOnlyAt: new Date() });

describe("while the new workspace has not paid, or its subscription ended", () => {
  test.each([
    ["waiting_payment", () => paying, async () => {}],
    ["read_only", () => early, endSubscription],
  ] as const)("Julien's reply is copied into it while it is %s", async (access, server, change) => {
    const acme = await signUp(server(), "Acme");
    const link = await linkOf(acme.workspaceId);
    await change(acme.workspaceId);
    expect(
      (await reply(server(), julien.cookie, dinghy.id, link.founderConversationId, "Still there?"))
        .status,
    ).toBe(201);
    const copies = await messagesIn(acme.workspaceId, link.customerConversationId);
    expect(copies.at(-1)).toMatchObject({ body: "Still there?", authorOperatorId: null });
    expect(copies.at(-1)?.authorVisitorId).not.toBeNull();
    expect(
      (await readChat(server(), julien.cookie, dinghy.id, link.founderConversationId)).welcome,
    ).toEqual({ with: "workspace", name: "Acme", access });
  });

  test("its operator still replies in the welcome chat in text, and only there", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const [guest] = await owner
      .insert(visitor)
      .values({ workspaceId: acme.workspaceId, userId: "bea", name: "Bea" })
      .returning({ id: visitor.id });
    const [other] = await owner
      .insert(conversation)
      .values({ workspaceId: acme.workspaceId, visitorId: guest?.id ?? "" })
      .returning({ id: conversation.id });
    await endSubscription(acme.workspaceId);

    const answer = await reply(
      early,
      acme.cookie,
      acme.workspaceId,
      link.customerConversationId,
      "Paying soon",
    );
    expect(answer.status).toBe(201);
    expect((await messagesIn(dinghy.id, link.founderConversationId)).at(-1)).toMatchObject({
      body: "Paying soon",
      authorOperatorId: null,
    });

    const elsewhere = await reply(early, acme.cookie, acme.workspaceId, other?.id ?? "", "Hi Bea");
    expect(elsewhere.status).toBe(402);
    expect(await elsewhere.json()).toMatchObject({ error: { code: "read_only" } });
    // Text only: an upload stays refused before it is read.
    const image = await replyImage(
      early,
      acme.cookie,
      acme.workspaceId,
      link.customerConversationId,
    );
    expect(image.status).toBe(402);

    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, acme.workspaceId));
    const suspended = await reply(
      early,
      acme.cookie,
      acme.workspaceId,
      link.customerConversationId,
      "Hello?",
    );
    expect(suspended.status).toBe(403);
  });
});

describe("when the new workspace stops taking messages", () => {
  test.each([
    ["suspended", () => early, { suspendedAt: new Date() }, "suspended"],
    ["deleted", () => early, { deletedAt: new Date() }, "deleted"],
    ["suspended before payment", () => paying, { suspendedAt: new Date() }, "waiting_payment"],
  ] as const)(
    "Julien's reply still goes when it is %s, and is not copied",
    async (_reason, server, change, access) => {
      const acme = await signUp(server(), "Acme");
      const link = await linkOf(acme.workspaceId);
      await owner.update(workspace).set(change).where(eq(workspace.id, acme.workspaceId));
      const before = await messagesIn(acme.workspaceId, link.customerConversationId);
      expect(
        (await reply(server(), julien.cookie, dinghy.id, link.founderConversationId, "Hello?"))
          .status,
      ).toBe(201);
      expect(await messagesIn(acme.workspaceId, link.customerConversationId)).toHaveLength(
        before.length,
      );
      expect(
        (await readChat(server(), julien.cookie, dinghy.id, link.founderConversationId)).welcome,
      ).toEqual({ with: "workspace", name: "Acme", access });
    },
  );

  test("its deletion takes the link, and Dinghy keeps its side as history", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    await reply(early, acme.cookie, acme.workspaceId, link.customerConversationId, "Bye");
    await owner
      .update(workspace)
      .set({ deletedAt: new Date() })
      .where(eq(workspace.id, acme.workspaceId));
    await purgeDeletedWorkspaces(workerDb);
    expect(
      await owner
        .select()
        .from(welcomeLink)
        .where(eq(welcomeLink.customerWorkspaceId, acme.workspaceId)),
    ).toEqual([]);
    expect(await messagesIn(dinghy.id, link.founderConversationId)).toHaveLength(2);
    expect(
      (await readChat(early, julien.cookie, dinghy.id, link.founderConversationId)).welcome,
    ).toEqual({ with: "deleted" });
    expect(
      (await reply(early, julien.cookie, dinghy.id, link.founderConversationId, "Still here"))
        .status,
    ).toBe(201);
  });

  test("an export leaves the link out, and imports as plain history", async () => {
    const acme = await signUp(early);
    const parts: Uint8Array[] = [];
    for await (const part of exportArchive(db, store, acme.workspaceId)) parts.push(part);
    const archive = Buffer.concat(parts);
    expect(archive.toString("utf8")).not.toMatch(/welcome_?link|"welcome":/i);

    await owner
      .update(workspace)
      .set({ deletedAt: new Date() })
      .where(eq(workspace.id, acme.workspaceId));
    await purgeDeletedWorkspaces(workerDb);
    await importArchive(
      db,
      store,
      async function* () {
        yield archive;
      },
      { linkMembers: true },
    );
    const chats = await owner
      .select({ welcome: conversation.welcome })
      .from(conversation)
      .where(eq(conversation.workspaceId, acme.workspaceId));
    expect(chats).toEqual([{ welcome: false }]);
    expect(
      await owner
        .select()
        .from(welcomeLink)
        .where(eq(welcomeLink.customerWorkspaceId, acme.workspaceId)),
    ).toEqual([]);
  });
});

describe("the chat with Dinghy's team in the app", () => {
  interface SupportChat {
    chat: { key: string; token: string; isInInbox: boolean } | null;
  }
  const supportChat = async (server: App, cookie: string, workspaceId: string) => {
    const response = await request(server, "GET", inWorkspace(workspaceId, "/support-chat"), {
      cookie,
    });
    return { status: response.status, body: (await response.json()) as SupportChat };
  };

  /** The owner's token for Dinghy's widget, and calls to the widget API as the app makes them. */
  const inWidget = async (acme: Customer) => {
    const { body } = await supportChat(early, acme.cookie, acme.workspaceId);
    const authorization = `Bearer ${body.chat?.token}`;
    const base = `/v1/widget/${dinghy.publicKey}`;
    return {
      send: (text: string, clientId: string = randomUUID()) =>
        early.request(`${base}/messages`, {
          method: "POST",
          headers: { origin: PUBLIC_URL, authorization, "content-type": "application/json" },
          body: JSON.stringify({ clientId, body: text }),
        }),
      sendImage: () =>
        early.request(`${base}/uploads?clientId=${randomUUID()}`, {
          method: "POST",
          headers: { origin: PUBLIC_URL, authorization, "content-type": "image/png" },
          body: PNG as Uint8Array<ArrayBuffer>,
        }),
      read: async () => {
        const response = await early.request(`${base}/messages`, {
          headers: { "sec-fetch-site": "same-origin", authorization },
        });
        expect(response.status).toBe(200);
        return (await response.json()) as { messages: { body: string | null }[] };
      },
    };
  };
  /** Each message's text, and whether a visitor wrote it. */
  const linesOf = async (workspaceId: string, conversationId: string) =>
    (await messagesIn(workspaceId, conversationId))
      .filter((one) => one.kind !== "closed" && one.kind !== "reopened")
      .map((one) => [one.body, one.authorVisitorId !== null]);

  test("the owner goes on with the welcome chat, and both places show every message", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    await reply(
      early,
      acme.cookie,
      acme.workspaceId,
      link.customerConversationId,
      "From the inbox",
    );
    const { body } = await supportChat(early, acme.cookie, acme.workspaceId);
    expect(body.chat?.isInInbox).toBe(true);

    const widget = await inWidget(acme);
    expect((await widget.read()).messages.map((one) => one.body)).toEqual([
      WELCOME,
      "From the inbox",
    ]);
    const clientId = randomUUID();
    expect((await widget.send("From the widget", clientId)).status).toBe(201);
    // A retry writes nothing on either side.
    expect((await widget.send("From the widget", clientId)).status).toBe(200);
    await reply(early, julien.cookie, dinghy.id, link.founderConversationId, "Got both");

    expect(await linesOf(dinghy.id, link.founderConversationId)).toEqual([
      [WELCOME, false],
      ["From the inbox", true],
      ["From the widget", true],
      ["Got both", false],
    ]);
    expect(await linesOf(acme.workspaceId, link.customerConversationId)).toEqual([
      [WELCOME, true],
      ["From the inbox", false],
      ["From the widget", false],
      ["Got both", true],
    ]);
    // In the inbox it is the owner's own reply.
    const inInbox = await messagesIn(acme.workspaceId, link.customerConversationId);
    expect(inInbox.find((one) => one.body === "From the widget")?.authorOperatorId).toBe(
      acme.operatorId,
    );
  });

  test("the welcome chat keeps its contact, so no reply also goes by the widget's email", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    expect((await (await inWidget(acme)).send("Hello")).status).toBe(201);
    const [guest] = await owner
      .select({ name: visitor.name, email: visitor.email })
      .from(conversation)
      .innerJoin(visitor, eq(visitor.id, conversation.visitorId))
      .where(eq(conversation.id, link.founderConversationId));
    expect(guest).toEqual({ name: "Ana, Acme", email: null });
  });

  test("an image from the widget reaches the inbox as a file of that workspace", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    expect((await (await inWidget(acme)).sendImage()).status).toBe(201);
    const image = (await messagesIn(acme.workspaceId, link.customerConversationId)).at(-1);
    expect(image).toMatchObject({ kind: "image", authorOperatorId: acme.operatorId });
    const [file] = await owner
      .select({ storageKey: attachment.storageKey })
      .from(attachment)
      .where(eq(attachment.messageId, image?.id ?? ""));
    expect(file?.storageKey.startsWith(`${acme.workspaceId}/`)).toBe(true);
  });

  test("a check-in campaign reaches an active owner, and the inbox shows its question", async () => {
    const question = "How is it going so far?";
    const key = "check-in";
    const campaigns = inWorkspace(dinghy.id, `/campaigns/by-key/${key}`);
    const change = (method: "PUT" | "POST", path: string, body: object) =>
      request(early, method, path, { cookie: julien.cookie, body });
    const saved = await change("PUT", campaigns, {
      key,
      name: "Check-in",
      audience: {
        all: [
          { field: "firstSeenAt", op: "older_than", value: "2d" },
          { not: { field: "firstSeenAt", op: "older_than", value: "7d" } },
          { field: "attributes.hasChats", op: "eq", value: true },
        ],
      },
      trigger: { type: "match" },
      message: { body: question },
      presentation: { startConversation: "on_reply", show: "chat", ifConversationOpen: "hold" },
    });
    expect(saved.status).toBe(201);
    expect((await change("POST", `${campaigns}/resume`, {})).status).toBe(200);

    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const inFounderChat = eq(conversation.id, link.founderConversationId);
    const [chat] = await owner
      .update(conversation)
      .set({ status: "closed" })
      .where(inFounderChat)
      .returning({ visitorId: conversation.visitorId });
    const signedUp = (daysAgo: number) =>
      owner
        .update(visitor)
        .set({ createdAt: sql`now() - ${daysAgo} * interval '1 day'` })
        .where(eq(visitor.id, chat?.visitorId ?? ""));
    /** Opens the app, whose widget beats, and answers what waits for the owner. */
    const openApp = async () => {
      const { body } = await supportChat(early, acme.cookie, acme.workspaceId);
      const base = `/v1/widget/${dinghy.publicKey}`;
      const beat = await early.request(`${base}/beat`, {
        method: "POST",
        headers: { origin: PUBLIC_URL, "content-type": "text/plain" },
        body: JSON.stringify({ tab: "abcdefgh1234", page: PUBLIC_URL, token: body.chat?.token }),
      });
      expect(beat.status).toBe(200);
      const waiting = await early.request(`${base}/outbound-messages`, {
        headers: { "sec-fetch-site": "same-origin", authorization: `Bearer ${body.chat?.token}` },
      });
      const { outboundMessages } = (await waiting.json()) as {
        outboundMessages: { id: string; body: string }[];
      };
      return { outboundMessages, authorization: `Bearer ${body.chat?.token}`, base };
    };

    await signedUp(3);
    expect((await openApp()).outboundMessages).toEqual([]);
    const [guest] = await owner
      .insert(visitor)
      .values({ workspaceId: acme.workspaceId, userId: "shopper", name: "Shopper" })
      .returning({ id: visitor.id });
    await owner
      .insert(conversation)
      .values({ workspaceId: acme.workspaceId, visitorId: guest?.id ?? "" });
    await signedUp(1);
    expect((await openApp()).outboundMessages).toEqual([]);
    await signedUp(3);
    const { outboundMessages, authorization, base } = await openApp();
    expect(outboundMessages).toMatchObject([{ body: question }]);

    const answer = await early.request(`${base}/messages`, {
      method: "POST",
      headers: { origin: PUBLIC_URL, authorization, "content-type": "application/json" },
      body: JSON.stringify({
        clientId: randomUUID(),
        body: "Great so far",
        outboundIds: outboundMessages.map((one) => one.id),
      }),
    });
    expect(answer.status).toBe(201);
    expect(await linesOf(dinghy.id, link.founderConversationId)).toEqual([
      [WELCOME, false],
      [question, false],
      ["Great so far", true],
    ]);
    expect(await linesOf(acme.workspaceId, link.customerConversationId)).toEqual([
      [WELCOME, true],
      [question, true],
      ["Great so far", false],
    ]);
    expect((await openApp()).outboundMessages).toEqual([]);
    expect((await change("POST", `${campaigns}/end`, {})).status).toBe(200);
  });

  test("a message from the widget reopens the chat that the owner closed", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    await owner
      .update(conversation)
      .set({ status: "closed" })
      .where(eq(conversation.id, link.customerConversationId));
    expect((await (await inWidget(acme)).send("One more thing")).status).toBe(201);
    const [chat] = await owner
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, link.customerConversationId));
    expect(chat?.status).toBe("open");
  });

  test("an edit or a delete in the inbox reaches what the owner wrote in the widget", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const widget = await inWidget(acme);
    await widget.send("Helo");
    const written = (await messagesIn(acme.workspaceId, link.customerConversationId)).at(-1);
    const path = inWorkspace(
      acme.workspaceId,
      `/conversations/${link.customerConversationId}/messages/${written?.id}`,
    );
    const edited = await request(early, "PATCH", path, {
      cookie: acme.cookie,
      body: { body: "Hello" },
    });
    expect(edited.status).toBe(200);
    expect((await messagesIn(dinghy.id, link.founderConversationId)).at(-1)?.body).toBe("Hello");
    expect((await request(early, "DELETE", path, { cookie: acme.cookie })).status).toBe(200);
    expect(
      (await messagesIn(dinghy.id, link.founderConversationId)).at(-1)?.deletedAt,
    ).not.toBeNull();
  });

  test("messages that cross from the widget and the founder all go and are all copied", async () => {
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const widget = await inWidget(acme);
    const sent = await Promise.all(
      Array.from({ length: 8 }, (_, i) => [
        widget.send(`Ana ${i}`),
        reply(early, julien.cookie, dinghy.id, link.founderConversationId, `Julien ${i}`),
        reply(early, acme.cookie, acme.workspaceId, link.customerConversationId, `Inbox ${i}`),
      ]).flat(),
    );
    expect(sent.map((one) => one.status)).toEqual(sent.map(() => 201));
    expect(await linesOf(dinghy.id, link.founderConversationId)).toHaveLength(1 + 24);
    expect(await linesOf(acme.workspaceId, link.customerConversationId)).toHaveLength(1 + 24);
  });

  test("a teammate gets a chat of their own", async () => {
    const acme = await signUp(early, "Acme Support");
    const bo = await signedInOperator({
      app: early,
      auth,
      owner,
      name: "Bo",
      workspaceId: acme.workspaceId,
    });
    const { status, body } = await supportChat(early, bo.cookie, acme.workspaceId);
    expect(status).toBe(200);
    expect(body.chat).toMatchObject({ key: dinghy.publicKey, isInInbox: false });
    expect(
      await verifyHostToken(body.chat?.token ?? "", dinghy.signingSecret, dinghy.publicKey),
    ).toMatchObject({
      userId: bo.id,
      name: "Bo",
      email: bo.email,
      attributes: { company: "Acme Support", role: "owner" },
    });
    // The answer never holds the secret that signs the token.
    expect(JSON.stringify(body)).not.toContain(dinghy.signingSecret);
  });

  test("opens from the app, whose browser sends no Origin with a read", async () => {
    const acme = await signUp(early);
    const { body } = await supportChat(early, acme.cookie, acme.workspaceId);
    const statusOf = async (headers: Record<string, string>) => {
      const response = await early.request(`/v1/widget/${dinghy.publicKey}/me`, {
        headers: { authorization: `Bearer ${body.chat?.token}`, ...headers },
      });
      return response.status;
    };
    expect(await statusOf({ "sec-fetch-site": "same-origin" })).toBe(200);
    expect(await statusOf({ "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await statusOf({})).toBe(403);
  });

  test("is off until Dinghy's workspace allows the app as a site", async () => {
    const acme = await signUp(early);
    const allow = (allowedOrigins: string[]) =>
      owner.update(workspace).set({ allowedOrigins }).where(eq(workspace.id, dinghy.id));
    await allow(["https://dinghy.chat"]);
    try {
      const { status, body } = await supportChat(early, acme.cookie, acme.workspaceId);
      expect(status).toBe(200);
      expect(body).toEqual({ chat: null });
    } finally {
      await allow([PUBLIC_URL]);
    }
  });
});

describe("the account behind a chat with Dinghy's team", () => {
  /** A server whose settings name a new key of Dinghy's workspace, and another key of it. */
  async function supportServer() {
    const newKey = async (workspaceId: string, cookie: string) => {
      const made = await request(early, "POST", inWorkspace(workspaceId, "/api-keys"), {
        cookie,
        body: { name: "Support drafts" },
      });
      return (await made.json()) as { id: string; token: string };
    };
    const key = await newKey(dinghy.id, julien.cookie);
    const server = createApp({
      ...shared,
      cloud: { welcome: settings, supportApiKeyId: key.id, billing: stripe.billing },
    });
    const read = async (chatId: string, token = key.token, workspaceId = dinghy.id) => {
      const path = inWorkspace(workspaceId, `/conversations/${chatId}/support-account`);
      const response = await withKey(server, token, "GET", path);
      return { status: response.status, body: await response.json() };
    };
    return { server, read, newKey };
  }

  const turnOn = (workspaceId: string) =>
    owner
      .update(workspace)
      .set({ active: true, waitingSince: null })
      .where(eq(workspace.id, workspaceId));

  /** A chat in Dinghy's workspace, from a visitor with this user ID, or from a browser. */
  async function chatFrom(userId: string | null) {
    const [guest] = await owner
      .insert(visitor)
      .values({
        workspaceId: dinghy.id,
        ...(userId === null ? { tokenHash: randomUUID() } : { userId }),
      })
      .returning({ id: visitor.id });
    const visitorId = guest?.id ?? "";
    const [chat] = await owner
      .insert(conversation)
      .values({ workspaceId: dinghy.id, visitorId })
      .returning({ id: conversation.id });
    return chat?.id ?? "";
  }

  test("a welcome chat names its one workspace, with the plan and the trial's end", async () => {
    const { read } = await supportServer();
    const acme = await signUp(early, "Acme");
    const trialEndsAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await owner.insert(subscription).values({
      workspaceId: acme.workspaceId,
      stripeCustomerId: `cus_${randomUUID()}`,
      plan: "plus",
      status: "trialing",
      activatedAt: new Date(),
      trialEndsAt,
    });
    await turnOn(acme.workspaceId);
    const link = await linkOf(acme.workspaceId);
    expect(await read(link.founderConversationId)).toEqual({
      status: 200,
      body: {
        workspaces: [
          {
            id: acme.workspaceId,
            name: "Acme",
            plan: "plus",
            billing: "trial",
            trialEndsAt: trialEndsAt.toISOString(),
            role: null,
          },
        ],
      },
    });
  });

  test("a signed-in operator's chat names all of their workspaces, and no deleted one", async () => {
    const { read } = await supportServer();
    const bo = await signedInOperator({ app: early, auth, owner, name: "Bo" });
    const ids: string[] = [];
    for (const [name, role] of [
      ["First", "owner"],
      ["Second", "member"],
      ["Gone", "owner"],
    ] as const) {
      const made = await createWorkspace(db, name, []);
      ids.push(made.id);
      await owner.insert(workspaceMember).values({ workspaceId: made.id, operatorId: bo.id, role });
    }
    await owner
      .update(workspace)
      .set({ deletedAt: new Date() })
      .where(eq(workspace.id, ids[2] ?? ""));
    const { status, body } = await read(await chatFrom(bo.id));
    expect(status).toBe(200);
    const { workspaces } = body as { workspaces: { id: string; name: string; role: string }[] };
    expect(workspaces.map((one) => one.id)).toEqual(ids.slice(0, 2).toSorted());
    expect(workspaces.map((one) => [one.name, one.role]).sort()).toEqual([
      ["First", "owner"],
      ["Second", "member"],
    ]);
  });

  test("a visitor who is not signed in to the app has none", async () => {
    const { read } = await supportServer();
    for (const userId of [null, `customer-${randomUUID()}`]) {
      const chat = await chatFrom(userId);
      expect(await read(chat)).toEqual({ status: 200, body: { workspaces: [] } });
    }
  });

  test("only the key in the settings reads it, and only in Dinghy's workspace", async () => {
    const { server, read, newKey } = await supportServer();
    const acme = await signUp(early);
    const link = await linkOf(acme.workspaceId);
    const second = await newKey(dinghy.id, julien.cookie);
    const theirs = await newKey(acme.workspaceId, acme.cookie);
    await turnOn(acme.workspaceId);
    const chat = link.founderConversationId;
    expect((await read(chat, second.token)).status).toBe(404);
    expect((await read(chat, theirs.token)).status).toBe(404);
    const own = await read(link.customerConversationId, theirs.token, acme.workspaceId);
    expect(own.status).toBe(404);
    expect((await read(link.customerConversationId)).status).toBe(404);
    const path = inWorkspace(dinghy.id, `/conversations/${chat}/support-account`);
    expect((await request(server, "GET", path, { cookie: julien.cookie })).status).toBe(404);
    // Without the setting there is no such route.
    expect((await request(early, "GET", path, { cookie: julien.cookie })).status).toBe(404);
  });
});
