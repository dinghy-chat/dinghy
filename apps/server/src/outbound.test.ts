import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { hostToken } from "../test/host-tokens.ts";
import { setReplyMode } from "../test/keys.ts";
import { captureWakes } from "../test/live.ts";
import { untilWaiting } from "../test/locks.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator, callTool, fromOwnAddress, withKey } from "../test/requests.ts";
import { readStream } from "../test/sse.ts";
import { SITE, visitorStarts } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import {
  apiKey,
  conversation,
  event,
  message,
  outboundMessage,
  visitor,
  webhook,
  webhookDelivery,
  workspace,
} from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { noLive, OPERATORS } from "./live.ts";
import { expireOutbound, runDueOutbound } from "./outbound.ts";
import { materializeOutbound } from "./outbound-delivery.ts";
import { decide } from "./outbound-rules.ts";
import { fanOutWebhooksOne, webhookData } from "./webhooks.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const logger = pino({ level: "silent" });

let database: TestDatabase;
let db: Database;
let workerDb: Database;
let owner: Database;
let app: App;
let space: NewWorkspace;
let boss: { id: string; cookie: string };
let bot: { id: string; token: string };

const inSpace = (path: string) => `/v1/operator/workspaces/${space.id}${path}`;

interface View {
  id: string;
  status: string;
  visitorId: string;
  conversationId: string | null;
}

/** A send as the key, with a fresh client ID unless the test supplies one. */
async function send(body: Record<string, unknown>) {
  const response = await withKey(app, bot.token, "POST", inSpace("/outbound-messages"), {
    clientId: randomUUID(),
    ...body,
  });
  const json = (await response.json()) as { outboundMessage: View; error?: { code: string } };
  return { status: response.status, ...json };
}

