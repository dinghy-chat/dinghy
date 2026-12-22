import { createRoute, z } from "@hono/zod-openapi";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { Context } from "hono";
import type { Logger } from "pino";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { audit, recordAudit } from "./audit.ts";
import {
  API_KEY_LEVELS,
  API_KEY_PERMISSIONS,
  API_KEY_SOURCES,
  type ApiKeyLevel,
  apiKey,
  apiKeyCredential,
  operator,
  REPLY_MODES,
  type ReplyMode,
} from "./db/schema.ts";
import {
  type Database,
  type Transaction,
  type WorkspaceAccess,
  withKeyLookup,
  withWorkspace,
  workspaceAccess,
} from "./db/tenant.ts";
import { recordKeyDraftsChanged } from "./drafts.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  MEMBER_ERRORS,
  NOT_FOUND,
  okContent,
  ROLE_WRITE_ERRORS,
} from "./errors.ts";
import { sha256Hex } from "./identity.ts";
import { type Live, OPERATORS } from "./live.ts";
import { OPEN_WHILE_CLOSED, workspaceParams } from "./member.ts";
import { lockWorkspace } from "./messages.ts";
import { clientOrigin } from "./oauth-client.ts";
import {
  ACCESS_PREFIX,
  liveCredential,
  newToken,
  parseWorkspaceToken,
  revokeKeys,
  STATIC_KEY_PREFIX,
} from "./oauth-grants.ts";
import { type RateLimit, tooManyRequests } from "./rate-limit.ts";
import { allowed } from "./team.ts";
import { MINUTE_MS, MINUTE_SECONDS } from "./time.ts";

const PREFIX = "/v1/operator/workspaces/{workspaceId}";
/** Requests a minute for one API key, across every instance, the operator API and MCP together. */
export const KEY_REQUESTS_PER_MINUTE = 300;
/** Requests a minute from one address with a token that is no valid key. */
const KEY_FAILURES_PER_MINUTE = 120;
const KEY_RATE_WINDOW_SECONDS = MINUTE_SECONDS;
/** A key's last use is noted to the minute, so a busy key does not write on every request. */
const LAST_USED_STEP_MS = MINUTE_MS;

/** Who makes a request: a signed-in operator, or a workspace API key or OAuth grant. */
export type Actor =
  | { kind: "operator"; operatorId: string; name: string }
  | {
      kind: "key";
      apiKeyId: string;
      name: string;
      /** Conversations, or Setup, which also reaches the webhooks. */
      level: ApiKeyLevel;
      /** As the request came in. A send reads it again, so a change applies at once. */
      replyMode: ReplyMode;
      rewritesDrafts: boolean;
      workspaceId: string;
      /** The workspace's access when the request came in. */
      access: WorkspaceAccess;
    };
export type KeyActor = Extract<Actor, { kind: "key" }>;

/** The ID of whoever acts: the operator's, or the key's. */
export const actorId = (actor: Actor) =>
  actor.kind === "operator" ? actor.operatorId : actor.apiKeyId;

/** The actor's ID for the audit log and a webhook's creator. */
export const actorFields = (actor: Actor) =>
  actor.kind === "operator" ? { operatorId: actor.operatorId } : { apiKeyId: actor.apiKeyId };

const KEY_INVALID = failure("unauthorized", "This API key is not valid or was revoked.");
const KEY_MISSING = failure(
  "unauthorized",
  "Send an API key or an OAuth access token in the Authorization header, as Bearer <token>.",
);

/**
 * The bearer token in an `Authorization` header: a static key, `dk_...`, or an OAuth access token,
 * `dko_...`. Null for anything else, such as a refresh token or a code, which never work as one.
 */
export function apiKeyToken(authorization: string | undefined): string | null {
  const token = authorization?.match(/^Bearer\s+((?:dk_|dko_)\S+)$/i)?.[1];
  return token ?? null;
}

const keyColumns = {
  id: apiKey.id,
  name: apiKey.name,
  level: apiKey.level,
  replyMode: apiKey.replyMode,
  rewritesDrafts: apiKey.rewritesDrafts,
  lastUsedAt: apiKey.lastUsedAt,
};

