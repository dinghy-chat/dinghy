import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { conversation, message, visitor, workspace } from "./schema.ts";
import { type Database, withWorkspace } from "./tenant.ts";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
// Each workspace's rows get IDs of their own, so a leak cannot hide behind the function's DISTINCT.
const idFor = (workspaceId: string, suffix: number) =>
  `${workspaceId.slice(0, -2)}${workspaceId.slice(-1)}${suffix}`;
const conversationOf = (workspaceId: string) => idFor(workspaceId, 2);

let database: TestDatabase;
let app: Database;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  const owner = database.connect("migrator").db;
  // One connection, so the search without a context reuses one that had a workspace set.
  app = database.connect("app", 1).db;
  for (const workspaceId of [A, B]) {
    const visitorId = idFor(workspaceId, 1);
    await owner.insert(workspace).values({
      id: workspaceId,
      name: workspaceId,
      publicKey: `wk_${workspaceId}`,
      signingSecret: "test-secret",
    });
    await owner.insert(visitor).values({ workspaceId, id: visitorId, userId: "user-1" });
    await owner
      .insert(conversation)
      .values({ workspaceId, id: conversationOf(workspaceId), visitorId });
    await owner.insert(message).values({
      workspaceId,
      conversationId: conversationOf(workspaceId),
      seq: 1n,
      kind: "text",
      authorVisitorId: visitorId,
      clientId: "first",
      body: `the same words, only in ${workspaceId}`,
    });
  }
});

afterAll(async () => {
  await database.drop();
});

const search = (pattern: string) => sql`select message_search_conversations(${pattern}) as id`;
const ids = async (run: Promise<{ rows: Record<string, unknown>[] }>) =>
  (await run).rows.map((row) => row.id);

// The function runs as its owner, which the policies do not cover, so it must filter by itself.
test("the message search finds only the current workspace's conversations", async () => {
  expect(await ids(withWorkspace(app, A, (tx) => tx.execute(search("%same words%"))))).toEqual([
    conversationOf(A),
  ]);
  expect(await ids(withWorkspace(app, A, (tx) => tx.execute(search(`%only in ${B}%`))))).toEqual(
    [],
  );
  expect(await ids(app.execute(search("%same words%")))).toEqual([]);
});

test("only the app role may run the message search", async () => {
  const worker = database.connect("worker").db;
  await expect(
    withWorkspace(worker, A, (tx) => tx.execute(search("%same words%"))),
  ).rejects.toThrow();
});
