import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { untilWaiting } from "../test/locks.ts";
import { sendOperatorMessage } from "../test/messages.ts";
import { newVisitor as createVisitor, SITE as ORIGIN, widgetHeaders } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { appendVisitorReply } from "./contact-checks.ts";
import * as schema from "./db/schema.ts";
import { conversation, event, message, operator, workspace, workspaceMember } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { countWaiting, listConversations } from "./inbox-queries.ts";
import { deleteMessage } from "./message-changes.ts";
import { appendMessage, listVisitorMessages, setConversationStatus } from "./messages.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const OPERATOR = "00000000-0000-4000-8000-0000000000f1";

let database: TestDatabase;
let db: Database;
let owner: Database;
let app: App;
let a: NewWorkspace;
let b: NewWorkspace;

interface WireMessage {
  id: string;
  kind: string;
  conversationId: string;
  seq: string;
  clientId: string | null;
  fromVisitor: boolean;
  body: string | null;
}
interface WirePage {
  messages: WireMessage[];
  cursor: string;
  hasMore: boolean;
  resync: boolean;
}

const newVisitor = (key = a.publicKey) => createVisitor(app, key);

async function post(server: App, key: string, token: string, body: string) {
  return server.request(`/v1/widget/${key}/messages`, {
    method: "POST",
    headers: widgetHeaders(ORIGIN, token),
    body,
  });
}

const send = (token: string, clientId: string, body: string, key = a.publicKey) =>
  post(app, key, token, JSON.stringify({ clientId, body }));

