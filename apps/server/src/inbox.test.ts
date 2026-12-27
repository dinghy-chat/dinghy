import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { SignJWT } from "jose";
import pg from "pg";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { lockWaiters, untilWaiting } from "../test/locks.ts";
import { signedInOperator, signIn } from "../test/operators.ts";
import { appPlan } from "../test/plans.ts";
import { readStream } from "../test/sse.ts";
import { visitorSays, visitorStarts } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import * as schema from "./db/schema.ts";
import { session } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { WORKSPACE_TURNS } from "./db/workspace-turns.ts";
import { listConversations } from "./inbox-queries.ts";
import type { Live, OperatorNotice } from "./live.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const WIDGET_ORIGIN = "https://app.example.com";
const ORIGIN = new URL(PUBLIC_URL).origin;
const logger = pino({ level: "silent" });

let database: TestDatabase;
let db: Database;
let owner: Database;
let app: App;
let a: NewWorkspace;
let b: NewWorkspace;
let cookie: string;
let otherCookie: string;
const wakes: [string, string][] = [];
const tells: [string, OperatorNotice][] = [];

const live: Live = {
  wake(workspaceId, subscriber) {
    wakes.push([workspaceId, subscriber]);
  },
  revoke() {},
  tell(workspaceId, notice) {
    tells.push([workspaceId, notice]);
  },
  tellVisitor() {},
  async subscribe() {
    return () => {};
  },
  stop() {},
};

async function operatorSession(email: string, workspaceId: string, name = "Op"): Promise<string> {
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  return (await signedInOperator({ app, auth, owner, email, name, workspaceId })).cookie;
}

