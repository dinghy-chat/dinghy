import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../test/env.ts";
import { hostToken } from "../test/host-tokens.ts";
import { signedInOperator } from "../test/operators.ts";
import { appPlan } from "../test/plans.ts";
import { newVisitor, SITE, visitorSays, visitorStarts } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { upsertContact } from "./contact-fields.ts";
import { csvCell, listContacts, readContact } from "./contacts.ts";
import * as schema from "./db/schema.ts";
import {
  apiKey,
  chatLink,
  contactEvent,
  conversation,
  draftReply,
  message,
  operator,
  outboundMessage,
  visitor,
} from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { emailIdentity } from "./identity.ts";
import type { ContactFields } from "./inputs.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const ORIGIN = new URL(PUBLIC_URL).origin;
const logger = pino({ level: "silent" });

let database: TestDatabase;
let db: Database;
let owner: Database;
let app: App;
let space: NewWorkspace;
let boss: { id: string; cookie: string };
let member: { id: string; cookie: string };

const path = (rest = "") => `/v1/operator/workspaces/${space.id}/contacts${rest}`;
const get = (url: string, as = boss.cookie) => app.request(url, { headers: { cookie: as } });
const send = (method: string, url: string, body?: unknown, as = boss.cookie) =>
  app.request(url, {
    method,
    headers: { cookie: as, origin: ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

type Contact = {
  id: string;
  name: string | null;
  conversationCount: number;
};

function traceQueries() {
  const queries: { query: string; params: unknown[] }[] = [];
  const traced = drizzle(database.connect("app").pool, {
    schema,
    logger: { logQuery: (query, params) => queries.push({ query, params }) },
  });
  return { traced, queries };
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  const ok = async () => {};
  app = createApp({ db, logger, auth, checks: { postgres: ok, valkey: ok } });
  space = await createWorkspace(db, "Contacts", [SITE]);
  boss = await signedInOperator({ app, auth, owner, workspaceId: space.id });
  member = await signedInOperator({ app, auth, owner, workspaceId: space.id, role: "member" });
}, 30_000);

afterAll(async () => {
  await database.drop();
});

describe("the list", () => {
  test("only people with a conversation, newest seen first, found by name, email or ID", async () => {
    const first = await visitorStarts(app, space.publicKey, "Hello");
    const second = await visitorStarts(app, space.publicKey, "Hello");
    // A visitor who never wrote is no contact.
    const silent = await newVisitor(app, space.publicKey);
    expect(silent.visitorId).toBeTruthy();
    await owner
      .update(visitor)
      .set({ name: "Ada Lovelace", email: "ada@example.com", attributes: { company: "Engines" } })
      .where(eq(visitor.id, first.visitorId));
    await owner
      .update(visitor)
      .set({ lastSeenAt: new Date(Date.now() + 60_000), userId: "customer-728", tokenHash: null })
      .where(eq(visitor.id, second.visitorId));
    const all = (await (await get(path())).json()) as { contacts: Contact[] };
    expect(all.contacts.map((one) => one.id).slice(0, 2)).toEqual([
      second.visitorId,
      first.visitorId,
    ]);
    expect(all.contacts.map((one) => one.conversationCount)).toEqual([1, 1]);
    const found = (await (await get(path("?q=lovelace"))).json()) as { contacts: Contact[] };
    expect(found.contacts).toMatchObject([
      { id: first.visitorId, name: "Ada Lovelace", company: "Engines", signedIn: false },
    ]);
    expect(await (await get(path("?q=CUSTOMER-728"))).json()).toMatchObject({
      contacts: [{ id: second.visitorId, signedIn: true }],
    });
    const byCompany = await (await get(path("?q=engine"))).json();
    expect(byCompany).toMatchObject({
      total: 1,
      chattedTotal: 2,
      contacts: [{ id: first.visitorId }],
    });
    const empty = await (await get(path("?q=absent"))).json();
    expect(empty).toMatchObject({ total: 0, chattedTotal: 2, contacts: [] });
    const byEmail = (await (await get(path("?q=ADA@exa"))).json()) as { contacts: Contact[] };
    expect(byEmail.contacts.map((one) => one.id)).toEqual([first.visitorId]);
  });

  test("pages by cursor skip nothing and repeat nothing, in each sort", async () => {
    for (let index = 0; index < 5; index += 1) await visitorStarts(app, space.publicKey, "Hello");
    for (const sort of ["lastSeen", "firstSeen"]) {
      const seen: string[] = [];
      let next: string | null = null;
      do {
        const query: string = `?sort=${sort}&limit=2${next === null ? "" : `&before=${next}`}`;
        const page = (await (await get(path(query))).json()) as {
          contacts: Contact[];
          next: string | null;
        };
        seen.push(...page.contacts.map((one) => one.id));
        next = page.next;
      } while (next !== null);
      const total = (await (await get(path(`?limit=100&sort=${sort}`))).json()) as {
        contacts: Contact[];
      };
      expect(seen).toEqual(total.contacts.map((one) => one.id));
      expect(new Set(seen).size).toBe(seen.length);
    }
  });

  test("a malformed cursor is refused with 400, not a server error", async () => {
    const id = "0b9e3c4a-1f2d-4e5f-8a6b-7c8d9e0f1a2b";
    for (const before of [
      `2026-11-11T10:00:00Z,${id}`,
      `2026-11-11T10:00:00.1.2.3Z,${id}`,
      `2026-02-30T10:00:00.000000Z,${id}`,
      `2026-13-01T10:00:00.000000Z,${id}`,
      "2026-11-11T10:00:00.000000Z,------------------------------------",
    ]) {
      expect((await get(path(`?before=${encodeURIComponent(before)}`))).status).toBe(400);
    }
    expect((await get(path(`?before=2026-11-11T10:00:00.000000Z,${id}`))).status).toBe(200);
  });

  test.each([
    ["lastSeen", "visitor_seen_idx"],
    ["firstSeen", "visitor_created_idx"],
  ] as const)("a %s page uses its index", async (sort, index) => {
    const { traced, queries } = traceQueries();
    await withWorkspace(traced, space.id, (tx) =>
      listContacts(tx, space.id, { sort, limit: 50, hasChatted: true }),
    );
    const page = queries.find(({ query }) => query.includes('"sorted_at"'));
    if (page === undefined) throw new Error("No query read the contacts page.");
    expect(await appPlan(database, space.id, page)).toContain(index);
  });
});

describe("one contact", () => {
  test("reads the conversations, the note and the pages", async () => {
    const { visitorId, conversationId } = await visitorStarts(
      app,
      space.publicKey,
      "Where is my order?",
    );
    const read = await get(path(`/${visitorId}`));
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      id: visitorId,
      note: null,
      conversations: [{ id: conversationId, status: "open", lastBody: "Where is my order?" }],
      pages: [],
    });
  });

  test("each conversation's message count, assignee, closer and first reply time", async () => {
    const { visitorId, conversationId } = await visitorStarts(
      app,
      space.publicKey,
      "Can I pay yearly?",
    );
    await owner.update(operator).set({ name: "Sam" }).where(eq(operator.id, boss.id));
    const conversationPath = `/v1/operator/workspaces/${space.id}/conversations/${conversationId}`;
    const reply = await send("POST", `${conversationPath}/messages`, {
      clientId: crypto.randomUUID(),
      body: "Yes",
    });
    expect(reply.status).toBe(201);
    // The reply came exactly two minutes after the start, however long the request took.
    await owner
      .update(conversation)
      .set({
        createdAt: sql`(select ${message.createdAt} - interval '2 minutes' from ${message} where ${message.conversationId} = ${conversationId} and ${message.authorVisitorId} is null order by ${message.seq} limit 1)`,
      })
      .where(eq(conversation.id, conversationId));
    expect(
      (await send("PUT", `${conversationPath}/assignee`, { operatorId: boss.id })).status,
    ).toBe(200);
    const open = { id: conversationId, status: "open", messageCount: 2, assigneeName: "Sam" };
    expect(await (await get(path(`/${visitorId}`))).json()).toMatchObject({
      online: null,
      conversations: [{ ...open, closedBy: null, firstReplySeconds: 120 }],
    });
    expect((await send("PATCH", conversationPath, { status: "closed" })).status).toBe(200);
    expect(await (await get(path(`/${visitorId}`))).json()).toMatchObject({
      conversations: [{ ...open, status: "closed", closedBy: "Sam" }],
    });
  });

  test("lists other visitors' conversations with the same email, and keeps them out of its own", async () => {
    const email = `same-${randomUUID()}@example.com`;
    const typed = await visitorStarts(app, space.publicKey, "Billing question");
    const signedIn = await visitorStarts(app, space.publicKey, "Second chat");
    const unrelated = await visitorStarts(app, space.publicKey, "Someone else");
    await owner
      .update(visitor)
      .set({ email: email.toUpperCase() })
      .where(eq(visitor.id, typed.visitorId));
    await owner
      .update(visitor)
      .set({ email, userId: `user-${randomUUID()}`, tokenHash: null })
      .where(eq(visitor.id, signedIn.visitorId));
    await owner
      .update(visitor)
      .set({ email: `other-${email}` })
      .where(eq(visitor.id, unrelated.visitorId));

    const read = (await (await get(path(`/${signedIn.visitorId}`))).json()) as {
      conversations: { id: string }[];
      sameEmail: unknown[];
    };
    expect(read.conversations).toEqual([expect.objectContaining({ id: signedIn.conversationId })]);
    expect(read.conversations[0]).not.toHaveProperty("visitorId");
    expect(read.sameEmail).toEqual([
      expect.objectContaining({
        id: typed.conversationId,
        visitorId: typed.visitorId,
        signedIn: false,
        lastBody: "Billing question",
      }),
    ]);
    expect(await (await get(path(`/${typed.visitorId}`))).json()).toMatchObject({
      sameEmail: [{ id: signedIn.conversationId, visitorId: signedIn.visitorId, signedIn: true }],
    });
    await owner.update(visitor).set({ email: null }).where(eq(visitor.id, unrelated.visitorId));
    expect(await (await get(path(`/${unrelated.visitorId}`))).json()).toMatchObject({
      sameEmail: [],
    });
  });

  test("finds the same email without comparing every visitor's", async () => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    await owner.update(visitor).set({ email: "plan@example.com" }).where(eq(visitor.id, visitorId));
    const { traced, queries } = traceQueries();
    await withWorkspace(traced, space.id, (tx) => readContact(tx, space.id, visitorId));
    const byEmail = queries.find(({ params }) => params.includes("plan@example.com"));
    if (byEmail === undefined) throw new Error("No query looked for the email.");
    const plan = await appPlan(database, space.id, byEmail);
    expect(plan).toContain("visitor_ids_with_email");
    // Such a filter would run on each visitor of the workspace.
    expect(plan).not.toMatch(/Filter: .*lower\(/);
  });

  test("a deleted message is not a conversation's preview", async () => {
    const { visitorId, conversationId, first } = await visitorStarts(
      app,
      space.publicKey,
      "Typo with my password",
    );
    const removed = await send(
      "DELETE",
      `/v1/operator/workspaces/${space.id}/conversations/${conversationId}/messages/${first.id}`,
    );
    expect(removed.status).toBe(200);
    expect(await (await get(path(`/${visitorId}`))).json()).toMatchObject({
      conversations: [{ id: conversationId, lastBody: null }],
    });
  });

  test("a member writes the note, and a signed-out contact's name and email", async () => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    const changed = await send(
      "PATCH",
      path(`/${visitorId}`),
      { note: "Pays yearly", name: "Grace", email: "grace@example.com" },
      member.cookie,
    );
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      note: "Pays yearly",
      name: "Grace",
      email: "grace@example.com",
    });
    expect(await (await send("PATCH", path(`/${visitorId}`), { note: "  " })).json()).toMatchObject(
      { note: null },
    );
  });

  test("a company must be text to display or match a search", async () => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    await owner
      .update(visitor)
      .set({ attributes: { company: { id: "invisible-company" } } })
      .where(eq(visitor.id, visitorId));
    expect(await (await get(path(`/${visitorId}`))).json()).toMatchObject({ company: null });
    expect(await (await get(path("?q=invisible-company"))).json()).toMatchObject({ contacts: [] });
  });

  test("an operator can clear a name but cannot add a line or paragraph", async () => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    const contact = path(`/${visitorId}`);
    for (const name of ["Line\u2028Two", "Line\u2029Two"]) {
      expect((await send("PATCH", contact, { name })).status).toBe(400);
    }
    expect((await send("PATCH", contact, { name: "Ada" })).status).toBe(200);
    expect(await (await send("PATCH", contact, { name: "  " })).json()).toMatchObject({
      name: null,
    });
  });

  test.each([
    ["firstName", "Tess", { name: "Tess Chen" }],
    ["email", "tess@example.com", { email: "tess@example.com" }],
  ] as const)("an operator edit can enter a campaign by %s", async (field, value, edit) => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    const key = `edited-${field.toLowerCase()}`;
    const route = `/v1/operator/workspaces/${space.id}/campaigns/by-key/${key}`;
    const made = await send("PUT", route, {
      key,
      name: key,
      audience: { field, op: "eq", value },
      trigger: { type: "match", delay: "1h" },
      message: { body: "Welcome" },
      presentation: { startConversation: "on_reply", show: "badge", ifConversationOpen: "skip" },
    });
    expect(made.status).toBe(201);
    expect((await send("POST", `${route}/resume`)).status).toBe(200);
    const scheduled = () =>
      owner
        .select({ status: outboundMessage.status })
        .from(outboundMessage)
        .where(eq(outboundMessage.visitorId, visitorId));
    const contact = path(`/${visitorId}`);
    // The form sends the same identity with a note. Even a matching contact must stay out.
    await owner.update(visitor).set(edit).where(eq(visitor.id, visitorId));
    expect((await send("PATCH", contact, { ...edit, note: value })).status).toBe(200);
    expect(await scheduled()).toEqual([]);
    expect((await send("PATCH", contact, { name: null, email: null })).status).toBe(200);
    expect((await send("PATCH", contact, edit)).status).toBe(200);
    expect(await scheduled()).toEqual([{ status: "scheduled" }]);
  });

  test("an operator changing an address ends chat links sent to the old address", async () => {
    const { visitorId, conversationId } = await visitorStarts(app, space.publicKey, "Hello");
    const contact = path(`/${visitorId}`);
    const email = "previous@example.com";
    expect((await send("PATCH", contact, { email })).status).toBe(200);
    await owner.insert(chatLink).values({
      workspaceId: space.id,
      visitorId,
      conversationId,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const links = () => owner.select().from(chatLink).where(eq(chatLink.visitorId, visitorId));
    expect((await send("PATCH", contact, { email, note: "Keep access" })).status).toBe(200);
    expect(await links()).toHaveLength(1);
    expect((await send("PATCH", contact, { email: null })).status).toBe(200);
    expect(await links()).toEqual([]);
  });

  test("the address of someone who writes by email stays, as replies go there", async () => {
    const email = "mia@example.com";
    const [mia] = await owner
      .insert(visitor)
      .values({
        workspaceId: space.id,
        tokenHash: emailIdentity(space.id, email),
        email,
      })
      .returning({ id: visitor.id });
    const contact = path(`/${mia?.id}`);
    for (const changed of ["other@example.com", null]) {
      const refused = await send("PATCH", contact, { email: changed });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: { code: "email_only" } });
    }
    // The form sends both fields.
    expect((await send("PATCH", contact, { name: "Mia", email })).status).toBe(200);
    expect(await (await get(contact)).json()).toMatchObject({
      name: "Mia",
      email,
      emailOnly: true,
    });
  });

  test("a signed-in contact's name and email stay the host site's", async () => {
    const token = await hostToken(space, `user-${randomUUID()}`, {
      name: "Signed Sam",
      email: "sam@example.com",
    });
    const { conversationId } = await visitorSays(app, space.publicKey, token, "Hi");
    const [row] = await owner
      .select({ visitorId: conversation.visitorId })
      .from(conversation)
      .where(eq(conversation.id, conversationId));
    const contact = path(`/${row?.visitorId}`);
    expect((await send("PATCH", contact, { name: "Changed" })).status).toBe(409);
    expect((await send("PATCH", contact, { email: "changed@example.com" })).status).toBe(409);
    expect((await send("PATCH", contact, { note: "VIP" })).status).toBe(200);
    expect(await (await get(contact)).json()).toMatchObject({
      name: "Signed Sam",
      email: "sam@example.com",
      signedIn: true,
      emailOnly: false,
      note: "VIP",
    });
  });

  test("a delete removes the person, their conversations and messages, for owners and admins", async () => {
    const { visitorId, conversationId, first } = await visitorStarts(
      app,
      space.publicKey,
      "Forget me",
    );
    // A draft that quotes the visitor, whose foreign keys the delete must clear first.
    const [key] = await owner
      .insert(apiKey)
      .values({ workspaceId: space.id, name: "Bot", tokenHash: "forget-key", createdBy: boss.id })
      .returning({ id: apiKey.id });
    await owner.insert(draftReply).values({
      workspaceId: space.id,
      conversationId,
      apiKeyId: key?.id ?? "",
      clientId: "forget-draft",
      body: "Hello",
      replyToMessageId: first.id,
    });
    expect((await send("DELETE", path(`/${visitorId}`), undefined, member.cookie)).status).toBe(
      403,
    );
    expect((await send("DELETE", path(`/${visitorId}`))).status).toBe(200);
    expect(await owner.select().from(visitor).where(eq(visitor.id, visitorId))).toEqual([]);
    expect(
      await owner.select().from(conversation).where(eq(conversation.id, conversationId)),
    ).toEqual([]);
    expect(
      await owner.select().from(message).where(eq(message.conversationId, conversationId)),
    ).toEqual([]);
    expect(
      await owner.select().from(draftReply).where(eq(draftReply.conversationId, conversationId)),
    ).toEqual([]);
    expect((await get(path(`/${visitorId}`))).status).toBe(404);
    expect((await send("DELETE", path(`/${visitorId}`))).status).toBe(404);
  });
});