/** A static key by its hash, or an OAuth grant by a live access token's hash. */
async function findKey(tx: Transaction, workspaceId: string, token: string) {
  const tokenHash = sha256Hex(token);
  if (token.startsWith(STATIC_KEY_PREFIX)) {
    const [row] = await tx
      .select(keyColumns)
      .from(apiKey)
      .where(
        and(
          eq(apiKey.workspaceId, workspaceId),
          eq(apiKey.tokenHash, tokenHash),
          isNull(apiKey.revokedAt),
        ),
      );
    return row;
  }
  const [row] = await tx
    .select(keyColumns)
    .from(apiKeyCredential)
    .innerJoin(
      apiKey,
      and(
        eq(apiKey.workspaceId, apiKeyCredential.workspaceId),
        eq(apiKey.id, apiKeyCredential.apiKeyId),
      ),
    )
    .where(
      and(
        eq(apiKeyCredential.workspaceId, workspaceId),
        eq(apiKeyCredential.tokenHash, tokenHash),
        eq(apiKeyCredential.kind, "access"),
        gt(apiKeyCredential.expiresAt, sql`now()`),
        isNull(apiKey.revokedAt),
      ),
    );
  return row;
}

/**
 * The key behind a request's bearer token, counted against the key's rate limit, or the answer that
 * refuses the request: 401 with no valid key, 429 over the limit.
 */
export async function authenticateRequest(
  c: Context,
  db: Database,
  rateLimit: RateLimit,
): Promise<KeyActor | Response> {
  const authorization = c.req.header("authorization");
  if (authorization === undefined) return c.json(KEY_MISSING, 401);
  // Before the lookup, so an address that tries tokens stops costing the database anything.
  const failures = (amount: number) =>
    rateLimit.hit(
      "api-key-failure",
      c.get("clientIp"),
      KEY_FAILURES_PER_MINUTE,
      KEY_RATE_WINDOW_SECONDS,
      amount,
    );
  const blocked = await failures(0);
  if (blocked !== null) return tooManyRequests(c, blocked);
  const token = apiKeyToken(authorization);
  const actor = token === null ? null : await authenticateApiKey(db, token);
  if (actor === null) {
    await failures(1);
    return c.json(KEY_INVALID, 401);
  }
  const wait = await rateLimit.hit(
    "api-key",
    actor.apiKeyId,
    KEY_REQUESTS_PER_MINUTE,
    KEY_RATE_WINDOW_SECONDS,
  );
  return wait === null ? actor : tooManyRequests(c, wait);
}

/** The key behind a token, or null when it is unknown, expired, revoked, or its workspace is deleted. */
async function authenticateApiKey(db: Database, token: string): Promise<KeyActor | null> {
  const parsed =
    parseWorkspaceToken(token, STATIC_KEY_PREFIX) ?? parseWorkspaceToken(token, ACCESS_PREFIX);
  if (parsed === null) return null;
  const { workspaceId } = parsed;
  return withKeyLookup(db, workspaceId, async (tx) => {
    const row = await findKey(tx, workspaceId, token);
    if (row === undefined) return null;
    const access = await workspaceAccess(tx, workspaceId);
    if (access === "deleted") return null;
    if (row.lastUsedAt === null || Date.now() - row.lastUsedAt.getTime() > LAST_USED_STEP_MS) {
      const stale = new Date(Date.now() - LAST_USED_STEP_MS);
      await tx
        .update(apiKey)
        .set({ lastUsedAt: new Date() })
        .where(
          and(
            eq(apiKey.workspaceId, workspaceId),
            eq(apiKey.id, row.id),
            or(isNull(apiKey.lastUsedAt), lt(apiKey.lastUsedAt, stale)),
          ),
        );
    }
    return {
      kind: "key" as const,
      apiKeyId: row.id,
      name: row.name,
      level: row.level,
      replyMode: row.replyMode,
      rewritesDrafts: row.rewritesDrafts,
      workspaceId,
      access,
    };
  });
}

/**
 * The key is still there and not revoked: a long upload checks this again before it commits. In a
 * transaction of the key's workspace, pass it, so the check takes no second connection.
 */
export async function keyStillValid(db: Database | Transaction, actor: KeyActor): Promise<boolean> {
  const check = (tx: Database | Transaction) =>
    tx
      .select({ id: apiKey.id })
      .from(apiKey)
      .where(
        and(
          eq(apiKey.workspaceId, actor.workspaceId),
          eq(apiKey.id, actor.apiKeyId),
          isNull(apiKey.revokedAt),
        ),
      );
  const [row] =
    "$client" in db ? await withWorkspace(db, actor.workspaceId, check) : await check(db);
  return row !== undefined;
}