const me = async (token: string) => {
  const response = await app.request(`/v1/widget/${a.publicKey}/me`, {
    headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { lastReadSeq: string; unread: number };
};

async function history(token: string, after?: string, limit?: number): Promise<WirePage> {
  const query = new URLSearchParams();
  if (after !== undefined) query.set("after", after);
  if (limit !== undefined) query.set("limit", String(limit));
  const response = await app.request(`/v1/widget/${a.publicKey}/messages?${query}`, {
    headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as WirePage;
}

const older = (token: string, before: string) =>
  app.request(`/v1/widget/${a.publicKey}/messages/older?before=${before}`, {
    headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
  });

async function count(workspaceId: string) {
  const rows = await withWorkspace(db, workspaceId, async (tx) => ({
    messages: (await tx.select().from(message)).length,
    events: (await tx.select().from(event)).length,
    conversations: (await tx.select().from(conversation)).length,
    seq: (await tx.select().from(workspace))[0]?.eventSeq,
  }));
  return rows;
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  owner = database.connect("migrator").db;
  const ok = async () => {};
  app = createApp({ db, logger: pino({ level: "silent" }), checks: { postgres: ok, valkey: ok } });
  a = await createWorkspace(db, "A", [ORIGIN]);
  b = await createWorkspace(db, "B", [ORIGIN]);
  await owner.insert(operator).values({ id: OPERATOR, name: "Anna", email: "anna@example.com" });
  await owner
    .insert(workspaceMember)
    .values({ workspaceId: a.id, operatorId: OPERATOR, role: "owner" });
});

afterAll(async () => {
  await database.drop();
});

describe("sending", () => {
  test("a message and its event are stored, and the event holds no text", async () => {
    const { token } = await newVisitor();
    const response = await send(token, "one", "the secret text");
    expect(response.status).toBe(201);
    const sent = (await response.json()) as WireMessage;
    expect(sent.body).toBe("the secret text");
    expect(sent.fromVisitor).toBe(true);
    const events = await withWorkspace(db, a.id, (tx) => tx.select().from(event));
    const mine = events.find(
      (row) => (row.payload as { messageId?: string }).messageId === sent.id,
    );
    expect(mine?.kind).toBe("message.created");
    expect(JSON.stringify(mine?.payload)).not.toContain("secret");
  });

  test("a retry creates one message and returns the original", async () => {
    const { token } = await newVisitor();
    const first = await send(token, "retry", "hello");
    const second = await send(token, "retry", "hello");
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(((await second.json()) as WireMessage).id).toBe(
      ((await first.json()) as WireMessage).id,
    );
    expect((await history(token)).messages).toHaveLength(1);
  });

  test("a retried first message, sent together, creates one conversation and one message", async () => {
    const { token, visitorId } = await newVisitor();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => send(token, "together", "hello")),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(5);
    const conversations = await withWorkspace(db, a.id, (tx) =>
      tx.select().from(conversation).where(eq(conversation.visitorId, visitorId)),
    );
    expect(conversations).toHaveLength(1);
    expect((await history(token)).messages).toHaveLength(1);
  });

  test("two different first messages together share one conversation", async () => {
    const { token } = await newVisitor();
    await Promise.all([send(token, "x", "one"), send(token, "y", "two")]);
    const { messages } = await history(token);
    expect(messages).toHaveLength(2);
    expect(new Set(messages.map((m) => m.conversationId)).size).toBe(1);
  });

  test("the same client ID from another visitor is a new message and leaks nothing", async () => {
    const first = await newVisitor();
    const second = await newVisitor();
    const original = (await (await send(first.token, "shared", "private")).json()) as WireMessage;
    const response = await send(second.token, "shared", "mine");
    expect(response.status).toBe(201);
    const other = (await response.json()) as WireMessage;
    expect(other.id).not.toBe(original.id);
    expect(other.body).toBe("mine");
    expect(other.conversationId).not.toBe(original.conversationId);
  });

  test("a closed conversation reopens with the visitor's next message", async () => {
    const { token } = await newVisitor();
    const first = (await (await send(token, "before", "one")).json()) as WireMessage;
    await withWorkspace(db, a.id, (tx) =>
      tx
        .update(conversation)
        .set({ status: "closed" })
        .where(and(eq(conversation.workspaceId, a.id), eq(conversation.id, first.conversationId))),
    );
    const second = (await (await send(token, "after", "two")).json()) as WireMessage;
    expect(second.conversationId).toBe(first.conversationId);
    const [row] = await withWorkspace(db, a.id, (tx) =>
      tx
        .select({ status: conversation.status })
        .from(conversation)
        .where(and(eq(conversation.workspaceId, a.id), eq(conversation.id, first.conversationId))),
    );
    expect(row?.status).toBe("open");
  });

  test("a message that waits on a close's lock reopens the conversation it closed", async () => {
    const { token } = await newVisitor();
    const first = (await (await send(token, "before-close", "one")).json()) as WireMessage;
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: closed, resolve: closing } = Promise.withResolvers<void>();
    // The close takes the workspace lock, then waits before it commits.
    const close = withWorkspace(db, a.id, async (tx) => {
      await setConversationStatus(tx, a.id, first.conversationId, "closed", {
        kind: "operator",
        operatorId: OPERATOR,
      });
      closing();
      await held;
    });
    await closed;
    const second = send(token, "after-close", "two");
    await untilWaiting(owner);
    release();
    await close;
    const sent = (await (await second).json()) as WireMessage;
    // The message read the conversation after the lock, so it saw the close and reopened it.
    expect(sent.conversationId).toBe(first.conversationId);
    const [row] = await owner
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, first.conversationId));
    expect(row?.status).toBe("open");
    const lines = await owner
      .select({ kind: message.kind })
      .from(message)
      .where(eq(message.conversationId, first.conversationId))
      .orderBy(message.seq);
    expect(lines.map((line) => line.kind)).toEqual(["text", "closed", "reopened", "text"]);
  });

  test.each([
    ["an empty body", { clientId: "a", body: "" }],
    ["a blank body", { clientId: "a", body: "   " }],
    ["a body over the limit", { clientId: "a", body: "x".repeat(10_001) }],
    ["a NUL byte", { clientId: "a", body: "a\0b" }],
    ["no client ID", { body: "hello" }],
    ["a bad client ID", { clientId: "a b", body: "hello" }],
  ])("%s is refused", async (_name, payload) => {
    const { token } = await newVisitor();
    const response = await post(app, a.publicKey, token, JSON.stringify(payload));
    expect(response.status).toBe(400);
  });

  test("a send with no valid token is refused", async () => {
    expect((await send("dbt_wrong", "z", "hello")).status).toBe(401);
  });
});

