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
  importedParticipant,
  importJob,
  importStagedFile,
  label,
  message,
  savedReply,
  storageDeletion,
  visitor,
  workspace,
} from "../db/schema.ts";
import { type Database, withWorkspace } from "../db/tenant.ts";
import { NO_LIMITS } from "../limits.ts";
import { noLive } from "../live.ts";
import { localStore, type ObjectStore } from "../storage.ts";
import { createUploads } from "../uploads.ts";
import { purgeDeletedWorkspaces } from "../workspace-delete.ts";
import { createWorkspace, type NewWorkspace } from "../workspaces.ts";
import { widgetThread } from "./history.ts";
import { type ImportRunner, runImports } from "./runner.ts";
import type { Imported } from "./source.ts";
import { type JobScope, writePage } from "./writer.ts";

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
  thread: { visitorVisible?: boolean; subject?: string; isNoteOnly?: boolean } = {},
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
      subject: thread.subject ?? "Old refund",
      labels: [],
      startedAt: new Date("2025-01-01T10:00:00Z"),
      visitorVisible: thread.visitorVisible ?? true,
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
    .values([
      say(1, "Old refund question", thread.isNoteOnly === true),
      say(2, "Secret note", true),
    ]);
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
    const seeded = await seedHistory(space.id, { email, appUserId: userId });
    const earlier = async (token: string) => {
      const listed = await widgetEarlier(space, token);
      expect(listed.status).toBe(200);
      return listed.body.conversations;
    };
    const token = await hostToken(space, userId);
    const signedIn = await earlier(token);
    expect(signedIn).toEqual([
      {
        id: seeded.conversationId,
        source: "crisp",
        subject: "Old refund",
        startedAt: "2025-01-01T10:00:00.000Z",
        endedAt: null,
      },
    ]);
    const thread = await widgetEarlier(space, token, `earlier/${seeded.conversationId}`);
    expect(thread.status).toBe(200);
    expect(thread.body).toMatchObject({ messages: [{ body: "Old refund question" }], next: null });
    expect(JSON.stringify(thread.body)).not.toContain("Secret note");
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
    const strayKey = `${space.id}/import-${randomUUID()}`;
    const [job] = await owner.select().from(importJob).where(eq(importJob.workspaceId, space.id));
    await owner
      .insert(importStagedFile)
      .values({ workspaceId: space.id, storageKey: strayKey, jobId: job?.id ?? "" });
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
    expect(await queued(space.id)).toEqual(expect.arrayContaining([file?.storageKey, strayKey]));
  });
});

interface EarlierAnswer {
  conversations: { id: string; subject: string | null }[];
  messages: { body: string }[];
  next: string | null;
}

async function widgetEarlier(space: NewWorkspace, token: string, path = "earlier") {
  const response = await app.request(`/v1/widget/${space.publicKey}/${path}`, {
    headers: { origin: SITE, authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as EarlierAnswer };
}

describe("the widget's earlier conversations", () => {
  test("show only threads the tool listed with that person alone, and none with no public message", async () => {
    const { space } = await team();
    const userId = `user-${randomUUID()}`;
    const person = { email: null, appUserId: userId };
    await seedHistory(space.id, person, { subject: "Shown" });
    await seedHistory(space.id, person, { subject: "Group thread", visitorVisible: false });
    await seedHistory(space.id, person, { subject: "Only a note", isNoteOnly: true });
    const { body } = await widgetEarlier(space, await hostToken(space, userId));
    expect(body.conversations.map((one) => one.subject)).toEqual(["Shown"]);
    expect(JSON.stringify(body)).not.toContain("Only a note");
  });

  test("deleting a contact that a thread lists hides that thread from the widget", async () => {
    const { space, call } = await team();
    const userId = `user-${randomUUID()}`;
    const seeded = await seedHistory(space.id, { email: null, appUserId: userId });
    const other = await seedHistory(space.id, { email: "sam@example.com", appUserId: null });
    await owner.insert(importedParticipant).values({
      workspaceId: space.id,
      conversationId: seeded.conversationId,
      contactId: other.contactId,
    });
    expect((await call("DELETE", `/imported-contacts/${other.contactId}`)).status).toBe(200);
    const [thread] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.id, seeded.conversationId));
    expect(thread?.visitorVisible).toBe(false);
    const { body } = await widgetEarlier(space, await hostToken(space, userId));
    expect(body.conversations).toEqual([]);
  });
});