/** A widget request as this visitor's tab. */
async function widget(token: string, method: string, path: string, body?: unknown) {
  const response = await app.request(`/v1/widget/${space.publicKey}${path}`, {
    method,
    headers: {
      origin: SITE,
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

const waiting = async (token: string) =>
  (await widget(token, "GET", "/outbound-messages")).json.outboundMessages as {
    id: string;
    body: string;
    authorName: string | null;
    read: boolean;
  }[];

const answer = (token: string, body: string, outboundIds: string[], extra = {}) =>
  widget(token, "POST", "/messages", { clientId: randomUUID(), body, outboundIds, ...extra });

const rowOf = async (id: string) =>
  (await owner.select().from(outboundMessage).where(eq(outboundMessage.id, id)))[0];

const conversationsOf = (visitorId: string) =>
  owner.select().from(conversation).where(eq(conversation.visitorId, visitorId));

/** A signed-in user's ID, new for each test. */
const userId = () => `user-${randomUUID()}`;

/**
 * Runs `waiter` while another transaction holds the workspace lock and has made `change`, which
 * commits after `waiter` read its rows and waits for the lock.
 */
async function whileLocked<T>(
  change: (tx: Transaction) => Promise<unknown>,
  waiter: () => Promise<T>,
  count = 1,
) {
  const { started } = await owner.transaction(async (tx) => {
    await tx.execute(sql`select id from workspace where id = ${space.id} for no key update`);
    await change(tx);
    const started = waiter();
    await untilWaiting(owner, count);
    return { started };
  });
  return started;
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  workerDb = database.connect("worker", 5).db;
  owner = database.connect("migrator").db;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  app = createApp({ db, logger, auth, checks: { postgres: ok, valkey: ok } });
  space = await createWorkspace(db, "Shipmail", [SITE]);
  boss = await signedInOperator({
    app,
    auth,
    owner,
    workspaceId: space.id,
    name: "Julien Coulaud",
    email: "julien@shipmail.example",
  });
  const made = await asOperator(app, boss.cookie, "POST", inSpace("/api-keys"), {
    name: "Welcome bot",
    replyMode: "send",
    permissions: ["send_as_member"],
  });
  bot = (await made.json()) as { id: string; token: string };
}, 30_000);

beforeEach(async () => {
  await setReplyMode(owner, bot.id, "send");
  await owner
    .update(apiKey)
    .set({ permissions: ["send_as_member"] })
    .where(eq(apiKey.id, bot.id));
  await owner.update(workspace).set({ botsPausedAt: null }).where(eq(workspace.id, space.id));
});

afterAll(async () => {
  await database.drop();
});

describe("a send", () => {
  test("waits on a new contact, with no conversation, until the visitor answers", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user, name: "Ada Lovelace", email: "ada@example.com" },
      sender: { email: "julien@shipmail.example" },
      body: "Welcome to Shipmail!",
      dedupeKey: "welcome",
    });
    expect(sent.status).toBe(201);
    expect(sent.outboundMessage).toMatchObject({
      status: "sent",
      statusReason: null,
      conversationId: null,
      sender: { operatorId: boss.id, name: "Julien Coulaud" },
    });
    const [contact] = await owner.select().from(visitor).where(eq(visitor.userId, user));
    expect(contact).toMatchObject({ name: "Ada Lovelace", email: "ada@example.com" });
    expect(await conversationsOf(sent.outboundMessage.visitorId)).toEqual([]);
    // The same `dedupeKey` answers the first message, and makes no second one.
    const again = await send({
      visitor: { userId: user },
      body: "Welcome again",
      dedupeKey: "welcome",
    });
    expect(again.status).toBe(200);
    expect(again.outboundMessage.id).toBe(sent.outboundMessage.id);
  });

  test("a retry with the same client ID answers the first result", async () => {
    const clientId = randomUUID();
    const body = { clientId, visitor: { userId: userId() }, body: "Hello" };
    const first = await send(body);
    const second = await send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.outboundMessage.id).toBe(first.outboundMessage.id);
  });

  test("a retry after the absolute expiry still returns the first message", async () => {
    const expiry = Date.now() + 60_000;
    const body = {
      clientId: randomUUID(),
      visitor: { userId: userId() },
      body: "Short",
      expiresAt: new Date(expiry).toISOString(),
    };
    const first = await send(body);
    expect(first.status).toBe(201);
    vi.useFakeTimers({ toFake: ["Date"], now: expiry + 1 });
    try {
      const retry = await send(body);
      expect(retry.status).toBe(200);
      expect(retry.outboundMessage.id).toBe(first.outboundMessage.id);
      expect((await send({ ...body, clientId: randomUUID() })).status).toBe(400);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a removal immediately after commit cannot take away the send response", async () => {
    // One connection puts the removal ahead of any query the send makes after the wake.
    const single = database.connect("app", 1).db;
    let removal: Promise<unknown> | undefined;
    const server = createApp({
      db: single,
      logger,
      auth: createAuth({ db: single, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
      checks: { postgres: async () => {}, valkey: async () => {} },
      live: {
        ...noLive,
        tellVisitor(workspaceId, visitorId) {
          removal = withWorkspace(single, workspaceId, (tx) =>
            tx
              .delete(outboundMessage)
              .where(
                and(
                  eq(outboundMessage.workspaceId, workspaceId),
                  eq(outboundMessage.visitorId, visitorId),
                ),
              )
              .returning({ id: outboundMessage.id }),
          );
        },
      },
    });
    const result = await withKey(server, bot.token, "POST", inSpace("/outbound-messages"), {
      clientId: randomUUID(),
      visitor: { userId: userId() },
      body: "Before removal",
    });
    const removed = await removal;
    expect(result.status).toBe(201);
    const { outboundMessage: sent } = (await result.json()) as { outboundMessage: View };
    expect(removed).toEqual([{ id: sent.id }]);
  });

  test("names what to change when it cannot go", async () => {
    await setReplyMode(owner, bot.id, "draft");
    expect((await send({ visitor: { userId: userId() }, body: "Hi" })).error?.code).toBe(
      "send_mode_required",
    );
    await setReplyMode(owner, bot.id, "send");
    await owner.update(apiKey).set({ permissions: [] }).where(eq(apiKey.id, bot.id));
    const asMember = await send({
      visitor: { userId: userId() },
      sender: { operatorId: boss.id },
      body: "Hi",
    });
    expect([asMember.status, asMember.error?.code]).toEqual([403, "send_as_member_required"]);
    await owner
      .update(workspace)
      .set({ botsPausedAt: new Date() })
      .where(eq(workspace.id, space.id));
    const paused = await send({ visitor: { userId: userId() }, body: "Hi" });
    expect([paused.status, paused.error?.code]).toEqual([409, "bots_paused"]);
    // A scheduled message waits for the resume instead.
    expect((await send({ visitor: { userId: userId() }, body: "Hi", delay: "1h" })).status).toBe(
      201,
    );
  });

  test("read messages that the visitor did not answer do not count toward the limit", async () => {
    const user = userId();
    for (let index = 0; index < 5; index++) {
      await send({ visitor: { userId: user }, body: `Read ${index}` });
    }
    const token = await hostToken(space, user);
    for (const one of await waiting(token)) {
      await widget(token, "POST", `/outbound-messages/${one.id}/read`);
    }
    expect((await send({ visitor: { userId: user }, body: "One more" })).status).toBe(201);
  });

  test("a retry that races the first send answers its result", async () => {
    const body = { clientId: randomUUID(), visitor: { userId: userId() }, body: "Raced" };
    // All three pass the first lookup while the lock is held, then take turns.
    const answers = await whileLocked(
      async () => {},
      () => Promise.all([send(body), send(body), send(body)]),
      3,
    );
    expect(new Set(answers.map((one) => one.outboundMessage.id)).size).toBe(1);
    expect(answers.map((one) => one.status).sort()).toEqual([200, 200, 201]);
  });

  test("a page cursor must have a year Postgres accepts", async () => {
    const page = (year: string) =>
      withKey(
        app,
        bot.token,
        "GET",
        inSpace(`/outbound-messages?cursor=${year}-01-01T00:00:00.000000Z,${randomUUID()}`),
      );
    expect((await page("0000")).status).toBe(400);
    expect((await page("0001")).status).toBe(200);
  });

  test("the list's next page keeps rows that share a millisecond", async () => {
    const user = userId();
    const older = await send({ visitor: { userId: user }, body: "Older" });
    const newer = await send({ visitor: { userId: user }, body: "Newer" });
    const at = (id: string, time: string) =>
      owner.execute(sql`update outbound_message set created_at = ${time} where id = ${id}`);
    await at(older.outboundMessage.id, "2026-01-01T00:00:00.000100Z");
    await at(newer.outboundMessage.id, "2026-01-01T00:00:00.000200Z");
    const list = async (query: string) =>
      (await (
        await withKey(app, bot.token, "GET", inSpace(`/outbound-messages?${query}`))
      ).json()) as { outboundMessages: View[]; next: string | null };
    const visitorId = older.outboundMessage.visitorId;
    const first = await list(`visitorId=${visitorId}&limit=1`);
    expect(first.outboundMessages.map((one) => one.id)).toEqual([newer.outboundMessage.id]);
    const second = await list(
      `visitorId=${visitorId}&limit=1&cursor=${encodeURIComponent(first.next ?? "")}`,
    );
    expect(second.outboundMessages.map((one) => one.id)).toEqual([older.outboundMessage.id]);
  });

  test("email needs the key's permission, and a member by hand needs none", async () => {
    const email = { visitor: { userId: userId() }, body: "By email", sendEmail: true };
    const refused = await send(email);
    expect([refused.status, refused.error?.code]).toEqual([403, "send_email_required"]);
    await owner
      .update(apiKey)
      .set({ permissions: ["send_email"] })
      .where(eq(apiKey.id, bot.id));
    expect((await send(email)).status).toBe(201);
    const byHand = await asOperator(app, boss.cookie, "POST", inSpace("/outbound-messages"), {
      clientId: randomUUID(),
      ...email,
    });
    expect(byHand.status).toBe(201);
  });

  test("a sixth waiting message for one visitor is refused", async () => {
    const user = userId();
    for (let index = 0; index < 5; index++) {
      expect((await send({ visitor: { userId: user }, body: `Note ${index}` })).status).toBe(201);
    }
    const sixth = await send({ visitor: { userId: user }, body: "One too many" });
    expect([sixth.status, sixth.error?.code]).toEqual([429, "too_many_waiting"]);
  });

  test("a blocked visitor gets none, and a block forgets their messages", async () => {
    // Signed in, so the block leaves no address that would refuse the next tests' visitors.
    const user = userId();
    const started = await answer(await hostToken(space, user), "Hello", []);
    const conversationId = started.json.conversationId as string;
    const [person] = await owner.select().from(visitor).where(eq(visitor.userId, user));
    const visitorId = person?.id ?? "";
    const waits = await send({ visitor: { id: visitorId }, body: "Later", delay: "1h" });
    await asOperator(app, boss.cookie, "POST", inSpace(`/conversations/${conversationId}/block`));
    expect(await rowOf(waits.outboundMessage.id)).toBeUndefined();
    const refused = await send({ visitor: { id: visitorId }, body: "Hi" });
    expect([refused.status, refused.error?.code]).toEqual([403, "blocked"]);
  });
});

describe("the widget", () => {
  test("shows the message, records the read, and puts it before the answer", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user },
      sender: { operatorId: boss.id },
      body: "Stuck on DNS? Ask me here.",
    });
    const token = await hostToken(space, user);
    const [shown] = await waiting(token);
    expect(shown).toMatchObject({ id: sent.outboundMessage.id, authorName: "Julien", read: false });
    expect((await rowOf(sent.outboundMessage.id))?.status).toBe("delivered");
    expect((await widget(token, "POST", `/outbound-messages/${shown?.id}/read`)).status).toBe(200);
    const replied = await answer(token, "Yes, the SPF record", [sent.outboundMessage.id]);
    expect(replied.status).toBe(201);
    const row = await rowOf(sent.outboundMessage.id);
    expect(row).toMatchObject({ status: "replied" });
    const [started] = await conversationsOf(sent.outboundMessage.visitorId);
    // The team started it, and the member it showed as handles it now.
    expect(started).toMatchObject({ startedBy: "team", assigneeOperatorId: boss.id });
    expect(started?.humanSince).not.toBeNull();
    const lines = await owner
      .select({ body: message.body, clientId: message.clientId })
      .from(message)
      .where(eq(message.conversationId, started?.id ?? ""))
      .orderBy(message.seq);
    expect(lines).toEqual([
      { body: "Stuck on DNS? Ask me here.", clientId: `outbound:${sent.outboundMessage.id}` },
      { body: "Yes, the SPF record", clientId: expect.any(String) },
    ]);
  });

  test("the first read clears the unread email deadline", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "Email if unread" });
    const { id } = sent.outboundMessage;
    const deadline = new Date(Date.now() + 60_000);
    await owner
      .update(outboundMessage)
      .set({ emailIfUnreadAt: deadline, dueAt: deadline })
      .where(eq(outboundMessage.id, id));
    const token = await hostToken(space, user);
    await waiting(token);
    expect((await widget(token, "POST", `/outbound-messages/${id}/read`)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ status: "read", dueAt: null });
  });

  test("an answer that names a message whose read failed still puts it first", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "Shown, read lost" });
    const token = await hostToken(space, user);
    await waiting(token);
    const replied = await answer(token, "Yes", [sent.outboundMessage.id]);
    expect(replied.json.conversationStarted).toBe(true);
    const row = await rowOf(sent.outboundMessage.id);
    expect(row?.status).toBe("replied");
    const lines = await owner
      .select({ body: message.body })
      .from(message)
      .where(eq(message.conversationId, row?.conversationId ?? ""))
      .orderBy(message.seq);
    expect(lines).toEqual([{ body: "Shown, read lost" }, { body: "Yes" }]);
  });

  test("a value button of an ended message answers with what the visitor typed", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user },
      body: "Want a call?",
      buttons: [{ label: "Yes, please", value: "yes" }],
    });
    const { id } = sent.outboundMessage;
    const token = await hostToken(space, user);
    await waiting(token);
    await withKey(app, bot.token, "POST", inSpace(`/outbound-messages/${id}/cancel`));
    const replied = await answer(token, "Typed instead", [], {
      button: { outboundMessageId: id, index: 0 },
    });
    expect(replied.json).toMatchObject({ body: "Typed instead", button: null });
  });

  test("an answer names every message the visitor read, beyond the waiting limit", async () => {
    const user = userId();
    const token = await hostToken(space, user);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const sent = await send({ visitor: { userId: user }, body: `Message ${i + 1}` });
      const { id } = sent.outboundMessage;
      ids.push(id);
      expect((await widget(token, "POST", `/outbound-messages/${id}/read`)).status).toBe(200);
    }
    const replied = await answer(token, "Hello", ids);
    expect(replied.status).toBe(201);
    for (const id of ids) expect((await rowOf(id))?.status).toBe("replied");
  });

  test("a stale tab cannot put a cancelled message in the conversation", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "Soon cancelled" });
    const { id } = sent.outboundMessage;
    const token = await hostToken(space, user);
    await waiting(token);
    await withKey(app, bot.token, "POST", inSpace(`/outbound-messages/${id}/cancel`));
    expect((await widget(token, "POST", `/outbound-messages/${id}/read`)).status).toBe(404);
    await answer(token, "Hello", [id]);
    const [started] = await conversationsOf(sent.outboundMessage.visitorId);
    const bodies = await owner
      .select({ body: message.body })
      .from(message)
      .where(eq(message.conversationId, started?.id ?? ""));
    expect(bodies).toEqual([{ body: "Hello" }]);
  });

  test("another visitor's widget cannot read or answer with someone else's message", async () => {
    const sent = await send({ visitor: { userId: userId() }, body: "Private" });
    const stranger = await hostToken(space, userId());
    const read = await widget(
      stranger,
      "POST",
      `/outbound-messages/${sent.outboundMessage.id}/read`,
    );
    expect(read.status).toBe(404);
    expect((await answer(stranger, "Mine?", [sent.outboundMessage.id])).status).toBe(201);
    expect((await rowOf(sent.outboundMessage.id))?.conversationId).toBeNull();
  });

  test("two tabs read the same message while the visitor answers from both", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "One copy only" });
    const id = sent.outboundMessage.id;
    const token = await hostToken(space, user);
    await waiting(token);
    const readsFromTabs = await Promise.all([
      widget(token, "POST", `/outbound-messages/${id}/read`),
      widget(token, "POST", `/outbound-messages/${id}/read`),
    ]);
    expect(readsFromTabs.map((one) => one.status)).toEqual([200, 200]);
    const [first, second, read] = await Promise.all([
      answer(token, "From the first tab", [id]),
      answer(token, "From the second tab", [id]),
      widget(token, "POST", `/outbound-messages/${id}/read`),
    ]);
    expect([first.status, second.status]).toEqual([201, 201]);
    // A read that comes after the answer finds the message replied.
    expect([200, 404]).toContain(read.status);
    const lines = await owner
      .select({ body: message.body })
      .from(message)
      .innerJoin(
        conversation,
        and(
          eq(conversation.workspaceId, message.workspaceId),
          eq(conversation.id, message.conversationId),
        ),
      )
      .where(eq(conversation.visitorId, sent.outboundMessage.visitorId))
      .orderBy(message.seq);
    expect(lines[0]).toEqual({ body: "One copy only" });
    expect(
      lines
        .slice(1)
        .map((one) => one.body)
        .sort(),
    ).toEqual(["From the first tab", "From the second tab"]);
    const reads = await owner
      .select({ payload: event.payload })
      .from(event)
      .where(and(eq(event.workspaceId, space.id), eq(event.kind, "outbound_message.read")));
    expect(reads.filter((one) => JSON.stringify(one.payload).includes(id))).toHaveLength(1);
    expect((await rowOf(id))?.status).toBe("replied");
  });

  test("buttons answer with a value, dismiss, or open a page", async () => {
    const user = userId();
    const buttons = [
      { label: "Yes, please", value: "yes" },
      { label: "I'm fine", dismiss: true },
      { label: "Read the guide", url: "https://example.com/dns" },
    ];
    const asked = await send({ visitor: { userId: user }, body: "Check your DNS?", buttons });
    const dismissed = await send({ visitor: { userId: user }, body: "Another?", buttons });
    const token = await hostToken(space, user);
    await waiting(token);
    const click = await widget(
      token,
      "POST",
      `/outbound-messages/${asked.outboundMessage.id}/click`,
      {
        button: 2,
      },
    );
    expect(click.status).toBe(200);
    // A dismiss only takes a dismiss button.
    const wrong = await widget(
      token,
      "POST",
      `/outbound-messages/${dismissed.outboundMessage.id}/dismiss`,
      {
        button: 0,
      },
    );
    expect(wrong.status).toBe(404);
    await widget(token, "POST", `/outbound-messages/${dismissed.outboundMessage.id}/dismiss`, {
      button: 1,
    });
    expect(await rowOf(dismissed.outboundMessage.id)).toMatchObject({ status: "dismissed" });
    expect((await rowOf(dismissed.outboundMessage.id))?.conversationId).toBeNull();
    const replied = await answer(token, "ignored", [], {
      button: { outboundMessageId: asked.outboundMessage.id, index: 0 },
    });
    expect(replied.json).toMatchObject({
      body: "Yes, please",
      button: { value: "yes", label: "Yes, please" },
    });
    const after = await rowOf(asked.outboundMessage.id);
    expect(after?.status).toBe("replied");
    expect(after?.chosenButton).toEqual({ value: "yes", label: "Yes, please" });
    const clicks = await owner
      .select({ payload: event.payload })
      .from(event)
      .where(and(eq(event.workspaceId, space.id), eq(event.kind, "outbound_message.clicked")));
    expect(
      clicks.filter((one) => JSON.stringify(one.payload).includes(asked.outboundMessage.id)),
    ).toHaveLength(1);
  });
});

