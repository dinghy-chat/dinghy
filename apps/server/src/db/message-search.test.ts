import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { conversation, message, visitor, workspace } from "./schema.ts";
import { type Database, withWorkspace } from "./tenant.ts";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const conversationOf = (workspaceId: string) => `${workspaceId.slice(0, -1)}c`;

let database: TestDatabase;
let app: Database;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  const owner = database.connect("migrator").db;
  app = database.connect("app").db;
  for (const workspaceId of [A, B]) {
    const visitorId = `${workspaceId.slice(0, -1)}d`;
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
      body: "the same words in both workspaces",
    });
  }
});

afterAll(async () => {
  await database.drop();
});

// The function runs as its owner, which the policies do not cover, so it must filter by itself.
test("the message search finds only the current workspace's conversations", async () => {
  const search = sql`select message_search_conversations('%same words%') as id`;
  const found = async (run: Promise<{ rows: Record<string, unknown>[] }>) =>
    (await run).rows.map((row) => row.id);
  expect(await found(withWorkspace(app, A, (tx) => tx.execute(search)))).toEqual([
    conversationOf(A),
  ]);
  expect(await found(app.execute(search))).toEqual([]);
});