/**
 * An app connection that runs `before` once, on another connection, just before its first query
 * that reads imported message bodies.
 */
function beforeBodiesAreRead(before: () => Promise<unknown>) {
  const { db: hooked, pool } = database.connect("app", 1);
  let isPending = true;
  pool.on("connect", (client) => {
    const query = client.query.bind(client) as (config: unknown, values?: unknown) => unknown;
    const hookedQuery = async (config: { text?: string } | string, values?: unknown) => {
      const text = typeof config === "string" ? config : (config.text ?? "");
      if (isPending && text.includes('"body"') && text.includes('from "imported_message"')) {
        isPending = false;
        await before();
      }
      return query(config, values);
    };
    Object.assign(client, { query: hookedQuery });
  });
  return { db: hooked, ran: () => !isPending };
}

describe("a widget thread that an import hides while it is read", () => {
  test("returns none of its messages", async () => {
    const { space } = await team();
    const userId = `user-${randomUUID()}`;
    const seeded = await seedHistory(space.id, { email: null, appUserId: userId });
    const hooked = beforeBodiesAreRead(() =>
      owner
        .update(importedConversation)
        .set({ visitorVisible: false })
        .where(eq(importedConversation.id, seeded.conversationId)),
    );
    const page = await withWorkspace(hooked.db, space.id, (tx) =>
      widgetThread(tx, space.id, userId, seeded.conversationId, undefined, undefined),
    );
    expect(hooked.ran()).toBe(true);
    expect(page).toBeNull();
  });
});

describe("a contact's delete", () => {
  test("keeps an imported contact with the same email but another confirmed user ID", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const otherPerson = await seedHistory(space.id, { email, appUserId: "user-2" });
    const samePerson = await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi");
    await owner
      .update(visitor)
      .set({ email, userId: "user-1", tokenHash: null })
      .where(eq(visitor.id, started.visitorId));
    expect((await call("DELETE", `/contacts/${started.visitorId}`)).status).toBe(200);
    const left = await owner
      .select({ id: importedContact.id })
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(left.map((one) => one.id)).toEqual([otherPerson.contactId]);
    expect(left.map((one) => one.id)).not.toContain(samePerson.contactId);
  });
});