describe("a send's metadata and expiresIn, and the list's filters", () => {
  const list = async (query: string) => {
    const response = await withKey(app, bot.token, "GET", inSpace(`/outbound-messages?${query}`));
    const { outboundMessages } = (await response.json()) as { outboundMessages: View[] };
    return outboundMessages.map((one) => one.id);
  };

  test("metadata comes back on the message and never reaches the visitor", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user },
      body: "Your order shipped",
      metadata: { orderId: "order-1042" },
    });
    expect(sent.outboundMessage).toMatchObject({ metadata: { orderId: "order-1042" } });
    const shown = await waiting(await hostToken(space, user));
    expect(shown.map((one) => one.id)).toEqual([sent.outboundMessage.id]);
    expect(JSON.stringify(shown)).not.toContain("order-1042");
    const keys = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`k${index}`, "v"]));
    expect(
      (await send({ visitor: { userId: user }, body: "Too many", metadata: keys })).status,
    ).toBe(400);
  });

  test("expiresIn counts from the send time, and does not go with expiresAt", async () => {
    const visitor = { userId: userId() };
    const sent = await send({ visitor, body: "Soon", delay: "1h", expiresIn: "2h" });
    const row = await rowOf(sent.outboundMessage.id);
    expect((row?.expiresAt?.getTime() ?? 0) - (row?.sendAt.getTime() ?? 0)).toBe(2 * 3_600_000);
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    expect((await send({ visitor, body: "Both", expiresAt, expiresIn: "2h" })).status).toBe(400);
  });

  test("the list filters by user ID and by dedupe key", async () => {
    const user = userId();
    const mine = await send({ visitor: { userId: user }, body: "Mine", dedupeKey: "invoice-7" });
    const other = await send({
      visitor: { userId: userId() },
      body: "Other",
      dedupeKey: "invoice-7",
    });
    expect(await list(`userId=${user}`)).toEqual([mine.outboundMessage.id]);
    expect(await list("dedupeKey=invoice-7")).toEqual([
      other.outboundMessage.id,
      mine.outboundMessage.id,
    ]);
    expect(await list(`userId=${user}&dedupeKey=invoice-8`)).toEqual([]);
  });
});