describe("the read position", () => {
  const read = (token: string, seq: string) =>
    app.request(`/v1/widget/${a.publicKey}/read`, {
      method: "POST",
      headers: widgetHeaders(ORIGIN, token),
      body: JSON.stringify({ seq }),
    });
  async function withReplies(count: number) {
    const { token } = await newVisitor();
    const sent = (await (await send(token, "q", "question")).json()) as WireMessage;
    const replies = [];
    for (let i = 0; i < count; i++) {
      replies.push(await sendOperatorMessage(db, a.id, OPERATOR, sent.conversationId, `r${i}`));
    }
    return { token, replies };
  }

  test("only operator messages count as unread", async () => {
    const { token } = await newVisitor();
    expect((await send(token, "own", "my own message")).status).toBe(201);
    expect((await me(token)).unread).toBe(0);
  });

  test("the count follows the read position", async () => {
    const { token, replies } = await withReplies(3);
    expect((await me(token)).unread).toBe(3);
    expect((await read(token, String(replies[1]?.seq))).status).toBe(200);
    const state = await me(token);
    expect(state.unread).toBe(1);
    expect(state.lastReadSeq).toBe(String(replies[1]?.seq));
  });

  test("the position never moves back", async () => {
    const { token, replies } = await withReplies(2);
    await read(token, String(replies[1]?.seq));
    await read(token, String(replies[0]?.seq));
    expect((await me(token)).unread).toBe(0);
  });

  test("a position past the feed cannot hide later messages", async () => {
    const { token } = await withReplies(1);
    const sent = (await (await send(token, "more", "more")).json()) as WireMessage;
    await read(token, "999999999999999999");
    await sendOperatorMessage(db, a.id, OPERATOR, sent.conversationId, "later");
    expect((await me(token)).unread).toBe(1);
  });

  test("a read reaches only the visitor who sent it", async () => {
    const first = await withReplies(1);
    const second = await withReplies(1);
    await read(first.token, String(first.replies[0]?.seq));
    expect((await me(first.token)).unread).toBe(0);
    expect((await me(second.token)).unread).toBe(1);
  });

  test("another visitor's messages do not count", async () => {
    await withReplies(2);
    const { token } = await newVisitor();
    expect((await me(token)).unread).toBe(0);
  });

  test("a bad position or token is refused", async () => {
    const { token } = await newVisitor();
    expect((await read(token, "abc")).status).toBe(400);
    expect((await read(token, "9223372036854775808")).status).toBe(400);
    expect((await read("dbt_wrong", "1")).status).toBe(401);
  });
});

describe("errors on another site", () => {
  test("an oversized email update is refused before it is parsed", async () => {
    const { token } = await newVisitor();
    const response = await app.request(`/v1/widget/${a.publicKey}/me`, {
      method: "PATCH",
      headers: widgetHeaders(ORIGIN, token),
      body: JSON.stringify({ email: "x".repeat(70_000) }),
    });
    expect(response.status).toBe(413);
  });

  test("an oversized body is refused before parsing and keeps the CORS header and error shape", async () => {
    const { token } = await newVisitor();
    const response = await post(app, a.publicKey, token, "{".repeat(70_000));
    expect(response.status).toBe(413);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const { error } = (await response.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe("too_large");
    expect(error.message).toMatch(/\S/);
  });

  test("malformed JSON keeps the CORS header and the error shape", async () => {
    const { token } = await newVisitor();
    const response = await post(app, a.publicKey, token, "{not json");
    expect(response.status).toBe(400);
    expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_request",
    );
  });

  test("a browser may read Retry-After", async () => {
    const { token } = await newVisitor();
    const response = await send(token, "h", "hi");
    expect(response.headers.get("access-control-expose-headers")).toContain("retry-after");
  });
});

