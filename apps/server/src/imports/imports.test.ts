import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../../test/env.ts";
import { hostToken } from "../../test/host-tokens.ts";
import { fakeTool, type ToolAnswer, type ToolRoutes } from "../../test/import-tool.ts";
import { signedInOperator } from "../../test/operators.ts";
import { asOperator } from "../../test/requests.ts";
import { newVisitor, SITE, visitorStarts } from "../../test/visitors.ts";
import { type App, createApp } from "../app.ts";
import { type Auth, createAuth } from "../auth.ts";
import {
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importJob,
  label,
  message,
  savedReply,
  storageDeletion,
  visitor,
  workspace,
} from "../db/schema.ts";
import type { Database } from "../db/tenant.ts";
import { NO_LIMITS } from "../limits.ts";
import { noLive } from "../live.ts";
import { localStore, type ObjectStore } from "../storage.ts";
import { createUploads } from "../uploads.ts";
import { purgeDeletedWorkspaces } from "../workspace-delete.ts";
import { createWorkspace, type NewWorkspace } from "../workspaces.ts";
import { type ImportRunner, runImports } from "./runner.ts";

const logger = pino({ level: process.env.LOG_LEVEL ?? "silent" });

let database: TestDatabase;
let owner: Database;
let db: Database;
let auth: Auth;
let store: ObjectStore;

/** Answers the test changes between runs, read by both the app's Check and the worker. */
const routes: ToolRoutes = new Map();
const tool = fakeTool(routes);
let app: App;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  store = localStore(await mkdtemp(join(tmpdir(), "dinghy-imports-")));
  const ok = async () => {};
  app = createApp({
    db,
    logger,
    auth,
    live: noLive,
    checks: { postgres: ok, valkey: ok },
    uploads: createUploads({ store, secret: "a-test-secret", publicUrl: PUBLIC_URL }),
    importTransport: tool.transport,
  });
}, 30_000);

afterAll(async () => {
  await database.drop();
});

const runner = (more: Partial<ImportRunner> = {}): ImportRunner => ({
  db,
  finder: database.connect("worker").db,
  store,
  limits: NO_LIMITS,
  authSecret: AUTH_SECRET,
  logger,
  transport: tool.transport,
  ...more,
});

/** Runs pages until no job is due, as the worker loop would. */
async function runAll(using = runner()) {
  for (let pages = 0; pages < 50; pages += 1) {
    if (!(await runImports(using, 5))) return;
  }
  throw new Error("The imports did not end");
}

interface Job {
  id: string;
  status: string;
  counts: Record<string, number>;
  skipped: { name: string; reason: string }[];
  error: string | null;
  retryAt: string | null;
}

/** A workspace of its own with an owner, whose email the Crisp fixture's teammate shares. */
async function team() {
  const space: NewWorkspace = await createWorkspace(owner, "Acme", [SITE]);
  const email = `ada-${randomUUID()}@acme.test`;
  const boss = await signedInOperator({ app, auth, owner, workspaceId: space.id, email });
  const member = await signedInOperator({
    app,
    auth,
    owner,
    workspaceId: space.id,
    role: "member",
  });
  const at = (path: string) => `/v1/operator/workspaces/${space.id}${path}`;
  const call = (method: string, path: string, body?: unknown) =>
    asOperator(app, boss.cookie, method, at(path), body);
  const start = async (body: Record<string, unknown>) => {
    const started = await call("POST", "/imports", body);
    expect(started.status).toBe(201);
    return (await started.json()) as Job;
  };
  const job = async (id: string) => (await (await call("GET", `/imports/${id}`)).json()) as Job;
  return { space, boss, member, email, at, call, start, job };
}

const WEBSITE = "8c842203-7ed8-4e29-a608-7cf78a7d2fcc";
const crispKey = (websiteId = WEBSITE) => ({ websiteId, identifier: "ident", key: "crisp-key" });
const ok = (data: unknown): ToolAnswer => ({ json: { error: false, reason: "listed", data } });
const PDF = new TextEncoder().encode("%PDF-1.4\n%fake\n");

