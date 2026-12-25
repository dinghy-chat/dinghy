import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import {
  conversation,
  importedContact,
  importedConversation,
  importedMessage,
  message,
  visitor,
  workspace,
} from "./schema.ts";
import { type Database, withWorkspace } from "./tenant.ts";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
// Each workspace's rows get IDs of their own, so a leak cannot hide behind the function's DISTINCT.
const idFor = (workspaceId: string, suffix: number) =>
  `${workspaceId.slice(0, -2)}${workspaceId.slice(-1)}${suffix}`;
const conversationOf = (workspaceId: string) => idFor(workspaceId, 2);
const importedOf = (workspaceId: string) => idFor(workspaceId, 4);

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
    await owner.insert(visitor).values({
      workspaceId,
      id: visitorId,
      userId: "user-1",
      name: `Same Name, only in ${workspaceId}`,
      email: "Same@Example.com",
    });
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
    const imported = { workspaceId, source: "intercom", sourceAccount: "test" };
    await owner.insert(importedContact).values({
      ...imported,
      id: idFor(workspaceId, 3),
      sourceId: "contact",
      email: `same-contact@${workspaceId}.example.com`,
    });
    await owner.insert(importedConversation).values({
      ...imported,
      id: importedOf(workspaceId),
      sourceId: "conversation",
      contactId: idFor(workspaceId, 3),
      startedAt: new Date(),
    });
    await owner.insert(importedMessage).values({
      ...imported,
      sourceId: "message",
      conversationId: importedOf(workspaceId),
      position: 1,
      side: "visitor",
      body: `the same imported words, only in ${workspaceId}`,
      createdAt: new Date(),
    });
  }
});

afterAll(async () => {
  await database.drop();
});

const ids = async (run: Promise<{ rows: Record<string, unknown>[] }>) =>
  (await run).rows.map((row) => row.id);

// Each runs as its owner, which the policies do not cover, so it must filter by itself.
describe.each([
  ["message_search_conversations", "%same words%", conversationOf],
  ["visitor_search_ids", "%same name%", (workspaceId: string) => idFor(workspaceId, 1)],
  ["visitor_ids_with_email", "SAME@example.com", (workspaceId: string) => idFor(workspaceId, 1)],
  ["imported_search_conversations", "%same imported words%", importedOf],
  ["imported_search_conversations", "%same-contact@%", importedOf],
])("%s(%s)", (name, pattern, expected) => {
  const search = (text: string) => sql`select ${sql.raw(name)}(${text}) as id`;

  test("finds only the current workspace's rows", async () => {
    expect(await ids(withWorkspace(app, A, (tx) => tx.execute(search(pattern))))).toEqual([
      expected(A),
    ]);
    expect(await ids(withWorkspace(app, A, (tx) => tx.execute(search(`%only in ${B}%`))))).toEqual(
      [],
    );
    expect(await ids(app.execute(search(pattern)))).toEqual([]);
  });

  test("only the app role may run it", async () => {
    const worker = database.connect("worker").db;
    await expect(withWorkspace(worker, A, (tx) => tx.execute(search(pattern)))).rejects.toThrow();
  });
});