describe("the logs", () => {
  test("a failed send logs the failure, but not the message text or client ID", async () => {
    const lines: string[] = [];
    const logged = createApp({
      db,
      logger: pino({ level: "info" }, { write: (line: string) => lines.push(line) }),
      checks: { postgres: async () => {}, valkey: async () => {} },
    });
    const { token } = await newVisitor();
    // A real database failure on the insert, with no change to the product code.
    await owner.execute(
      sql`alter table message add constraint test_refuse check (body <> 'private-chat-text')`,
    );
    try {
      const response = await post(
        logged,
        a.publicKey,
        token,
        JSON.stringify({ clientId: "private-client-id", body: "private-chat-text" }),
      );
      expect(response.status).toBe(500);
    } finally {
      await owner.execute(sql`alter table message drop constraint test_refuse`);
    }
    const output = lines.join("");
    expect(output).toContain('"code":"23514"');
    expect(output).toContain("test_refuse");
    expect(output).not.toContain("private-chat-text");
    expect(output).not.toContain("private-client-id");
  });
});

describe("the transaction", () => {
  test("a failure leaves no message, no event and no sequence change", async () => {
    const { visitorId } = await newVisitor(b.publicKey);
    const before = await count(b.id);
    await expect(
      withWorkspace(db, b.id, async (tx) => {
        await appendMessage(
          tx,
          b.id,
          { kind: "visitor", visitorId },
          { clientId: "lost", body: "hi" },
        );
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await count(b.id)).toEqual(before);
  });

  test("a delayed first commit loses nothing after a reconnect", async () => {
    const { token, visitorId } = await newVisitor();
    const { promise: held, resolve: releaseFirst } = Promise.withResolvers<void>();
    const { promise: locked, resolve: firstHasLock } = Promise.withResolvers<void>();
    // The first transaction takes its sequence, then waits before it commits.
    const first = withWorkspace(db, a.id, async (tx) => {
      await appendMessage(
        tx,
        a.id,
        { kind: "visitor", visitorId },
        { clientId: "slow", body: "first" },
      );
      firstHasLock();
      await held;
    });
    await locked;

    // The second send has to wait for the first commit.
    const second = send(token, "fast", "second");
    const empty = await history(token);
    try {
      await untilWaiting(owner);
      expect(empty.messages).toEqual([]);
    } finally {
      releaseFirst();
    }
    await first;
    expect((await second).status).toBe(201);

    // A client that stored the empty cursor gets both, in commit order, with nothing skipped.
    const page = await history(token, empty.cursor);
    expect(page.messages.map((m) => m.body)).toEqual(["first", "second"]);
  });

  test("another workspace can send while one workspace's row is held, and the held send gets a 503", async () => {
    const visitorA = await newVisitor();
    const visitorB = await newVisitor(b.publicKey);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const holder = owner.transaction(async (tx) => {
      await tx.execute(sql`select id from workspace where id = ${a.id} for update`);
      locked.resolve();
      await held;
    });
    await locked.promise;

    const blocked = send(visitorA.token, "blocked", "waits");
    expect((await send(visitorB.token, "free", "passes", b.publicKey)).status).toBe(201);

    const response = await blocked;
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    release();
    await holder;

    // The same client ID then succeeds, so the retry was safe.
    expect((await send(visitorA.token, "blocked", "waits")).status).toBe(201);
  }, 15_000);
});

describe("history", () => {
  test("a visitor reads only its own messages in the same workspace", async () => {
    const first = await newVisitor();
    const second = await newVisitor();
    await send(first.token, "m", "private to first");
    await send(second.token, "m", "private to second");
    const seen = (await history(second.token)).messages.map((m) => m.body);
    expect(seen).toEqual(["private to second"]);
  });

  test("only a visitor's own message carries its client ID, and every message has a position", async () => {
    const { token } = await newVisitor();
    const sent = (await (await send(token, "mine", "question")).json()) as WireMessage;
    await sendOperatorMessage(db, a.id, OPERATOR, sent.conversationId, "answer", "operator-id");
    const { messages } = await history(token);
    expect(messages.map((m) => m.clientId)).toEqual(["mine", null]);
    const [first, second] = messages;
    if (!first || !second) throw new Error("Missing question or answer");
    expect(first.seq).toMatch(/^\d+$/);
    expect(second.seq).toMatch(/^\d+$/);
    expect(BigInt(second.seq)).toBeGreaterThan(BigInt(first.seq));
    expect(JSON.stringify(messages)).not.toContain("operator-id");
    expect(messages.map((m) => [m.body, m.fromVisitor])).toEqual([
      ["question", true],
      ["answer", false],
    ]);
  });

  test("a reply cannot join a conversation in another workspace", async () => {
    const other = await newVisitor(b.publicKey);
    const sent = (await (
      await send(other.token, "q", "question", b.publicKey)
    ).json()) as WireMessage;
    await expect(
      sendOperatorMessage(db, a.id, OPERATOR, sent.conversationId, "cross"),
    ).rejects.toThrow();
  });

  test("pages return each message once and in order while new ones arrive", async () => {
    const { token } = await newVisitor();
    for (let i = 0; i < 5; i++) await send(token, `p${i}`, `m${i}`);
    const first = await history(token, undefined, 2);
    expect(first.messages.map((m) => m.body)).toEqual(["m0", "m1"]);
    expect(first.hasMore).toBe(true);
    await send(token, "p5", "m5");
    const second = await history(token, first.cursor, 10);
    expect(second.messages.map((m) => m.body)).toEqual(["m2", "m3", "m4", "m5"]);
    expect(second.hasMore).toBe(false);
    const empty = await history(token, second.cursor);
    expect(empty.messages).toEqual([]);
    expect(empty.cursor).toBe(second.cursor);
  });

  test("pages mix new messages and changed ones in the order of their changes", async () => {
    const { token } = await newVisitor();
    const sent: WireMessage[] = [];
    for (let i = 0; i < 4; i++) {
      sent.push((await (await send(token, `x${i}`, `m${i}`)).json()) as WireMessage);
    }
    const { cursor } = await history(token);
    const remove = (line: WireMessage | undefined) =>
      withWorkspace(db, a.id, (tx) =>
        deleteMessage(tx, a.id, line?.conversationId ?? "", line?.id ?? "", {
          operatorId: OPERATOR,
          mayDeleteAnyone: true,
        }),
      );
    await remove(sent[1]);
    await send(token, "x4", "m4");
    await remove(sent[0]);
    const first = await history(token, cursor, 2);
    expect(first.messages.map((m) => [m.id, m.body])).toEqual([
      [sent[1]?.id, null],
      [expect.any(String), "m4"],
    ]);
    expect(first.hasMore).toBe(true);
    const second = await history(token, first.cursor, 2);
    expect(second.messages.map((m) => [m.id, m.body])).toEqual([[sent[0]?.id, null]]);
    expect(second.hasMore).toBe(false);
  });

  test("a merged visitor pages changes across both conversations without private notes", async () => {
    const { token, visitorId } = await newVisitor();
    const first = (await (await send(token, "one", "First")).json()) as WireMessage;
    const secondId = randomUUID();
    await withWorkspace(db, a.id, async (tx) => {
      await tx.insert(conversation).values({ workspaceId: a.id, visitorId, id: secondId });
      const reply = (conversationId: string, body: string, note = false) =>
        appendMessage(
          tx,
          a.id,
          { kind: "operator", operatorId: OPERATOR, conversationId },
          { clientId: randomUUID(), body, note },
        );
      await reply(secondId, "Private", true);
      await reply(secondId, "Another conversation");
      await reply(first.conversationId, "Original conversation");
      await deleteMessage(tx, a.id, first.conversationId, first.id, {
        operatorId: OPERATOR,
        mayDeleteAnyone: true,
      });
    });
    const page = await history(token, undefined, 2);
    expect(page.messages.map((row) => row.body)).toEqual([
      "Another conversation",
      "Original conversation",
    ]);
    expect(page.hasMore).toBe(true);
    const rest = await history(token, page.cursor, 2);
    expect(rest.messages.map((row) => [row.id, row.body])).toEqual([[first.id, null]]);
    expect(rest.hasMore).toBe(false);
  });

  test("older pages, read to the start, hold a merged visitor's whole history once", async () => {
    const { token, visitorId } = await newVisitor();
    const first = (await (await send(token, "one", "First")).json()) as WireMessage;
    const secondId = randomUUID();
    await withWorkspace(db, a.id, async (tx) => {
      await tx.insert(conversation).values({ workspaceId: a.id, visitorId, id: secondId });
      for (let n = 0; n < 110; n += 1) {
        await appendMessage(
          tx,
          a.id,
          {
            kind: "operator",
            operatorId: OPERATOR,
            conversationId: n % 3 === 0 ? first.conversationId : secondId,
          },
          { clientId: randomUUID(), body: `${n}`, note: n % 10 === 0 },
        );
      }
      await deleteMessage(tx, a.id, first.conversationId, first.id, {
        operatorId: OPERATOR,
        mayDeleteAnyone: true,
      });
    });
    const pages: WireMessage[][] = [];
    let before = "999999999999999999";
    for (let hasOlder = true; hasOlder; ) {
      const response = await older(token, before);
      expect(response.status).toBe(200);
      const page = (await response.json()) as { messages: WireMessage[]; hasOlder: boolean };
      pages.unshift(page.messages);
      before = page.messages[0]?.seq ?? "0";
      hasOlder = page.hasOlder;
    }
    // 111 messages, less 11 notes.
    expect(pages.map((page) => page.length)).toEqual([50, 50]);
    const whole = (await history(token, undefined, 100)).messages;
    const inOrder = whole.toSorted((x, y) => Number(x.seq) - Number(y.seq));
    expect(pages.flat()).toEqual(inOrder);
    expect(pages.flat()[0]).toMatchObject({ id: first.id, body: null, deleted: true });
    expect(pages.flat().some((row) => row.kind === "note")).toBe(false);
  });

  test.each(["", "abc", "-1", "1.5", "9999999999999999999"])(
    "older messages before %j are refused",
    async (before) => {
      const { token } = await newVisitor();
      expect((await older(token, before)).status).toBe(400);
    },
  );

  test("a cursor from another feed generation gets a resync", async () => {
    const { token } = await newVisitor();
    await send(token, "g", "m");
    const { cursor } = await history(token);
    const stale = `${Number(cursor.split(".")[0]) + 1}.${cursor.split(".")[1]}`;
    const page = await history(token, stale);
    expect(page.resync).toBe(true);
    expect(page.messages).toEqual([]);
    expect((await history(token, page.cursor)).messages).toHaveLength(1);
  });

  test.each([
    "abc",
    "1",
    "1.",
    ".1",
    "1.2.3",
    "-1.1",
    "1.9223372036854775808",
    "1.9999999999999999999",
    "9999999999.1",
  ])("the cursor %s is refused", async (bad) => {
    const { token } = await newVisitor();
    const response = await app.request(
      `/v1/widget/${a.publicKey}/messages?after=${encodeURIComponent(bad)}`,
      { headers: { origin: ORIGIN, authorization: `Bearer ${token}` } },
    );
    expect(response.status).toBe(400);
  });

  test("history with no valid token is refused", async () => {
    const response = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      headers: { origin: ORIGIN, authorization: "Bearer dbt_wrong" },
    });
    expect(response.status).toBe(401);
  });
});

