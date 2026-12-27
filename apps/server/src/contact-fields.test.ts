import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { untilWaiting } from "../test/locks.ts";
import { SITE } from "../test/visitors.ts";
import { upsertContact } from "./contact-fields.ts";
import * as schema from "./db/schema.ts";
import { visitor } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import { createWorkspace, type NewWorkspace } from "./workspaces.ts";

let database: TestDatabase;
let db: Database;
let space: NewWorkspace;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  db = database.connect("app").db;
  space = await createWorkspace(db, "Contacts", [SITE]);
});

afterAll(async () => {
  await database.drop();
});

describe("upsertContact", () => {
  test("a repeated write reads the visitor once without a lock", async () => {
    const userId = randomUUID();
    const fields = { attributes: { plan: "pro" } };
    await withWorkspace(db, space.id, (tx) => upsertContact(tx, space.id, userId, fields, 100));
    const queries: string[] = [];
    const traced = drizzle(database.connect("app").pool, {
      schema,
      logger: { logQuery: (query) => queries.push(query) },
    });
    await withWorkspace(traced, space.id, (tx) => upsertContact(tx, space.id, userId, fields, 100));
    const reads = queries.filter((query) => query.includes('from "visitor"'));
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toContain(" for ");
  });

  test.each(["insert", "update"])(
    "concurrent writes keep both attributes after an %s",
    async (operation) => {
      const userId = randomUUID();
      const second = database.connect("app").db;
      if (operation === "update") {
        await withWorkspace(db, space.id, (tx) => upsertContact(tx, space.id, userId, {}, 1));
      }
      const { first, pending } = await withWorkspace(db, space.id, async (tx) => {
        const fields = { attributes: { plan: "pro" } };
        const first = await upsertContact(tx, space.id, userId, fields, 100);
        const pending = withWorkspace(second, space.id, (other) =>
          upsertContact(other, space.id, userId, { attributes: { seats: 2 } }, 200),
        );
        await untilWaiting(db);
        return { first, pending };
      });
      expect(await pending).toEqual({
        visitorId: first.visitorId,
        created: false,
        changed: ["attributes.seats"],
      });
      const [row] = await withWorkspace(db, space.id, (tx) =>
        tx
          .select()
          .from(visitor)
          .where(and(eq(visitor.workspaceId, space.id), eq(visitor.id, first.visitorId))),
      );
      expect(row?.attributes).toEqual({ plan: "pro", seats: 2 });
      expect(row?.fieldTimes).toEqual({ "attributes.plan": 100, "attributes.seats": 200 });
    },
  );
});