const inA = (path: string) => `/v1/operator/workspaces/${a.id}${path}`;
const get = (path: string, as = cookie) => app.request(path, { headers: { cookie: as } });
const write = (method: string, path: string, body: unknown, as = cookie, origin = ORIGIN) =>
  app.request(path, {
    method,
    headers: { cookie: as, origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  const ok = async () => {};
  app = createApp({
    db,
    live,
    logger,
    checks: { postgres: ok, valkey: ok },
    stream: { heartbeatMs: 25_000, lifetimeMs: 60_000 },
    auth: createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
  });
  a = await createWorkspace(db, "Acme", [WIDGET_ORIGIN]);
  b = await createWorkspace(db, "Beta", [WIDGET_ORIGIN]);
  cookie = await operatorSession("a@example.com", a.id);
  otherCookie = await operatorSession("b@example.com", b.id);
}, 30_000);

afterAll(async () => {
  await database.drop();
});

describe("headers", () => {
  test("operator answers are never stored by a cache", async () => {
    for (const path of [inA(""), inA("/settings"), inA("/conversations"), "/v1/operator/me"]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    const session = await get("/v1/auth/get-session");
    expect(session.headers.get("cache-control")).toBe("no-store");
  });

  test("HSTS is sent only when the public URL is HTTPS", async () => {
    const at = (baseURL: string) =>
      createApp({
        db,
        logger,
        checks: { postgres: async () => {}, valkey: async () => {} },
        auth: createAuth({ db, secret: AUTH_SECRET, baseURL }),
      }).request("/healthz");
    const secure = await at("https://chat.example.com");
    expect(secure.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect((await at(PUBLIC_URL)).headers.get("strict-transport-security")).toBeNull();
  });
});

describe("membership", () => {
  test("a member reads its workspace", async () => {
    const response = await get(inA(""));
    expect(await response.json()).toEqual({
      id: a.id,
      name: "Acme",
      logoUrl: null,
      botsPaused: false,
      botsPausedBy: null,
      botsPausedAt: null,
    });
  });

  test.each(["", "/conversations", "/stream"])(
    "someone else's workspace answers %s like one that does not exist",
    async (path) => {
      const foreign = await get(inA(path), otherCookie);
      const missing = await get(
        `/v1/operator/workspaces/00000000-0000-4000-8000-000000000000${path}`,
        otherCookie,
      );
      expect(foreign.status).toBe(404);
      expect(await foreign.text()).toBe(await missing.text());
    },
  );

  test("a malformed workspace ID is a 404, not a server error", async () => {
    expect((await get("/v1/operator/workspaces/not-a-uuid")).status).toBe(404);
    expect((await get("/v1/operator/workspaces/not-a-uuid/conversations")).status).toBe(404);
  });

  test("a request with no session is refused", async () => {
    expect((await get(inA("/conversations"), "")).status).toBe(401);
  });

  test("a removed member loses access at the next request", async () => {
    const removed = await operatorSession("gone@example.com", a.id);
    expect((await get(inA(""), removed)).status).toBe(200);
    await owner.execute(
      sql`update workspace_member set removed_at = now()
          where operator_id = (select id from operator where email = 'gone@example.com')`,
    );
    expect((await get(inA(""), removed)).status).toBe(404);
  });

  test("a write from another site is refused", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "hello");
    const response = await write(
      "PATCH",
      inA(`/conversations/${conversationId}`),
      { status: "closed" },
      cookie,
      "https://evil.example.com",
    );
    expect(response.status).toBe(403);
  });
});

/**
 * A limit right on a backward scan of this index. The policies put a check of the workspace, which
 * runs once, between the two.
 */
const pageScan = (index: string) =>
  new RegExp(
    `Limit.*\\n(\\s*->\\s+Result.*\\n\\s*One-Time Filter:.*\\n)?\\s*->\\s+Index (Only )?Scan Backward using ${index} `,
  );

describe("conversations", () => {
  test("a visitor's message appears with its context and last message", async () => {
    const { conversationId } = await visitorStarts(
      app,
      a.publicKey,
      "Import help\nThe import stops",
    );
    const response = await get(inA("/conversations"));
    const { conversations } = (await response.json()) as {
      conversations: { id: string; lastMessage: { body: string; fromVisitor: boolean } }[];
    };
    const found = conversations.find((row) => row.id === conversationId);
    expect(found).toMatchObject({
      subject: "Import help",
      lastMessage: { body: "Import help\nThe import stops", fromVisitor: true },
    });
  });

  test("a signed-in visitor's context reaches the operator", async () => {
    const token = await new SignJWT({
      email: "pat@example.com",
      name: "Pat Doe",
      attributes: { plan: "pro" },
    })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(a.publicKey)
      .setSubject("user-42")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(a.signingSecret));
    const sent = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: WIDGET_ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "ctx", body: "Signed in" }),
    });
    const { conversationId } = (await sent.json()) as { conversationId: string };
    const response = await get(inA(`/conversations/${conversationId}/messages`));
    const body = (await response.json()) as { conversation: { visitor: unknown } };
    expect(body.conversation.visitor).toMatchObject({
      email: "pat@example.com",
      userId: "user-42",
      name: "Pat Doe",
      attributes: { plan: "pro" },
    });
  });

  test("the list shows no other workspace's conversations", async () => {
    await visitorStarts(app, b.publicKey, "Private to B");
    const text = await (await get(inA("/conversations"))).text();
    expect(text).not.toContain("Private to B");
  });

  test("another workspace's conversation is a 404", async () => {
    const { conversationId } = await visitorStarts(app, b.publicKey, "Private to B");
    expect((await get(inA(`/conversations/${conversationId}/messages`))).status).toBe(404);
    expect(
      (
        await write("POST", inA(`/conversations/${conversationId}/messages`), {
          clientId: "x",
          body: "cross",
        })
      ).status,
    ).toBe(404);
    expect(
      (await write("PATCH", inA(`/conversations/${conversationId}`), { status: "closed" })).status,
    ).toBe(404);
  });

  test("paging skips nothing when rows share a millisecond", async () => {
    const own = await createWorkspace(db, "Ties", [WIDGET_ORIGIN]);
    const ownCookie = await operatorSession("ties@example.com", own.id);
    for (let i = 0; i < 5; i++) await visitorStarts(app, own.publicKey, `t${i}`);
    await owner.execute(sql`
      update conversation set updated_at = '2026-01-01 00:00:00.123456+00'
      where workspace_id = ${own.id}
    `);
    const base = `/v1/operator/workspaces/${own.id}/conversations?limit=2`;
    const seen: string[] = [];
    let path = base;
    for (let more = true; more; ) {
      const page = (await (await get(path, ownCookie)).json()) as {
        conversations: { id: string; updatedAt: string }[];
        hasMore: boolean;
      };
      seen.push(...page.conversations.map((row) => row.id));
      const last = page.conversations.at(-1);
      path = `${base}&beforeUpdatedAt=${last?.updatedAt}&beforeId=${last?.id}`;
      more = page.hasMore;
    }
    expect(new Set(seen).size).toBe(5);
  });

  test("a list refresh can reuse older rows only when the first page covers the changes", async () => {
    const own = await createWorkspace(db, "Refresh", [WIDGET_ORIGIN]);
    const as = await operatorSession("refresh-pages@example.com", own.id);
    const older = await visitorStarts(app, own.publicKey, "Older");
    const newer = await visitorStarts(app, own.publicKey, "Newer");
    const base = `/v1/operator/workspaces/${own.id}/conversations`;
    const read = async (after: string) => {
      const response = await get(`${base}?limit=1&changesAfter=${after}`, as);
      expect(response.status).toBe(200);
      return (await response.json()) as {
        conversations: { id: string }[];
        sync: { cursor: string; refreshOlder: boolean };
      };
    };
    const first = await read("0");
    expect(first.sync.cursor).toMatch(/^\d+\.\d+$/);
    expect((await read(first.sync.cursor)).sync.refreshOlder).toBe(false);
    await visitorSays(app, own.publicKey, older.token, "Now the newest");
    const moved = await read(first.sync.cursor);
    expect(moved.conversations[0]?.id).toBe(older.conversationId);
    expect(moved.sync.refreshOlder).toBe(false);
    await write("PATCH", `${base}/${newer.conversationId}`, { status: "closed" }, as);
    const closed = await read(moved.sync.cursor);
    expect(closed.sync.refreshOlder).toBe(true);
    await owner.execute(
      sql`update workspace set feed_generation = feed_generation + 1 where id = ${own.id}`,
    );
    expect((await read(closed.sync.cursor)).sync.refreshOlder).toBe(true);
    expect((await get(`${base}?changesAfter=bad`, as)).status).toBe(400);
  });

  test("the list pages by newest activity", async () => {
    const own = await createWorkspace(db, "Paged", [WIDGET_ORIGIN]);
    const ownCookie = await operatorSession("paged@example.com", own.id);
    for (let i = 0; i < 3; i++) await visitorStarts(app, own.publicKey, `m${i}`);
    const base = `/v1/operator/workspaces/${own.id}/conversations`;
    const first = (await (await get(`${base}?limit=2`, ownCookie)).json()) as {
      conversations: { id: string; updatedAt: string; lastMessage: { body: string } }[];
      hasMore: boolean;
    };
    expect(first.conversations.map((row) => row.lastMessage.body)).toEqual(["m2", "m1"]);
    expect(first.hasMore).toBe(true);
    const last = first.conversations.at(-1);
    const second = (await (
      await get(
        `${base}?limit=2&beforeUpdatedAt=${last?.updatedAt}&beforeId=${last?.id}`,
        ownCookie,
      )
    ).json()) as { conversations: { lastMessage: { body: string } }[]; hasMore: boolean };
    expect(second.conversations.map((row) => row.lastMessage.body)).toEqual(["m0"]);
    expect(second.hasMore).toBe(false);
  });

  test("a later list page is one bounded index scan, with no sort, and one probe per last message", async () => {
    const own = await createWorkspace(db, "Planned", [WIDGET_ORIGIN]);
    for (let i = 0; i < 3; i++) await visitorStarts(app, own.publicKey, `p${i}`);
    const queries: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(database.connect("app").pool, {
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    const page = await withWorkspace(traced, own.id, (tx) =>
      listConversations(tx, own.id, null, "open", { assignee: { kind: "all" } }, undefined, 2),
    );
    const last = page.conversations.at(-1);
    queries.length = 0;
    await withWorkspace(traced, own.id, (tx) =>
      listConversations(tx, own.id, null, "open", { assignee: { kind: "all" } }, last, 2),
    );
    const list = queries.filter((one) => one.query.includes('from "conversation"'));
    expect(list).toHaveLength(1);
    const [listed] = list;
    if (listed === undefined) throw new Error("No list query ran.");
    const text = await appPlan(database, own.id, listed);
    // The limit sits right on the index scan, so the joins below run for the page only.
    expect(text).toMatch(pageScan("conversation_open_idx"));
    expect(text).toMatch(/Index Cond: .*ROW\(updated_at, id\) </);
    expect(text).toMatch(/Index Scan Backward using message_conversation_idx/);
    // The handler's key: one probe of each table's conversation index.
    expect(text).toMatch(/Index Scan Backward using message_api_key_conversation_idx/);
    expect(text).toMatch(/Index Scan Backward using draft_reply_conversation_idx/);
    expect(text).not.toMatch(/Sort/);
  });

  test("a label's list reads the label once, not for each conversation", async () => {
    const own = await createWorkspace(db, "Labelled", [WIDGET_ORIGIN]);
    const { visitorId } = await visitorStarts(app, own.publicKey, "Hello");
    // Enough rows that Postgres would rather walk the list than start from the label.
    await owner.execute(sql`
      insert into label (workspace_id, id, name) values (${own.id}, ${own.id}, 'Old')`);
    await owner.execute(sql`
      insert into conversation (workspace_id, visitor_id, updated_at)
      select ${own.id}, ${visitorId}, now() - n * interval '1 minute' from generate_series(1, 5000) n`);
    await owner.execute(sql`
      insert into conversation_label (workspace_id, conversation_id, label_id)
      select workspace_id, id, ${own.id} from conversation where workspace_id = ${own.id}
      order by updated_at limit 1000`);
    await owner.execute(sql`analyze conversation, conversation_label`);
    const queries: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(database.connect("app").pool, {
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    const labelled = { assignee: { kind: "all" }, labelId: own.id } as const;
    await withWorkspace(traced, own.id, (tx) =>
      listConversations(tx, own.id, null, "open", labelled, undefined, 2),
    );
    const listed = queries.find((one) => one.query.includes('from "conversation"'));
    if (listed === undefined) throw new Error("No list query ran.");
    const text = await appPlan(database, own.id, listed);
    expect(text).toMatch(/on conversation_label l/);
    expect(text).not.toMatch(/on conversation_label l .*\n\s*Index Cond: .*conversation_id =/);
  });
});

describe("the assignee filter", () => {
  type Page = {
    conversations: { id: string; updatedAt: string; assigneeOperatorId: string | null }[];
    hasMore: boolean;
  };

  /** A workspace of two operators, with conversations for each, and some for no one. */
  async function team() {
    const own = await createWorkspace(db, "Filtered", [WIDGET_ORIGIN]);
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const ann = await signedInOperator({ app, auth, owner, name: "Ann", workspaceId: own.id });
    const bo = await signedInOperator({ app, auth, owner, name: "Bo", workspaceId: own.id });
    const base = `/v1/operator/workspaces/${own.id}/conversations`;
    const start = async (body: string, assignee: string | null) => {
      const { conversationId } = await visitorStarts(app, own.publicKey, body);
      if (assignee !== null) {
        const assigned = await write(
          "PUT",
          `${base}/${conversationId}/assignee`,
          { operatorId: assignee },
          ann.cookie,
        );
        expect(assigned.status).toBe(200);
      }
      return conversationId;
    };
    const list = async (query: string, as = ann.cookie) => {
      const response = await get(`${base}?${query}`, as);
      expect(response.status).toBe(200);
      return (await response.json()) as Page;
    };
    return { own, ann, bo, base, start, list };
  }

  test("me lists the caller's, none lists no one's, and no filter lists all", async () => {
    const { ann, bo, start, list } = await team();
    const annOne = await start("for Ann", ann.id);
    const boOne = await start("for Bo", bo.id);
    const nobody = await start("for no one", null);
    const ids = (page: Page) => page.conversations.map((row) => row.id).sort();
    expect(ids(await list("assignee=me"))).toEqual([annOne]);
    expect(ids(await list("assignee=me", bo.cookie))).toEqual([boOne]);
    expect(ids(await list("assignee=none"))).toEqual([nobody]);
    expect(ids(await list(""))).toEqual([annOne, boOne, nobody].sort());
  });

  test("the reply queue matches the badge, pages by the first unanswered message and excludes snoozes", async () => {
    const { ann, bo, start, list, base } = await team();
    const first = await start("first", ann.id);
    const second = await start("second", null);
    const third = await start("for Bo", bo.id);
    const page = await list("queue=personal&limit=1");
    expect(page).toMatchObject({
      waiting: 2,
      hasMore: true,
      conversations: [{ id: first, waitingSince: expect.any(String) }],
    });
    const cursor = (page.conversations[0] as { queueAt?: string }).queueAt;
    expect(await list(`queue=personal&beforeUpdatedAt=${cursor}&beforeId=${first}`)).toMatchObject({
      conversations: [{ id: second }],
      hasMore: false,
    });
    expect(await list("queue=waiting")).toMatchObject({
      conversations: [{ id: first }, { id: second }, { id: third }],
    });
    expect(
      (await write("PATCH", `${base}/${first}`, { snooze: { until: null } }, ann.cookie)).status,
    ).toBe(200);
    expect(await list("queue=personal")).toMatchObject({
      waiting: 1,
      conversations: [{ id: second }],
    });
    expect(await list("queue=snoozed")).toMatchObject({ conversations: [{ id: first }] });
    expect(await list("queue=waiting&assignee=me", bo.cookie)).toMatchObject({
      conversations: [{ id: third }],
    });
  });

  test("the longest wait comes first when asked, then the rest by newest activity, across pages", async () => {
    const { ann, start, list, base } = await team();
    const [first = "", second = "", third = "", fourth = ""] = [
      await start("first", null),
      await start("second", null),
      await start("third", null),
      await start("fourth", null),
    ];
    // Two no longer wait: the second got a reply before the first did, so the first is newer.
    for (const answered of [second, first]) {
      const sent = await write(
        "POST",
        `${base}/${answered}/messages`,
        { clientId: crypto.randomUUID(), body: "Hello" },
        ann.cookie,
      );
      expect(sent.status).toBe(201);
    }
    const ids = (page: Page) => page.conversations.map((row) => row.id);
    expect(ids(await list("sort=wait"))).toEqual([third, fourth, first, second]);
    // Each page goes on from the last row of the page before, waiting or not.
    const walked: string[] = [];
    let after = "";
    for (let page = 0; page < 4; page += 1) {
      const [row] = (await list(`sort=wait&limit=1${after}`)).conversations as {
        id: string;
        queueAt?: string;
      }[];
      walked.push(row?.id ?? "");
      after = `&beforeUpdatedAt=${row?.queueAt}&beforeId=${row?.id}`;
    }
    expect(walked).toEqual([third, fourth, first, second]);
    // The usual order stays by activity.
    expect(ids(await list(""))).toEqual([first, second, fourth, third]);
  });

  test("every list counts the open conversations of each filter, for the caller", async () => {
    const { ann, bo, start, list } = await team();
    await start("one for Ann", ann.id);
    await start("two for Ann", ann.id);
    await start("for Bo", bo.id);
    await start("for no one", null);
    const counts = (page: Page) => (page as Page & { openBy: unknown }).openBy;
    expect(counts(await list(""))).toEqual({ all: 4, mine: 2, unassigned: 1 });
    expect(counts(await list("status=closed", bo.cookie))).toEqual({
      all: 4,
      mine: 1,
      unassigned: 1,
    });
    expect(counts(await list("assignee=none"))).toEqual({ all: 4, mine: 2, unassigned: 1 });
  });

  test("the filter applies to closed conversations too", async () => {
    const { ann, base, start, list } = await team();
    const closed = await start("closed for Ann", ann.id);
    await start("open for Ann", ann.id);
    await write("PATCH", `${base}/${closed}`, { status: "closed" }, ann.cookie);
    const page = await list("status=closed&assignee=me");
    expect(page.conversations.map((row) => row.id)).toEqual([closed]);
    expect((await list("status=closed&assignee=none")).conversations).toEqual([]);
  });

  test("paging with a filter skips nothing and never shows another operator's", async () => {
    const { ann, bo, start, list } = await team();
    const mine: string[] = [];
    for (let i = 0; i < 5; i++) {
      mine.push(await start(`mine ${i}`, ann.id));
      await start(`theirs ${i}`, bo.id);
      await start(`no one's ${i}`, null);
    }
    const seen: Page["conversations"] = [];
    let query = "assignee=me&limit=2";
    for (let more = true; more; ) {
      const page = await list(query);
      seen.push(...page.conversations);
      const last = page.conversations.at(-1);
      query = `assignee=me&limit=2&beforeUpdatedAt=${last?.updatedAt}&beforeId=${last?.id}`;
      more = page.hasMore;
    }
    expect(seen.map((row) => row.id).sort()).toEqual(mine.sort());
    expect(seen.every((row) => row.assigneeOperatorId === ann.id)).toBe(true);
  });

  test("a value it does not know is refused", async () => {
    const { base, ann } = await team();
    expect((await get(`${base}?assignee=everyone`, ann.cookie)).status).toBe(400);
  });

  test("a page of one operator's is one bounded scan of the assignee index, with no sort", async () => {
    const { own, ann, start } = await team();
    for (let i = 0; i < 3; i++) await start(`p${i}`, ann.id);
    const queries: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(database.connect("app").pool, {
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    const mine = { kind: "operator", operatorId: ann.id } as const;
    const page = await withWorkspace(traced, own.id, (tx) =>
      listConversations(tx, own.id, null, "open", { assignee: mine }, undefined, 2),
    );
    queries.length = 0;
    await withWorkspace(traced, own.id, (tx) =>
      listConversations(tx, own.id, null, "open", { assignee: mine }, page.conversations.at(-1), 2),
    );
    const list = queries.filter((one) => one.query.includes('from "conversation"'));
    const [listed] = list;
    if (listed === undefined) throw new Error("No list query ran.");
    const text = await appPlan(database, own.id, listed);
    // The limit sits right on the index scan, so the joins below run for the page only.
    expect(text).toMatch(pageScan("conversation_open_assignee_idx"));
    expect(text).toMatch(/Index Cond: .*ROW\(updated_at, id\) </);
    expect(text).not.toMatch(/Sort/);
  });
});

describe("replies", () => {
  test("a reply reaches the visitor's history and wakes both streams", async () => {
    const { token, conversationId } = await visitorStarts(app, a.publicKey, "Question");
    wakes.length = 0;
    const response = await write("POST", inA(`/conversations/${conversationId}/messages`), {
      clientId: "reply-1",
      body: "Answer",
    });
    expect(response.status).toBe(201);
    const history = await app.request(`/v1/widget/${a.publicKey}/messages`, {
      headers: { origin: WIDGET_ORIGIN, authorization: `Bearer ${token}` },
    });
    const { messages } = (await history.json()) as {
      messages: { body: string; fromVisitor: boolean; clientId: string | null }[];
    };
    expect(messages.at(-1)).toMatchObject({ body: "Answer", fromVisitor: false, clientId: null });
    expect(wakes.map(([, subscriber]) => subscriber)).toContain("operators");
    expect(wakes).toHaveLength(2);
  });

  test("a thread reads its newest page first, then the pages before it, in commit order", async () => {
    const { token, conversationId } = await visitorStarts(app, a.publicKey, "m0");
    for (let i = 1; i < 5; i++) await visitorSays(app, a.publicKey, token, `m${i}`);
    type Page = { messages: { body: string; seq: string }[]; hasMore: boolean };
    const page = async (query: string) => {
      const response = await get(inA(`/conversations/${conversationId}/messages?${query}`));
      expect(response.status).toBe(200);
      const read = (await response.json()) as Page;
      return { bodies: read.messages.map((one) => one.body), read };
    };
    const newest = await page("before=end&limit=2");
    expect(newest.bodies).toEqual(["m3", "m4"]);
    expect(newest.read.hasMore).toBe(true);
    const middle = await page(`before=${newest.read.messages[0]?.seq}&limit=2`);
    expect(middle.bodies).toEqual(["m1", "m2"]);
    expect(middle.read.hasMore).toBe(true);
    const oldest = await page(`before=${middle.read.messages[0]?.seq}&limit=2`);
    expect(oldest.bodies).toEqual(["m0"]);
    expect(oldest.read.hasMore).toBe(false);
    // A sync cursor reads forward only.
    const both = await get(
      inA(`/conversations/${conversationId}/messages?before=end&changesAfter=0`),
    );
    expect(both.status).toBe(400);
  });

  test("the newest page starts change tracking even for messages on an older page", async () => {
    const { conversationId, first, token } = await visitorStarts(app, a.publicKey, "Old");
    await visitorSays(app, a.publicKey, token, "Newest");
    const path = inA(`/conversations/${conversationId}/messages`);
    const newest = await (await get(`${path}?before=end&limit=1`)).json();
    expect(newest).toMatchObject({
      messages: [{ body: "Newest" }],
      hasMore: true,
      sync: { cursor: expect.any(String), resync: false },
    });
    const changes = `${path}?changesAfter=${newest.sync.cursor}`;
    expect(await (await get(changes)).json()).toMatchObject({ messages: [] });
    expect((await write("DELETE", `${path}/${first.id}`, {})).status).toBe(200);
    await visitorSays(app, a.publicKey, token, "Later");
    const delta = await (await get(`${changes}&limit=1`)).json();
    expect(delta).toMatchObject({ messages: [{ id: first.id, deleted: true }], hasMore: true });
    expect(await (await get(`${path}?changesAfter=${delta.sync.cursor}`)).json()).toMatchObject({
      messages: [{ body: "Later" }],
      hasMore: false,
    });
  });

  test("thread sync sends only new and changed messages, and resets an old generation", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Question");
    const path = inA(`/conversations/${conversationId}/messages`);
    const first = (await (
      await write("POST", path, { clientId: "thread-sync-first", body: "First" })
    ).json()) as { id: string; seq: string };
    const initial = (await (await get(`${path}?changesAfter=0`)).json()) as {
      sync: { cursor: string };
    };
    const empty = await (await get(`${path}?changesAfter=${initial.sync.cursor}`)).json();
    expect(empty).toMatchObject({
      messages: [],
      sync: { cursor: initial.sync.cursor, resync: false },
    });
    expect((await write("PATCH", `${path}/${first.id}`, { body: "Edited" })).status).toBe(200);
    const second = (await (
      await write("POST", path, { clientId: "thread-sync-second", body: "Second" })
    ).json()) as { id: string };
    const delta = await (await get(`${path}?changesAfter=${initial.sync.cursor}`)).json();
    expect(delta.messages).toMatchObject([
      { id: first.id, seq: first.seq, body: "Edited" },
      { id: second.id, body: "Second" },
    ]);
    const old = await (await get(`${path}?changesAfter=999999999.0`)).json();
    expect(old).toMatchObject({
      sync: { resync: true },
      messages: expect.arrayContaining([expect.objectContaining({ id: first.id })]),
    });
  });

  test("a retry returns the original and creates nothing", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Question");
    const path = inA(`/conversations/${conversationId}/messages`);
    const body = { clientId: "retry", body: "Once" };
    const first = (await (await write("POST", path, body)).json()) as { id: string };
    const second = await write("POST", path, body);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { id: string }).id).toBe(first.id);
  });

  test("a retry after a close still returns the original", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Question");
    const path = inA(`/conversations/${conversationId}`);
    const body = { clientId: "before-close", body: "Sent before the close" };
    const first = (await (await write("POST", `${path}/messages`, body)).json()) as { id: string };
    await write("PATCH", path, { status: "closed" });
    const retry = await write("POST", `${path}/messages`, body);
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { id: string }).id).toBe(first.id);
  });

  test.each([
    ["an empty body", { clientId: "a", body: " " }],
    ["a NUL byte", { clientId: "a", body: "a\0b" }],
    ["a bad client ID", { clientId: "a b", body: "hello" }],
  ])("%s is refused", async (_name, payload) => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Question");
    const response = await write("POST", inA(`/conversations/${conversationId}/messages`), payload);
    expect(response.status).toBe(400);
  });

  test("the first operator reply assigns an unassigned conversation, with its event", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Who answers?");
    const path = inA(`/conversations/${conversationId}`);
    const assignee = async () =>
      (
        (await (await get(`${path}/messages`)).json()) as {
          conversation: { assigneeOperatorId: string | null };
        }
      ).conversation.assigneeOperatorId;
    const events = () =>
      owner.execute<{ count: number }>(
        sql`select count(*)::int as count from event
            where workspace_id = ${a.id} and kind = 'conversation.assigned'
              and payload->>'conversationId' = ${conversationId}`,
      );
    expect(await assignee()).toBeNull();
    await write("POST", `${path}/messages`, { clientId: "first-reply", body: "Me" });
    const [replier] = await owner
      .select({ id: schema.operator.id })
      .from(schema.operator)
      .where(eq(schema.operator.email, "a@example.com"));
    expect(await assignee()).toBe(replier?.id);
    expect((await events()).rows[0]?.count).toBe(1);
    // An unassign later is kept: only the first reply assigns.
    await write("PUT", `${path}/assignee`, { operatorId: null });
    await write("POST", `${path}/messages`, { clientId: "second-reply", body: "Again" });
    expect(await assignee()).toBeNull();
  });

  test("a reply keeps the assignee the conversation already has", async () => {
    const own = await createWorkspace(db, "Kept", [WIDGET_ORIGIN]);
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const ann = await signedInOperator({ app, auth, owner, name: "Ann", workspaceId: own.id });
    const bo = await signedInOperator({ app, auth, owner, name: "Bo", workspaceId: own.id });
    const { conversationId } = await visitorStarts(app, own.publicKey, "Hello");
    const path = `/v1/operator/workspaces/${own.id}/conversations/${conversationId}`;
    await write("PUT", `${path}/assignee`, { operatorId: ann.id }, ann.cookie);
    expect(
      (await write("POST", `${path}/messages`, { clientId: "bo", body: "Hi" }, bo.cookie)).status,
    ).toBe(201);
    const read = (await (await get(`${path}/messages`, bo.cookie)).json()) as {
      conversation: { assigneeOperatorId: string | null };
    };
    expect(read.conversation.assigneeOperatorId).toBe(ann.id);
  });

  test("a closed conversation refuses a reply, until it reopens", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Question");
    const path = inA(`/conversations/${conversationId}`);
    expect((await write("PATCH", path, { status: "closed" })).status).toBe(200);
    const refused = await write("POST", `${path}/messages`, { clientId: "late", body: "Late" });
    expect(refused.status).toBe(409);
    await write("PATCH", path, { status: "open" });
    expect(
      (await write("POST", `${path}/messages`, { clientId: "late", body: "Now" })).status,
    ).toBe(201);
  });
});

