import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, expect } from "vitest";
import { type App, createApp } from "../src/app.ts";
import { type Auth, createAuth } from "../src/auth.ts";
import { storageDeletion } from "../src/db/schema.ts";
import type { Database } from "../src/db/tenant.ts";
import {
  dueImports,
  type ImportRunner,
  runImportPage,
  sweepEndedJobs,
} from "../src/imports/runner.ts";
import { NO_LIMITS } from "../src/limits.ts";
import { noLive } from "../src/live.ts";
import { localStore, type ObjectStore } from "../src/storage.ts";
import { createUploads } from "../src/uploads.ts";
import { createWorkspace, type NewWorkspace } from "../src/workspaces.ts";
import { createTestDatabase, type TestDatabase } from "./database.ts";
import { AUTH_SECRET, PUBLIC_URL } from "./env.ts";
import { fakeTool, type ToolAnswer, type ToolRoutes } from "./import-tool.ts";
import { signedInOperator } from "./operators.ts";
import { asOperator } from "./requests.ts";
import { SITE } from "./visitors.ts";

export const logger = pino({ level: process.env.LOG_LEVEL ?? "silent" });

export let database: TestDatabase;
export let owner: Database;
export let db: Database;
export let auth: Auth;
export let store: ObjectStore;
let storePath: string;
let finder: Database;

/** Answers the test changes between runs, read by both the app's Check and the worker. */
export const routes: ToolRoutes = new Map();
export const tool = fakeTool(routes);
export let app: App;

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
    publicUrl: PUBLIC_URL,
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

export const runner = (more: Partial<ImportRunner> = {}): ImportRunner => ({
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
export async function runAll(using = runner()) {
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
export async function team() {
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

export const WEBSITE = "8c842203-7ed8-4e29-a608-7cf78a7d2fcc";
export const crispKey = (websiteId = WEBSITE) => ({
  websiteId,
  identifier: "ident",
  key: "crisp-key",
});
const ok = (data: unknown): ToolAnswer => ({ json: { error: false, reason: "listed", data } });
export const PDF = new TextEncoder().encode("%PDF-1.4\n%fake\n");

/** A Crisp website with one person and one thread: a question, a reply, a note and a file. */
export function crisp(teammateEmail: string, websiteId = WEBSITE, extra: unknown[] = []) {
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
export function tawkExport(files: number): [string, string[]] {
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
export const tawkBody = (exports: string) => ({
  source: "tawkto",
  credential: { exports },
  bring: ["conversations"],
  appUserIdsConfirmed: false,
});

export const ALL = ["contacts", "conversations", "labels"];
export const fullCrisp = {
  source: "crisp",
  credential: crispKey(),
  bring: ALL,
  appUserIdsConfirmed: false,
};
export const conversationsOnly = { ...fullCrisp, bring: ["conversations"] };

export const rowsOf = async (workspaceId: string) => {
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

export const queued = async (workspaceId: string) =>
  (
    await owner
      .select({ key: storageDeletion.storageKey })
      .from(storageDeletion)
      .where(eq(storageDeletion.workspaceId, workspaceId))
  ).map((row) => row.key);