describe("status lines", () => {
  const closeAs = (conversationId: string, status: "open" | "closed") =>
    withWorkspace(db, a.id, (tx) =>
      setConversationStatus(tx, a.id, conversationId, status, {
        kind: "operator",
        operatorId: OPERATOR,
      }),
    );

  test("a close writes its line with its event's position", async () => {
    const { token } = await newVisitor();
    const sent = (await (await send(token, "s1", "help")).json()) as WireMessage;
    await closeAs(sent.conversationId, "closed");
    const rows = await withWorkspace(db, a.id, (tx) =>
      tx
        .select({
          id: message.id,
          seq: message.seq,
          kind: message.kind,
          author: message.authorOperatorId,
        })
        .from(message)
        .where(and(eq(message.workspaceId, a.id), eq(message.conversationId, sent.conversationId))),
    );
    const line = rows.find((row) => row.kind === "closed");
    expect(line?.author).toBe(OPERATOR);
    const [closed] = await withWorkspace(db, a.id, (tx) =>
      tx
        .select()
        .from(event)
        .where(and(eq(event.workspaceId, a.id), eq(event.seq, line?.seq ?? 0n))),
    );
    expect(closed?.kind).toBe("conversation.closed");
    // The worker decides on a transcript from it. Its payload names the line.
    expect(closed?.payload).toMatchObject({
      conversationId: sent.conversationId,
      messageId: line?.id,
    });
    // The widget's history delivers it, in order, with no body.
    const page = await history(token);
    expect(page.messages.map((one) => one.kind)).toEqual(["text", "closed"]);
    expect(page.messages[1]?.body).toBeNull();
  });

  test("a caller can use the next close's old client ID without blocking the close", async () => {
    const { token } = await newVisitor();
    const { conversationId, seq } = (await (
      await send(token, "ask", "help")
    ).json()) as WireMessage;
    // The operator's first reply and its automatic assignment each take a position before the close.
    const closeSeq = BigInt(seq) + 3n;
    const clientId = `status-${closeSeq}`;
    await sendOperatorMessage(db, a.id, OPERATOR, conversationId, "Done", clientId);
    expect(await closeAs(conversationId, "closed")).toBe(true);
    expect((await history(token)).messages.at(-1)).toMatchObject({
      kind: "closed",
      seq: String(closeSeq),
    });
  });

  test("using an old status line's client ID sends a message and retries it once", async () => {
    const { token } = await newVisitor();
    const { conversationId } = (await (await send(token, "ask", "help")).json()) as WireMessage;
    await closeAs(conversationId, "closed");
    await closeAs(conversationId, "open");
    // Simulate a line stored before status IDs had their own namespace.
    const [line] = await owner
      .update(message)
      .set({ clientId: sql`'status-' || ${message.seq}` })
      .where(and(eq(message.conversationId, conversationId), eq(message.kind, "reopened")))
      .returning({ clientId: message.clientId });
    if (!line) throw new Error("Missing reopen line");
    const reply = () =>
      sendOperatorMessage(db, a.id, OPERATOR, conversationId, "Follow-up", line.clientId);
    const first = await reply();
    expect(first).toMatchObject({ kind: "text", body: "Follow-up", clientId: line.clientId });
    expect((await reply()).id).toBe(first.id);
    expect((await history(token)).messages.map((one) => one.kind)).toEqual([
      "text",
      "closed",
      "reopened",
      "text",
    ]);
  });

  test("a line and its status change commit together or not at all", async () => {
    const { token } = await newVisitor();
    const sent = (await (await send(token, "s2", "help")).json()) as WireMessage;
    const before = await count(a.id);
    await expect(
      withWorkspace(db, a.id, async (tx) => {
        await setConversationStatus(tx, a.id, sent.conversationId, "closed", {
          kind: "operator",
          operatorId: OPERATOR,
        });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await count(a.id)).toEqual(before);
    const [row] = await owner
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, sent.conversationId));
    expect(row?.status).toBe("open");
  });

  test("lines are not unread, not a preview and do not stop a conversation from waiting", async () => {
    const { token } = await newVisitor();
    const sent = (await (await send(token, "s3", "still there?")).json()) as WireMessage;
    const waiting = () => withWorkspace(db, a.id, (tx) => countWaiting(tx, a.id, null));
    const before = await waiting();
    await closeAs(sent.conversationId, "closed");
    expect(await waiting()).toBe(before - 1);
    await closeAs(sent.conversationId, "open");
    expect(await waiting()).toBe(before);
    expect((await me(token)).unread).toBe(0);
    expect((await history(token)).messages.map((one) => one.kind)).toEqual([
      "text",
      "closed",
      "reopened",
    ]);
    const { conversations } = await withWorkspace(db, a.id, (tx) =>
      listConversations(tx, a.id, null, "open", { assignee: { kind: "all" } }, undefined, 50),
    );
    const listed = conversations.find((one) => one.id === sent.conversationId);
    expect(listed?.lastMessage).toMatchObject({ body: "still there?", fromVisitor: true });
    expect(listed?.waitingSince).toEqual(expect.any(String));
  });

  test("an operator's waiting count leaves out a teammate's conversations", async () => {
    const { token } = await newVisitor();
    const sent = (await (await send(token, "w1", "anyone there?")).json()) as WireMessage;
    const counts = () =>
      withWorkspace(db, a.id, async (tx) => ({
        key: await countWaiting(tx, a.id, null),
        assignee: await countWaiting(tx, a.id, OPERATOR),
        teammate: await countWaiting(tx, a.id, randomUUID()),
      }));
    const unassigned = await counts();
    await withWorkspace(db, a.id, (tx) =>
      tx
        .update(conversation)
        .set({ assigneeOperatorId: OPERATOR })
        .where(and(eq(conversation.workspaceId, a.id), eq(conversation.id, sent.conversationId))),
    );
    const assigned = await counts();
    // Everyone sees an unassigned one. Once assigned, only its assignee and an API key do.
    expect(assigned.key).toBe(unassigned.key);
    expect(assigned.assignee).toBe(unassigned.assignee);
    expect(assigned.teammate).toBe(unassigned.teammate - 1);
  });
});