/** A Crisp website with one person and one thread: a question, a reply, a note and a file. */
function crisp(teammateEmail: string, websiteId = WEBSITE, extra: unknown[] = []) {
  const site = `https://api.crisp.chat/v1/website/${websiteId}`;
  const at = (timestamp: number, fields: Record<string, unknown>) => ({
    type: "text",
    from: "user",
    origin: "chat",
    timestamp,
    fingerprint: timestamp,
    user: { nickname: "Jo", user_id: "session_aa" },
    ...fields,
  });
  const ada = { nickname: "Ada", user_id: "op-ada" };
  const messages = [
    at(1_000, { content: "Where is my refund?" }),
    at(2_000, { from: "operator", content: "On its way.", user: ada }),
    at(3_000, { type: "note", from: "operator", content: "Refunded in Stripe", user: ada }),
    at(4_000, {
      type: "file",
      content: { name: "receipt.pdf", url: "https://files.crisp.test/r.pdf", type: "x" },
    }),
    ...extra,
  ];
  routes.clear();
  for (const [url, answer] of [
    [
      `${site}/operators/list`,
      ok([{ details: { user_id: "op-ada", email: teammateEmail, first_name: "Ada" } }]),
    ],
    [`${site}/people/stats`, ok({ total: 1 })],
    [`${site}/people/profiles/1?per_page=50`, ok([{ people_id: "p-1", email: "jo@example.com" }])],
    [`${site}/people/profiles/2?per_page=50`, ok([])],
    [
      `${site}/conversations/1?per_page=20`,
      ok([
        {
          session_id: "session_aa",
          people_id: "p-1",
          created_at: 500,
          meta: { email: "jo@example.com", nickname: "Jo", subject: "Refund", segments: ["vip"] },
        },
      ]),
    ],
    [`${site}/conversation/session_aa/messages`, ok(messages)],
    [`${site}/conversation/session_aa/messages?timestamp_before=1000`, ok([])],
    ["https://files.crisp.test/r.pdf", { bytes: PDF }],
  ] as const) {
    routes.set(url, answer);
  }
}

const ALL = ["contacts", "conversations", "labels"];

