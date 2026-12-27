import { randomUUID } from "node:crypto";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Redis } from "iovalkey";
import { pino } from "pino";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { AUTH_SECRET, PUBLIC_URL, VALKEY_URL } from "../test/env.ts";
import { png } from "../test/images.ts";
import { newVisitor, SITE, visitorStarts } from "../test/visitors.ts";
import { type App, createApp } from "./app.ts";
import { message } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { createRateLimit, type RateLimit } from "./rate-limit.ts";
import { localStore } from "./storage.ts";
import { createUploads } from "./uploads.ts";
import { spendVisitorUpload } from "./visitor-uploads.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

const MB = 1024 * 1024;
const logger = pino({ level: "silent" });
const ok = async () => {};

let database: TestDatabase;
let db: Database;
let valkey: Redis;
let rateLimit: RateLimit;
let directory: string;
let app: App;
let space: NewWorkspace;

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.connect("app").db;
  valkey = new Redis(VALKEY_URL, { maxRetriesPerRequest: 1 });
  rateLimit = createRateLimit(valkey, logger);
  directory = await mkdtemp(join(tmpdir(), "dinghy-visitor-uploads-"));
  const uploads = createUploads({
    store: localStore(directory),
    secret: AUTH_SECRET,
    publicUrl: PUBLIC_URL,
  });
  app = createApp({ db, uploads, logger, valkey, checks: { postgres: ok, valkey: ok } });
  space = await createWorkspace(db, "Acme", [SITE]);
}, 30_000);

afterAll(async () => {
  valkey.disconnect();
  await database.drop();
});

const upload = async (token: string, clientId: string = randomUUID()) =>
  app.request(`/v1/widget/${space.publicKey}/uploads?clientId=${clientId}`, {
    method: "POST",
    headers: { origin: SITE, authorization: `Bearer ${token}` },
    body: (await png()) as Uint8Array<ArrayBuffer>,
  });

test("a visitor who stored a day's bytes waits, and nothing more is kept", async () => {
  const heavy = await newVisitor(app, space.publicKey);
  const other = await newVisitor(app, space.publicKey);
  const from = { workspaceId: space.id, visitorId: heavy.visitorId, clientAddress: null };
  expect(await spendVisitorUpload(rateLimit, from, 100 * MB)).toBeNull();
  const refused = await upload(heavy.token);
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3600);
  expect(await readdir(join(directory, space.id)).catch(() => [])).toEqual([]);
  expect((await upload(other.token)).status).toBe(201);
});

test("a retry of a stored upload answers with its message, also after the day's bytes are spent", async () => {
  const { visitorId, token } = await newVisitor(app, space.publicKey);
  const clientId: string = randomUUID();
  const first = await upload(token, clientId);
  expect(first.status).toBe(201);
  await spendVisitorUpload(
    rateLimit,
    { workspaceId: space.id, visitorId, clientAddress: null },
    100 * MB,
  );
  expect((await upload(token)).status).toBe(429);
  const retry = await upload(token, clientId);
  expect(retry.status).toBe(200);
  const idOf = async (response: Response) => ((await response.json()) as { id: string }).id;
  expect(await idOf(retry)).toBe(await idOf(first));
});

test("one address has a budget across its visitors, and a workspace across its addresses", async () => {
  const spend = (workspaceId: string, clientAddress: string, bytes: number) =>
    spendVisitorUpload(rateLimit, { workspaceId, visitorId: randomUUID(), clientAddress }, bytes);
  const workspaceId = randomUUID();
  for (let visitor = 0; visitor < 5; visitor += 1) {
    expect(await spend(workspaceId, "203.0.113.1", 100 * MB)).toBeNull();
  }
  expect(await spend(workspaceId, "203.0.113.1", 1)).toBeGreaterThan(0);
  expect(await spend(workspaceId, "203.0.113.2", 1)).toBeNull();
  // 5 GB a day in all, of which 500 MB and a byte are spent.
  for (let address = 10; address < 56; address += 1) {
    expect(await spend(workspaceId, `203.0.113.${address}`, 100 * MB)).toBeNull();
  }
  expect(await spend(workspaceId, "203.0.113.99", 100 * MB)).toBeGreaterThan(0);
  expect(await spend(randomUUID(), "203.0.113.99", 100 * MB)).toBeNull();
});

test("an old close line with the same client ID does not bypass the upload limit", async () => {
  const { visitorId, token, conversationId } = await visitorStarts(app, space.publicKey, "Hello");
  const seq = 1000n;
  const clientId = `status-${seq}`;
  await withWorkspace(db, space.id, async (tx) => {
    await tx.insert(message).values({
      workspaceId: space.id,
      conversationId,
      kind: "closed",
      authorVisitorId: visitorId,
      seq,
      clientId,
    });
  });
  const from = { workspaceId: space.id, visitorId, clientAddress: null };
  expect(await spendVisitorUpload(rateLimit, from, 100 * MB)).toBeNull();
  expect((await upload(token, clientId)).status).toBe(429);
});