test("an ordinary visitor reply ends with the insert and reads changes in one indexed page", async () => {
  const { visitorId } = await newVisitor();
  const queries: { query: string; params: unknown[] }[] = [];
  const traced = drizzle(database.connect("app").pool, {
    schema,
    logger: { logQuery: (query, params) => queries.push({ query, params }) },
  });
  for (const body of ["First", "Second"]) {
    await withWorkspace(traced, a.id, async (tx) => {
      await appendVisitorReply(
        tx,
        a.id,
        { kind: "visitor", visitorId },
        { clientId: randomUUID(), body },
        [],
      );
      // No drafts, outbound messages or campaign triggers need another round trip under the lock.
      // Only the message that starts a chat reads the workspace's automations.
      const after = body === "First" ? 'from "automation"' : 'insert into "message"';
      expect(queries.at(-1)?.query).toContain(after);
    });
  }
  const first = await withWorkspace(traced, a.id, (tx) =>
    listVisitorMessages(tx, a.id, visitorId, undefined, 1),
  );
  expect(first.hasMore).toBe(true);
  queries.length = 0;
  const second = await withWorkspace(traced, a.id, (tx) =>
    listVisitorMessages(tx, a.id, visitorId, first.cursor, 1),
  );
  expect(second.messages.map((row) => row.body)).toEqual(["Second"]);
  expect(second.hasMore).toBe(false);
  const reads = queries.filter((one) => one.query.includes('from "message"'));
  expect(reads).toHaveLength(1);
  const client = await database.connect("migrator", 1).pool.connect();
  try {
    await client.query("begin");
    // Make Postgres show the indexed plan even for a conversation with two messages.
    await client.query("set local enable_seqscan = off");
    await client.query("set local enable_bitmapscan = off");
    await client.query("set local enable_sort = off");
    const plan = await client.query<{ "QUERY PLAN": string }>(
      `explain ${reads[0]?.query}`,
      reads[0]?.params,
    );
    const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(text).toContain("conversation_visitor_idx");
    expect(text).toMatch(/Limit.*\n\s*->\s+Index Scan using message_conversation_change_idx/);
    expect(text).toMatch(/Index Cond: .*COALESCE\(changed_seq, seq\) >/);
  } finally {
    await client.query("rollback");
    client.release();
  }
});