describe("the CSV export", () => {
  test("lists every contact, with each cell safe for a spreadsheet", async () => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    await owner
      .update(visitor)
      .set({ name: '=HYPERLINK("http://evil")', email: "csv@example.com" })
      .where(eq(visitor.id, visitorId));
    const response = await get(path("/export"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const text = await response.text();
    const lines = text.trim().split("\r\n");
    expect(lines[0]).toBe(
      "name,email,user_id,company,country,time_zone,device,last_page,last_seen,first_seen,conversations",
    );
    const list = (await (await get(path("?limit=100"))).json()) as { contacts: Contact[] };
    expect(lines).toHaveLength(list.contacts.length + 1);
    expect(text).toContain(`"'=HYPERLINK(""http://evil"")",csv@example.com`);
  });

  test("a company search with a plan and an event exports just the matching person", async () => {
    const { visitorId } = await visitorStarts(app, space.publicKey, "Hello");
    await owner
      .update(visitor)
      .set({ name: "Maya", attributes: { company: "Ocean & Co", plan: "Pro" } })
      .where(eq(visitor.id, visitorId));
    await owner.insert(contactEvent).values({
      workspaceId: space.id,
      visitorId,
      name: "report.sent",
      count: 1,
      firstAt: new Date(),
      lastAt: new Date(),
    });
    const query = new URLSearchParams({
      q: "ocean &",
      hasChatted: "false",
      filter: JSON.stringify({
        all: [
          { field: "attributes.company", op: "contains", value: "CO" },
          { field: "attributes.plan", op: "contains", value: "pro" },
          { field: "events.report.sent.lastAt", op: "exists" },
        ],
      }),
    });
    expect(await (await get(path(`?${query}`))).json()).toMatchObject({
      total: 1,
      contacts: [{ id: visitorId }],
    });
    const csv = await (await get(path(`/export?${query}`))).text();
    expect(csv.trim().split("\r\n")).toEqual([
      expect.stringContaining("user_id"),
      expect.stringContaining("Maya"),
    ]);
  });

  test("csvCell quotes what a CSV needs and stops formulas", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("@sum")).toBe("'@sum");
    expect(csvCell(null)).toBe("");
    expect(csvCell(3)).toBe("3");
  });
});

