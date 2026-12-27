import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "../../test/env.ts";
import { fakeTool, type ToolAnswer, type ToolRoutes } from "../../test/import-tool.ts";
import { signedInOperator } from "../../test/operators.ts";
import { appPlan } from "../../test/plans.ts";
import { asOperator } from "../../test/requests.ts";
import { SITE, visitorStarts } from "../../test/visitors.ts";
import { type App, createApp } from "../app.ts";
import { type Auth, createAuth } from "../auth.ts";
import * as schema from "../db/schema.ts";
import {
  importedContact,
  importedConversation,
  importedFile,
  importedMessage,
  importedParticipant,
  importJob,
  importStagedFile,
  label,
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
import { startWorker, type Worker } from "../worker.ts";
import { purgeDeletedWorkspaces } from "../workspace-delete.ts";
import { createWorkspace, type NewWorkspace } from "../workspaces.ts";
import { listImportedContacts } from "./history.ts";
import { dueImports, type ImportRunner, runImportPage, sweepEndedJobs } from "./runner.ts";
import { type Imported, UNKNOWN } from "./source.ts";
import { type JobScope, writePage } from "./writer.ts";

const logger = pino({ level: process.env.LOG_LEVEL ?? "silent" });

let database: TestDatabase;
let owner: Database;
let db: Database;
let auth: Auth;
let store: ObjectStore;
let storePath: string;
let finder: Database;

/** Answers the test changes between runs, read by both the app's Check and the worker. */
const routes: ToolRoutes = new Map();
const tool = fakeTool(routes);
let app: App;

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app", 10).db;
  owner = database.connect("migrator").db;
  auth = createAuth({ db, secret: AUTH_SECRET, baseURL: PUBLIC_URL });
  finder = database.connect("worker").db;
  storePath = await mkdtemp(join(tmpdir(), "dinghy-imports-"));
  store = localStore(storePath);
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
  try {
    await database.drop();
  } finally {
    if (storePath) await rm(storePath, { recursive: true, force: true });
  }
});

const runner = (more: Partial<ImportRunner> = {}): ImportRunner => ({
  db,
  finder,
  store,
  limits: NO_LIMITS,
  authSecret: AUTH_SECRET,
  logger,
  transport: tool.transport,
  ...more,
});

