import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { ROLES, type RoleName } from "../src/db/roles.ts";
import * as schema from "../src/db/schema.ts";
import type { Database } from "../src/db/tenant.ts";
import { DATABASE_URL } from "./env.ts";
import { MIGRATIONS } from "./migrations.ts";

/** Set by global-setup: a migrated database that the others start as a copy of. */
export const TEMPLATE_VARIABLE = "DINGHY_TEST_TEMPLATE";

export interface TestDatabase {
  name: string;
  connect(role: RoleName, max?: number): { db: Database; pool: pg.Pool };
  /** A role from global-setup that has a normal role's grants and bypasses row-level security. */
  connectBypass(kind: "app" | "worker"): Database;
  url(role: RoleName): string;
  /** The superuser login, on this test's database. */
  adminUrl(): string;
  migrate(): Promise<void>;
  drop(): Promise<void>;
}

/**
 * Creates a database, owned by the migrator role, for one test file. In a Vitest run it starts with
 * every migration, unless `empty`: a copy takes a twentieth of the time of the migrations.
 */
export async function createTestDatabase({ empty = false } = {}): Promise<TestDatabase> {
  const name = `dinghy_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  const template = (empty ? undefined : process.env[TEMPLATE_VARIABLE]) ?? "template1";
  try {
    await admin.query(`CREATE DATABASE ${name} OWNER ${ROLES.migrator} TEMPLATE ${template}`);
  } catch (error) {
    await admin.end();
    throw error;
  }
  const pools: pg.Pool[] = [];

  const databaseUrl = (username?: string) => {
    const url = new URL(DATABASE_URL);
    if (username !== undefined) url.username = username;
    url.pathname = `/${name}`;
    return url.toString();
  };

  const roleUrl = (role: RoleName) => databaseUrl(ROLES[role]);
  const connect = (role: RoleName, max = 5) => {
    const pool = new pg.Pool({ connectionString: roleUrl(role), max });
    pools.push(pool);
    return { db: drizzle(pool, { schema }), pool };
  };

  return {
    name,
    connect,
    connectBypass(kind) {
      const pool = new pg.Pool({
        connectionString: databaseUrl(`dinghy_test_${kind}_bypass`),
        max: 10,
      });
      pools.push(pool);
      return drizzle(pool, { schema });
    },
    url: roleUrl,
    adminUrl: () => databaseUrl(),
    async migrate() {
      // Its own pool, closed here: Postgres cannot copy a template that has a connection.
      const pool = new pg.Pool({ connectionString: roleUrl("migrator"), max: 1 });
      try {
        await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
      } finally {
        await pool.end();
      }
    },
    async drop() {
      try {
        await Promise.all(pools.map((pool) => pool.end()));
        // pool.end() returns before its connections have closed, so wait for them to go.
        for (let attempt = 0; ; attempt++) {
          try {
            await admin.query(`DROP DATABASE ${name}`);
            break;
          } catch (error) {
            if (attempt === 100 || (error as { code?: string }).code !== "55006") throw error;
            await delay(20);
          }
        }
      } finally {
        await admin.end();
      }
    },
  };
}