const keyParams = workspaceParams.extend({ keyId: z.uuid() });
const ApiKey = z
  .object({
    id: z.string(),
    // The author name visitors and operators see on the key's replies.
    name: z.string(),
    // `conversations` reaches the conversations. `setup` reaches them and the webhooks.
    level: z.enum(API_KEY_LEVELS),
    // `static`, a key made in Settings, or `oauth`, an app that an owner or admin connected.
    source: z.enum(API_KEY_SOURCES),
    // `send` replies go to the visitor. `draft` replies wait for an operator.
    replyMode: z.enum(REPLY_MODES),
    // Its bot answers an operator's "Ask to change" on its drafts with a new draft.
    rewritesDrafts: z.boolean(),
    // What it may do beyond its level. `send_as_member`: send outbound messages with a member's
    // name and picture. `send_email`: send outbound messages that a reply email carries.
    permissions: z.array(z.enum(API_KEY_PERMISSIONS)),
    // A connected app's origin, from its client ID. Null for a static key. `cimd`: the host that
    // published it. `dcr`: the host or scheme it returns to, on this computer when `local`.
    client: z
      .object({ kind: z.enum(["dcr", "cimd"]), host: z.string(), local: z.boolean() })
      .nullable(),
    // Who made the key or approved the app.
    createdByName: z.string().nullable(),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
  })
  .openapi("ApiKey");

export const KeyName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u);

const denied = { ...MEMBER_ERRORS, 403: errorAnswer("forbidden: this role may not do this") };

/** A key's permissions, each once. */
const Permissions = z
  .array(z.enum(API_KEY_PERMISSIONS))
  .max(API_KEY_PERMISSIONS.length)
  .transform((list) => [...new Set(list)]);

const listRoute = createRoute({
  method: "get",
  path: `${PREFIX}/api-keys`,
  security: SESSION,
  summary:
    "List the workspace's API keys and connected apps that are not revoked. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: {
      description: "The keys and connected apps, newest first",
      content: { "application/json": { schema: z.object({ apiKeys: z.array(ApiKey) }) } },
    },
    ...denied,
  },
});

const createKeyRoute = createRoute({
  method: "post",
  path: `${PREFIX}/api-keys`,
  security: SESSION,
  summary: "Create an API key. Its token is shown only in this response",
  request: {
    params: workspaceParams,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            name: KeyName,
            level: z.enum(API_KEY_LEVELS).default("conversations"),
            replyMode: z.enum(REPLY_MODES).default("draft"),
            rewritesDrafts: z.boolean().default(false),
            permissions: Permissions.default([]),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The key, with its token",
      content: { "application/json": { schema: ApiKey.extend({ token: z.string() }) } },
    },
    ...ROLE_WRITE_ERRORS,
  },
});

const updateKeyRoute = createRoute({
  method: "patch",
  path: `${PREFIX}/api-keys/{keyId}`,
  security: SESSION,
  summary:
    "Change an API key's or a connected app's name, reply mode, whether it rewrites drafts, level or permissions",
  request: {
    params: keyParams,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({
              name: KeyName.optional(),
              replyMode: z.enum(REPLY_MODES).optional(),
              rewritesDrafts: z.boolean().optional(),
              level: z.enum(API_KEY_LEVELS).optional(),
              permissions: Permissions.optional(),
            })
            .refine((change) => Object.values(change).some((value) => value !== undefined), {
              message: "Change at least one field",
            }),
        },
      },
    },
  },
  responses: {
    200: { description: "The key as changed", content: { "application/json": { schema: ApiKey } } },
    ...ROLE_WRITE_ERRORS,
  },
});

const revokeRoute = createRoute({
  method: "delete",
  ...OPEN_WHILE_CLOSED,
  path: `${PREFIX}/api-keys/{keyId}`,
  security: SESSION,
  summary: "Revoke an API key or disconnect an app. Its replies keep its name",
  request: { params: keyParams },
  responses: { 200: { description: "Revoked", content: okContent }, ...ROLE_WRITE_ERRORS },
});

const iso = (value: Date | null) => value?.toISOString() ?? null;

/**
 * Settings lists a grant while its app can use it: one never redeemed holds only a code, and one
 * whose tokens all expired is gone for its app.
 */
const redeemed = (tx: Transaction) =>
  or(eq(apiKey.source, "static"), liveCredential(tx, ["access", "refresh"]));