/** Runs pages until no job is due, as the worker loop would, but one at a time. */
async function runAll(using = runner()) {
  for (let pages = 0; pages < 50; pages += 1) {
    let busy = false;
    for (const job of await dueImports(using, 5)) busy = (await runImportPage(using, job)) || busy;
    if (!(await sweepEndedJobs(using, 5)) && !busy) return;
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
  const at = (path: string) => `/v1/operator/workspaces/${space.id}${path}`;
  const call = (method: string, path: string, body?: unknown) =>
    asOperator(app, boss.cookie, method, at(path), body);
  const start = async (body: Record<string, unknown>) => {
    const started = await call("POST", "/imports", body);
    expect(started.status).toBe(201);
    return (await started.json()) as Job;
  };
  const job = async (id: string) => (await (await call("GET", `/imports/${id}`)).json()) as Job;
  return { space, boss, email, call, start, job };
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

/** A tawk.to export of one chat, whose one message has this many files, and the files' URLs. */
function tawkExport(files: number): [string, string[]] {
  const id = randomUUID();
  const urls = Array.from({ length: files }, (_, index) => `https://tawk.test/${id}/${index}.pdf`);
  for (const url of urls) routes.set(url, { bytes: PDF });
  const time = "2026-01-01T00:00:00Z";
  const attchs = urls.map((url, index) => ({
    type: "file",
    content: { file: { url, name: `${index}.pdf` } },
  }));
  const chat = {
    id,
    createdOn: time,
    messages: [{ sender: { t: "v" }, type: "msg", msg: "Hi", attchs, time }],
  };
  return [Buffer.from(JSON.stringify([chat])).toString("base64"), urls];
}
const tawkBody = (exports: string) => ({
  source: "tawkto",
  credential: { exports },
  bring: ["conversations"],
  appUserIdsConfirmed: false,
});

const ALL = ["contacts", "conversations", "labels"];
const fullCrisp = {
  source: "crisp",
  credential: crispKey(),
  bring: ALL,
  appUserIdsConfirmed: false,
};
const conversationsOnly = { ...fullCrisp, bring: ["conversations"] };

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
    const { space, call, start } = await team();
    const member = await signedInOperator({
      app,
      auth,
      owner,
      workspaceId: space.id,
      role: "member",
    });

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
    const { space, boss, email, start, job, call } = await team();
    crisp(email);
    const checked = (await (
      await call("POST", "/imports/check", { source: "crisp", credential: crispKey() })
    ).json()) as { teammates: { operatorId: string | null }[] };
    expect(checked.teammates[0]?.operatorId).toBe(boss.id);
    const first = await start(fullCrisp);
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
    const again = await start(fullCrisp);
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

  test("Check reports an unreachable tool and gives the requested retry time", async () => {
    const { call } = await team();
    const url = `https://api.crisp.chat/v1/website/${WEBSITE}/operators/list`;
    const check = () => call("POST", "/imports/check", { source: "crisp", credential: crispKey() });
    routes.set(url, () => {
      throw new Error("ENOTFOUND");
    });
    const unreachable = await check();
    expect(unreachable.status).toBe(422);
    expect(await unreachable.json()).toMatchObject({
      error: {
        code: "source_refused",
        message: expect.stringContaining("could not reach api.crisp.chat"),
      },
    });
    const deadline = new Date(Date.now() + 1_800_000);
    deadline.setMilliseconds(0);
    routes.set(url, { status: 429, retryAfter: deadline.toUTCString() });
    const limited = await check();
    expect(limited.status).toBe(422);
    expect(await limited.json()).toMatchObject({
      error: { code: "source_refused", message: expect.stringContaining(deadline.toISOString()) },
    });
  });

  test("a rate limit waits for Retry-After, and three failures in a row end with the tool's words", async () => {
    const { email, start, job } = await team();
    crisp(email);
    const people = `https://api.crisp.chat/v1/website/${WEBSITE}/people/profiles/1?per_page=50`;
    routes.set(people, { status: 429, retryAfter: "3600" });
    const limited = await start(fullCrisp);
    await runAll();
    const waiting = await job(limited.id);
    expect(waiting.status).toBe("running");
    expect(Date.parse(waiting.retryAt ?? "")).toBeGreaterThan(Date.now() + 3_500_000);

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
    id = (await start(conversationsOnly)).id;
    await runAll();
    const cancelled = await job(id);
    expect(cancelled.status).toBe("cancelled");
    expect((await rowsOf(space.id)).files).toBe(0);
    expect(await queued(space.id)).toHaveLength(1);

    crisp(email);
    const again = await start(conversationsOnly);
    await runAll();
    expect((await job(again.id)).status).toBe("done");
    expect(await rowsOf(space.id)).toMatchObject({ messages: 4, files: 1 });
  });

  test("a full plan skips files, and a write that fails queues only the files it staged", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const full = await start(conversationsOnly);
    await runAll(runner({ limits: { ...NO_LIMITS, mayStore: async () => false } }));
    expect(await job(full.id)).toMatchObject({
      status: "done",
      skipped: [{ name: "receipt.pdf", reason: "storage_full" }],
    });
    // Refused before it was stored, so there is nothing to delete.
    expect(await queued(space.id)).toHaveLength(0);

    await owner.delete(importedMessage).where(eq(importedMessage.workspaceId, space.id));
    const failing = await start(conversationsOnly);
    let asked = 0;
    const broken = runner({
      limits: {
        ...NO_LIMITS,
        // Yes before the file is stored, then a failure in the page's write.
        mayStore: async () => {
          asked += 1;
          if (asked === 2) throw new Error("The database went away");
          return true;
        },
      },
    });
    await runAll(broken);
    const [row] = await owner.select().from(importJob).where(eq(importJob.id, failing.id));
    expect(row?.cursor.failures).toBe(1);
    expect(await queued(space.id)).toHaveLength(1);
    expect((await rowsOf(space.id)).files).toBe(0);
  });

  test("a message with very many files brings 50, lists the others, and Import again brings them", async () => {
    const { space, start, job } = await team();
    const [exports] = tawkExport(60);
    const { id } = await start(tawkBody(exports));
    await runAll();
    const done = await job(id);
    expect(done).toMatchObject({ status: "done", counts: { files: 50 } });
    expect(done.skipped).toHaveLength(10);
    expect(done.skipped[0]).toEqual({ name: "50.pdf", reason: "too_many_files" });
    expect((await rowsOf(space.id)).files).toBe(50);

    const again = await start(tawkBody(exports));
    await runAll();
    expect(await job(again.id)).toMatchObject({
      status: "done",
      counts: { files: 10 },
      skipped: [],
    });
    expect((await rowsOf(space.id)).files).toBe(60);
  });

  test("Import again brings the files far down a long list, 50 at a time", async () => {
    const { space, start, job } = await team();
    const [exports] = tawkExport(510);
    for (let run = 0; run < 10; run += 1) {
      await start(tawkBody(exports));
      await runAll();
    }
    expect((await rowsOf(space.id)).files).toBe(500);
    const last = await start(tawkBody(exports));
    await runAll();
    expect(await job(last.id)).toMatchObject({
      status: "done",
      counts: { files: 10 },
      skipped: [],
    });
    expect((await rowsOf(space.id)).files).toBe(510);
  }, 60_000);

  test("a cancel stops the downloads that are left on the page", async () => {
    const { start, job, call } = await team();
    const [exports, urls] = tawkExport(5);
    let id = "";
    routes.set(urls[1] ?? "", async () => {
      expect((await call("POST", `/imports/${id}/cancel`)).status).toBe(200);
      return { bytes: PDF };
    });
    id = (await start(tawkBody(exports))).id;
    await runAll();
    expect((await job(id)).status).toBe("cancelled");
    expect(tool.seen.filter((one) => urls.includes(one.url)).map((one) => one.url)).toEqual(
      urls.slice(0, 2),
    );
  });

  test("a suspended workspace ends its job and keeps nothing it fetched", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    await owner
      .update(workspace)
      .set({ suspendedAt: new Date() })
      .where(eq(workspace.id, space.id));
    await runAll();
    await owner.update(workspace).set({ suspendedAt: null }).where(eq(workspace.id, space.id));
    expect(await job(started.id)).toMatchObject({ status: "failed", error: "workspace_closed" });
    expect((await rowsOf(space.id)).messages).toBe(0);
  });

  test("a cancellation during the staged file sweep survives an unreadable key", async () => {
    const { space, email, start, call, job } = await team();
    crisp(email);
    const { id } = await start(fullCrisp);
    const key = `${space.id}/import-${randomUUID()}`;
    await owner
      .insert(importStagedFile)
      .values({ workspaceId: space.id, jobId: id, storageKey: key, createdAt: new Date(0) });
    let work: Promise<boolean> | undefined;
    await owner.transaction(async (tx) => {
      // Hold the sweep between the claim and the credential read.
      await tx
        .select()
        .from(importStagedFile)
        .where(eq(importStagedFile.storageKey, key))
        .for("update");
      work = runImportPage(runner({ authSecret: "another-secret-with-at-least-32-characters" }), {
        workspaceId: space.id,
        jobId: id,
      });
      await expect
        .poll(async () => {
          const [row] = await owner
            .select({ until: importJob.claimedUntil })
            .from(importJob)
            .where(eq(importJob.id, id));
          return row?.until;
        })
        .toBeInstanceOf(Date);
      expect((await call("POST", `/imports/${id}/cancel`)).status).toBe(200);
    });
    expect(await work).toBe(true);
    expect(await job(id)).toMatchObject({ status: "cancelled", error: null });
  });

  test("a key sealed under another AUTH_SECRET ends the job without a request", async () => {
    const { email, start, job } = await team();
    crisp(email);
    const started = await start(fullCrisp);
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
  test("an email finds its imported contact through the index", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const plan = await appPlan(database, space.id, {
      query: "select id from imported_contact where workspace_id = $1 and email = lower($2)",
      params: [space.id, "Jo@Example.com"],
    });
    expect(plan).toMatch(/imported_contact_lowercase_email_idx.*\n\s*Index Cond: .*email = /);
  });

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

  test("equal message positions use thread order for the preview and reverse order for search", async () => {
    const { space, call } = await team();
    const { conversationId } = await seedHistory(space.id, { email: null, appUserId: null });
    await owner.insert(importedMessage).values(
      ["ffffffff-ffff-4fff-8fff-ffffffffffff", "00000000-0000-4000-8000-000000000000"].map(
        (id, index) => ({
          id,
          workspaceId: space.id,
          source: "crisp",
          sourceAccount: WEBSITE,
          sourceId: randomUUID(),
          conversationId,
          position: 0,
          side: "visitor" as const,
          body: index === 0 ? "tiebreak last" : "tiebreak first",
          createdAt: new Date(),
        }),
      ),
    );
    const thread = await call("GET", `/imported-conversations/${conversationId}`);
    expect(await thread.json()).toMatchObject({ conversation: { preview: "tiebreak first" } });
    const search = await call("GET", "/conversations/search?q=tiebreak");
    expect(await search.json()).toMatchObject({
      imported: [{ id: conversationId, preview: "tiebreak last" }],
    });
  });

  test("a message the tool removed or hid is not shown, and a thread with none left is not listed", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const seeded = await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi again");
    await owner.update(visitor).set({ email }).where(eq(visitor.id, started.visitorId));
    const emptied = (body: string) =>
      owner
        .update(importedMessage)
        .set({ body: "" })
        .where(and(eq(importedMessage.workspaceId, space.id), eq(importedMessage.body, body)));
    const listed = async () =>
      (
        (await (await call("GET", `/contacts/${started.visitorId}/imported`)).json()) as {
          conversations: { id: string; messageCount: number }[];
        }
      ).conversations;

    await emptied("Secret note");
    expect(await listed()).toEqual([
      expect.objectContaining({ id: seeded.conversationId, messageCount: 1 }),
    ]);
    const thread = (await (
      await call("GET", `/imported-conversations/${seeded.conversationId}`)
    ).json()) as { messages: { body: string }[] };
    expect(thread.messages.map((one) => one.body)).toEqual(["Old refund question"]);

    await emptied("Old refund question");
    expect(await listed()).toEqual([]);
  });

  test("an imported file downloads through its signed address only", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    await start(conversationsOnly);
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

  test("only an imported contact that matches no visitor's email or user ID is listed", async () => {
    const { space, call } = await team();
    const other = await createWorkspace(owner, "Other", [SITE]);
    await owner.insert(visitor).values([
      { workspaceId: space.id, tokenHash: randomUUID(), email: "ANN@Example.com" },
      { workspaceId: space.id, userId: "u-bob" },
      { workspaceId: other.id, userId: "u-eve", email: "eve@example.com" },
    ]);
    const people = [
      { name: "same email", email: "ann@example.com", appUserId: null },
      { name: "same email, another ID", email: "ann@example.com", appUserId: "u-ann" },
      { name: "same ID", email: null, appUserId: "u-bob" },
      { name: "same ID, another email", email: "bob@example.com", appUserId: "u-bob" },
      { name: "another case of the ID", email: null, appUserId: "U-BOB" },
      { name: "in another workspace", email: "eve@example.com", appUserId: "u-eve" },
      { name: "neither", email: null, appUserId: null },
    ];
    await owner.insert(importedContact).values(
      people.map((one, at) => ({
        ...one,
        workspaceId: space.id,
        source: "crisp",
        sourceAccount: WEBSITE,
        sourceId: randomUUID(),
        createdAt: new Date(Date.UTC(2025, 0, 1, 0, at)),
      })),
    );
    const waiting = ["neither", "in another workspace", "another case of the ID"];
    const page = async (query: string) =>
      (await (await call("GET", `/imported-contacts?limit=2${query}`)).json()) as {
        contacts: { name: string }[];
        next: string | null;
        total?: number;
      };
    const first = await page("");
    expect(first).toMatchObject({ total: 3 });
    const second = await page(`&before=${encodeURIComponent(first.next ?? "")}`);
    expect(second.next).toBeNull();
    expect([...first.contacts, ...second.contacts].map((one) => one.name)).toEqual(waiting);
    const csv = await (await call("GET", "/contacts/export?imported=true")).text();
    const lines = csv.trim().split("\r\n").slice(1);
    expect(lines.map((line) => line.split(",")[0])).toEqual(waiting);
  });

  test("the list of imported contacts never compares each one with every visitor", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const queries: { query: string; params: unknown[] }[] = [];
    const { pool } = database.connect("app", 1);
    const traced = drizzle(pool, {
      schema,
      logger: { logQuery: (query, params) => queries.push({ query, params }) },
    });
    await withWorkspace(traced, space.id, (tx) =>
      listImportedContacts(tx, space.id, undefined, undefined, 50, true),
    );
    const list = queries.filter((one) => one.query.includes('from "imported_contact"'));
    expect(list).toHaveLength(1);
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.workspace_id', $1, true)", [space.id]);
      // With so few rows any plan is cheap. This leaves a loop over pairs only where no other join works.
      await client.query("set local enable_nestloop = off");
      const plan = await client.query<{ "QUERY PLAN": string }>(
        `explain ${list[0]?.query}`,
        list[0]?.params,
      );
      const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(text).not.toContain("Nested Loop");
      // Two rules, for the page and for the total.
      expect(text.match(/(Hash|Merge) (Right )?Anti Join/g)).toHaveLength(4);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  test("an imported contact without a live visitor is listed, and deleting it queues its files", async () => {
    const { space, email, start, call } = await team();
    crisp(email);
    await start(fullCrisp);
    await runAll();
    const listed = (await (await call("GET", "/imported-contacts?q=jo@")).json()) as {
      contacts: { id: string; email: string }[];
    };
    expect(listed.contacts.map((one) => one.email)).toEqual(["jo@example.com"]);
    expect(listed).toMatchObject({ total: 1 });
    const csv = await (await call("GET", "/contacts/export?imported=true&q=jo@")).text();
    expect(csv.trim().split("\r\n")).toEqual([
      expect.stringContaining("imported_at"),
      expect.stringContaining("jo@example.com"),
    ]);
    const empty = await (await call("GET", "/contacts/export?imported=true&q=missing")).text();
    expect(empty.trim().split("\r\n")).toHaveLength(1);
    const gone = await call("DELETE", `/imported-contacts/${listed.contacts[0]?.id}`);
    expect(gone.status).toBe(200);
    expect(await rowsOf(space.id)).toMatchObject({
      contacts: 0,
      conversations: 0,
      messages: 0,
      files: 0,
      liveMessages: 0,
    });
    expect(await queued(space.id)).toHaveLength(1);
  });
});