describe("a typed answer after a link", () => {
  test("carries no button, even though the visitor opened a link button first", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user },
      body: "Compare the plans?",
      buttons: [{ label: "See plans", url: "https://example.com/plans", value: "plans" }],
    });
    const { id } = sent.outboundMessage;
    const token = await hostToken(space, user);
    await waiting(token);
    await widget(token, "POST", `/outbound-messages/${id}/click`, { button: 0 });
    expect((await rowOf(id))?.chosenButton).toMatchObject({ value: "plans" });
    await answer(token, "No thanks", [id]);
    expect(await rowOf(id)).toMatchObject({ status: "replied", chosenButton: null });
  });
});

describe("a change that commits while another waits for the lock", () => {
  test("a fetch that waited sees the cancel, and shows nothing", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "Cancelled meanwhile" });
    const { id } = sent.outboundMessage;
    const token = await hostToken(space, user);
    const shown = await whileLocked(
      (tx) =>
        tx
          .update(outboundMessage)
          .set({ status: "cancelled", statusReason: "cancelled_by_request" })
          .where(eq(outboundMessage.id, id)),
      () => waiting(token),
    );
    expect(shown).toEqual([]);
    expect((await rowOf(id))?.status).toBe("cancelled");
  });
});

describe("a delete", () => {
  test("of a conversation ends its waiting messages, so they never show again", async () => {
    const { visitorId, token, conversationId } = await visitorStarts(app, space.publicKey, "Hi");
    const join = await send({
      visitor: { id: visitorId },
      body: "Joined",
      ifConversationOpen: "join",
      dedupeKey: "deleted-once",
    });
    await waiting(token);
    expect((await rowOf(join.outboundMessage.id))?.conversationId).toBe(conversationId);
    const deleted = await asOperator(
      app,
      boss.cookie,
      "DELETE",
      inSpace(`/conversations/${conversationId}`),
    );
    expect(deleted.status).toBe(200);
    expect(await waiting(token)).toEqual([]);
    expect(await rowOf(join.outboundMessage.id)).toMatchObject({
      status: "cancelled",
      statusReason: "conversation_deleted",
      body: null,
    });
    // Its `dedupeKey` is free again, as after any cancel.
    const again = await send({
      visitor: { id: visitorId },
      body: "Again",
      dedupeKey: "deleted-once",
    });
    expect(again.status).toBe(201);
  });

  test("of its message removes the outbound message's text", async () => {
    const sent = await send({
      visitor: { userId: userId() },
      body: "Deleted later",
      startConversation: "now",
    });
    const row = await rowOf(sent.outboundMessage.id);
    const deleted = await asOperator(
      app,
      boss.cookie,
      "DELETE",
      inSpace(`/conversations/${row?.conversationId}/messages/${row?.messageId}`),
    );
    expect(deleted.status).toBe(200);
    expect((await rowOf(sent.outboundMessage.id))?.body).toBeNull();
  });
});

describe("an answer", () => {
  test("assigns the member who sent one of its messages, not a team message after it", async () => {
    const user = userId();
    const byMember = await send({
      visitor: { userId: user },
      sender: { operatorId: boss.id },
      body: "From Julien",
    });
    const byTeam = await send({
      visitor: { userId: user },
      sender: "team",
      assignOnReply: true,
      body: "From the team",
    });
    const token = await hostToken(space, user);
    await waiting(token);
    await answer(token, "Hi both", [byMember.outboundMessage.id, byTeam.outboundMessage.id]);
    const [started] = await conversationsOf(byMember.outboundMessage.visitorId);
    expect(started?.assigneeOperatorId).toBe(boss.id);
  });

  test("to a message that started the conversation sends conversation.created once", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "First words" });
    const now = await send({
      visitor: { userId: userId() },
      body: "Started now",
      startConversation: "now",
    });
    const token = await hostToken(space, user);
    await waiting(token);
    await answer(token, "Hello", [sent.outboundMessage.id]);
    for (const id of [sent.outboundMessage.id, now.outboundMessage.id]) {
      const conversationId = (await rowOf(id))?.conversationId ?? "";
      const created = await owner
        .select({ id: event.seq })
        .from(event)
        .where(
          and(
            eq(event.workspaceId, space.id),
            eq(event.kind, "message.created"),
            sql`${event.payload}->>'conversationId' = ${conversationId}`,
            sql`(${event.payload}->>'conversationCreated')::boolean`,
          ),
        );
      expect(created).toHaveLength(1);
    }
  });
});