const rowsOf = async (workspaceId: string) => {
  const count = (table: string) =>
    owner
      .execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(table)} where workspace_id = ${workspaceId}`,
      )
      .then((result) => result.rows[0]?.n);
  return {
    contacts: await count("imported_contact"),
    conversations: await count("imported_conversation"),
    messages: await count("imported_message"),
    files: await count("imported_file"),
    visitors: await count("visitor"),
    liveMessages: await count("message"),
    events: await count("event"),
  };
};

const queued = async (workspaceId: string) =>
  (
    await owner
      .select({ key: storageDeletion.storageKey })
      .from(storageDeletion)
      .where(eq(storageDeletion.workspaceId, workspaceId))
  ).map((row) => row.key);

describe("an import from a file", () => {
  test("Check counts, the worker writes contacts and saved replies, and the files are not kept", async () => {
    const { space, call, start, job } = await team();
    const contacts =
      "email,name,user_id,plan\njo@example.com,Jo,u-1,pro\nann@example.com,Ann,,\n,,";
    const savedReplies = "shortcut,text\nrefund,Refunds take 5 days\nbad shortcut!,x";
    const credential = { contacts, savedReplies };
    const checked = await call("POST", "/imports/check", { source: "csv", credential });
    expect(await checked.json()).toEqual({
      counts: { contacts: 2, savedReplies: 2 },
      sampleAppUserIds: ["u-1"],
      teammates: [],
    });
    const before = await rowsOf(space.id);
    const started = await start({
      source: "csv",
      credential,
      bring: ["contacts", "savedReplies"],
      appUserIdsConfirmed: false,
    });
    expect(JSON.stringify(started)).not.toContain("jo@example.com");
    await runAll();
    const done = await job(started.id);
    expect(done).toMatchObject({ status: "done", counts: { contacts: 2, savedReplies: 1 } });
    expect(done.skipped).toEqual([{ name: "bad-shortcut!", reason: "shortcut_invalid" }]);
    const [row] = await owner.select().from(importJob).where(eq(importJob.id, started.id));
    expect(row?.secret).toBeNull();
    const people = await owner
      .select()
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(people.map((one) => [one.email, one.appUserId, one.attributes])).toEqual(
      expect.arrayContaining([
        ["jo@example.com", null, { plan: "pro" }],
        ["ann@example.com", null, {}],
      ]),
    );
    const replies = await owner
      .select()
      .from(savedReply)
      .where(eq(savedReply.workspaceId, space.id));
    expect(replies.map((one) => one.shortcut)).toEqual(["refund"]);
    const after = await rowsOf(space.id);
    expect([after.visitors, after.liveMessages, after.events]).toEqual([
      before.visitors,
      before.liveMessages,
      before.events,
    ]);

    const again = await start({
      source: "csv",
      credential,
      bring: ["contacts", "savedReplies"],
      appUserIdsConfirmed: true,
    });
    await runAll();
    expect(await job(again.id)).toEqual(
      expect.objectContaining({
        status: "done",
        counts: {},
      }),
    );
    const [jo] = await owner
      .select()
      .from(importedContact)
      .where(
        and(eq(importedContact.workspaceId, space.id), eq(importedContact.email, "jo@example.com")),
      );
    expect(jo?.appUserId).toBe("u-1");
  });

  test("only owners and admins import, one job runs at a time, and a bad file is refused", async () => {
    const { space, member, call, start } = await team();
    const credential = { contacts: "email\na@b.co" };
    const asMember = await asOperator(
      app,
      member.cookie,
      "POST",
      `/v1/operator/workspaces/${space.id}/imports/check`,
      { source: "csv", credential },
    );
    expect(asMember.status).toBe(403);
    const refused = await call("POST", "/imports/check", {
      source: "csv",
      credential: { contacts: "name\nJo" },
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "source_refused" } });
    const body = { source: "csv", credential, bring: ["contacts"], appUserIdsConfirmed: false };
    await start(body);
    const second = await call("POST", "/imports", body);
    expect(second.status).toBe(409);
    await runAll();
    expect((await call("POST", "/imports", body)).status).toBe(201);
    await runAll();
  });
});

describe("an import from Crisp", () => {
  test("brings the thread with its teammate, note and file, and Import again adds only what is new", async () => {
    const { space, email, start, job, call } = await team();
    crisp(email);
    const checked = (await (
      await call("POST", "/imports/check", { source: "crisp", credential: crispKey() })
    ).json()) as { teammates: { operatorId: string | null }[] };
    expect(checked.teammates[0]?.operatorId).not.toBeNull();
    const body = {
      source: "crisp",
      credential: crispKey(),
      bring: ALL,
      appUserIdsConfirmed: false,
    };
    const first = await start(body);
    await runAll();
    expect(await job(first.id)).toMatchObject({
      status: "done",
      counts: { contacts: 1, conversations: 1, labels: 1, messages: 4, files: 1 },
    });
    const thread = await owner
      .select()
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id))
      .orderBy(importedMessage.position);
    expect(thread.map((one) => [one.side, one.note, one.body, one.operatorId !== null])).toEqual([
      ["visitor", false, "Where is my refund?", false],
      ["teammate", false, "On its way.", true],
      ["teammate", true, "Refunded in Stripe", true],
      ["visitor", false, "", false],
    ]);
    const [file] = await owner
      .select()
      .from(importedFile)
      .where(eq(importedFile.workspaceId, space.id));
    expect(file).toMatchObject({ name: "receipt.pdf", byteSize: PDF.byteLength });
    expect(await store.get(file?.storageKey ?? "")).not.toBeNull();
    const labels = await owner.select().from(label).where(eq(label.workspaceId, space.id));
    expect(labels.map((one) => one.name)).toEqual(["vip"]);
    expect(
      tool.seen.some(
        (one) => one.url.startsWith("https://files.crisp.test") && one.headers.authorization,
      ),
    ).toBe(false);

    crisp(email, WEBSITE, [
      {
        type: "text",
        from: "user",
        origin: "chat",
        content: "Thanks!",
        timestamp: 5_000,
        fingerprint: 5_000,
      },
    ]);
    const again = await start(body);
    await runAll();
    expect(await job(again.id)).toEqual(
      expect.objectContaining({
        status: "done",
        counts: { messages: 1 },
      }),
    );
    expect((await rowsOf(space.id)).messages).toBe(5);
  });

  test("two Crisp websites with the same session IDs keep separate threads", async () => {
    const { space, email, start } = await team();
    const other = "11111111-2222-4333-8444-555555555555";
    for (const websiteId of [WEBSITE, other]) {
      crisp(email, websiteId);
      await start({
        source: "crisp",
        credential: crispKey(websiteId),
        bring: ALL,
        appUserIdsConfirmed: false,
      });
      await runAll();
    }
    expect(await rowsOf(space.id)).toMatchObject({ conversations: 2, messages: 8, files: 2 });
  });

  test("a rate limit waits for Retry-After, and three failures in a row end with the tool's words", async () => {
    const { email, start, job } = await team();
    crisp(email);
    const people = `https://api.crisp.chat/v1/website/${WEBSITE}/people/profiles/1?per_page=50`;
    routes.set(people, { status: 429, retryAfter: "3600" });
    const limited = await start({
      source: "crisp",
      credential: crispKey(),
      bring: ALL,
      appUserIdsConfirmed: false,
    });
    await runAll();
    const waiting = await job(limited.id);
    expect(waiting.status).toBe("running");
    expect(Date.parse(waiting.retryAt ?? "")).toBeGreaterThan(Date.now() + 3_500_000);

    await owner.update(importJob).set({ cursor: {} }).where(eq(importJob.id, limited.id));
    routes.set(people, { status: 500, json: { reason: "server_error" } });
    for (let failures = 0; failures < 3; failures += 1) {
      await owner
        .update(importJob)
        .set({ cursor: sql`${importJob.cursor} - 'retryAt'` })
        .where(eq(importJob.id, limited.id));
      await runAll();
    }
    expect(await job(limited.id)).toMatchObject({
      status: "failed",
      error: "api.crisp.chat answered 500: server_error",
    });
  });

  test("a cancel during a fetch drops the page and queues its files, and Import again finishes", async () => {
    const { space, email, start, job, call } = await team();
    crisp(email);
    let id = "";
    routes.set("https://files.crisp.test/r.pdf", async () => {
      expect((await call("POST", `/imports/${id}/cancel`)).status).toBe(200);
      return { bytes: PDF };
    });
    const body = {
      source: "crisp",
      credential: crispKey(),
      bring: ["conversations"],
      appUserIdsConfirmed: false,
    };
    id = (await start(body)).id;
    await runAll();
    const cancelled = await job(id);
    expect(cancelled.status).toBe("cancelled");
    expect((await rowsOf(space.id)).files).toBe(0);
    expect(await queued(space.id)).toHaveLength(1);

    crisp(email);
    const again = await start(body);
    await runAll();
    expect((await job(again.id)).status).toBe("done");
    expect(await rowsOf(space.id)).toMatchObject({ messages: 4, files: 1 });
  });

  test("a full plan skips files, and a write that fails queues only the files it staged", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const body = {
      source: "crisp",
      credential: crispKey(),
      bring: ["conversations"],
      appUserIdsConfirmed: false,
    };
    const full = await start(body);
    await runAll(runner({ limits: { ...NO_LIMITS, mayStore: async () => false } }));
    expect(await job(full.id)).toMatchObject({
      status: "done",
      skipped: [{ name: "receipt.pdf", reason: "storage_full" }],
    });
    expect(await queued(space.id)).toHaveLength(1);

    await owner.delete(importedMessage).where(eq(importedMessage.workspaceId, space.id));
    const failing = await start(body);
    const broken = runner({
      limits: {
        ...NO_LIMITS,
        mayStore: async () => {
          throw new Error("The database went away");
        },
      },
    });
    await runAll(broken);
    const [row] = await owner.select().from(importJob).where(eq(importJob.id, failing.id));
    expect(row?.cursor.failures).toBe(1);
    expect(await queued(space.id)).toHaveLength(2);
    expect((await rowsOf(space.id)).files).toBe(0);
  });

  test("a suspended workspace ends its job and keeps nothing it fetched", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start({
      source: "crisp",
      credential: crispKey(),
      bring: ["conversations"],
      appUserIdsConfirmed: false,
    });
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    await runAll();
    await owner.update(workspace).set({ suspendedAt: null }).where(eq(workspace.id, space.id));
    expect(await job(started.id)).toMatchObject({ status: "failed", error: "workspace_closed" });
    expect((await rowsOf(space.id)).messages).toBe(0);
  });

  test("a key sealed under another AUTH_SECRET ends the job without a request", async () => {
    const { email, start, job } = await team();
    crisp(email);
    const started = await start({
      source: "crisp",
      credential: crispKey(),
      bring: ALL,
      appUserIdsConfirmed: false,
    });
    const requests = tool.seen.length;
    await runAll(runner({ authSecret: "another-secret-with-at-least-32-characters" }));
    expect(await job(started.id)).toMatchObject({ status: "failed", error: "key_unreadable" });
    expect(tool.seen.length).toBe(requests);
  });
});