// Last, because its 502 rows in another workspace would change the plan the index test reads.
describe("ties", () => {
  test("contacts that share a time to the microsecond page fully, in the list and the export", async () => {
    // More than one page of the export, all seen at the same moment, which a millisecond cursor
    // would cut short.
    const tie = "2020-01-01T00:00:00.123456Z";
    const own = await createWorkspace(db, "Ties", [SITE]);
    const auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
    const { cookie } = await signedInOperator({ app, auth, owner, workspaceId: own.id });
    const list = (rest: string) => get(`/v1/operator/workspaces/${own.id}/contacts${rest}`, cookie);
    await owner.execute(sql`
      with made as (
        insert into visitor (workspace_id, id, token_hash, created_at, last_seen_at)
        select ${own.id}, gen_random_uuid(), md5(random()::text), ${tie}::timestamptz,
               ${tie}::timestamptz
        from generate_series(1, 502)
        returning workspace_id, id)
      insert into conversation (workspace_id, visitor_id) select workspace_id, id from made`);
    for (const sort of ["lastSeen", "firstSeen"]) {
      const seen = new Set<string>();
      let next: string | null = null;
      do {
        const query: string = `?sort=${sort}&limit=100${next === null ? "" : `&before=${next}`}`;
        const page = (await (await list(query)).json()) as {
          contacts: Contact[];
          next: string | null;
        };
        if (next === null) expect(page).toMatchObject({ total: 502, chattedTotal: 502 });
        else {
          expect(page).not.toHaveProperty("total");
          expect(page).not.toHaveProperty("chattedTotal");
        }
        for (const one of page.contacts) {
          expect(seen.has(one.id)).toBe(false);
          seen.add(one.id);
        }
        next = page.next;
      } while (next !== null);
      expect(seen.size).toBe(502);
    }
    const csv = await (await list("/export")).text();
    expect(csv.trim().split("\r\n")).toHaveLength(503);
  });
});