describe("buttons in a conversation", () => {
  test("come with the message, and a value button answers there", async () => {
    const user = userId();
    const buttons = [
      { label: "Send the list", value: "list" },
      { label: "No thanks", dismiss: true },
    ];
    const sent = await send({
      visitor: { userId: user },
      body: "Your import finished. Want the list?",
      buttons,
      startConversation: "now",
    });
    const token = await hostToken(space, user);
    const history = (await widget(token, "GET", "/messages")).json.messages as {
      outboundId: string | null;
      buttons: unknown[];
    }[];
    expect(history.find((one) => one.outboundId === sent.outboundMessage.id)?.buttons).toEqual(
      buttons,
    );
    const replied = await answer(token, "ignored", [], {
      button: { outboundMessageId: sent.outboundMessage.id, index: 0 },
    });
    expect(replied.json).toMatchObject({
      body: "Send the list",
      button: { value: "list", label: "Send the list" },
    });
    expect(await rowOf(sent.outboundMessage.id)).toMatchObject({ status: "replied" });
  });

  test("a dismissed message keeps no buttons after a reload", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user },
      body: "Want a tour?",
      buttons: [{ label: "No thanks", dismiss: true }],
      startConversation: "now",
    });
    const token = await hostToken(space, user);
    const dismissed = await widget(
      token,
      "POST",
      `/outbound-messages/${sent.outboundMessage.id}/dismiss`,
      { button: 0 },
    );
    expect(dismissed.status).toBe(200);
    const history = (await widget(token, "GET", "/messages")).json.messages as {
      outboundId: string | null;
      buttons: unknown[];
    }[];
    expect(history.find((one) => one.outboundId === sent.outboundMessage.id)?.buttons).toEqual([]);
  });
});

describe("when a conversation is open", () => {
  test("hold waits, join goes in, skip cancels", async () => {
    const { visitorId, token, conversationId } = await visitorStarts(app, space.publicKey, "Hi");
    const hold = await send({ visitor: { id: visitorId }, body: "Held" });
    const join = await send({
      visitor: { id: visitorId },
      body: "Joined",
      ifConversationOpen: "join",
    });
    const skip = await send({
      visitor: { id: visitorId },
      body: "Skipped",
      ifConversationOpen: "skip",
    });
    expect(await waiting(token)).toEqual([]);
    expect(await rowOf(hold.outboundMessage.id)).toMatchObject({
      status: "sent",
      statusReason: "open_conversation",
    });
    expect((await rowOf(join.outboundMessage.id))?.conversationId).toBe(conversationId);
    expect(await rowOf(skip.outboundMessage.id)).toMatchObject({
      status: "cancelled",
      statusReason: "open_conversation_skipped",
    });
    await asOperator(app, boss.cookie, "PATCH", inSpace(`/conversations/${conversationId}`), {
      status: "closed",
    });
    expect((await waiting(token)).map((one) => one.body)).toEqual(["Held"]);
  });

  test("the beat counts a held message only when the list has something to do with it", async () => {
    const { visitorId, token, conversationId } = await visitorStarts(app, space.publicKey, "Hi");
    const beat = async () =>
      (await widget(token, "POST", "/beat", { tab: "tab123456", page: `${SITE}/pricing` })).json
        .waiting;
    const held = await send({ visitor: { id: visitorId }, body: "Held" });
    // The first list notes why it waits, and nothing changes until the conversation closes.
    expect(await beat()).toBe(1);
    expect(await waiting(token)).toEqual([]);
    expect((await rowOf(held.outboundMessage.id))?.statusReason).toBe("open_conversation");
    expect(await beat()).toBe(0);
    await asOperator(app, boss.cookie, "PATCH", inSpace(`/conversations/${conversationId}`), {
      status: "closed",
    });
    expect(await beat()).toBe(1);
    expect((await waiting(token)).map((one) => one.body)).toEqual(["Held"]);
    // It shows until the visitor answers or dismisses it, so each beat counts it.
    expect(await beat()).toBe(1);
  });

  test("the beat counts a held message again when its time runs out", async () => {
    const { visitorId, token } = await visitorStarts(app, space.publicKey, "Hi");
    const beat = async () =>
      (await widget(token, "POST", "/beat", { tab: "tab123456", page: `${SITE}/pricing` })).json
        .waiting;
    const held = await send({ visitor: { id: visitorId }, body: "Held" });
    await waiting(token);
    expect(await beat()).toBe(0);
    await owner
      .update(outboundMessage)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(outboundMessage.id, held.outboundMessage.id));
    expect(await beat()).toBe(1);
    expect(await waiting(token)).toEqual([]);
    expect((await rowOf(held.outboundMessage.id))?.status).toBe("expired");
    expect(await beat()).toBe(0);
  });

  test("a key's message never joins a conversation that a person handles", async () => {
    const { visitorId, token, conversationId } = await visitorStarts(app, space.publicKey, "Hi");
    await asOperator(
      app,
      boss.cookie,
      "POST",
      inSpace(`/conversations/${conversationId}/messages`),
      {
        clientId: randomUUID(),
        body: "I am here",
      },
    );
    const join = await send({
      visitor: { id: visitorId },
      body: "Bot",
      ifConversationOpen: "join",
    });
    await waiting(token);
    expect(await rowOf(join.outboundMessage.id)).toMatchObject({
      statusReason: "human_handling",
      conversationId: null,
    });
  });
});