describe("a read-only workspace's welcome chat", () => {
  test("an operator replies there in text and nowhere else, and suspension still stops it", async () => {
    const space = await createWorkspace(db, "Lapsed", [WIDGET_ORIGIN]);
    const as = await operatorSession("lapsed@example.com", space.id);
    const inSpace = (path: string) => `/v1/operator/workspaces/${space.id}${path}`;
    const made = await write("POST", inSpace("/api-keys"), { name: "Bot" }, as);
    const { token } = (await made.json()) as { token: string };
    const welcome = (await visitorStarts(app, space.publicKey, "Hi")).conversationId;
    const other = (await visitorStarts(app, space.publicKey, "Hello")).conversationId;
    await owner
      .update(schema.conversation)
      .set({ welcome: true })
      .where(eq(schema.conversation.id, welcome));
    await owner
      .insert(schema.subscription)
      .values({ workspaceId: space.id, stripeCustomerId: "cus_test", readOnlyAt: new Date() });
    const replyIn = (chat: string, by = as) =>
      write("POST", inSpace(`/conversations/${chat}/messages`), { clientId: "r1", body: "Hi" }, by);

    expect((await replyIn(welcome)).status).toBe(201);
    const refused = await replyIn(other);
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({ error: { code: "read_only" } });
    const byKey = await app.request(inSpace(`/conversations/${welcome}/messages`), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ clientId: "k1", body: "Hi" }),
    });
    expect(byKey.status).toBe(402);
    // Closing is another write, which read-only still refuses in the welcome chat.
    expect(
      (await write("PATCH", inSpace(`/conversations/${welcome}`), { status: "closed" }, as)).status,
    ).toBe(402);

    await owner
      .update(schema.workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(schema.workspace.id, space.id));
    const suspended = await write(
      "POST",
      inSpace(`/conversations/${welcome}/messages`),
      { clientId: "r2", body: "Again" },
      as,
    );
    expect(suspended.status).toBe(403);
  });
});