describe("Import again", () => {
  const contact = (sourceId: string): Imported => ({
    kind: "contact",
    sourceId,
    email: null,
    name: sourceId,
    appUserId: `app-${sourceId}`,
    attributes: {},
    createdAt: null,
  });
  const thread = (contactSourceId: string, others: string[]): Imported => ({
    kind: "conversation",
    sourceId: "t1",
    contactSourceId,
    participantSourceIds: others,
    subject: null,
    labels: [],
    startedAt: new Date("2025-01-01T10:00:00Z"),
    endedAt: null,
  });
  const said = (body: string, note: boolean): Imported => ({
    kind: "message",
    sourceId: "t1/m1",
    conversationSourceId: "t1",
    position: 1,
    side: "teammate",
    authorName: null,
    teammateSourceId: null,
    body: { text: body },
    note,
    createdAt: new Date("2025-01-01T10:01:00Z"),
    files: [],
  });

  const read = (soleContactSourceId: string | null): Imported => ({
    kind: "threadRead",
    conversationSourceId: "t1",
    soleContactSourceId,
  });

  test("takes the thread's current contact, people, visibility, text and privacy", async () => {
    const { space } = await team();
    const scope: JobScope = {
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: `app-${randomUUID()}`,
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: true },
    };
    const write = (items: Imported[]) =>
      withWorkspace(db, space.id, (tx) => writePage(tx, scope, items, [], NO_LIMITS));
    const people = ["a", "b", "c"].map(contact);
    expect((await write([...people, thread("a", []), said("Hello", false)])).counts).toEqual({
      contacts: 3,
      conversations: 1,
      messages: 1,
    });
    await write([thread("b", ["c"]), said("Edited", true), read("b")]);

    const ids = new Map(
      (
        await owner
          .select({ id: importedContact.id, sourceId: importedContact.sourceId })
          .from(importedContact)
          .where(eq(importedContact.workspaceId, space.id))
      ).map((row) => [row.sourceId, row.id]),
    );
    const [row] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.workspaceId, space.id));
    expect(row).toMatchObject({ contactId: ids.get("b"), visitorVisible: false });
    const listed = await owner
      .select({ contactId: importedParticipant.contactId })
      .from(importedParticipant)
      .where(eq(importedParticipant.workspaceId, space.id));
    expect(listed).toEqual([{ contactId: ids.get("c") }]);
    const [message1] = await owner
      .select()
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id));
    expect(message1).toMatchObject({ body: "Edited", note: true });

    await write([thread("b", [])]);
    expect(
      await owner
        .select()
        .from(importedParticipant)
        .where(eq(importedParticipant.workspaceId, space.id)),
    ).toEqual([]);
    const [alone] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.workspaceId, space.id));
    expect(alone?.visitorVisible).toBe(false);
    await write([read("b")]);
    const [opened] = await owner
      .select()
      .from(importedConversation)
      .where(eq(importedConversation.workspaceId, space.id));
    expect(opened?.visitorVisible).toBe(true);
  });

  test("a thread opens to the widget only once read in full, and closes again when its contact changes", async () => {
    const { space } = await team();
    const scope: JobScope = {
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: `app-${randomUUID()}`,
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: true },
    };
    const write = (items: Imported[]) =>
      withWorkspace(db, space.id, (tx) => writePage(tx, scope, items, [], NO_LIMITS));
    const visible = async () => {
      const [row] = await owner
        .select({ visitorVisible: importedConversation.visitorVisible })
        .from(importedConversation)
        .where(eq(importedConversation.workspaceId, space.id));
      return row?.visitorVisible;
    };
    await write([contact("a"), contact("b"), thread("a", []), said("Hello", false)]);
    expect(await visible()).toBe(false);
    await write([read("a")]);
    expect(await visible()).toBe(true);
    await write([thread("b", [])]);
    expect(await visible()).toBe(false);
    await write([read("a")]);
    expect(await visible()).toBe(false);
    await write([read(null)]);
    expect(await visible()).toBe(false);
    await write([read("b")]);
    expect(await visible()).toBe(true);
  });

  test("an answer of No clears the user IDs a Yes kept before", async () => {
    const { space } = await team();
    const scope = (appUserIdsConfirmed: boolean): JobScope => ({
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: "same-app",
      options: { bring: ["contacts"], teammates: {}, appUserIdsConfirmed },
    });
    const write = (confirmed: boolean, item: Imported) =>
      withWorkspace(db, space.id, (tx) => writePage(tx, scope(confirmed), [item], [], NO_LIMITS));
    const appUserId = async () => {
      const [row] = await owner
        .select({ appUserId: importedContact.appUserId })
        .from(importedContact)
        .where(eq(importedContact.workspaceId, space.id));
      return row?.appUserId;
    };
    await write(true, contact("a"));
    expect(await appUserId()).toBe("app-a");
    await write(true, contactItem("a"));
    expect(await appUserId()).toBe("app-a");
    await write(false, contact("a"));
    expect(await appUserId()).toBeNull();
  });

  test("retries a file that did not fit, and keeps a file it has", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const body = {
      source: "crisp",
      credential: crispKey(),
      bring: ["conversations"],
      appUserIdsConfirmed: false,
    };
    await start(body);
    await runAll(runner({ limits: { ...NO_LIMITS, mayStore: async () => false } }));
    expect((await rowsOf(space.id)).files).toBe(0);
    const again = await start(body);
    await runAll();
    expect(await job(again.id)).toMatchObject({ status: "done", counts: { files: 1 } });
    expect((await rowsOf(space.id)).files).toBe(1);
    const downloads = () => tool.seen.filter((one) => one.url === "https://files.crisp.test/r.pdf");
    const before = downloads().length;
    await start(body);
    await runAll();
    expect(downloads().length).toBe(before);
    expect((await rowsOf(space.id)).files).toBe(1);
  });

  test("a summary name the archive cannot hold is cut, so the export restores", async () => {
    const { space } = await team();
    const scope: JobScope = {
      workspaceId: space.id,
      source: "csv",
      sourceAccount: "file",
      options: { bring: ["savedReplies", "contacts"], teammates: {}, appUserIdsConfirmed: false },
    };
    const written = await withWorkspace(db, space.id, (tx) =>
      writePage(
        tx,
        scope,
        [
          { kind: "savedReply", shortcut: "x".repeat(1001), text: "Hi" },
          { kind: "skipped", name: "y".repeat(5000), reason: "no_identity" },
          {
            kind: "contact",
            sourceId: "c1",
            email: "jo@example.com",
            name: null,
            appUserId: null,
            attributes: { ["k".repeat(500)]: "v".repeat(5000) },
            createdAt: null,
          },
          contactItem("z".repeat(1001)),
        ],
        [],
        NO_LIMITS,
      ),
    );
    expect(written.skipped.map((one) => one.name.length)).toEqual([200, 200]);
    const people = await owner
      .select()
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(people).toHaveLength(1);
    const [[name, value] = []] = Object.entries(people[0]?.attributes ?? {});
    expect([name?.length, value?.length]).toEqual([100, 1000]);
  });
});