describe("the worker", () => {
  const due = (id: string) => {
    const past = new Date(Date.now() - 1000);
    return owner
      .update(outboundMessage)
      .set({ sendAt: past, dueAt: past })
      .where(eq(outboundMessage.id, id));
  };

  test("sends at sendAt, and `now` starts a conversation that the team started", async () => {
    const user = userId();
    const sent = await send({
      visitor: { userId: user },
      body: "Your import finished",
      delay: "1h",
      startConversation: "now",
    });
    expect(sent.outboundMessage.status).toBe("scheduled");
    const scheduled = await rowOf(sent.outboundMessage.id);
    expect(scheduled?.sendAt.getTime()).toBeGreaterThan(Date.now());
    expect(scheduled?.dueAt).toEqual(scheduled?.sendAt);
    await runDueOutbound(workerDb, db, noLive, 10);
    expect(await rowOf(sent.outboundMessage.id)).toMatchObject({
      status: "scheduled",
      conversationId: null,
    });
    await due(sent.outboundMessage.id);
    expect(await runDueOutbound(workerDb, db, noLive, 10)).toBe(true);
    const row = await rowOf(sent.outboundMessage.id);
    expect(row?.status).toBe("sent");
    const [started] = await conversationsOf(sent.outboundMessage.visitorId);
    expect(started).toMatchObject({ id: row?.conversationId, startedBy: "team", status: "open" });
    const listed = await asOperator(
      app,
      boss.cookie,
      "GET",
      inSpace("/conversations?startedBy=team"),
    );
    const ids = ((await listed.json()) as { conversations: { id: string }[] }).conversations.map(
      (one) => one.id,
    );
    expect(ids).toContain(started?.id);
  });

  test("unless cancels at the change of the contact, and a cancel frees `dedupeKey`", async () => {
    const user = userId();
    const unless = { field: "attributes.domainVerified", op: "eq", value: true };
    const sent = await send({
      visitor: { userId: user, attributes: { domainVerified: false } },
      body: "Not verified yet?",
      delay: "1h",
      unless,
      dedupeKey: "dns:1",
    });
    const changed = await withKey(app, bot.token, "PUT", inSpace(`/contacts/by-user/${user}`), {
      attributes: { domainVerified: true },
    });
    expect(changed.status).toBe(200);
    expect(await rowOf(sent.outboundMessage.id)).toMatchObject({
      status: "cancelled",
      statusReason: "unless_matched",
    });
    const second = await send({
      visitor: { userId: user },
      body: "Again",
      delay: "1h",
      dedupeKey: "dns:2",
    });
    const cancel = await withKey(app, bot.token, "POST", inSpace("/outbound-messages/cancel"), {
      visitor: { userId: user },
      dedupeKey: "dns:2",
    });
    expect(((await cancel.json()) as { outboundMessage: View }).outboundMessage).toMatchObject({
      id: second.outboundMessage.id,
      status: "cancelled",
      statusReason: "cancelled_by_request",
    });
    const third = await send({ visitor: { userId: user }, body: "Free again", dedupeKey: "dns:2" });
    expect(third.status).toBe(201);
  });

  test("a stale email deadline cannot cancel a read message after the key is revoked", async () => {
    const sent = await send({ visitor: { userId: userId() }, body: "Already read" });
    const { id } = sent.outboundMessage;
    const past = new Date(Date.now() - 1000);
    await owner
      .update(outboundMessage)
      .set({ status: "read", readAt: past, deliveredAt: past, emailIfUnreadAt: past, dueAt: past })
      .where(eq(outboundMessage.id, id));
    await owner.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, bot.id));
    try {
      await runDueOutbound(workerDb, db, noLive, 10);
      expect(await rowOf(id)).toMatchObject({ status: "read", dueAt: null, conversationId: null });
    } finally {
      await owner.update(apiKey).set({ revokedAt: null }).where(eq(apiKey.id, bot.id));
    }
  });

  test("a paused bot's scheduled message waits, and an unread one expires", async () => {
    const sent = await send({ visitor: { userId: userId() }, body: "Later", delay: "1h" });
    await owner
      .update(workspace)
      .set({ botsPausedAt: new Date() })
      .where(eq(workspace.id, space.id));
    await due(sent.outboundMessage.id);
    await runDueOutbound(workerDb, db, noLive, 10);
    expect(await rowOf(sent.outboundMessage.id)).toMatchObject({
      status: "scheduled",
      statusReason: "bots_paused",
    });
    await owner.update(workspace).set({ botsPausedAt: null }).where(eq(workspace.id, space.id));
    const expiring = await send({ visitor: { userId: userId() }, body: "Short" });
    await owner
      .update(outboundMessage)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(outboundMessage.id, expiring.outboundMessage.id));
    expect(await expireOutbound(workerDb, db, noLive, 10)).toBe(true);
    expect((await rowOf(expiring.outboundMessage.id))?.status).toBe("expired");
  });
});

describe("an expired message", () => {
  const expire = (id: string) =>
    owner
      .update(outboundMessage)
      .set({ expiresAt: new Date(Date.now() - 1000), dueAt: new Date(Date.now() - 1000) })
      .where(eq(outboundMessage.id, id));

  test("wakes operators only when the worker claims it", async () => {
    const { live, wakes } = captureWakes();
    const sent = await send({ visitor: { userId: userId() }, body: "Locked" });
    const { id } = sent.outboundMessage;
    await expire(id);
    await withWorkspace(owner, space.id, async (tx) => {
      await tx
        .select({ id: outboundMessage.id })
        .from(outboundMessage)
        .where(and(eq(outboundMessage.workspaceId, space.id), eq(outboundMessage.id, id)))
        .for("update");
      expect(await expireOutbound(workerDb, db, live, 10)).toBe(true);
      expect(wakes).toEqual([]);
    });
    expect(await expireOutbound(workerDb, db, live, 10)).toBe(true);
    expect(wakes).toEqual([OPERATORS]);
    expect((await rowOf(id))?.status).toBe("expired");
  });

  test("that the worker reaches late never goes in a conversation", async () => {
    const sent = await send({
      visitor: { userId: userId() },
      body: "Too late",
      delay: "1h",
      startConversation: "now",
    });
    await expire(sent.outboundMessage.id);
    await runDueOutbound(workerDb, db, noLive, 10);
    expect(await rowOf(sent.outboundMessage.id)).toMatchObject({
      status: "expired",
      conversationId: null,
    });
    expect(await conversationsOf(sent.outboundMessage.visitorId)).toEqual([]);
  });

  test.each(["read", "dismiss", "reply"])(
    "cannot be revived by a late %s before the worker runs",
    async (action) => {
      const user = userId();
      const sent = await send({
        visitor: { userId: user },
        body: "Already shown",
        buttons: [{ label: "No thanks", dismiss: true }],
      });
      const { id } = sent.outboundMessage;
      const token = await hostToken(space, user);
      expect(await waiting(token)).toMatchObject([{ id }]);
      await expire(id);
      if (action === "reply") {
        expect((await answer(token, "Too late", [id])).status).toBe(201);
      } else {
        const response = await widget(
          token,
          "POST",
          `/outbound-messages/${id}/${action}`,
          action === "dismiss" ? { button: 0 } : undefined,
        );
        expect(response.status).toBe(404);
      }
      expect(await rowOf(id)).toMatchObject({
        status: "expired",
        readAt: null,
        conversationId: null,
      });
    },
  );

  test("that the worker has not ended yet never shows", async () => {
    const user = userId();
    const sent = await send({ visitor: { userId: user }, body: "Stale" });
    await expire(sent.outboundMessage.id);
    expect(await waiting(await hostToken(space, user))).toEqual([]);
    expect((await rowOf(sent.outboundMessage.id))?.status).toBe("expired");
  });
});

