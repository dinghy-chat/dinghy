import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "../../test/database.ts";
import { lockWaiters, untilWaiting } from "../../test/locks.ts";
import { lockWorkspace } from "../messages.ts";
import { createWorkspace } from "../workspaces.ts";
import * as schema from "./schema.ts";
import {
  AbandonedError,
  type Database,
  readSlowly,
  readWorkspace,
  withKeyLookup,
  withWorkspace,
} from "./tenant.ts";
import { inTurn, POOL_TIMEOUT, WEB_CONNECTIONS, WORKSPACE_TURNS } from "./workspace-turns.ts";

// A request gives up after waiting this long for a connection.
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
    max: WEB_CONNECTIONS,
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
      await untilWaiting(owner, WORKSPACE_TURNS.write);
      const started = Date.now();
      const read = await withWorkspace(db, quiet, (tx) => lockWorkspace(tx, quiet));
      expect(read.botsPaused).toBe(false);
      expect(Date.now() - started).toBeLessThan(CONNECTION_WAIT_MS / 2);
      // The busy workspace's other sends wait in memory, not on a connection.
      expect(await lockWaiters(owner)).toBe(WORKSPACE_TURNS.write);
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
      await untilWaiting(owner, WORKSPACE_TURNS.write);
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

  test("one workspace that fills every lane leaves a connection for the others", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const all = [withWorkspace, readWorkspace, withKeyLookup, readSlowly].flatMap((run) =>
      Array.from({ length: SENDS }, () => run(db, busy, () => held)),
    );
    try {
      const started = Date.now();
      await withWorkspace(db, quiet, (tx) => lockWorkspace(tx, quiet));
      expect(Date.now() - started).toBeLessThan(CONNECTION_WAIT_MS / 2);
      const turns = Object.values(WORKSPACE_TURNS).reduce((sum, most) => sum + most, 0);
      expect(pool.totalCount - pool.idleCount).toBe(turns);
    } finally {
      release();
    }
    await expect(Promise.all(all)).resolves.toHaveLength(4 * SENDS);
  });

  test("slow reads that queue do not hold up the workspace's sends or streams", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const searches = Array.from({ length: SENDS }, () => readSlowly(db, busy, () => held));
    try {
      const started = Date.now();
      await withWorkspace(db, busy, (tx) => lockWorkspace(tx, busy));
      await readWorkspace(db, busy, (tx) => tx.select().from(schema.workspace));
      expect(Date.now() - started).toBeLessThan(CONNECTION_WAIT_MS / 2);
    } finally {
      release();
    }
    await expect(Promise.all(searches)).resolves.toHaveLength(SENDS);
  });

  test("a slow read that its request abandons stops in Postgres and passes its turn on", async () => {
    const abandon = new AbortController();
    const started = Date.now();
    const abandoned = Array.from({ length: SENDS }, () =>
      readSlowly(db, busy, (tx) => tx.execute(sql`select pg_sleep(30)`), {
        signal: abandon.signal,
      }),
    );
    const next = readSlowly(db, busy, async () => "ran");
    setTimeout(() => abandon.abort(), 200);
    const ended = await Promise.allSettled(abandoned);
    expect(ended.every((one) => one.status === "rejected")).toBe(true);
    for (const one of ended) {
      if (one.status === "rejected") expect(one.reason).toBeInstanceOf(AbandonedError);
    }
    await expect(next).resolves.toBe("ran");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("an abandoned read keeps its connection until its cancel has run", async () => {
    // Given back earlier, the connection could run another request's statement, which the cancel stops.
    const two = new pg.Pool({ connectionString: database.url("app"), max: 2 });
    const heldBack = await two.connect();
    const abandon = new AbortController();
    let isDone = false;
    const read = readSlowly(
      drizzle(two, { schema }),
      quiet,
      async (tx) => {
        await tx.execute(sql`select 1`);
        abandon.abort();
      },
      { signal: abandon.signal },
    ).finally(() => {
      isDone = true;
    });
    // The cancel waits for the other connection. The read has long ended by the end of the pause.
    await vi.waitUntil(() => abandon.signal.aborted, { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const wasDone = isDone;
    heldBack.release();
    await read;
    await two.end();
    expect(wasDone).toBe(false);
  });

  test("a stream's read and a slow read cannot write", async () => {
    await expect(
      readWorkspace(db, quiet, (tx) =>
        tx.update(schema.workspace).set({ name: "Changed" }).where(eq(schema.workspace.id, quiet)),
      ),
    ).rejects.toThrow();
    await expect(
      readSlowly(db, quiet, (tx) =>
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
    const running = Array.from({ length: WORKSPACE_TURNS.write }, () =>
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