const contactItem = (sourceId: string): Imported => ({
  kind: "contact",
  sourceId,
  email: null,
  name: null,
  appUserId: null,
  attributes: {},
  createdAt: null,
});

describe("a long imported thread", () => {
  test("pages with a cursor for operators and in the widget, and loses no message", async () => {
    const { space, call } = await team();
    const userId = `user-${randomUUID()}`;
    const seeded = await seedHistory(space.id, { email: null, appUserId: userId });
    await owner.insert(importedMessage).values(
      Array.from({ length: 200 }, (_, index) => ({
        workspaceId: space.id,
        source: "crisp",
        sourceAccount: WEBSITE,
        sourceId: randomUUID(),
        conversationId: seeded.conversationId,
        position: 100 + index,
        side: "visitor" as const,
        body: `m${index}`,
        createdAt: new Date(Date.UTC(2025, 0, 2, 0, 0, index)),
      })),
    );
    const read = async (after: string | null) =>
      (await (
        await call(
          "GET",
          `/imported-conversations/${seeded.conversationId}${after === null ? "" : `?after=${encodeURIComponent(after)}`}`,
        )
      ).json()) as { messages: { body: string }[]; next: string | null };
    const first = await read(null);
    expect(first.messages).toHaveLength(200);
    expect(first.next).not.toBeNull();
    const rest = await read(first.next);
    expect(rest.messages.map((one) => one.body)).toEqual(["m198", "m199"]);
    expect(rest.next).toBeNull();

    const token = await hostToken(space, userId);
    const listed = (await widgetEarlier(space, token)).body.conversations;
    expect(listed.map((one) => Object.keys(one).sort())).toEqual([
      ["endedAt", "id", "source", "startedAt", "subject"],
    ]);
    const thread = `earlier/${seeded.conversationId}`;
    const widget = (await widgetEarlier(space, token, thread)).body;
    expect(widget.messages).toHaveLength(200);
    const more = await widgetEarlier(
      space,
      token,
      `${thread}?after=${encodeURIComponent(widget.next ?? "")}`,
    );
    expect(more.status).toBe(200);
    expect(more.body.messages.map((one) => one.body)).toEqual(["m199"]);
    expect(more.body.next).toBeNull();
    const stranger = await hostToken(space, `other-${randomUUID()}`);
    expect((await widgetEarlier(space, stranger, thread)).status).toBe(404);
    expect(
      (
        await widgetEarlier(
          space,
          stranger,
          `${thread}?after=${encodeURIComponent(widget.next ?? "")}`,
        )
      ).status,
    ).toBe(404);
  });

  test("a cursor that is no position and message ID is refused with 400", async () => {
    const { space, call } = await team();
    const userId = `user-${randomUUID()}`;
    const seeded = await seedHistory(space.id, { email: null, appUserId: userId });
    const token = await hostToken(space, userId);
    for (const after of [
      `9223372036854775808:${randomUUID()}`,
      `-9223372036854775809:${randomUUID()}`,
      `1:${"-".repeat(36)}`,
    ]) {
      const query = `?after=${encodeURIComponent(after)}`;
      expect(
        (await call("GET", `/imported-conversations/${seeded.conversationId}${query}`)).status,
      ).toBe(400);
      expect(
        (await widgetEarlier(space, token, `earlier/${seeded.conversationId}${query}`)).status,
      ).toBe(400);
    }
    const largest = `?after=${encodeURIComponent(`9223372036854775807:${randomUUID()}`)}`;
    expect(
      (await call("GET", `/imported-conversations/${seeded.conversationId}${largest}`)).status,
    ).toBe(200);
  });
});