describe("materializeOutbound", () => {
  test("checks the visitor, and a second call adds nothing", async () => {
    const sent = await send({
      visitor: { userId: userId() },
      body: "Once",
    });
    const { id, visitorId } = sent.outboundMessage;
    const put = (visitor: string) =>
      withWorkspace(db, space.id, (tx) =>
        materializeOutbound(tx, space.id, id, visitor, { answer: false }),
      );
    expect(await put(randomUUID())).toBeNull();
    expect(await put(visitorId)).not.toBeNull();
    expect(await put(visitorId)).toBeNull();
  });
});

describe("decide", () => {
  const calm: Parameters<typeof decide>[1] = {
    writable: true,
    blocked: false,
    botsPaused: false,
    key: { revoked: false, replyMode: "send", mayActAsMember: true, maySendEmail: true },
    senderActive: true,
    open: null,
    unlessMatched: false,
    campaign: null,
  };
  const keyMessage = {
    authorApiKeyId: "k",
    campaignId: null,
    senderKind: "author" as const,
    ifConversationOpen: "join" as const,
    sendEmail: false,
  };

  test("follows the reply gate for a key, and joins for a member", () => {
    const handled = { ...calm, open: { humanSince: new Date() } };
    expect(decide(keyMessage, handled)).toEqual({ kind: "wait", reason: "human_handling" });
    expect(decide({ ...keyMessage, authorApiKeyId: null }, { ...handled, key: null })).toEqual({
      kind: "join",
    });
    expect(decide(keyMessage, { ...calm, botsPaused: true })).toEqual({
      kind: "wait",
      reason: "bots_paused",
    });
    expect(decide(keyMessage, { ...calm, unlessMatched: true })).toEqual({
      kind: "cancel",
      reason: "unless_matched",
    });
    expect(decide(keyMessage, { ...calm, writable: false })).toEqual({
      kind: "wait",
      reason: "workspace_inactive",
    });
  });

  test("a key's email message waits while the key may not send email", () => {
    const noEmail = { ...calm, key: calm.key && { ...calm.key, maySendEmail: false } };
    expect(decide({ ...keyMessage, sendEmail: true }, noEmail)).toEqual({
      kind: "wait",
      reason: "permission_revoked",
    });
    expect(decide(keyMessage, noEmail)).toEqual({ kind: "go" });
  });
});