/** An imported person with one thread holding a public message and a note. */
async function seedHistory(
  workspaceId: string,
  person: { email: string | null; appUserId: string | null },
) {
  const source = { workspaceId, source: "crisp", sourceAccount: WEBSITE };
  const [contact] = await owner
    .insert(importedContact)
    .values({ ...source, sourceId: randomUUID(), name: "Jo", ...person })
    .returning();
  const [conversation] = await owner
    .insert(importedConversation)
    .values({
      ...source,
      sourceId: randomUUID(),
      contactId: contact?.id ?? "",
      subject: "Old refund",
      labels: [],
      startedAt: new Date("2025-01-01T10:00:00Z"),
    })
    .returning();
  const say = (position: number, body: string, note: boolean) => ({
    ...source,
    sourceId: randomUUID(),
    conversationId: conversation?.id ?? "",
    position,
    side: note ? ("teammate" as const) : ("visitor" as const),
    body,
    note,
    createdAt: new Date(`2025-01-01T10:0${position}:00Z`),
  });
  await owner
    .insert(importedMessage)
    .values([say(1, "Old refund question", false), say(2, "Secret note", true)]);
  return { contactId: contact?.id ?? "", conversationId: conversation?.id ?? "" };
}

describe("who sees imported history", () => {
  test("operators see it on a contact with the same email, in search, and in a read-only thread", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const seeded = await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi again");
    await owner
      .update(visitor)
      .set({ email: email.toUpperCase() })
      .where(eq(visitor.id, started.visitorId));

    const history = (await (
      await call("GET", `/contacts/${started.visitorId}/imported`)
    ).json()) as {
      contacts: { id: string }[];
      conversations: { id: string; preview: string }[];
    };
    expect(history.contacts.map((one) => one.id)).toEqual([seeded.contactId]);
    expect(history.conversations.map((one) => one.id)).toEqual([seeded.conversationId]);
    const thread = (await (
      await call("GET", `/imported-conversations/${seeded.conversationId}`)
    ).json()) as {
      messages: { body: string; note: boolean }[];
    };
    expect(thread.messages.map((one) => [one.body, one.note])).toEqual([
      ["Old refund question", false],
      ["Secret note", true],
    ]);
    const found = (await (await call("GET", "/conversations/search?q=refund")).json()) as {
      imported: { id: string }[];
    };
    expect(found.imported.map((one) => one.id)).toEqual([seeded.conversationId]);
    const listed = (await (await call("GET", "/imported-contacts")).json()) as {
      contacts: unknown[];
    };
    expect(listed.contacts).toEqual([]);

    const deleted = await call("DELETE", `/contacts/${started.visitorId}`);
    expect(deleted.status).toBe(200);
    expect((await rowsOf(space.id)).contacts).toBe(0);
  });

  test("the widget shows public messages only to a host token whose user ID was confirmed", async () => {
    const { space } = await team();
    const userId = `user-${randomUUID()}`;
    const email = `jo-${randomUUID()}@example.com`;
    await seedHistory(space.id, { email, appUserId: userId });
    const earlier = async (token: string) => {
      const response = await app.request(`/v1/widget/${space.publicKey}/earlier`, {
        headers: { origin: SITE, authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { conversations: { messages: { body: string }[] }[] })
        .conversations;
    };
    const signedIn = await earlier(await hostToken(space, userId));
    expect(signedIn.map((one) => one.messages.map((m) => m.body))).toEqual([
      ["Old refund question"],
    ]);
    expect(await earlier(await hostToken(space, `other-${randomUUID()}`, { email }))).toEqual([]);
    expect(await earlier((await newVisitor(app, space.publicKey)).token)).toEqual([]);
  });

  test("an imported file downloads through its signed address only", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    await start({
      source: "crisp",
      credential: crispKey(),
      bring: ["conversations"],
      appUserIdsConfirmed: false,
    });
    await runAll();
    const [conversation] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.workspaceId, space.id));
    const thread = (await (
      await call("GET", `/imported-conversations/${conversation?.id}`)
    ).json()) as {
      messages: { files: { url: string }[] }[];
    };
    const url = new URL(thread.messages.flatMap((one) => one.files)[0]?.url ?? "");
    const download = await app.request(`${url.pathname}${url.search}`);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(PDF);
    url.searchParams.set("signature", "0".repeat(64));
    expect((await app.request(`${url.pathname}${url.search}`)).status).toBeGreaterThanOrEqual(400);
  });

  test("an imported contact without a live visitor is listed, and deleting it queues its files", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    await start({
      source: "crisp",
      credential: crispKey(),
      bring: ALL,
      appUserIdsConfirmed: false,
    });
    await runAll();
    const listed = (await (await call("GET", "/imported-contacts?q=jo@")).json()) as {
      contacts: { id: string; email: string }[];
    };
    expect(listed.contacts.map((one) => one.email)).toEqual(["jo@example.com"]);
    const gone = await call("DELETE", `/imported-contacts/${listed.contacts[0]?.id}`);
    expect(gone.status).toBe(200);
    expect(await rowsOf(space.id)).toMatchObject({
      contacts: 0,
      conversations: 0,
      messages: 0,
      files: 0,
    });
    expect(await queued(space.id)).toHaveLength(1);
    const liveMessages = await owner
      .select()
      .from(message)
      .where(eq(message.workspaceId, space.id));
    expect(liveMessages).toEqual([]);
  });
});

describe("a deleted workspace", () => {
  test("its purge removes the imported history and jobs, and queues the imported files", async () => {
    const { space, email, start } = await team();
    crisp(email);
    await start({
      source: "crisp",
      credential: crispKey(),
      bring: ALL,
      appUserIdsConfirmed: false,
    });
    await runAll();
    const [file] = await owner
      .select()
      .from(importedFile)
      .where(eq(importedFile.workspaceId, space.id));
    await owner.update(workspace).set({ deletedAt: new Date() }).where(eq(workspace.id, space.id));
    await purgeDeletedWorkspaces(database.connect("worker").db);
    expect(await rowsOf(space.id)).toMatchObject({
      contacts: 0,
      conversations: 0,
      messages: 0,
      files: 0,
    });
    expect(await owner.select().from(importJob).where(eq(importJob.workspaceId, space.id))).toEqual(
      [],
    );
    expect(await queued(space.id)).toContain(file?.storageKey);
  });
});