describe("an object stored before its page commits", () => {
  const conversationsOnly = {
    source: "crisp",
    credential: crispKey(),
    bring: ["conversations"],
    appUserIdsConfirmed: false,
  };
  const stagedKeys = async (workspaceId: string) =>
    (
      await owner
        .select({ key: importStagedFile.storageKey })
        .from(importStagedFile)
        .where(eq(importStagedFile.workspaceId, workspaceId))
    ).map((row) => row.key);

  test("is queued when its upload stores it and then fails, even on the job's last attempt", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const keys: string[] = [];
    const failing: ObjectStore = {
      ...store,
      put: async (key, data, type) => {
        await store.put(key, data, type);
        keys.push(key);
        throw new Error("The connection dropped after the upload");
      },
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runAll(runner({ store: failing }));
      await owner
        .update(importJob)
        .set({ cursor: sql`${importJob.cursor} - 'retryAt'` })
        .where(eq(importJob.id, started.id));
    }
    expect((await job(started.id)).status).toBe("failed");
    expect(keys).toHaveLength(3);
    expect(await queued(space.id)).toEqual(expect.arrayContaining(keys));
    expect(await stagedKeys(space.id)).toEqual([]);
  });

  test("a cancel during its upload leaves it to the upload, which queues it once it ends", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const seenDuringUpload: { staged: string[]; queued: string[] }[] = [];
    const slow: ObjectStore = {
      ...store,
      put: async (key, data, type) => {
        expect((await call("POST", `/imports/${started.id}/cancel`)).status).toBe(200);
        seenDuringUpload.push({
          staged: await stagedKeys(space.id),
          queued: await queued(space.id),
        });
        await store.put(key, data, type);
      },
    };
    await runAll(runner({ store: slow }));
    const [during] = seenDuringUpload;
    expect(during?.staged).toHaveLength(1);
    expect(during?.queued).toEqual([]);
    expect(await queued(space.id)).toEqual(during?.staged);
    expect(await stagedKeys(space.id)).toEqual([]);
  });

  test("a key a stopped worker left on a running job is deleted when its next page is claimed", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const left = `${space.id}/import-${randomUUID()}`;
    await owner
      .insert(importStagedFile)
      .values({ workspaceId: space.id, storageKey: left, jobId: started.id });
    await runAll();
    expect((await job(started.id)).status).toBe("done");
    expect(await queued(space.id)).toEqual([left]);
    expect(await stagedKeys(space.id)).toEqual([]);
  });

  test("a worker that stopped leaves keys the sweep of ended jobs deletes once no upload can run", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    expect((await call("POST", `/imports/${started.id}/cancel`)).status).toBe(200);
    const [old, recent] = [randomUUID(), randomUUID()].map((id) => `${space.id}/import-${id}`);
    await owner.insert(importStagedFile).values([
      {
        workspaceId: space.id,
        storageKey: old ?? "",
        jobId: started.id,
        createdAt: new Date(Date.now() - 11 * 60_000),
      },
      { workspaceId: space.id, storageKey: recent ?? "", jobId: started.id },
    ]);
    await runAll();
    expect(await queued(space.id)).toEqual([old]);
    expect(await stagedKeys(space.id)).toEqual([recent]);
  });
});
