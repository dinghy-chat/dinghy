import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pino } from "pino";
import { expect, test } from "vitest";
import { createTestDatabase } from "../test/database.ts";
import { untilWaiting } from "../test/locks.ts";
import * as schema from "./db/schema.ts";
import { visitor } from "./db/schema.ts";
import { withWorkspace } from "./db/tenant.ts";
import { createLastSeen } from "./last-seen.ts";
import { createWorkspace } from "./workspaces.ts";

test.for(["update", "delete"])(
  "one departure waits for a concurrent %s and the next two lock in ID order",
  async (change, { onTestFinished }) => {
    const database = await createTestDatabase();
    onTestFinished(() => database.drop());
    await database.migrate();
    const { db, pool } = database.connect("app");
    const { id: workspaceId } = await createWorkspace(db, "Last seen", []);
    const first = randomUUID();
    const low = "00000000-0000-4000-8000-000000000001";
    const high = "00000000-0000-4000-8000-000000000002";
    await withWorkspace(db, workspaceId, (tx) =>
      tx.insert(visitor).values([first, low, high].map((id) => ({ workspaceId, id, userId: id }))),
    );

    const queries: string[] = [];
    const traced = drizzle(pool, { schema, logger: { logQuery: (query) => queries.push(query) } });
    const lastSeen = createLastSeen(traced, pino({ level: "silent" }));
    await withWorkspace(db, workspaceId, async (tx) => {
      const row = and(eq(visitor.workspaceId, workspaceId), eq(visitor.id, first));
      if (change === "delete") await tx.delete(visitor).where(row);
      else await tx.update(visitor).set({ name: "Ada" }).where(row);

      lastSeen.left(workspaceId, first);
      await untilWaiting(db);
      lastSeen.left(workspaceId, high);
      lastSeen.left(workspaceId, low);
    });
    await lastSeen.settled();

    const context = expect.stringContaining("set_config('app.workspace_id'");
    const update = expect.stringMatching(/^update "visitor" set "last_seen_at" = now\(\)/);
    expect(queries).toEqual([
      "begin",
      context,
      update,
      "commit",
      "begin",
      context,
      expect.stringMatching(/order by "visitor"\."id" for no key update$/),
      update,
      "commit",
    ]);

    const rows = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({ id: visitor.id, name: visitor.name, seen: visitor.lastSeenAt })
        .from(visitor)
        .where(eq(visitor.workspaceId, workspaceId)),
    );
    expect(rows.find(({ id }) => id === first)).toEqual(
      change === "delete" ? undefined : { id: first, name: "Ada", seen: expect.any(Date) },
    );
    const batch = rows.filter(({ id }) => id !== first);
    expect(batch.map(({ seen }) => seen)).toEqual([expect.any(Date), expect.any(Date)]);
    expect(batch[0]?.seen).toEqual(batch[1]?.seen);
  },
);
