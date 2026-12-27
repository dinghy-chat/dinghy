import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pino } from "pino";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  type InboxPage,
  type InboxSnapshot,
  type ListPosition,
  listQuery,
  nextInboxPage,
  refreshInboxPages,
} from "../../operator/src/inbox-pages.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { signedInOperator } from "../test/operators.ts";
import { asOperator } from "../test/requests.ts";
import { SITE, visitorSays, visitorStarts } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import * as schema from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { inboxPage } from "./inbox-page.ts";
import { appendMessage, listWorkspaceEvents, recordConversationChanges } from "./messages.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

interface Row {
  id: string;
  updatedAt: string;
  queueAt?: string;
  unread: boolean;
}

const PAGE = 10;
const CONVERSATIONS = 45;
const HOUR_MS = 60 * 60_000;
const active = () => false;

let database: TestDatabase;
let db: Database;
let owner: Database;
let app: App;
let space: NewWorkspace;
let ana: { id: string; cookie: string };
let ben: { id: string; cookie: string };
const visitors: { id: string; token: string }[] = [];

const path = (rest: string) => `/v1/operator/workspaces/${space.id}${rest}`;
const send = async (method: string, rest: string, body?: unknown, as = ana) => {
  const response = await asOperator(app, as.cookie, method, path(rest), body);
  if (!response.ok) throw new Error(`${method} ${rest}: ${response.status}`);
  return response.json();
};
const page = async (query: string) =>
  (await send("GET", `/conversations?${query}`)) as InboxPage<Row>;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  app = createApp({
    db,
    auth,
    logger: pino({ level: "silent" }),
    checks: { postgres: async () => {}, valkey: async () => {} },
  });
  space = await createWorkspace(db, "Refresh", [SITE]);
  const member = (name: string) =>
    signedInOperator({
      app,
      auth,
      owner,
      email: `${name}@example.com`,
      name,
      workspaceId: space.id,
    });
  ana = await member("ana");
  ben = await member("ben");
  for (let i = 0; i < CONVERSATIONS; i++) {
    const started = await visitorStarts(app, space.publicKey, `Question ${i}`);
    visitors.push({ id: started.conversationId, token: started.token });
  }
}, 60_000);

afterAll(async () => {
  await database.drop();
});

test("a current cursor needs only the workspace read while events are retained", async () => {
  const queries: string[] = [];
  const traced = drizzle(database.connect("app").pool, {
    schema,
    logger: { logQuery: (query) => queries.push(query) },
  });
  await withWorkspace(traced, space.id, async (tx) => {
    const { cursor } = await listWorkspaceEvents(tx, space.id, undefined, PAGE);
    const empty = { events: [], cursor, hasMore: false, resync: false };
    const stale = { ...cursor, generation: cursor.generation + 1 };
    expect(await listWorkspaceEvents(tx, space.id, stale, PAGE)).toEqual({
      ...empty,
      resync: true,
    });
    const future = { ...cursor, seq: cursor.seq + 1n };
    expect(await listWorkspaceEvents(tx, space.id, future, PAGE)).toEqual({
      ...empty,
      cursor: future,
    });

    queries.length = 0;
    expect(await listWorkspaceEvents(tx, space.id, cursor, PAGE)).toEqual(empty);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('from "workspace"');
  });
});

test("a retry leaves the cursor at the last event until another message arrives", async () => {
  const { id, publicKey } = await createWorkspace(db, "Retry", [SITE]);
  const clientId = randomUUID();
  const { visitorId, token } = await visitorStarts(app, publicKey, "Hello", { clientId });
  const { cursor } = await withWorkspace(db, id, (tx) =>
    listWorkspaceEvents(tx, id, undefined, PAGE),
  );
  const retry = await withWorkspace(db, id, (tx) =>
    appendMessage(tx, id, { kind: "visitor", visitorId }, { clientId, body: "Hello" }),
  );
  expect(retry.created).toBe(false);
  const read = () => withWorkspace(db, id, (tx) => listWorkspaceEvents(tx, id, cursor, PAGE));
  expect(await read()).toEqual({ events: [], cursor, hasMore: false, resync: false });
  await visitorSays(app, publicKey, token, "Again");
  expect((await read()).events.map((row) => row.seq)).toEqual([cursor.seq + 2n]);
});

/** Mulberry32, so a failure repeats with its seed. */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

