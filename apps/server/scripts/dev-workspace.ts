import { existsSync, readFileSync } from "node:fs";
import { and, eq, isNull } from "drizzle-orm";
import type pg from "pg";
import { workspace } from "../src/db/schema.ts";
import { type Database, withWorkspace } from "../src/db/tenant.ts";

/** Checkouts share the database. Only the local ID file identifies this checkout's demo. */
export async function removeEarlierDemo(db: Database, file: string) {
  if (!existsSync(file)) return;
  const workspaceId = readFileSync(file, "utf8").trim();
  await withWorkspace(db, workspaceId, (tx) =>
    tx
      .update(workspace)
      .set({ deletedAt: new Date() })
      .where(and(eq(workspace.id, workspaceId), isNull(workspace.deletedAt))),
  );
}

/** Only an empty server can run setup. A demo or a deleted account may already be there. */
export async function devOwnerCommand(client: pg.Client, email: string) {
  const { rows } = await client.query<{ found: boolean | null }>(
    "SELECT bool_or(email = $1 AND deleted_at IS NULL) AS found FROM operator",
    [email],
  );
  const found = rows[0]?.found;
  if (found == null) return "setup";
  return found ? "sign-in-link" : "create-operator";
}

export async function devWidgetKey(client: pg.Client, email: string) {
  const { rows } = await client.query<{ public_key: string }>(
    `SELECT w.public_key FROM workspace AS w
     JOIN workspace_member AS m ON m.workspace_id = w.id
     JOIN operator AS o ON o.id = m.operator_id
     WHERE o.email = $1 AND m.removed_at IS NULL AND workspace_access(w.id) = 'active'
     ORDER BY w.created_at LIMIT 1`,
    [email],
  );
  const key = rows[0]?.public_key;
  if (!key)
    throw new Error(
      `No active workspace for ${email}. Create one in the operator app, then restart development.`,
    );
  return key;
}