/** The live keys of a workspace as Settings shows them, or one of them. */
async function readKeys(tx: Transaction, workspaceId: string, keyId?: string) {
  const rows = await tx
    .select({
      id: apiKey.id,
      name: apiKey.name,
      level: apiKey.level,
      source: apiKey.source,
      replyMode: apiKey.replyMode,
      rewritesDrafts: apiKey.rewritesDrafts,
      permissions: apiKey.permissions,
      clientId: apiKey.clientId,
      createdByName: operator.name,
      createdAt: apiKey.createdAt,
      lastUsedAt: apiKey.lastUsedAt,
    })
    .from(apiKey)
    .leftJoin(operator, eq(operator.id, apiKey.createdBy))
    .where(
      and(
        eq(apiKey.workspaceId, workspaceId),
        isNull(apiKey.revokedAt),
        keyId === undefined ? redeemed(tx) : eq(apiKey.id, keyId),
      ),
    )
    .orderBy(desc(apiKey.createdAt));
  return rows.map(({ clientId, ...row }) => {
    return {
      ...row,
      client: clientId === null ? null : clientOrigin(clientId),
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: iso(row.lastUsedAt),
    };
  });
}

export function registerApiKeyRoutes(app: App, db: Database, live: Live, logger: Logger): void {
  app.openapi(listRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    return c.json({ apiKeys: await withWorkspace(db, id, (tx) => readKeys(tx, id)) }, 200);
  });

  app.openapi(createKeyRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const operatorId = c.get("operatorId");
    const { name, level, replyMode, rewritesDrafts, permissions } = c.req.valid("json");
    const token = newToken(STATIC_KEY_PREFIX, id);
    const row = await withWorkspace(db, id, async (tx) => {
      const [created] = await tx
        .insert(apiKey)
        .values({
          workspaceId: id,
          name,
          level,
          replyMode,
          rewritesDrafts,
          permissions,
          tokenHash: sha256Hex(token),
          createdBy: operatorId,
        })
        .returning({ id: apiKey.id, createdAt: apiKey.createdAt });
      if (created === undefined) throw new Error("The key insert returned no row");
      await recordAudit(tx, id, { operatorId }, "api_key.created", { keyId: created.id, level });
      return created;
    });
    audit(logger, "api_key.created", { workspaceId: id, operatorId, apiKeyId: row.id, level });
    return c.json(
      {
        id: row.id,
        name,
        level,
        source: "static" as const,
        replyMode,
        rewritesDrafts,
        permissions,
        client: null,
        createdByName: c.get("operatorName"),
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: null,
        token,
      },
      201,
    );
  });

  app.openapi(updateKeyRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { keyId } = c.req.valid("param");
    const change = c.req.valid("json");
    const isTogglingRewrites = change.rewritesDrafts !== undefined;
    const [changed] = await withWorkspace(db, id, async (tx) => {
      // Drafts are written under the workspace lock, so none can slip past the scan below.
      if (isTogglingRewrites) await lockWorkspace(tx, id);
      const updated = await tx
        .update(apiKey)
        .set(change)
        .where(and(eq(apiKey.workspaceId, id), eq(apiKey.id, keyId), isNull(apiKey.revokedAt)))
        .returning({ id: apiKey.id });
      if (updated.length === 0) return [];
      // A draft card offers "Ask to change" by this setting.
      if (isTogglingRewrites) await recordKeyDraftsChanged(tx, id, keyId);
      const by = { operatorId: c.get("operatorId") };
      await recordAudit(tx, id, by, "api_key.updated", { keyId, level: change.level });
      return readKeys(tx, id, keyId);
    });
    if (changed === undefined) return c.json(NOT_FOUND, 404);
    if (isTogglingRewrites) live.wake(id, OPERATORS);
    audit(logger, "api_key.updated", {
      workspaceId: id,
      operatorId: c.get("operatorId"),
      apiKeyId: keyId,
      level: change.level,
      replyMode: change.replyMode,
      rewritesDrafts: change.rewritesDrafts,
      permissions: change.permissions,
    });
    return c.json(changed, 200);
  });

  app.openapi(revokeRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { keyId } = c.req.valid("param");
    await withWorkspace(db, id, async (tx) => {
      if ((await revokeKeys(tx, id, [keyId])) > 0) {
        const by = { operatorId: c.get("operatorId") };
        await recordAudit(tx, id, by, "api_key.revoked", { keyId });
      }
    });
    audit(logger, "api_key.revoked", {
      workspaceId: id,
      operatorId: c.get("operatorId"),
      apiKeyId: keyId,
    });
    return c.json({ ok: true as const }, 200);
  });
}