describe("an AI agent through MCP", () => {
  test("starts a conversation now, and wait_for_events picks up the answer", async () => {
    const user = userId();
    const now = await callTool(app, bot.token, "wait_for_events");
    const cursor = now.structuredContent.cursor as string;
    const sent = await callTool(app, bot.token, "send_outbound_message", {
      clientId: randomUUID(),
      visitor: { userId: user },
      body: "Your import finished with 3 skipped messages. Want the list?",
      startConversation: "now",
      dedupeKey: "import-7781-done",
    });
    expect(sent.isError).toBe(false);
    const made = sent.structuredContent.outboundMessage as View;
    expect(made.conversationId).not.toBeNull();
    const again = await callTool(app, bot.token, "send_outbound_message", {
      clientId: randomUUID(),
      visitor: { userId: user },
      body: "A repeat",
      dedupeKey: "import-7781-done",
    });
    expect((again.structuredContent.outboundMessage as View).id).toBe(made.id);
    await answer(await hostToken(space, user), "Yes please", []);
    const waited = await callTool(app, bot.token, "wait_for_events", {
      cursor,
      timeoutSeconds: 5,
    });
    const messages = waited.structuredContent.events as {
      conversationId: string;
      message: { body: string };
    }[];
    expect(messages.map((one) => [one.conversationId, one.message.body])).toEqual([
      [made.conversationId, "Yes please"],
    ]);
    const listed = await callTool(app, bot.token, "list_outbound_messages", {
      visitorId: made.visitorId,
    });
    expect((listed.structuredContent.outboundMessages as View[]).map((one) => one.status)).toEqual([
      "replied",
    ]);
  });

  describe("get_conversation", () => {
    /** A signed-in visitor whose chat is closed, so an outbound message shows to them. */
    async function chatted() {
      const user = userId();
      const token = await hostToken(space, user);
      const said = await answer(token, "Hello?", []);
      const { conversationId } = said.json as { conversationId: string };
      await owner
        .update(conversation)
        .set({ status: "closed" })
        .where(eq(conversation.id, conversationId));
      const read = async (format: "json" | "markdown") =>
        (await callTool(app, bot.token, "get_conversation", { conversationId, format }))
          .structuredContent;
      const unanswered = async () =>
        (await read("json")).unansweredOutboundMessages as { id: string; body: string }[];
      return { user, token, read, unanswered };
    }

    const DISMISS = [{ label: "No thanks", dismiss: true }];

    test("lists the outbound messages that reached the visitor and they did not answer", async () => {
      const { user, token, read } = await chatted();
      const other = userId();
      await send({ visitor: { userId: other }, body: "For someone else" });
      expect(await waiting(await hostToken(space, other))).toHaveLength(1);
      const sent = async (body: string, extra = {}) =>
        (await send({ visitor: { userId: user }, body, ...extra })).outboundMessage.id;
      const dismissed = await sent("Try the new export\nIt is free", { buttons: DISMISS });
      const seen = await sent("Book a demo");
      const unread = await sent("We ship on Mondays");
      expect(await waiting(token)).toHaveLength(3);
      const dismiss = `/outbound-messages/${dismissed}/dismiss`;
      expect((await widget(token, "POST", dismiss, { button: 0 })).status).toBe(200);
      await widget(token, "POST", `/outbound-messages/${seen}/read`);
      // These never reached the visitor: one is not due, one was cancelled, one waits, one expired.
      await sent("Scheduled", { delay: "1h" });
      const cancelled = await sent("Cancelled");
      await withKey(app, bot.token, "POST", inSpace(`/outbound-messages/${cancelled}/cancel`));
      await sent("Never fetched");
      const expired = await sent("Expired");
      await owner
        .update(outboundMessage)
        .set({ status: "expired" })
        .where(eq(outboundMessage.id, expired));

      const { unansweredOutboundMessages: listed, messages } = await read("json");
      const set = expect.any(String);
      const base = { sentAt: set, deliveredAt: set };
      expect(listed).toHaveLength(3);
      expect(listed).toEqual(
        expect.arrayContaining([
          { ...base, id: unread, body: "We ship on Mondays", readAt: null, dismissedAt: null },
          { ...base, id: seen, body: "Book a demo", readAt: set, dismissedAt: null },
          {
            ...base,
            id: dismissed,
            body: "Try the new export\nIt is free",
            readAt: set,
            dismissedAt: set,
          },
        ]),
      );
      expect(JSON.stringify(messages)).not.toContain("Book a demo");

      const text = String((await read("markdown")).markdown);
      const time = String.raw`\d{4}-\d\d-\d\d \d\d:\d\d`;
      const lines = text.replaceAll(new RegExp(time, "g"), "TIME");
      expect(lines).toContain("[sent TIME, delivered TIME, not read] We ship on Mondays");
      expect(lines).toContain("[sent TIME, delivered TIME, read] Book a demo");
      expect(lines).toContain(
        "[sent TIME, delivered TIME, dismissed] Try the new export\n    It is free",
      );
      for (const hidden of ["Scheduled", "Cancelled", "Never fetched", "Expired", "someone"]) {
        expect(text).not.toContain(hidden);
      }
    });

    test("gives the time a message went out, not the earlier time it was planned for", async () => {
      const { user, token, read } = await chatted();
      const { outboundMessage: held } = await send({ visitor: { userId: user }, body: "Held" });
      await waiting(token);
      const at = (sentAt: Date | null) =>
        owner
          .update(outboundMessage)
          .set({ sendAt: new Date("2026-01-01T20:00:00Z"), sentAt })
          .where(eq(outboundMessage.id, held.id));
      await at(new Date("2026-01-02T09:00:00Z"));
      expect((await read("json")).unansweredOutboundMessages).toMatchObject([
        { id: held.id, sentAt: "2026-01-02T09:00:00.000Z" },
      ]);
      expect((await read("markdown")).markdown).toContain("[sent 2026-01-02 09:00, delivered");
      // A row from before the column has only its planned time.
      await at(null);
      expect((await read("json")).unansweredOutboundMessages).toMatchObject([
        { id: held.id, sentAt: "2026-01-01T20:00:00.000Z" },
      ]);
    });

    test("lists an answered message only in the conversation", async () => {
      const { user, token, read, unanswered } = await chatted();
      const { outboundMessage: sent } = await send({
        visitor: { userId: user },
        body: "Book a demo",
      });
      await waiting(token);
      expect((await unanswered()).map((one) => one.id)).toEqual([sent.id]);
      await answer(token, "Yes please", [sent.id]);
      expect(await unanswered()).toEqual([]);
      const text = String((await read("markdown")).markdown);
      expect(text).not.toContain("did not answer");
      expect(text.split("Book a demo")).toHaveLength(2);
    });

    test("keeps to the newest 5 of the last 30 days", async () => {
      const { user, token, unanswered } = await chatted();
      for (let index = 0; index < 7; index++) {
        const { outboundMessage: sent } = await send({
          visitor: { userId: user },
          body: `Message ${index}`,
        });
        await waiting(token);
        await widget(token, "POST", `/outbound-messages/${sent.id}/read`);
        // The first is the newest, and the last came 36 days ago.
        await owner
          .update(outboundMessage)
          .set({ deliveredAt: sql`now() - make_interval(days => ${index * 6})` })
          .where(eq(outboundMessage.id, sent.id));
      }
      const newest = [0, 1, 2, 3, 4].map((index) => `Message ${index}`);
      expect((await unanswered()).map((one) => one.body)).toEqual(newest);
      await owner
        .update(outboundMessage)
        .set({ deliveredAt: sql`now() - interval '31 days'` })
        .where(eq(outboundMessage.body, "Message 1"));
      expect((await unanswered()).map((one) => one.body)).toEqual(
        [0, 2, 3, 4].map((index) => `Message ${index}`),
      );
    });
  });

  test("has the same send limit as the REST API", async () => {
    const valkey = new Redis(VALKEY_URL);
    try {
      // A scale that leaves 2 sends a minute.
      const limited = fromOwnAddress(
        createApp({
          db,
          logger,
          auth: createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
          valkey,
          limitScale: 0.04,
          trustedProxyHops: 1,
          checks: { postgres: async () => {}, valkey: async () => {} },
        }),
      );
      const message = () => ({
        clientId: randomUUID(),
        visitor: { userId: userId() },
        body: "Hello",
      });
      const rest = () =>
        withKey(limited, bot.token, "POST", inSpace("/outbound-messages"), message());
      expect((await rest()).status).toBe(201);
      const second = await callTool(limited, bot.token, "send_outbound_message", message());
      expect(second.isError).toBe(false);
      const third = await callTool(limited, bot.token, "send_outbound_message", message());
      expect(third.isError).toBe(true);
      expect(JSON.stringify(third.content)).toContain("too_many_requests");
      const refused = await rest();
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).not.toBeNull();
      const campaign = await callTool(limited, bot.token, "send_campaign", {
        key: "any",
        ...message(),
      });
      expect(JSON.stringify(campaign.content)).toContain("too_many_requests");
    } finally {
      valkey.disconnect();
    }
  });

  test("upserts a contact and cancels by `dedupeKey`", async () => {
    const user = userId();
    const upserted = await callTool(app, bot.token, "upsert_contact", {
      userId: user,
      attributes: { plan: "trial" },
    });
    expect(upserted.structuredContent).toMatchObject({ created: true });
    await callTool(app, bot.token, "send_outbound_message", {
      clientId: randomUUID(),
      visitor: { userId: user },
      body: "Later",
      delay: "1h",
      dedupeKey: "trial-ends",
    });
    const cancelled = await callTool(app, bot.token, "cancel_outbound_message", {
      visitor: { userId: user },
      dedupeKey: "trial-ends",
    });
    expect(cancelled.structuredContent.outboundMessage).toMatchObject({ status: "cancelled" });
    const unclear = await callTool(app, bot.token, "cancel_outbound_message", {
      dedupeKey: "trial-ends",
    });
    expect(unclear.isError).toBe(true);
  });
});

describe("the event stream and webhooks", () => {
  test("carry outbound_message.sent with the message", async () => {
    const [current] = await owner
      .select({ generation: workspace.feedGeneration, seq: workspace.eventSeq })
      .from(workspace)
      .where(eq(workspace.id, space.id));
    const sent = await send({ visitor: { userId: userId() }, body: "Watched" });
    const stream = await app.request(
      `/v1/events?types=outbound_message.sent&after=${current?.generation}.${current?.seq}`,
      { headers: { authorization: `Bearer ${bot.token}` } },
    );
    const text = await readStream(stream);
    expect(text).toContain("event: outbound_message.sent");
    expect(text).toContain(sent.outboundMessage.id);
    expect(text).toContain('"body":"Watched"');
    await owner.insert(webhook).values({
      workspaceId: space.id,
      url: "https://hooks.example.com/dinghy",
      secret: "whsec_test",
      events: ["outbound_message.sent"],
    });
    await send({ visitor: { userId: userId() }, body: "Hooked" });
    while (await fanOutWebhooksOne(workerDb)) {}
    const deliveries = await owner
      .select()
      .from(webhookDelivery)
      .where(eq(webhookDelivery.workspaceId, space.id));
    expect(deliveries.map((one) => [one.type, one.conversationId === null])).toEqual([
      ["outbound_message.sent", true],
    ]);
    const data = await withWorkspace(db, space.id, (tx) =>
      webhookData(tx, undefined, space.id, [
        { kind: "outbound", outboundMessageId: deliveries[0]?.outboundMessageId ?? "" },
      ]),
    );
    expect(data[0]).toMatchObject({ outboundMessage: { body: "Hooked", status: "sent" } });
  });
});