test("an empty page still reads all inbox counts in one more query", async () => {
  const own = await createWorkspace(db, "Counts", [SITE]);
  await owner.execute(sql`
    insert into workspace_member (workspace_id, operator_id, role)
    values (${own.id}, ${ana.id}, 'owner'), (${own.id}, ${ben.id}, 'member')`);
  const chat = await visitorStarts(app, own.publicKey, "For Ana");
  await owner.execute(sql`
    update conversation set assignee_operator_id = ${ana.id}
    where workspace_id = ${own.id} and id = ${chat.conversationId}`);
  await visitorStarts(app, own.publicKey, "For anyone");

  let queries = 0;
  const traced = drizzle(db.$client, { schema, logger: { logQuery: () => queries++ } });
  const all = { assignee: { kind: "all" } } as const;
  await withWorkspace(traced, own.id, async (tx) => {
    for (const [operatorId, waiting, mine] of [
      [ana.id, 2, 1],
      [ben.id, 1, 0],
      [null, 2, 0],
    ] as const) {
      queries = 0;
      const result = await inboxPage(tx, own.id, operatorId, "closed", all, undefined, PAGE);
      expect(result).toMatchObject({
        conversations: [],
        waiting,
        snoozeEndsInMs: null,
        openBy: { all: 2, mine, unassigned: 1 },
      });
      expect(queries).toBe(2);
    }
  });
});

test("a list kept from its changed rows equals the list read again, after random changes", async () => {
  const seed = Number(process.env.INBOX_REFRESH_SEED ?? 1);
  const random = randomFrom(seed);
  const below = (count: number) => Math.floor(random() * count);
  const pick = <T>(from: T[]) => from[below(from.length)] as T;
  const { id: labelId } = (await send("POST", "/labels", { name: "Bug", color: "red" })) as {
    id: string;
  };
  /** Gives these conversations one time and their waits another, as an import or a bulk action can. */
  const tie = async (ids: string[]) => {
    const within = sql`(${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`;
    await owner.execute(sql`update conversation set updated_at = now() where id in ${within}`);
    await owner.execute(
      sql`update message set created_at = date_trunc('minute', now()) where conversation_id in ${within}`,
    );
    await withWorkspace(db, space.id, (tx) =>
      recordConversationChanges(tx, space.id, ids, "conversation.assigned"),
    );
  };
  // Some that the team started and the visitor has not answered.
  const byTeam = visitors.slice(0, 15).map((one) => sql`${one.id}::uuid`);
  await owner.execute(sql`update conversation set started_by = 'team'
    where id in (${sql.join(byTeam, sql`, `)})`);
  await owner.execute(sql`update message set author_visitor_id = null, author_operator_id = ${ana.id}
    where conversation_id in (${sql.join(byTeam, sql`, `)})`);

  const lists = [
    { query: "status=open", pages: 1 },
    { query: "status=open", pages: 3 },
    { query: "status=closed", pages: 1 },
    { query: "status=open&sort=wait", pages: 2 },
    { query: "status=open&queue=personal", pages: 1 },
    { query: "status=open&queue=waiting", pages: 2 },
    { query: "status=open&queue=snoozed", pages: 1 },
    { query: "status=open&assignee=me", pages: 1 },
    { query: "status=open&assignee=none", pages: 1 },
    { query: `status=open&label=${labelId}`, pages: 1 },
    { query: "status=open&startedBy=team", pages: 1 },
  ].map((list) => ({
    ...list,
    shown: null as InboxSnapshot<Row> | null,
    read: (position: ListPosition) => page(`${list.query}&${listQuery(PAGE, position)}`),
  }));
  const actions: Record<string, () => Promise<unknown>> = {
    message: () => visitorSays(app, space.publicKey, pick(visitors).token, "And another thing"),
    async reply() {
      const { id } = pick(visitors);
      await send("PATCH", `/conversations/${id}`, { status: "open" });
      await send("POST", `/conversations/${id}/messages`, {
        clientId: randomUUID(),
        body: "An answer",
      });
    },
    note: () =>
      send("POST", `/conversations/${pick(visitors).id}/messages`, {
        clientId: randomUUID(),
        body: "Only the team sees this",
        note: true,
        mentions: [ana.id],
      }),
    status: () =>
      send("PATCH", `/conversations/${pick(visitors).id}`, { status: pick(["open", "closed"]) }),
    assign: () =>
      send("PUT", `/conversations/${pick(visitors).id}/assignee`, {
        operatorId: pick([ana.id, ben.id, null]),
      }),
    label: () =>
      send(pick(["PUT", "DELETE"]), `/conversations/${pick(visitors).id}/labels/${labelId}`),
    async snooze() {
      const { id } = pick(visitors);
      await send("PATCH", `/conversations/${id}`, { status: "open" });
      const until = new Date(Date.now() + (1 + below(9)) * HOUR_MS).toISOString();
      await send("PATCH", `/conversations/${id}`, {
        snooze: pick([null, { until: null }, { until }]),
      });
    },
    tie: () => tie(Array.from({ length: 4 }, () => pick(visitors).id)),
    closeMany: () =>
      send("POST", "/conversations/bulk", {
        action: "close",
        conversationIds: Array.from({ length: 3 + below(12) }, () => pick(visitors).id),
      }),
    async start() {
      const started = await visitorStarts(app, space.publicKey, "Someone new");
      visitors.push({ id: started.conversationId, token: started.token });
    },
    remove: () =>
      send("DELETE", `/conversations/${visitors.splice(below(visitors.length), 1)[0]?.id}`),
    async read() {
      const { id } = pick(visitors);
      await send("POST", `/conversations/${id}/read`, { seq: "999999999" });
      // It makes no event, and the app that read it marks its own rows.
      for (const list of lists) {
        const row = list.shown?.conversations.find((row) => row.id === id);
        if (row) row.unread = false;
      }
    },
  };

  const answers = { changes: 0, whole: 0 };
  const refresh = async (list: (typeof lists)[number], done: string) => {
    const read = async (position: ListPosition) => {
      const answer = await list.read(position);
      answers[answer.sync?.changed ? "changes" : "whole"] += 1;
      return answer;
    };
    list.shown = await refreshInboxPages(list.shown, PAGE, read, active, true);
    while (list.shown.hasMore && list.shown.conversations.length <= (list.pages - 1) * PAGE) {
      const { length } = list.shown.conversations;
      list.shown = await nextInboxPage(list.shown, read);
      if (list.shown.conversations.length === length) break;
    }
    const { conversations, hasMore, waiting, openBy, snoozeEndsInMs } = list.shown;
    const again = await page(`${list.query}&limit=100`);
    const about = `${list.query} (${list.pages}) after ${done}, seed ${seed}`;
    expect(conversations, about).toEqual(again.conversations.slice(0, conversations.length));
    if (conversations.length < again.conversations.length) {
      expect(hasMore, about).toBe(true);
      expect(conversations.length, about).toBeGreaterThanOrEqual(PAGE * 0.8);
    }
    expect({ waiting, openBy }, about).toEqual({ waiting: again.waiting, openBy: again.openBy });
    expect(snoozeEndsInMs === null, about).toBe(again.snoozeEndsInMs === null);
  };

  await tie(visitors.slice(0, 20).map((one) => one.id));
  await tie(visitors.slice(20, 40).map((one) => one.id));
  for (const list of lists) await refresh(list, "the first load");
  answers.changes = 0;
  answers.whole = 0;
  for (let step = 0; step < 60; step++) {
    const done: string[] = [];
    for (let count = below(4); count >= 0; count--) {
      const name = pick(Object.keys(actions));
      done.push(name);
      await actions[name]?.();
    }
    await Promise.all(lists.map((list) => refresh(list, done.join(", "))));
  }
  // Most refreshes stayed small, or this compared whole pages with whole pages.
  expect(answers.changes).toBeGreaterThan(answers.whole);
}, 120_000);