describe("the upsert by user ID", () => {
  const upsert = (user: string, body: unknown) =>
    send("PUT", path(`/by-user/${encodeURIComponent(user)}`), body);
  const contactOf = async (user: string) =>
    (await owner.select().from(visitor).where(eq(visitor.userId, user)))[0];

  test("creates a contact with no conversation, then merges attributes key by key", async () => {
    const user = `upsert-${randomUUID()}`;
    const created = await upsert(user, {
      name: "Grace Hopper",
      email: "grace@example.com",
      attributes: { plan: "trial", seats: 3 },
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ name: "Grace Hopper", conversationCount: 0 });
    const changed = await upsert(user, { attributes: { plan: "pro", seats: null } });
    expect(changed.status).toBe(200);
    expect((await contactOf(user))?.attributes).toEqual({ plan: "pro" });
    expect((await contactOf(user))?.name).toBe("Grace Hopper");
  });

  test("a host token signed before the server's write does not overwrite it", async () => {
    const user = `upsert-${randomUUID()}`;
    await upsert(user, { attributes: { plan: "pro" } });
    const older = await hostToken(
      space,
      user,
      { attributes: { plan: "trial", team: "a" } },
      Math.floor(Date.now() / 1000) - 60,
    );
    const me = await app.request(`/v1/widget/${space.publicKey}/me`, {
      headers: { origin: SITE, authorization: `Bearer ${older}` },
    });
    expect(me.status).toBe(200);
    // The plan is the server's, newer. The new key had no write yet, so the token sets it.
    expect((await contactOf(user))?.attributes).toEqual({ plan: "pro", team: "a" });
    const newer = await hostToken(
      space,
      user,
      { attributes: { plan: "enterprise" } },
      Math.floor(Date.now() / 1000) + 1,
    );
    await app.request(`/v1/widget/${space.publicKey}/me`, {
      headers: { origin: SITE, authorization: `Bearer ${newer}` },
    });
    expect((await contactOf(user))?.attributes).toEqual({ plan: "enterprise", team: "a" });
  });

  test("the list leaves contacts with no conversation out, until Has chatted is off", async () => {
    const user = `upsert-${randomUUID()}`;
    await upsert(user, { name: "Never Chatted", attributes: { plan: "pro" } });
    const listed = async (query: string) =>
      ((await (await get(path(`?q=Never%20Chatted&${query}`))).json()) as { contacts: Contact[] })
        .contacts;
    expect(await listed("")).toEqual([]);
    expect((await listed("hasChatted=false")).map((one) => one.name)).toEqual(["Never Chatted"]);
    const pro = encodeURIComponent(
      JSON.stringify({ field: "attributes.plan", op: "eq", value: "pro" }),
    );
    const trial = encodeURIComponent(
      JSON.stringify({ field: "attributes.plan", op: "eq", value: "trial" }),
    );
    expect(await listed(`hasChatted=false&filter=${pro}`)).toHaveLength(1);
    expect(await listed(`hasChatted=false&filter=${trial}`)).toEqual([]);
    const csv = async (query: string) =>
      (await (await get(path(`/export?q=Never%20Chatted&${query}`))).text()).trim().split("\r\n");
    expect(await csv("")).toHaveLength(1);
    expect(await csv(`hasChatted=false&filter=${pro}`)).toEqual([
      expect.any(String),
      expect.stringContaining(user),
    ]);
    expect(await csv(`hasChatted=false&filter=${trial}`)).toHaveLength(1);
    expect((await get(path("/export?filter=invalid"))).status).toBe(400);
    expect((await get(path(`?filter=${encodeURIComponent("{not json")}`))).status).toBe(400);
  });

  test("a delete forgets the contact's outbound messages", async () => {
    const user = `upsert-${randomUUID()}`;
    const created = (await (await upsert(user, {})).json()) as { id: string };
    const sent = await send("POST", `/v1/operator/workspaces/${space.id}/outbound-messages`, {
      clientId: randomUUID(),
      visitor: { id: created.id },
      body: "Hello",
    });
    expect(sent.status).toBe(201);
    const messages = () =>
      owner.select().from(outboundMessage).where(eq(outboundMessage.visitorId, created.id));
    expect(await messages()).toHaveLength(1);
    expect((await send("DELETE", path(`/${created.id}`))).status).toBe(200);
    expect(await messages()).toEqual([]);
  });
});