describe("status", () => {
  test("closing moves a conversation between the lists, and adds one event", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Question");
    const path = inA(`/conversations/${conversationId}`);
    await write("PATCH", path, { status: "closed" });
    await write("PATCH", path, { status: "closed" });
    const list = async (status: string) => {
      const response = await get(inA(`/conversations?status=${status}&limit=100`));
      const body = (await response.json()) as { conversations: { id: string }[] };
      return body.conversations.map((row) => row.id);
    };
    expect(await list("closed")).toContain(conversationId);
    expect(await list("open")).not.toContain(conversationId);
    const { rows } = await owner.execute<{ count: string }>(sql`
      select count(*) from event
      where kind = 'conversation.closed' and payload->>'conversationId' = ${conversationId}
    `);
    expect(rows[0]?.count).toBe("1");
  });
});

describe("the stream", () => {
  async function read(path: string, as: string, until: string) {
    const response = await get(path, as);
    expect(response.status).toBe(200);
    return readStream(response, until);
  }

  test("with no cursor it starts at the present", async () => {
    await visitorStarts(app, a.publicKey, "Before connecting");
    const text = await read(inA("/stream"), cookie, "event: ready");
    expect(text).not.toContain("event: change");
    expect(text).toMatch(/"cursor":"\d+\.\d+"/);
  });

  test("from a cursor, an operator catches up on messages and closes", async () => {
    const before = await read(inA("/stream"), cookie, "event: ready");
    const cursor = /"cursor":"(\d+\.\d+)"/.exec(before)?.[1];
    const { conversationId } = await visitorStarts(app, a.publicKey, "While away");
    await write("PATCH", inA(`/conversations/${conversationId}`), { status: "closed" });
    const text = await read(inA(`/stream?after=${cursor}`), cookie, "event: ready");
    expect(text).toContain('"kind":"message.created"');
    expect(text).toContain(conversationId);
    // An event names what changed, and holds no chat text.
    expect(text).not.toContain("While away");
    expect(text).toContain('"kind":"conversation.closed"');
  });

  test("it shows no other workspace's changes", async () => {
    const before = await read(inA("/stream"), cookie, "event: ready");
    const cursor = /"cursor":"(\d+\.\d+)"/.exec(before)?.[1];
    await visitorStarts(app, b.publicKey, "Private to B");
    const text = await read(inA(`/stream?after=${cursor}`), cookie, "event: ready");
    expect(text).not.toContain("Private to B");
  });

  /** Commits this many changes at once, as a busy hour does. */
  const addChanges = (workspaceId: string, count: number) =>
    owner.execute(sql`
      with moved as (
        update workspace set event_seq = event_seq + ${count}
        where id = ${workspaceId} returning event_seq
      )
      insert into event (workspace_id, seq, kind, payload, needs_alert)
      select ${workspaceId}, event_seq - ${count} + n, 'team.changed', '{}', false
      from moved, generate_series(1, ${count}::int) as n
    `);
  const changesIn = (text: string) => text.split("event: change").length - 1;
  const lastCursor = (text: string) => [...text.matchAll(/"cursor":"(\d+\.\d+)"/g)].at(-1)?.[1];

  test("a client one page behind gets each change, and further behind starts afresh", async () => {
    const cursor = lastCursor(await read(inA("/stream"), cookie, "event: ready"));
    await addChanges(a.id, 100);
    // Another workspace's changes do not count.
    await addChanges(b.id, 200);
    const near = await read(inA(`/stream?after=${cursor}`), cookie, "event: ready");
    expect(changesIn(near)).toBe(100);
    expect(near).not.toContain("event: resync");

    await addChanges(a.id, 1);
    const far = await read(inA(`/stream?after=${cursor}`), cookie, "event: ready");
    expect(changesIn(far)).toBe(0);
    expect(far.match(/^event: \w+/gm)).toEqual(["event: resync", "event: ready"]);
    const present = await read(inA("/stream"), cookie, "event: ready");
    expect(lastCursor(far)).toBe(lastCursor(present));
  });

  test("a fresh start skips no change that commits at the same moment", async () => {
    const cursor = lastCursor(await read(inA("/stream"), cookie, "event: ready"));
    await addChanges(a.id, 101);
    let far = "";
    await owner.transaction(async (tx) => {
      // It holds its place in the sequence, and nobody else sees it yet.
      await tx.execute(sql`
        with moved as (
          update workspace set event_seq = event_seq + 1 where id = ${a.id} returning event_seq
        )
        insert into event (workspace_id, seq, kind, payload, needs_alert)
        select ${a.id}, event_seq, 'billing.changed', '{}', false from moved
      `);
      far = await read(inA(`/stream?after=${cursor}`), cookie, "event: ready");
    });
    expect(far).toContain("event: resync");
    const next = await read(inA(`/stream?after=${lastCursor(far)}`), cookie, "event: ready");
    expect(changesIn(next)).toBe(1);
    expect(next).toContain('"kind":"billing.changed"');
  });

  test("an open stream sends each change of a burst longer than a page", async () => {
    let wake = () => {};
    const instance = createApp({
      db,
      live: {
        ...live,
        async subscribe(_workspaceId, _subscriber, session) {
          wake = () => session.wake();
          return () => {};
        },
      },
      logger,
      checks: { postgres: async () => {}, valkey: async () => {} },
      auth: createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
    });
    const response = await instance.request(inA("/stream"), { headers: { cookie } });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (isDone: () => boolean) => {
      while (reader !== undefined && !isDone()) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await until(() => text.includes("event: ready"));
    await addChanges(a.id, 250);
    wake();
    await until(() => changesIn(text) === 250 || text.includes("event: resync"));
    expect(changesIn(text)).toBe(250);
    expect(text).not.toContain("event: resync");
    await reader?.cancel();
  });

  test("a stream's session check leaves renewal to requests that can set the cookie", async () => {
    const renewing = await operatorSession("no-refresh@example.com", a.id);
    let wake = () => {};
    const waking: Live = {
      ...live,
      async subscribe(_workspaceId, _subscriber, session) {
        wake = () => session.wake();
        return () => {};
      },
    };
    const instance = createApp({
      db,
      live: waking,
      logger,
      checks: { postgres: async () => {}, valkey: async () => {} },
      auth: createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
    });
    const response = await instance.request(inA("/stream"), { headers: { cookie: renewing } });
    const reader = response.body?.getReader();
    // Wait for the stream to finish opening, so the opening request's renewal is behind it.
    const decoder = new TextDecoder();
    for (let text = ""; reader !== undefined && !text.includes("event: ready"); ) {
      const { value } = await reader.read();
      text += decoder.decode(value);
    }
    // A renewal is now due, and the next wake's check must not use it up.
    const aged = sql`user_id = (select id from operator where email = 'no-refresh@example.com')`;
    await owner.execute(sql`
      update session set updated_at = now() - interval '2 days',
        expires_at = now() + interval '5 days'
      where ${aged}
    `);
    wake();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const { rows } = await owner.execute<{ renewed: boolean }>(
      sql`select expires_at > now() + interval '6 days' as renewed from session where ${aged}`,
    );
    expect(rows[0]?.renewed).toBe(false);
    await reader?.cancel();
  });

  test("each wake of an operator stream takes one connection, for the check and the read", async () => {
    const { pool } = database.connect("app", 5);
    const counted = drizzle(pool, { schema });
    let checkouts = 0;
    pool.on("acquire", () => {
      checkouts += 1;
    });
    let wake = () => {};
    const instance = createApp({
      db: counted,
      live: {
        ...live,
        async subscribe(_workspaceId, _subscriber, session) {
          wake = () => session.wake();
          return () => {};
        },
      },
      logger,
      checks: { postgres: async () => {}, valkey: async () => {} },
      auth: createAuth({ db: counted, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
    });
    const response = await instance.request(inA("/stream"), { headers: { cookie } });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (needle: string, from = 0) => {
      while (reader !== undefined && !text.slice(from).includes(needle)) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await until("event: ready");
    const before = text.length;
    await visitorStarts(app, a.publicKey, "Counted");
    checkouts = 0;
    wake();
    await until("event: change", before);
    expect(checkouts).toBe(1);
    await reader?.cancel();
  });

  test("a revoked session closes the stream at the next wake", async () => {
    const revoked = await operatorSession("revoked@example.com", a.id);
    let wake = () => {};
    const waking: Live = {
      ...live,
      async subscribe(_workspaceId, _subscriber, session) {
        wake = () => session.wake();
        return () => {};
      },
    };
    const instance = createApp({
      db,
      live: waking,
      logger,
      checks: { postgres: async () => {}, valkey: async () => {} },
      auth: createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }),
    });
    const response = await instance.request(inA("/stream"), { headers: { cookie: revoked } });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (needle: string) => {
      while (reader !== undefined && !text.includes(needle)) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await until("event: ready");
    await withWorkspace(db, a.id, async () => {});
    await owner.delete(session);
    wake();
    await until("event: close");
    expect(text).toContain('"reason":"unauthorized"');
    // Other tests' sessions are gone too, so sign in again.
    cookie = await signInAgain("a@example.com");
    otherCookie = await signInAgain("b@example.com");
  });

  async function signInAgain(email: string): Promise<string> {
    return signIn(app, createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL }), email);
  }
});

describe("user context from older tokens", () => {
  const sign = (attributes: Record<string, unknown>, issuedAt: number) =>
    new SignJWT({ attributes })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(a.publicKey)
      .setSubject("two-tokens")
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 3600)
      .sign(new TextEncoder().encode(a.signingSecret));

  test("a token with a fractional issue time works", async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(a.publicKey)
      .setSubject("fractional")
      .setIssuedAt(Date.now() / 1000)
      .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
      .sign(new TextEncoder().encode(a.signingSecret));
    const response = await app.request(`/v1/widget/${a.publicKey}/me`, {
      headers: { origin: WIDGET_ORIGIN, authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
  });

  test("a request with an older token cannot overwrite newer context", async () => {
    const now = Math.floor(Date.now() / 1000);
    const me = async (token: string) =>
      app.request(`/v1/widget/${a.publicKey}/me`, {
        headers: { origin: WIDGET_ORIGIN, authorization: `Bearer ${token}` },
      });
    await me(await sign({ plan: "pro" }, now));
    await me(await sign({ plan: "free" }, now - 60));
    const { rows } = await owner.execute<{ attributes: unknown }>(
      sql`select attributes from visitor where user_id = 'two-tokens'`,
    );
    expect(rows[0]?.attributes).toEqual({ plan: "pro" });
    await me(await sign({ plan: "team" }, now + 1));
    const after = await owner.execute<{ attributes: unknown }>(
      sql`select attributes from visitor where user_id = 'two-tokens'`,
    );
    expect(after.rows[0]?.attributes).toEqual({ plan: "team" });
  });
});

interface ThreadPage {
  conversation: { startedPage: string | null };
  messages: {
    body: string;
    fromVisitor: boolean;
    authorOperatorId: string | null;
    authorName: string | null;
  }[];
}

describe("who sent a reply", () => {
  test("each operator reply names its sender, and a visitor's message names no one", async () => {
    const team = await createWorkspace(db, "Team", [WIDGET_ORIGIN]);
    const ana = await operatorSession("ana@example.com", team.id, "Ana");
    const ben = await operatorSession("ben@example.com", team.id, "Ben");
    const { conversationId } = await visitorStarts(app, team.publicKey, "Hello");
    const path = `/v1/operator/workspaces/${team.id}/conversations/${conversationId}/messages`;
    const sent = await write("POST", path, { clientId: "ana-1", body: "Hi from Ana" }, ana);
    expect(await sent.json()).toMatchObject({ authorName: "Ana", fromVisitor: false });
    await write("POST", path, { clientId: "ben-1", body: "Hi from Ben" }, ben);

    const page = (await (await get(path, ana)).json()) as ThreadPage;
    expect(
      page.messages.map(({ body, authorName, fromVisitor }) => ({ body, authorName, fromVisitor })),
    ).toEqual([
      { body: "Hello", authorName: null, fromVisitor: true },
      { body: "Hi from Ana", authorName: "Ana", fromVisitor: false },
      { body: "Hi from Ben", authorName: "Ben", fromVisitor: false },
    ]);
    const [, fromAna, fromBen] = page.messages;
    expect(fromAna?.authorOperatorId).not.toBeNull();
    expect(fromAna?.authorOperatorId).not.toBe(fromBen?.authorOperatorId);
  });

  test("a retry of a reply still names its sender", async () => {
    const team = await createWorkspace(db, "Retry team", [WIDGET_ORIGIN]);
    const cleo = await operatorSession("cleo@example.com", team.id, "Cleo");
    const { conversationId } = await visitorStarts(app, team.publicKey, "Hello");
    const path = `/v1/operator/workspaces/${team.id}/conversations/${conversationId}/messages`;
    await write("POST", path, { clientId: "same", body: "Once" }, cleo);
    const retry = await write("POST", path, { clientId: "same", body: "Once" }, cleo);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ authorName: "Cleo" });
  });

  test("the visitor learns only the replying operator's first name, never an email or an ID", async () => {
    const team = await createWorkspace(db, "Named team", [WIDGET_ORIGIN]);
    const dana = await operatorSession("dana@example.com", team.id, "Dana Lee");
    const { token, conversationId } = await visitorStarts(app, team.publicKey, "Who is there?");
    const path = `/v1/operator/workspaces/${team.id}/conversations/${conversationId}/messages`;
    await write("POST", path, { clientId: "private-sender", body: "Someone" }, dana);
    const history = await app.request(`/v1/widget/${team.publicKey}/messages`, {
      headers: { origin: WIDGET_ORIGIN, authorization: `Bearer ${token}` },
    });
    const { messages } = (await history.json()) as { messages: Record<string, unknown>[] };
    const reply = messages.find((message) => message.body === "Someone");
    expect(reply).toMatchObject({ fromBot: false, authorName: "Dana", authorPictureUrl: null });
    expect(reply).not.toHaveProperty("authorOperatorId");
    expect(JSON.stringify(reply)).not.toContain("@");
  });
});

