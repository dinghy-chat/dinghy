import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";

// Table owners and superusers bypass row-level security, so the app never connects as either.
export const ROLES = {
  migrator: "dinghy_migrator",
  app: "dinghy_app",
  worker: "dinghy_worker",
  backup: "dinghy_backup",
} as const;

/**
 * Why this connection's role must not serve requests, or null. Such a role skips row-level security,
 * which would then no longer keep one workspace's rows from another.
 */
export async function unsafeRole(pool: pg.Pool): Promise<string | null> {
  const { rows } = await pool.query<{ name: string; bypasses: boolean; owns: boolean }>(`
    SELECT rolname AS name, rolsuper OR rolbypassrls AS bypasses,
      EXISTS (
        SELECT 1 FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
          AND pg_has_role(current_user, relowner, 'MEMBER')
      ) AS owns
    FROM pg_roles WHERE rolname = current_user`);
  const [role] = rows;
  if (role === undefined || !(role.bypasses || role.owns)) return null;
  const why = role.bypasses ? "is a superuser or has BYPASSRLS" : "owns the tables";
  return `The database role ${role.name} ${why}, so row-level security does not hold for it. Connect as ${ROLES.app} in DATABASE_URL and as ${ROLES.worker} in WORKER_DATABASE_URL, which chat migrate creates.`;
}

export type RoleName = keyof typeof ROLES;

const OPTIONS: Record<RoleName, string> = {
  migrator: "LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS",
  app: "LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS",
  worker: "LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS",
  backup: "LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB BYPASSRLS",
};

/** What each connection of the app and worker roles starts with, whoever runs Postgres. */
const SESSION_SETTINGS = {
  // One stuck workspace row must not drain the shared connection pool.
  lock_timeout: "5s",
  idle_in_transaction_session_timeout: "30s",
  // Without this, Postgres 18 compiles each query with a high estimated cost before every run. On a
  // large workspace that takes about half a second to two seconds, and seldom saves as much.
  // Postgres 19 has it off by default.
  jit: "off",
};

/**
 * Creates the roles if they are missing, and sets their options. Run this as a superuser.
 * It lives outside the migrations, because a role's password cannot go in a committed file.
 */
export async function ensureRoles(
  admin: pg.ClientBase,
  passwords: Partial<Record<RoleName, string>> = {},
): Promise<void> {
  // Roles belong to the whole server, but an advisory lock only to one database. A setup from
  // another database at the same moment makes Postgres refuse one of the two, which then tries again.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await setUpRoles(admin, passwords);
    } catch (error) {
      if (attempt >= 5 || !(error instanceof Error && error.message === CONCURRENT)) throw error;
      await delay(50 * attempt);
    }
  }
}

/** Postgres's answer when two sessions change the same role at once. */
const CONCURRENT = "tuple concurrently updated";

async function setUpRoles(
  admin: pg.ClientBase,
  passwords: Partial<Record<RoleName, string>>,
): Promise<void> {
  // Two instances that start together must not race, so hold a lock for the whole setup.
  await admin.query("BEGIN");
  try {
    await admin.query("SELECT pg_advisory_xact_lock(hashtext('dinghy_ensure_roles'))");
    for (const key of Object.keys(ROLES) as RoleName[]) {
      const role = ROLES[key];
      const found = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      if (found.rowCount === 0) await admin.query(`CREATE ROLE ${role}`);
      await admin.query(`ALTER ROLE ${role} ${OPTIONS[key]}`);
      const password = passwords[key];
      if (password !== undefined) {
        await admin.query(`ALTER ROLE ${role} PASSWORD ${admin.escapeLiteral(password)}`);
      }
      if (key === "app" || key === "worker") {
        for (const [name, value] of Object.entries(SESSION_SETTINGS)) {
          await admin.query(`ALTER ROLE ${role} SET ${name} = '${value}'`);
        }
      }
    }
    await admin.query("COMMIT");
  } catch (error) {
    await admin.query("ROLLBACK");
    throw error;
  }
}