describe("upsertContact", () => {
  test("a later write wins for each field, and the same write again changes nothing", async () => {
    const userId = `merge-${randomUUID()}`;
    const write = (fields: ContactFields, at: number) =>
      withWorkspace(db, space.id, (tx) => upsertContact(tx, space.id, userId, fields, at));
    expect(await write({ name: "Ada", attributes: { plan: "pro" } }, 100)).toMatchObject({
      created: true,
    });
    expect(await write({ name: "Ada", attributes: { plan: "pro" } }, 100)).toMatchObject({
      changed: [],
    });
    expect(await write({ name: "Old" }, 50)).toMatchObject({ changed: [] });
    // The fields that changed, as conditions name them, so only campaigns that read them check.
    expect(await write({ name: "Ada L", attributes: { plan: null, seats: 2 } }, 200)).toMatchObject(
      {
        created: false,
        changed: ["name", "firstName", "attributes.plan", "attributes.seats"],
      },
    );
    const [row] = await owner
      .select({
        name: visitor.name,
        attributes: visitor.attributes,
        fieldTimes: visitor.fieldTimes,
      })
      .from(visitor)
      .where(eq(visitor.userId, userId));
    expect(row).toEqual({
      name: "Ada L",
      attributes: { seats: 2 },
      fieldTimes: { name: 200, "attributes.plan": 200, "attributes.seats": 200 },
    });
  });

  const big = (key: string) => ({ [key]: "x".repeat(2000) });

  test("many small writes cannot grow a contact past its limit, and it can shrink again", async () => {
    const userId = `grow-${randomUUID()}`;
    const url = path(`/by-user/${userId}`);
    for (let index = 0; index < 8; index += 1) {
      const written = await send("PUT", url, { attributes: big(`k${index}`) });
      expect(written.status).toBe(index === 0 ? 201 : 200);
    }
    const refused = await send("PUT", url, { name: "Ada", attributes: big("k8") });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: "attributes_full" } });
    const [row] = await owner.select().from(visitor).where(eq(visitor.userId, userId));
    expect(row?.name).toBeNull();
    expect(Object.keys(row?.attributes as object)).toHaveLength(8);
    expect((await send("PUT", url, { attributes: { k0: null } })).status).toBe(200);
    expect((await send("PUT", url, { attributes: big("k8") })).status).toBe(200);
  });

  test("a full contact's host token still lets the visitor in, without the new attributes", async () => {
    const userId = `full-${randomUUID()}`;
    await withWorkspace(db, space.id, (tx) => upsertContact(tx, space.id, userId, {}, 1));
    await owner
      .update(visitor)
      .set({ attributes: { old: "x".repeat(16 * 1024) } })
      .where(eq(visitor.userId, userId));
    const token = await hostToken(space, userId, { name: "Ada", attributes: { plan: "pro" } });
    const me = await app.request(`/v1/widget/${space.publicKey}/me`, {
      headers: { origin: SITE, authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(200);
    const [row] = await owner.select().from(visitor).where(eq(visitor.userId, userId));
    expect(row?.name).toBe("Ada");
    expect(row?.attributes).not.toHaveProperty("plan");
  });

  test("the times of removed attributes stay bounded, with the newest kept", async () => {
    const userId = `times-${randomUUID()}`;
    const write = (attributes: Record<string, unknown>, at: number) =>
      withWorkspace(db, space.id, (tx) => upsertContact(tx, space.id, userId, { attributes }, at));
    for (let index = 0; index < 150; index += 1) {
      await write({ [`k${index}`]: 1, [`k${index - 1}`]: null }, 1000 + index);
    }
    const [row] = await owner.select().from(visitor).where(eq(visitor.userId, userId));
    expect(row?.attributes).toEqual({ k149: 1 });
    // The attribute that is set, the 100 removed last, and one time for the 50 removed before them.
    expect(Object.keys(row?.fieldTimes ?? {})).toHaveLength(102);
    // An older write cannot bring back an attribute removed lately, nor one whose own time is gone.
    await write({ k148: "old" }, 1000);
    // k10 went at 1011. One write is older than that, and one is older only than the shared time.
    await write({ k10: "older" }, 1009);
    await write({ k10: "old" }, 1040);
    const [after] = await owner.select().from(visitor).where(eq(visitor.userId, userId));
    expect(after?.attributes).toEqual({ k149: 1 });
    await write({ k10: "new" }, 2000);
    const [later] = await owner.select().from(visitor).where(eq(visitor.userId, userId));
    expect(later?.attributes).toEqual({ k10: "new", k149: 1 });
  });
});