describe("where a conversation started", () => {
  test("the page is kept as origin and path, with no query string or hash", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "From pricing", {
      page: `${WIDGET_ORIGIN}/pricing/team?coupon=SECRET&email=a@b.c#plans`,
    });
    const page = (await (
      await get(inA(`/conversations/${conversationId}/messages`))
    ).json()) as ThreadPage;
    expect(page.conversation.startedPage).toBe(`${WIDGET_ORIGIN}/pricing/team`);
    const list = (await (await get(inA("/conversations"))).json()) as {
      conversations: { id: string; startedPage: string | null }[];
    };
    expect(list.conversations.find((row) => row.id === conversationId)?.startedPage).toBe(
      `${WIDGET_ORIGIN}/pricing/team`,
    );
  });

  test("a page on another site, or no page, is not kept", async () => {
    for (const page of ["https://evil.example/phish", "not a url", undefined]) {
      const { conversationId } = await visitorStarts(app, a.publicKey, "Hi", { page });
      const thread = (await (
        await get(inA(`/conversations/${conversationId}/messages`))
      ).json()) as ThreadPage;
      expect(thread.conversation.startedPage).toBeNull();
    }
  });

  test("a later message from another page does not change it", async () => {
    const { token, conversationId } = await visitorStarts(app, a.publicKey, "First", {
      page: `${WIDGET_ORIGIN}/start`,
    });
    await app.request(`/v1/widget/${a.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: WIDGET_ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "c2", body: "Second", page: `${WIDGET_ORIGIN}/later` }),
    });
    const thread = (await (
      await get(inA(`/conversations/${conversationId}/messages`))
    ).json()) as ThreadPage;
    expect(thread.conversation.startedPage).toBe(`${WIDGET_ORIGIN}/start`);
  });
});

describe("waiting for a reply", () => {
  test("the list counts open conversations whose newest message is the visitor's", async () => {
    const team = await createWorkspace(db, "Waiting", [WIDGET_ORIGIN]);
    const dee = await operatorSession("dee@example.com", team.id, "Dee");
    const base = `/v1/operator/workspaces/${team.id}`;
    const waiting = async (status = "open") =>
      (
        (await (await get(`${base}/conversations?status=${status}`, dee)).json()) as {
          waiting: number;
        }
      ).waiting;
    expect(await waiting()).toBe(0);

    const first = await visitorStarts(app, team.publicKey, "One");
    const second = await visitorStarts(app, team.publicKey, "Two");
    await visitorStarts(app, team.publicKey, "Three");
    expect(await waiting()).toBe(3);

    await write(
      "POST",
      `${base}/conversations/${first.conversationId}/messages`,
      { clientId: "r1", body: "Answered" },
      dee,
    );
    expect(await waiting()).toBe(2);

    await write(
      "PATCH",
      `${base}/conversations/${second.conversationId}`,
      { status: "closed" },
      dee,
    );
    expect(await waiting()).toBe(1);
    // The same workspace-wide number on the closed tab, so the count does not jump.
    expect(await waiting("closed")).toBe(1);

    // The visitor writes again after the reply, so it waits again.
    const again = await app.request(`/v1/widget/${team.publicKey}/messages`, {
      method: "POST",
      headers: {
        origin: WIDGET_ORIGIN,
        authorization: `Bearer ${first.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId: "again", body: "Thanks, one more thing" }),
    });
    expect(await waiting()).toBe(2);

    // A deleted message no longer counts, so the reply before it is the newest again.
    const { id } = (await again.json()) as { id: string };
    const removed = await app.request(
      `${base}/conversations/${first.conversationId}/messages/${id}`,
      { method: "DELETE", headers: { cookie: dee, origin: ORIGIN } },
    );
    expect(removed.status).toBe(200);
    expect(await waiting()).toBe(1);
  });

  test("another workspace's conversations are not counted", async () => {
    const team = await createWorkspace(db, "Quiet", [WIDGET_ORIGIN]);
    const eve = await operatorSession("eve@example.com", team.id, "Eve");
    await visitorStarts(app, a.publicKey, "Not yours");
    const response = await get(`/v1/operator/workspaces/${team.id}/conversations`, eve);
    expect(((await response.json()) as { waiting: number }).waiting).toBe(0);
  });
});