describe("a deleted workspace", () => {
  test("its purge removes the imported history and jobs, and queues the imported files", async () => {
    const { space, email, start } = await team();
    crisp(email);
    await start(fullCrisp);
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

describe("a contact's delete", () => {
  test("keeps an imported contact with the same email but another confirmed user ID", async () => {
    const { space, call } = await team();
    const email = `jo-${randomUUID()}@example.com`;
    const otherPerson = await seedHistory(space.id, { email, appUserId: "user-2" });
    await seedHistory(space.id, { email, appUserId: null });
    const started = await visitorStarts(app, space.publicKey, "Hi");
    await owner
      .update(visitor)
      .set({ email, userId: "user-1", tokenHash: null })
      .where(eq(visitor.id, started.visitorId));
    const listed = await call("GET", "/imported-contacts");
    expect(await listed.json()).toMatchObject({
      total: 1,
      contacts: [{ id: otherPerson.contactId }],
    });
    const csv = await (await call("GET", "/contacts/export?imported=true")).text();
    expect(csv).toContain("user-2");
    expect((await call("DELETE", `/contacts/${started.visitorId}`)).status).toBe(200);
    const left = await owner
      .select({ id: importedContact.id })
      .from(importedContact)
      .where(eq(importedContact.workspaceId, space.id));
    expect(left.map((one) => one.id)).toEqual([otherPerson.contactId]);
  });
});

describe("Import again", () => {
  const contact = (sourceId: string): Imported => ({
    ...contactItem(sourceId),
    name: sourceId,
    appUserId: `app-${sourceId}`,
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
  const said = (body: string, note: boolean): Extract<Imported, { kind: "message" }> => ({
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

  test("takes the thread's current contact, people, text and privacy", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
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
    await write([thread("b", ["c"]), said("Edited", true)]);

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
    expect(row).toMatchObject({ contactId: ids.get("b") });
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
  });

  test("an explicit attachment removal keeps the message and other files, including in another account", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope: JobScope = {
      workspaceId: space.id,
      source: "zendesk",
      sourceAccount: "first",
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: false },
    };
    const files = ["one", "two"].map((id) => ({
      sourceId: `t1/m1/${id}`,
      name: `${id}.pdf`,
      url: `https://files.test/${id}.pdf`,
    }));
    const items: Imported[] = [
      contact("a"),
      thread("a", []),
      { ...said("See attached", false), files },
    ];
    const staged = (account: string) =>
      files.map((ref) => ({
        ref,
        messageSourceId: "t1/m1",
        storageKey: `${space.id}/${account}/${ref.name}`,
        contentType: "application/pdf",
        byteSize: 10,
        name: ref.name,
      }));
    await withWorkspace(db, space.id, async (tx) => {
      await writePage(tx, scope, items, staged("first"), NO_LIMITS);
      await writePage(tx, { ...scope, sourceAccount: "other" }, items, staged("other"), NO_LIMITS);
      const removal: Imported = { kind: "removedFile", sourceId: "t1/m1/one" };
      const written = await writePage(tx, scope, [removal], [], NO_LIMITS);
      expect(written.unused).toEqual([`${space.id}/first/one.pdf`]);
      expect((await writePage(tx, scope, [removal], [], NO_LIMITS)).unused).toEqual([]);
    });
    expect(await rowsOf(space.id)).toMatchObject({ files: 3, messages: 2 });
    const messages = await owner
      .select({ body: importedMessage.body })
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id));
    expect(messages.map((row) => row.body)).toEqual(["See attached", "See attached"]);
  });

  test("a removed message loses its text and files, which are queued for deletion", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
    const scope: JobScope = {
      workspaceId: space.id,
      source: "intercom",
      sourceAccount: `app-${randomUUID()}`,
      options: { bring: ["conversations"], teammates: {}, appUserIdsConfirmed: false },
    };
    const storageKey = `${space.id}/import-${randomUUID()}`;
    const file = { sourceId: "t1/m1/0", name: "card.png", url: "https://files.test/card.png" };
    const withFile: Imported = { ...said("My card is 4242", false), files: [file] };
    const staged = {
      ref: file,
      messageSourceId: "t1/m1",
      storageKey,
      contentType: "image/webp",
      byteSize: 10,
      name: null,
    };
    await withWorkspace(db, space.id, async (tx) => {
      await writePage(tx, scope, [contact("a"), thread("a", []), withFile], [staged], NO_LIMITS);
    });
    const written = await withWorkspace(db, space.id, (tx) =>
      writePage(tx, scope, [{ kind: "removedMessage", sourceId: "t1/m1" }], [], NO_LIMITS),
    );
    expect(written.unused).toEqual([storageKey]);
    const [kept] = await owner
      .select()
      .from(importedMessage)
      .where(eq(importedMessage.workspaceId, space.id));
    expect(kept?.body).toBe("");
    expect((await rowsOf(space.id)).files).toBe(0);
  });

  test("a Yes writes the tool's user ID as it comes, and keeps it only where the tool does not report it, and a No clears it", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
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
    await write(true, { ...contactItem("a"), appUserId: UNKNOWN });
    expect(await appUserId()).toBe("app-a");
    await write(true, contactItem("a"));
    expect(await appUserId()).toBeNull();
    await write(true, contact("a"));
    await write(false, contact("a"));
    expect(await appUserId()).toBeNull();
  });

  test("retries a file that did not fit, and keeps a file it has", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    await start(conversationsOnly);
    await runAll(runner({ limits: { ...NO_LIMITS, mayStore: async () => false } }));
    expect((await rowsOf(space.id)).files).toBe(0);
    const again = await start(conversationsOnly);
    await runAll();
    expect(await job(again.id)).toMatchObject({ status: "done", counts: { files: 1 } });
    expect((await rowsOf(space.id)).files).toBe(1);
    const downloads = () => tool.seen.filter((one) => one.url === "https://files.crisp.test/r.pdf");
    const before = downloads().length;
    await start(conversationsOnly);
    await runAll();
    expect(downloads().length).toBe(before);
    expect((await rowsOf(space.id)).files).toBe(1);
  });

  test("a summary name the archive cannot hold is cut, so the export restores", async () => {
    const space = await createWorkspace(owner, "Acme", [SITE]);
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
          thread("z".repeat(1001), []),
          thread("", []),
        ],
        [],
        NO_LIMITS,
      ),
    );
    expect((await rowsOf(space.id)).conversations).toBe(0);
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

const contactItem = (sourceId: string): Extract<Imported, { kind: "contact" }> => ({
  kind: "contact",
  sourceId,
  email: null,
  name: null,
  appUserId: null,
  attributes: {},
  createdAt: null,
});

describe("a long imported thread", () => {
  test("pages with a cursor and loses no message", async () => {
    const { space, call } = await team();
    const seeded = await seedHistory(space.id, { email: null, appUserId: null });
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
  });

  test("a cursor that is no position and message ID is refused with 400", async () => {
    const { space, call } = await team();
    const seeded = await seedHistory(space.id, { email: null, appUserId: null });
    for (const after of [
      "oops",
      `oops:${randomUUID()}`,
      `9223372036854775808:${randomUUID()}`,
      `-9223372036854775809:${randomUUID()}`,
      `1:${"-".repeat(36)}`,
    ]) {
      const query = `?after=${encodeURIComponent(after)}`;
      expect(
        (await call("GET", `/imported-conversations/${seeded.conversationId}${query}`)).status,
      ).toBe(400);
    }
    const largest = `?after=${encodeURIComponent(`9223372036854775807:${randomUUID()}`)}`;
    expect(
      (await call("GET", `/imported-conversations/${seeded.conversationId}${largest}`)).status,
    ).toBe(200);
  });
});

describe("an object stored before its page commits", () => {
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

  test("a settled key a stopped worker left on a running job is deleted when its next page is claimed, and a recent one waits", async () => {
    const { space, email, start, job } = await team();
    crisp(email);
    const started = await start(conversationsOnly);
    const [left, uploading] = [randomUUID(), randomUUID()].map((id) => `${space.id}/import-${id}`);
    await owner.insert(importStagedFile).values([
      {
        workspaceId: space.id,
        storageKey: left ?? "",
        jobId: started.id,
        createdAt: new Date(Date.now() - 11 * 60_000),
      },
      { workspaceId: space.id, storageKey: uploading ?? "", jobId: started.id },
    ]);
    await runAll();
    expect((await job(started.id)).status).toBe("done");
    expect(await queued(space.id)).toEqual([left]);
    expect(await stagedKeys(space.id)).toEqual([uploading]);
  });

  test("an upload that outlasts the sweep of its key deletes its object once stored", async () => {
    const { email, start } = await team();
    crisp(email);
    await start(conversationsOnly);
    const keys: string[] = [];
    const slow: ObjectStore = {
      ...store,
      put: async (key, data, type) => {
        keys.push(key);
        await owner.delete(importStagedFile).where(eq(importStagedFile.storageKey, key));
        await store.put(key, data, type);
      },
    };
    await runAll(runner({ store: slow }));
    expect(keys).toHaveLength(1);
    expect(await store.get(keys[0] ?? "")).toBeNull();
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

describe("imports side by side", () => {
  /** Far above what a page takes, for a slow machine. */
  const WAIT = { timeout: 20_000 };
  const workers: Worker[] = [];
  const work = () => {
    const worker = startWorker({
      db: database.connect("worker").db,
      appDb: db,
      logger,
      store,
      importTransport: tool.transport,
      publicUrl: PUBLIC_URL,
      secret: AUTH_SECRET,
      pollMs: 20,
    });
    workers.push(worker);
  };
  const stopWorkers = async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  };
  /** Contacts from a file, which needs no tool. A page reads 1,000 of them. */
  const contactsFile = (rows: number) => ({
    source: "csv",
    credential: {
      contacts: `email\n${Array.from({ length: rows }, (_, n) => `c${n}@example.com`).join("\n")}`,
    },
    bring: ["contacts"],
    appUserIdsConfirmed: false,
  });

  test("an import that waits for a file holds up no other workspace's import", async () => {
    const slow = await team();
    crisp(slow.email);
    const asked = Promise.withResolvers<void>();
    const file = Promise.withResolvers<ToolAnswer>();
    routes.set("https://files.crisp.test/r.pdf", () => {
      asked.resolve();
      return file.promise;
    });
    const waiting = await slow.start(conversationsOnly);
    try {
      work();
      await asked.promise;
      const quick = await team();
      const { id } = await quick.start(contactsFile(3));
      await expect.poll(async () => (await quick.job(id)).status, WAIT).toBe("done");
      expect((await slow.job(waiting.id)).status).toBe("running");
      file.resolve({ bytes: PDF });
      await expect.poll(async () => (await slow.job(waiting.id)).status, WAIT).toBe("done");
      expect((await rowsOf(slow.space.id)).files).toBe(1);
    } finally {
      file.resolve({ bytes: PDF });
      await stopWorkers();
    }
  }, 60_000);

  test("more imports than slots take turns, so a long one does not keep a later one waiting", async () => {
    const teams = [await team(), await team(), await team()];
    const ids: string[] = [];
    for (const [index, one] of teams.entries()) {
      ids.push((await one.start(contactsFile(index === 2 ? 1 : 12_000))).id);
    }
    try {
      work();
      for (const [index, one] of teams.entries()) {
        const id = ids[index] ?? "";
        await expect.poll(async () => (await one.job(id)).status, WAIT).toBe("done");
      }
      const ended = await owner
        .select({ id: importJob.id })
        .from(importJob)
        .where(inArray(importJob.id, ids))
        .orderBy(importJob.finishedAt);
      expect(ended[0]?.id).toBe(ids[2]);
    } finally {
      await stopWorkers();
    }
  }, 90_000);

  test("an import that cannot even be claimed stops no other import", async () => {
    const broken = await team();
    const healthy = await team();
    const { id } = await broken.start(contactsFile(3));
    const other = await healthy.start(contactsFile(3));
    await owner.execute(sql`
      create function refuse_claim() returns trigger language plpgsql as $$
        begin raise exception 'refused'; end $$`);
    await owner.execute(sql`
      create trigger refuse_claim before update on import_job
        for each row when (old.id = ${sql.raw(`'${id}'`)}) execute function refuse_claim()`);
    try {
      work();
      await expect.poll(async () => (await healthy.job(other.id)).status, WAIT).toBe("done");
      expect((await broken.job(id)).status).toBe("running");
    } finally {
      await owner.execute(sql`drop function refuse_claim() cascade`);
      await expect.poll(async () => (await broken.job(id)).status, WAIT).toBe("done");
      await stopWorkers();
    }
  }, 60_000);

  test("two workers never read the same page twice", async () => {
    const one = await team();
    crisp(one.email);
    const two = await team();
    const talks = await one.start(conversationsOnly);
    const people = await two.start(contactsFile(5000));
    const seen = tool.seen.length;
    try {
      work();
      work();
      await expect.poll(async () => (await one.job(talks.id)).status, WAIT).toBe("done");
      await expect.poll(async () => (await two.job(people.id)).status, WAIT).toBe("done");
    } finally {
      await stopWorkers();
    }
    const urls = tool.seen.slice(seen).map((request) => request.url);
    const site = `https://api.crisp.chat/v1/website/${WEBSITE}`;
    expect(urls).toEqual([
      `${site}/conversations/1?per_page=20`,
      `${site}/conversation/session_aa/messages`,
      "https://files.crisp.test/r.pdf",
      `${site}/conversation/session_aa/messages?timestamp_before=1000`,
    ]);
    expect((await two.job(people.id)).counts).toEqual({ contacts: 5000 });
    expect(await rowsOf(one.space.id)).toMatchObject({ conversations: 1, messages: 4, files: 1 });
  }, 60_000);
});
