import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Redis } from "iovalkey";
import pg from "pg";
import { ensureRoles } from "../src/db/roles.ts";
import { createTestDatabase, TEMPLATE_VARIABLE } from "./database.ts";
import { DATABASE_URL, VALKEY_URL } from "./env.ts";
import { clearLimits } from "./limits.ts";

export default async function setup(): Promise<() => Promise<void>> {
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect().catch((error: unknown) => {
    throw new Error(
      `The tests need Postgres at ${DATABASE_URL}, and it did not answer. Start the test services with \`bun run dev:services\`.`,
      { cause: error },
    );
  });
  try {
    await ensureRoles(admin);
    // The isolation suite runs as these. Row-level security would hide a missing workspace filter,
    // so each one has its normal role's grants and bypasses the policies.
    await admin.query(`
      DO $$
      DECLARE pair text[];
      BEGIN
        FOREACH pair SLICE 1 IN ARRAY ARRAY[
          ['dinghy_test_app_bypass', 'dinghy_app'],
          ['dinghy_test_worker_bypass', 'dinghy_worker']
        ] LOOP
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = pair[1]) THEN
            EXECUTE format('CREATE ROLE %I LOGIN BYPASSRLS IN ROLE %I', pair[1], pair[2]);
          END IF;
        END LOOP;
      END $$`);
  } finally {
    await admin.end();
  }
  const valkey = new Redis(VALKEY_URL, { lazyConnect: true });
  try {
    await valkey.connect();
    await clearLimits(valkey);
  } finally {
    valkey.disconnect();
  }
  // The migrations run once here, and the workers inherit the variable.
  const template = await createTestDatabase({ empty: true });
  await template.migrate();
  process.env[TEMPLATE_VARIABLE] = template.name;
  // The workers inherit TMPDIR, so every temporary file of this run is in one directory. /tmp is
  // memory on many Linux machines, and a file left there takes that memory until a restart.
  const directory = await mkdtemp(join(tmpdir(), "dinghy-tests-"));
  process.env.TMPDIR = directory;
  return async () => {
    await Promise.all([template.drop(), rm(directory, { recursive: true, force: true })]);
  };
}