/** The visitor with this token writes again. */
const visitorWritesAgain = (key: string, token: string, clientId: string, body = "More") =>
  app.request(`/v1/widget/${key}/messages`, {
    method: "POST",
    headers: {
      origin: WIDGET_ORIGIN,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ clientId, body }),
  });

describe("a visitor's message after a close", () => {
  test("reopens the same conversation, with a reopened line and its assignee", async () => {
    const team = await createWorkspace(db, "Reopen", [WIDGET_ORIGIN]);
    const fay = await operatorSession("fay@example.com", team.id, "Fay");
    const base = `/v1/operator/workspaces/${team.id}/conversations`;
    const { token, conversationId } = await visitorStarts(app, team.publicKey, "Hi");
    // Fay's first reply assigns it to her.
    await write("POST", `${base}/${conversationId}/messages`, { clientId: "r", body: "Hey" }, fay);
    await write("PATCH", `${base}/${conversationId}`, { status: "closed" }, fay);

    const again = await visitorWritesAgain(team.publicKey, token, "after-close");
    expect(again.status).toBe(201);
    const sent = (await again.json()) as { conversationId: string; conversationStarted: boolean };
    expect(sent).toMatchObject({ conversationId, conversationStarted: false });

    const thread = (await (await get(`${base}/${conversationId}/messages`, fay)).json()) as {
      conversation: { status: string; assigneeOperatorId: string | null };
      messages: { kind: string; fromVisitor: boolean; body: string | null; seq: string }[];
    };
    expect(thread.conversation.status).toBe("open");
    expect(thread.conversation.assigneeOperatorId).not.toBeNull();
    // The reopen's line comes before the message, by its position too.
    const [reopened, message] = thread.messages.slice(-2);
    expect(reopened).toMatchObject({ kind: "reopened", fromVisitor: true });
    expect(message).toMatchObject({ kind: "text", body: "More" });
    expect(BigInt(reopened?.seq ?? "0")).toBeLessThan(BigInt(message?.seq ?? "0"));
    const events = await owner
      .select({ kind: schema.event.kind, payload: schema.event.payload })
      .from(schema.event)
      .where(eq(schema.event.workspaceId, team.id))
      .orderBy(schema.event.seq);
    expect(events.slice(-2).map((one) => one.kind)).toEqual([
      "conversation.reopened",
      "message.created",
    ]);
    expect(events.at(-1)?.payload).not.toHaveProperty("conversationCreated");
  });

  test("drops an assignee who left the team, so it waits for everyone", async () => {
    const team = await createWorkspace(db, "Left", [WIDGET_ORIGIN]);
    const gil = await operatorSession("gil-left@example.com", team.id, "Gil");
    const hal = await operatorSession("hal-left@example.com", team.id, "Hal");
    const base = `/v1/operator/workspaces/${team.id}/conversations`;
    const { token, conversationId } = await visitorStarts(app, team.publicKey, "Hi");
    await write("POST", `${base}/${conversationId}/messages`, { clientId: "r", body: "Hey" }, gil);
    await write("PATCH", `${base}/${conversationId}`, { status: "closed" }, gil);
    const [gilRow] = await owner
      .select({ id: schema.operator.id })
      .from(schema.operator)
      .where(eq(schema.operator.email, "gil-left@example.com"));
    await owner
      .update(schema.workspaceMember)
      .set({ removedAt: new Date() })
      .where(eq(schema.workspaceMember.operatorId, gilRow?.id ?? ""));

    await visitorWritesAgain(team.publicKey, token, "after-leave");
    const page = (await (await get(base, hal)).json()) as {
      waiting: number;
      conversations: { id: string; assigneeOperatorId: string | null }[];
    };
    expect(page.conversations[0]).toMatchObject({ id: conversationId, assigneeOperatorId: null });
    expect(page.waiting).toBe(1);
  });

  test("a visitor with no conversation still starts a new one", async () => {
    const team = await createWorkspace(db, "Fresh", [WIDGET_ORIGIN]);
    const first = await visitorStarts(app, team.publicKey, "Hello");
    const second = await visitorStarts(app, team.publicKey, "Hello too");
    expect(second.conversationId).not.toBe(first.conversationId);
  });
});

describe("snooze", () => {
  /** A workspace with one conversation whose visitor wrote last, and its member's session. */
  async function waitingChat(name: string) {
    const team = await createWorkspace(db, name, [WIDGET_ORIGIN]);
    const member = await operatorSession(`${name.toLowerCase()}@example.com`, team.id, name);
    const chat = await visitorStarts(app, team.publicKey, "Help?");
    const path = `/v1/operator/workspaces/${team.id}/conversations`;
    const list = async () =>
      (await (await get(path, member)).json()) as {
        waiting: number;
        snoozeEndsInMs: number | null;
        conversations: { id: string; snooze: { until: string | null } | null }[];
      };
    const snooze = (body: unknown, as = member) =>
      write("PATCH", `${path}/${chat.conversationId}`, body, as);
    return { team, member, chat, path, list, snooze };
  }

  test("until a reply: not waiting until the visitor writes again", async () => {
    const { team, member, chat, path, list, snooze } = await waitingChat("Gus");
    expect((await list()).waiting).toBe(1);
    expect((await snooze({ snooze: { until: null } })).status).toBe(200);
    const snoozed = await list();
    expect(snoozed.waiting).toBe(0);
    expect(snoozed.conversations[0]?.snooze).toEqual({ until: null });
    const thread = (await (
      await get(`${path}/${chat.conversationId}/messages`, member)
    ).json()) as {
      conversation: { snooze: unknown };
    };
    expect(thread.conversation.snooze).toEqual({ until: null });
    // Other operators hear of it, and the visitor's stream does not.
    const [last] = await owner
      .select({ kind: schema.event.kind })
      .from(schema.event)
      .where(eq(schema.event.workspaceId, team.id))
      .orderBy(sql`${schema.event.seq} desc`)
      .limit(1);
    expect(last?.kind).toBe("conversation.snoozed");

    // An operator's own reply keeps it snoozed.
    await write(
      "POST",
      `${path}/${chat.conversationId}/messages`,
      { clientId: "reply", body: "Looking" },
      member,
    );
    expect((await list()).conversations[0]?.snooze).toEqual({ until: null });

    await visitorWritesAgain(team.publicKey, chat.token, "again");
    const after = await list();
    expect(after.waiting).toBe(1);
    expect(after.conversations[0]?.snooze).toBeNull();
  });

  test("until a time: waiting again once it passes, and unsnooze ends it", async () => {
    const { chat, member, path, list, snooze } = await waitingChat("Hal");
    const later = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await snooze({ snooze: { until: later } });
    const snoozed = await list();
    expect(snoozed.waiting).toBe(0);
    expect(snoozed.conversations[0]?.snooze).toEqual({ until: later });
    // The delay to its end, by the server's clock, so the inbox loads again then.
    expect(snoozed.snoozeEndsInMs).toBeGreaterThan(59 * 60 * 1000);
    expect(snoozed.snoozeEndsInMs).toBeLessThanOrEqual(60 * 60 * 1000);
    // Past what a 32-bit integer holds in milliseconds, the list still loads.
    const DAY_MS = 24 * 60 * 60 * 1000;
    await snooze({ snooze: { until: new Date(Date.now() + 30 * DAY_MS).toISOString() } });
    expect((await list()).snoozeEndsInMs).toBeGreaterThan(29 * DAY_MS);
    await snooze({ snooze: { until: later } });

    await snooze({ snooze: { until: new Date(Date.now() - 1000).toISOString() } });
    const ended = await list();
    expect(ended.waiting).toBe(1);
    expect(ended.conversations[0]?.snooze).toBeNull();
    expect(ended.snoozeEndsInMs).toBeNull();
    const thread = await get(`${path}/${chat.conversationId}/messages`, member);
    expect(await thread.json()).toMatchObject({ conversation: { snooze: null } });

    await snooze({ snooze: { until: null } });
    expect((await snooze({ snooze: null })).status).toBe(200);
    expect((await list()).waiting).toBe(1);
  });

  test("a close clears it, a closed conversation cannot be snoozed, and a reopen starts unsnoozed", async () => {
    const { list, snooze } = await waitingChat("Ida");
    await snooze({ snooze: { until: null } });
    expect((await snooze({ status: "closed" })).status).toBe(200);
    const refused = await snooze({ snooze: { until: null } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "conversation_closed" } });
    expect((await snooze({ status: "open" })).status).toBe(200);
    const reopened = await list();
    expect(reopened.conversations[0]?.snooze).toBeNull();
    expect(reopened.waiting).toBe(1);
  });

  test("the operator waiting count leaves snoozed conversations out", async () => {
    const { team, member, snooze } = await waitingChat("Jo");
    await snooze({ snooze: { until: null } });
    const counts = (await (await get("/v1/operator/waiting", member)).json()) as {
      workspaces: { workspaceId: string; waiting: number }[];
    };
    expect(counts.workspaces.find((one) => one.workspaceId === team.id)?.waiting).toBe(0);
  });

  test("a body with both a status and a snooze is refused", async () => {
    const { snooze } = await waitingChat("Kit");
    expect((await snooze({ status: "open", snooze: null })).status).toBe(400);
    expect((await snooze({ snooze: { until: "tomorrow" } })).status).toBe(400);
  });

  test("another workspace cannot snooze it", async () => {
    const { chat, list, snooze } = await waitingChat("Lou");
    expect((await snooze({ snooze: { until: null } }, otherCookie)).status).toBe(404);
    const throughOwn = await write(
      "PATCH",
      `/v1/operator/workspaces/${b.id}/conversations/${chat.conversationId}`,
      { snooze: { until: null } },
      otherCookie,
    );
    expect(throughOwn.status).toBe(404);
    expect((await list()).waiting).toBe(1);
  });
});

