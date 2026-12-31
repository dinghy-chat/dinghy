import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type pg from "pg";
import { createCache } from "./cache.ts";
import { operator, widgetSettings, workspace } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { normalizeOrigin } from "./identity.ts";
import type { ImageUrls } from "./public-images.ts";

// A workspace's public key. Checked before a lookup, because Postgres rejects some bytes that a
// URL can decode to.
export const PUBLIC_KEY = /^wk_[0-9a-f]{32}$/;

export interface NewWorkspace {
  id: string;
  publicKey: string;
  signingSecret: string;
}

/** A new workspace's ID and keys. */
export function workspaceKeys(): NewWorkspace {
  return {
    id: randomUUID(),
    publicKey: `wk_${randomBytes(16).toString("hex")}`,
    signingSecret: randomBytes(32).toString("base64url"),
  };
}

export async function createWorkspace(
  db: Database,
  name: string,
  allowedOrigins: string[],
  options?: { active?: boolean },
): Promise<NewWorkspace> {
  const created = workspaceKeys();
  await withWorkspace(db, created.id, (tx) =>
    insertWorkspace(tx, created, name, allowedOrigins, options),
  );
  return created;
}

/** Inserts a workspace in the caller's transaction, which must be in that workspace's context. */
export async function insertWorkspace(
  tx: Transaction,
  keys: NewWorkspace,
  name: string,
  allowedOrigins: string[],
  { active = true }: { active?: boolean } = {},
): Promise<void> {
  const origins = allowedOrigins.map((origin) => {
    const normalized = normalizeOrigin(origin);
    if (normalized === null) throw new Error(`Not a valid origin: ${origin}`);
    return normalized;
  });
  await tx.insert(workspace).values({ ...keys, name, allowedOrigins: origins, active });
  await tx.insert(widgetSettings).values({ workspaceId: keys.id });
}

export interface WidgetWorkspace {
  id: string;
  allowedOrigins: string[];
  signingSecret: string;
  /** The public help center's name in its default address, and the domain it proved. */
  helpSlug: string | null;
  helpHostname: string | null;
}

/**
 * How long a process keeps a key's workspace. Every widget request looks its key up, so a busy
 * widget, or one refused as busy, reads the database once in this time. A change made by another
 * process, such as `chat suspend`, reaches this one's widget requests within it.
 */
const WIDGET_WORKSPACE_CACHE_MS = 5_000;
/** Keys a process keeps at once. An unknown key is kept too, so a flood of them only evicts. */
const WIDGET_WORKSPACE_CACHE_MAX = 10_000;
const widgetWorkspaces = createCache<WidgetWorkspace | null>(
  WIDGET_WORKSPACE_CACHE_MS,
  WIDGET_WORKSPACE_CACHE_MAX,
);

/**
 * Forgets every key's workspace. Each change of origins, signing secret or access calls it after
 * its commit, so the process that made the change sees it at once, and the others within 5 seconds.
 */
export const forgetWidgetWorkspaces = () => widgetWorkspaces.clear();

/**
 * Finds an active workspace by its public key, as it was up to 5 seconds ago. The caller has no
 * workspace context yet.
 */
export function widgetWorkspace(db: Database, publicKey: string): Promise<WidgetWorkspace | null> {
  return widgetWorkspaces(publicKey, () => lookUpWidgetWorkspace(db, publicKey));
}

async function lookUpWidgetWorkspace(
  db: Database,
  publicKey: string,
): Promise<WidgetWorkspace | null> {
  const result = await db.execute<{
    id: string;
    allowed_origins: string[];
    signing_secret: string;
    help_slug: string | null;
    help_hostname: string | null;
  }>(sql`select * from widget_workspace(${publicKey})`);
  const row = result.rows[0];
  if (row === undefined) return null;
  return {
    id: row.id,
    allowedOrigins: row.allowed_origins,
    signingSecret: row.signing_secret,
    helpSlug: row.help_slug,
    helpHostname: row.help_hostname,
  };
}

/**
 * Every workspace on this server, as tab-separated lines under a header, for the commands that
 * take a workspace ID. It reads across workspaces, so it takes the admin login, as `chat migrate`
 * does.
 */
export async function workspacesTable(admin: pg.ClientBase): Promise<string> {
  const result = await admin.query<{ id: string; name: string; public_key: string; state: string }>(
    // The state the API and the widget act on, so the list never says active when they refuse.
    `SELECT id, name, public_key, workspace_access(id) AS state
     FROM workspace WHERE deleted_at IS NULL ORDER BY created_at, id`,
  );
  const rows = result.rows.map((row) => [
    row.id,
    row.public_key,
    row.state,
    row.name.replace(/\s+/g, " "),
  ]);
  return [["id", "public key", "state", "name"], ...rows]
    .map((row) => `${row.join("\t")}\n`)
    .join("");
}

/**
 * A workspace's name, its logo's address, whether bots are paused, and by whom, and the contact
 * details the team pinned, as the app and the API show them.
 */
export async function readWorkspaceFace(
  tx: Transaction,
  imageUrls: ImageUrls,
  workspaceId: string,
) {
  const [row] = await tx
    .select({
      name: workspace.name,
      publicKey: workspace.publicKey,
      logoUpdatedAt: widgetSettings.logoUpdatedAt,
      botsPausedAt: workspace.botsPausedAt,
      botsPausedBy: operator.name,
      pinnedDetails: workspace.pinnedDetails,
    })
    .from(workspace)
    .innerJoin(widgetSettings, eq(widgetSettings.workspaceId, workspace.id))
    .leftJoin(operator, eq(operator.id, workspace.botsPausedBy))
    .where(eq(workspace.id, workspaceId));
  if (row === undefined) return undefined;
  return {
    name: row.name,
    logoUrl: imageUrls.logo(row.publicKey, row.logoUpdatedAt),
    botsPaused: row.botsPausedAt !== null,
    botsPausedBy: row.botsPausedAt === null ? null : row.botsPausedBy,
    botsPausedAt: row.botsPausedAt?.toISOString() ?? null,
    pinnedDetails: row.pinnedDetails,
  };
}