test("the inbox list is gzipped for the app itself, and never for a request that another site caused", async () => {
  const get = (rest: string, headers: Record<string, string> = {}) =>
    app.request(path(rest), { headers: { cookie: ana.cookie, ...headers } });
  const list = "/conversations?limit=40";
  const plain = await get(list);
  expect(plain.headers.get("content-encoding")).toBeNull();
  const text = await plain.text();

  // A browser on the app's own page, and a mobile app, which sends no Sec-Fetch-Site.
  for (const from of [{ "sec-fetch-site": "same-origin" }, {}]) {
    const zipped = await get(list, { "accept-encoding": "gzip, deflate, br", ...from });
    expect(zipped.status).toBe(200);
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(zipped.headers.get("content-type")).toBe(plain.headers.get("content-type"));
    expect(zipped.headers.get("cache-control")).toBe("no-store");
    expect(zipped.headers.get("vary")).toContain("Accept-Encoding");
    const bytes = Buffer.from(await zipped.arrayBuffer());
    expect(bytes.length).toBeLessThan(text.length / 3);
    expect(gunzipSync(bytes).toString()).toBe(text);
  }

  // A link on another site opens this address with the operator's cookie.
  for (const site of ["cross-site", "same-site", "none"]) {
    const response = await get(list, { "accept-encoding": "gzip", "sec-fetch-site": site });
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toBe(text);
  }
  const refused = await get(list, { "accept-encoding": "gzip;q=0, br" });
  expect(refused.headers.get("content-encoding")).toBeNull();
  expect(await refused.text()).toBe(text);
  const small = await get("/conversations?limit=1", { "accept-encoding": "gzip" });
  expect(small.headers.get("content-encoding")).toBeNull();
  expect(((await small.json()) as InboxPage<Row>).conversations).toHaveLength(1);
});

test("an answer that holds a secret or a signed link is never compressed", async () => {
  const [first] = (await page("limit=1")).conversations;
  for (const rest of [`/conversations/${first?.id}/messages`, "/settings", "/api-keys"]) {
    const response = await app.request(path(rest), {
      headers: { cookie: ana.cookie, "accept-encoding": "gzip" },
    });
    expect(response.status, rest).toBe(200);
    expect(response.headers.get("content-encoding"), rest).toBeNull();
    // Also not for a longer answer, which `vary` would name.
    expect(response.headers.get("vary"), rest).toBeNull();
  }
});