describe("reply receipts", () => {
  type Read = {
    messages: { id: string; seq: string; fromVisitor: boolean }[];
    receipts: { readSeq: string; emails: { fromSeq: string; toSeq: string; sent: boolean }[] };
  };
  const readThread = async (conversationId: string) =>
    (await (await get(inA(`/conversations/${conversationId}/messages`))).json()) as Read;

  test("a visitor's read moves the receipt and tells the operators, once", async () => {
    const { token, conversationId } = await visitorStarts(app, a.publicKey, "Hi");
    const sent = await write("POST", inA(`/conversations/${conversationId}/messages`), {
      clientId: "receipt-1",
      body: "Hello",
    });
    const reply = (await sent.json()) as { seq: string };
    expect((await readThread(conversationId)).receipts).toEqual({
      readSeq: expect.any(String),
      emails: [],
      notEmailed: [],
    });
    expect(BigInt((await readThread(conversationId)).receipts.readSeq)).toBeLessThan(
      BigInt(reply.seq),
    );
    tells.length = 0;
    const markRead = () =>
      app.request(`/v1/widget/${a.publicKey}/read`, {
        method: "POST",
        headers: {
          origin: WIDGET_ORIGIN,
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ seq: reply.seq }),
      });
    expect((await markRead()).status).toBe(200);
    expect((await readThread(conversationId)).receipts.readSeq).toBe(reply.seq);
    expect(tells).toEqual([[a.id, { kind: "receipts", visitorId: expect.any(String) }]]);
    // The same position again moves nothing, so it tells nobody.
    expect((await markRead()).status).toBe(200);
    expect(tells).toHaveLength(1);
  });

  test("a visitor reading only their own messages tells no thread to load again", async () => {
    const { token } = await visitorStarts(app, a.publicKey, "Only mine");
    tells.length = 0;
    const response = await app.request(`/v1/widget/${a.publicKey}/read`, {
      method: "POST",
      headers: {
        origin: WIDGET_ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      // Past everything there is: the read stops at the newest position, the visitor's own message.
      body: JSON.stringify({ seq: "1000000" }),
    });
    expect(response.status).toBe(200);
    expect(tells).toEqual([]);
  });

  test("receipts show the replies each sent or failed email carried", async () => {
    const { conversationId } = await visitorStarts(app, a.publicKey, "Email me");
    const reply = async (clientId: string) =>
      (await (
        await write("POST", inA(`/conversations/${conversationId}/messages`), {
          clientId,
          body: clientId,
        })
      ).json()) as { id: string; seq: string };
    const first = await reply("email-first");
    const [row] = (
      await owner.execute<{ visitor_id: string }>(
        sql`select visitor_id from conversation where id = ${conversationId}`,
      )
    ).rows;
    const delivery = (
      line: { id: string; seq: string },
      outcome: "sent" | "failed" | null,
      seq: number,
    ) =>
      owner.execute(sql`
        insert into alert_delivery
          (workspace_id, event_seq, conversation_id, message_id, visitor_id, channel,
           finished_at, outcome, covered_from_seq, covered_to_seq)
        values (${a.id}, ${seq}, ${conversationId}, ${line.id}, ${row?.visitor_id}, 'email',
                ${outcome === null ? null : new Date().toISOString()}::timestamptz, ${outcome},
                ${line.seq}, ${line.seq})`);
    await delivery(first, "sent", 900_001);
    const second = await reply("email-second");
    // A row still waiting, or one that was never planned, carried nothing yet.
    await delivery(second, null, 900_002);
    expect((await readThread(conversationId)).receipts.emails).toEqual([
      { fromSeq: first.seq, toSeq: first.seq, sent: true },
    ]);
    await delivery(second, "failed", 900_003);
    expect((await readThread(conversationId)).receipts.emails).toEqual([
      { fromSeq: first.seq, toSeq: first.seq, sent: true },
      { fromSeq: second.seq, toSeq: second.seq, sent: false },
    ]);
  });
});

describe("the typing preview", () => {
  const typing = (key: string, token: string, draft: string) =>
    app.request(`/v1/widget/${key}/typing`, {
      method: "POST",
      headers: {
        origin: WIDGET_ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ draft }),
    });
  const setPreview = (enabled: boolean, as = cookie) =>
    write("PUT", inA("/widget/typing-preview"), { enabled }, as);

  test("a visitor's draft reaches the operators, and stores nothing", async () => {
    const { token, conversationId } = await visitorStarts(app, a.publicKey, "First");
    const before = await owner.execute<{ count: number }>(
      sql`select count(*)::int as count from message where workspace_id = ${a.id}`,
    );
    tells.length = 0;
    expect((await typing(a.publicKey, token, "Second, half writ")).status).toBe(200);
    expect(tells).toEqual([
      [
        a.id,
        {
          kind: "typing",
          conversationId,
          visitorId: expect.any(String),
          draft: "Second, half writ",
        },
      ],
    ]);
    expect((await typing(a.publicKey, token, "")).status).toBe(200);
    expect(tells.at(-1)?.[1]).toMatchObject({ kind: "typing", draft: "" });
    const after = await owner.execute<{ count: number }>(
      sql`select count(*)::int as count from message where workspace_id = ${a.id}`,
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  });

  test("the workspace setting turns it off, and the widget reads the setting", async () => {
    const { token } = await visitorStarts(app, a.publicKey, "Hello");
    expect((await setPreview(false)).status).toBe(200);
    const look = await app.request(`/v1/widget/${a.publicKey}/appearance`);
    expect(await look.json()).toMatchObject({ typingPreview: false });
    tells.length = 0;
    expect((await typing(a.publicKey, token, "secret")).status).toBe(200);
    expect(tells).toEqual([]);
    expect((await setPreview(true)).status).toBe(200);
    expect((await typing(a.publicKey, token, "now")).status).toBe(200);
    expect(tells).toHaveLength(1);
  });

  test("only an owner or an admin changes the setting", async () => {
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const member = await signedInOperator({ app, auth, owner, workspaceId: a.id, role: "member" });
    expect((await setPreview(false, member.cookie)).status).toBe(403);
  });

  test("a visitor with no open conversation, a long draft and no token send nothing", async () => {
    const created = await app.request(`/v1/widget/${a.publicKey}/visitors`, {
      method: "POST",
      headers: { origin: WIDGET_ORIGIN },
    });
    const { token } = (await created.json()) as { token: string };
    tells.length = 0;
    expect((await typing(a.publicKey, token, "hi")).status).toBe(200);
    expect(tells).toEqual([]);
    expect((await typing(a.publicKey, token, "x".repeat(2001))).status).toBe(400);
    expect((await typing(a.publicKey, "vt_nothing", "hi")).status).toBe(401);
  });
});

