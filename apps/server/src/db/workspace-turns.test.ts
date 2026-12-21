import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { lockWaiters, untilWaiting } from "../../test/locks.ts";
import { lockWorkspace } from "../messages.ts";
import { createWorkspace } from "../workspaces.ts";
import * as schema from "./schema.ts";
import { type Database, readWorkspace, withKeyLookup, withWorkspace } from "./tenant.ts";
import { inTurn, POOL_TIMEOUT, WORKSPACE_CONNECTIONS } from "./workspace-turns.ts";

// As in main.ts: ten connections, and a request gives up after waiting this long for one.
const POOL_SIZE = 10;
const CONNECTION_WAIT_MS = 2000;
const SENDS = 20;

let database: TestDatabase;
let pool: pg.Pool;
let db: Database;
let owner: Database;
let busy: string;
let quiet: string;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.migrate();
  pool = new pg.Pool({
    connectionString: database.url("app"),
    max: POOL_SIZE,
    connectionTimeoutMillis: CONNECTION_WAIT_MS,
  });
  db = drizzle(pool, { schema });
  owner = database.connect("migrator").db;
  busy = (await createWorkspace(db, "Busy", [])).id;
  quiet = (await createWorkspace(db, "Quiet", [])).id;
});

afterAll(async () => {
  await pool.end();
  await database.drop();
});

describe("workspace turns", () => {
  test("a workspace whose sends queue on its row lock leaves connections for the others", async () => {
    const holder = new pg.Client({ connectionString: database.adminUrl() });
    await holder.connect();
    await holder.query("begin");
    await holder.query("select 1 from workspace where id = $1 for update", [busy]);
    const sends = Array.from({ length: SENDS }, () =>
      withWorkspace(db, busy, (tx) => lockWorkspace(tx, busy)),
    );
    try {
      await untilWaiting(owner, WORKSPACE_CONNECTIONS);
      const started = Date.now();
      const read = await withWorkspace(db, quiet, (tx) => lockWorkspace(tx, quiet));
      expect(read.botsPaused).toBe(false);
      expect(Date.now() - started).toBeLessThan(CONNECTION_WAIT_MS / 2);
      // The busy workspace's other sends wait in memory, not on a connection.
      expect(await lockWaiters(owner)).toBe(WORKSPACE_CONNECTIONS);
    } finally {
      await holder.query("rollback");
      await holder.end();
    }
    // Once the lock frees, the queued sends all go through.
    await expect(Promise.all(sends)).resolves.toHaveLength(SENDS);
  });

  test("a stream's read in a workspace whose sends queue on its row lock does not wait for them", async () => {
    const holder = new pg.Client({ connectionString: database.adminUrl() });
    await holder.connect();
    await holder.query("begin");
    await holder.query("select 1 from workspace where id = $1 for update", [busy]);
    const sends = Array.from({ length: SENDS }, () =>
      withWorkspace(db, busy, (tx) => lockWorkspace(tx, busy)),
    );
    try {
      await untilWaiting(owner, WORKSPACE_CONNECTIONS);
      const started = Date.now();
      const rows = await readWorkspace(db, busy, (tx) =>
        tx.select({ id: schema.workspace.id }).from(schema.workspace),
      );
      expect(rows).toEqual([{ id: busy }]);
      expect(Date.now() - started).toBeLessThan(CONNECTION_WAIT_MS / 2);
    } finally {
      await holder.query("rollback");
      await holder.end();
    }
    await expect(Promise.all(sends)).resolves.toHaveLength(SENDS);
  });

  test("API key lookups that queue do not hold up the workspace's writes", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lookups = Array.from({ length: SENDS }, () => withKeyLookup(db, busy, () => held));
    try {
      const started = Date.now();
      await withWorkspace(db, busy, (tx) => lockWorkspace(tx, busy));
      expect(Date.now() - started).toBeLessThan(CONNECTION_WAIT_MS / 2);
    } finally {
      release();
    }
    await expect(Promise.all(lookups)).resolves.toHaveLength(SENDS);
  });

  test("a stream's read cannot write", async () => {
    await expect(
      readWorkspace(db, quiet, (tx) =>
        tx.update(schema.workspace).set({ name: "Changed" }).where(eq(schema.workspace.id, quiet)),
      ),
    ).rejects.toThrow();
  });

  test("a turn waits as long as the pool would, then fails as a full pool does", async () => {
    const workspaceId = crypto.randomUUID();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = Array.from({ length: WORKSPACE_CONNECTIONS }, () =>
      inTurn(pool, workspaceId, "write", () => held),
    );
    const started = Date.now();
    await expect(inTurn(pool, workspaceId, "write", async () => "ran")).rejects.toThrow(
      POOL_TIMEOUT,
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(CONNECTION_WAIT_MS - 50);
    // The one that gave up left the line, so the next one gets the turn a finished one passes on.
    const next = inTurn(pool, workspaceId, "write", async () => "ran");
    release();
    await Promise.all(running);
    await expect(next).resolves.toBe("ran");
  });
});