describe("waiting counts across workspaces", () => {
  test("each of the operator's workspaces has its count, and no other workspace shows", async () => {
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const first = await createWorkspace(db, "First", [WIDGET_ORIGIN]);
    const second = await createWorkspace(db, "Second", [WIDGET_ORIGIN]);
    const stranger = await createWorkspace(db, "Stranger", [WIDGET_ORIGIN]);
    const kim = await signedInOperator({ app, auth, owner, name: "Kim", workspaceId: first.id });
    await owner
      .insert(schema.workspaceMember)
      .values({ workspaceId: second.id, operatorId: kim.id, role: "member" });
    await visitorStarts(app, first.publicKey, "one");
    await visitorStarts(app, first.publicKey, "two");
    await visitorStarts(app, stranger.publicKey, "not Kim's");
    const response = await get("/v1/operator/waiting", kim.cookie);
    expect(response.status).toBe(200);
    const { workspaces } = (await response.json()) as {
      workspaces: { workspaceId: string; waiting: number }[];
    };
    expect(workspaces.sort((x, y) => y.waiting - x.waiting)).toEqual([
      { workspaceId: first.id, waiting: 2 },
      { workspaceId: second.id, waiting: 0 },
    ]);
  });

  test("it needs a session", async () => {
    expect((await app.request("/v1/operator/waiting")).status).toBe(401);
  });
});

describe("unread conversations", () => {
  type Listed = { conversations: { id: string; unread: boolean }[] };

  /** A workspace of two operators, Ann and Bo, and helpers that read as either. */
  async function team() {
    const own = await createWorkspace(db, "Unread", [WIDGET_ORIGIN]);
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const ann = await signedInOperator({ app, auth, owner, name: "Ann", workspaceId: own.id });
    const bo = await signedInOperator({ app, auth, owner, name: "Bo", workspaceId: own.id });
    const base = `/v1/operator/workspaces/${own.id}/conversations`;
    const unread = async (conversationId: string, as: string) => {
      const listed = (await (await get(base, as)).json()) as Listed;
      return listed.conversations.find((row) => row.id === conversationId)?.unread;
    };
    const markRead = (conversationId: string, seq: string, as: string) =>
      write("POST", `${base}/${conversationId}/read`, { seq }, as);
    const newestSeq = async (conversationId: string) => {
      const read = await get(`${base}/${conversationId}/messages`, ann.cookie);
      const { messages } = (await read.json()) as { messages: { seq: string }[] };
      return messages.at(-1)?.seq ?? "0";
    };
    return { own, ann, bo, base, unread, markRead, newestSeq };
  }

  const visitorWritesAgain = (key: string, token: string, clientId: string) =>
    app.request(`/v1/widget/${key}/messages`, {
      method: "POST",
      headers: {
        origin: WIDGET_ORIGIN,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ clientId, body: "One more thing" }),
    });

  test("each operator reads on their own, and a later visitor message is unread again", async () => {
    const { own, ann, bo, base, unread, markRead, newestSeq } = await team();
    const { token, conversationId } = await visitorStarts(app, own.publicKey, "Hello");
    expect(await unread(conversationId, ann.cookie)).toBe(true);
    expect(await unread(conversationId, bo.cookie)).toBe(true);

    const marked = await markRead(conversationId, await newestSeq(conversationId), ann.cookie);
    expect(marked.status).toBe(200);
    expect(await marked.json()).toEqual({ ok: true });
    expect(await unread(conversationId, ann.cookie)).toBe(false);
    expect(await unread(conversationId, bo.cookie)).toBe(true);
    // Search and a single read say the same.
    const found = (await (await get(`${base}/search?q=Hello`, ann.cookie)).json()) as Listed;
    expect(found.conversations.map((row) => row.unread)).toEqual([false]);
    const one = await get(`${base}/${conversationId}/messages`, bo.cookie);
    expect(((await one.json()) as { conversation: { unread: boolean } }).conversation.unread).toBe(
      true,
    );

    expect((await visitorWritesAgain(own.publicKey, token, "again")).status).toBe(201);
    expect(await unread(conversationId, ann.cookie)).toBe(true);
  });

  test("an operator's own reply does not make a conversation unread", async () => {
    const { own, ann, base, unread, markRead, newestSeq } = await team();
    const { conversationId } = await visitorStarts(app, own.publicKey, "Hi");
    await markRead(conversationId, await newestSeq(conversationId), ann.cookie);
    const replied = await write(
      "POST",
      `${base}/${conversationId}/messages`,
      { clientId: "r1", body: "Hello there" },
      ann.cookie,
    );
    expect(replied.status).toBe(201);
    expect(await unread(conversationId, ann.cookie)).toBe(false);
  });

  test("a note never makes a conversation unread", async () => {
    const { own, ann, bo, base, unread, markRead, newestSeq } = await team();
    const { conversationId } = await visitorStarts(app, own.publicKey, "Hi");
    await markRead(conversationId, await newestSeq(conversationId), bo.cookie);
    const noted = await write(
      "POST",
      `${base}/${conversationId}/messages`,
      { clientId: "n1", body: "VIP customer", note: true },
      ann.cookie,
    );
    expect(noted.status).toBe(201);
    expect(await unread(conversationId, bo.cookie)).toBe(false);
  });

  test("a bot's test visitor is never unread", async () => {
    const { own, ann, unread } = await team();
    const sent = await write(
      "POST",
      `/v1/operator/workspaces/${own.id}/test-visitors/messages`,
      { body: "Testing the bot" },
      ann.cookie,
    );
    expect(sent.status).toBe(201);
    const { conversationId } = (await sent.json()) as { conversationId: string };
    expect(await unread(conversationId, ann.cookie)).toBe(false);
  });

  test("a lower seq does not move the position back, and a higher one stops at the newest", async () => {
    const { own, ann, unread, markRead, newestSeq } = await team();
    const { token, conversationId } = await visitorStarts(app, own.publicKey, "First");
    const first = await newestSeq(conversationId);
    await visitorWritesAgain(own.publicKey, token, "second");
    await markRead(conversationId, await newestSeq(conversationId), ann.cookie);
    expect((await markRead(conversationId, first, ann.cookie)).status).toBe(200);
    expect(await unread(conversationId, ann.cookie)).toBe(false);

    // A position past the newest message does not hide the next one.
    await markRead(conversationId, "999999999999", ann.cookie);
    await visitorWritesAgain(own.publicKey, token, "third");
    expect(await unread(conversationId, ann.cookie)).toBe(true);
  });

  test("a conversation of another workspace is not found", async () => {
    const { ann, markRead } = await team();
    const { conversationId } = await visitorStarts(app, a.publicKey, "Elsewhere");
    expect((await markRead(conversationId, "1", ann.cookie)).status).toBe(404);
  });

  test("an API key sees nothing unread and has no read position", async () => {
    const { own, ann, base } = await team();
    const { conversationId } = await visitorStarts(app, own.publicKey, "For the key");
    const made = await write(
      "POST",
      `/v1/operator/workspaces/${own.id}/api-keys`,
      { name: "Bot" },
      ann.cookie,
    );
    const { token } = (await made.json()) as { token: string };
    const asKey = (path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
    const listed = (await (await asKey(base)).json()) as Listed;
    expect(listed.conversations.map((row) => row.unread)).toEqual([false]);
    const found = (await (await asKey(`${base}/search?q=For the key`)).json()) as Listed;
    expect(found.conversations.map((row) => row.unread)).toEqual([false]);
    const thread = await asKey(`${base}/${conversationId}/messages`);
    expect(await thread.json()).toMatchObject({ conversation: { unread: false } });
    const marked = await asKey(`${base}/${conversationId}/read`, {
      method: "POST",
      body: JSON.stringify({ seq: "1" }),
    });
    expect(marked.status).toBe(403);
  });
});

describe("slow reads", () => {
  test("a search, a report, an export and a count answer while the sends hold every turn", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sends = Array.from({ length: WORKSPACE_TURNS.write }, () =>
      withWorkspace(db, a.id, () => held),
    );
    const asOf = new Date().toISOString();
    const reads = [
      get(inA("/conversations/search?q=Hello")),
      get(inA("/analytics?days=30&tz=UTC")),
      get(inA(`/analytics/conversations?days=30&tz=UTC&group=started&asOf=${asOf}`)),
      get(inA("/visitors/stats?days=30&tz=UTC")),
      get(inA("/imported-contacts")),
      get(inA("/contacts/export")),
      write("POST", inA("/campaigns/estimate"), {}),
    ].map(async (request) => {
      const response = await request;
      // The export reads its rows after its headers.
      await response.text();
      return response.status;
    });
    const late = new Promise<string>((resolve) => setTimeout(resolve, 20_000, "waited for a send"));
    try {
      expect(await Promise.race([Promise.all(reads), late])).toEqual(reads.map(() => 200));
    } finally {
      release();
      await Promise.all(sends);
    }
  });

  test("slow reads whose requests ended leave Postgres, and never hold up a visitor", async () => {
    const holder = new pg.Client({ connectionString: database.adminUrl() });
    await holder.connect();
    // These reads need the imported contacts or the site's hours, and a send does not.
    await holder.query("begin");
    await holder.query("lock table imported_contact, site_hour in access exclusive mode");
    const leaving = new AbortController();
    const reads = ["/conversations/search?q=Hello", "/imported-contacts", "/visitors/stats"]
      .flatMap((path) => [path, path])
      .map((path) => app.request(inA(path), { headers: { cookie }, signal: leaving.signal }));
    try {
      await untilWaiting(owner, WORKSPACE_TURNS.slow);
      const sent = visitorStarts(app, a.publicKey, "Is anyone there?");
      const late = new Promise((_, reject) =>
        setTimeout(reject, 20_000, new Error("The send waited for the reads")),
      );
      await Promise.race([sent, late]);
      expect(await lockWaiters(owner)).toBe(WORKSPACE_TURNS.slow);
      leaving.abort();
      // They end while the table is still locked, so only the cancel can have ended them.
      const answers = await Promise.race([Promise.all(reads), late]);
      expect((answers as Response[]).map((one) => one.status)).toEqual(reads.map(() => 499));
      expect(await lockWaiters(owner)).toBe(0);
    } finally {
      await holder.query("rollback");
      await holder.end();
    }
  });
});
