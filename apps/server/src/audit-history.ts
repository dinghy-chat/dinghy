import { createRoute, z } from "@hono/zod-openapi";
import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { AUDIT_EVENTS, type AuditEvent } from "./audit.ts";
import { apiKey, auditEntry, invite, operator } from "./db/schema.ts";
import { type Database, type Transaction, withWorkspace } from "./db/tenant.ts";
import { errorAnswer, FORBIDDEN, jsonAnswer, MEMBER_ERRORS } from "./errors.ts";
import { WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { beforeCursor, cursorTime, TimeCursor } from "./pages.ts";

const PAGE_SIZE = 50;

const AuditEntry = z
  .object({
    id: z.string(),
    event: z.enum(AUDIT_EVENTS),
    createdAt: z.string(),
    actor: z
      .object({ kind: z.enum(["operator", "key"]), name: z.string() })
      .nullable()
      .openapi({ description: "Who made the change. Null once their account or key is gone" }),
    target: z.string().nullable().openapi({
      description:
        "What the change was made to: a member's name, an invited email, a key's name, a webhook's host or the new workspace name",
    }),
    detail: z.string().nullable().openapi({
      description: "The role given, a key's access level or the allowed sites after the change",
    }),
  })
  .openapi("AuditEntry");

const listRoute = createRoute({
  method: "get",
  path: `${WORKSPACE_PREFIX}/{workspaceId}/audit`,
  security: SESSION,
  summary:
    "List the changes to the team, the API keys, the webhooks, the sites and the exports, newest first. Owners only",
  request: { params: workspaceParams, query: z.object({ before: TimeCursor.optional() }) },
  responses: {
    200: jsonAnswer(
      `Up to ${PAGE_SIZE} changes. \`next\` goes in \`before\` for the page after, and is null on the last one`,
      z.object({ entries: z.array(AuditEntry), next: z.string().nullable() }),
    ),
    ...MEMBER_ERRORS,
    403: errorAnswer("forbidden: only an owner can read the history"),
  },
});

const field = (name: string) => sql<string | null>`${auditEntry.fields}->>${sql.raw(`'${name}'`)}`;

/** One page, with today's names of the people and keys, which the entries hold as IDs. */
async function readAudit(tx: Transaction, workspaceId: string, before: string | undefined) {
  const target = alias(operator, "target");
  const targetKey = alias(apiKey, "target_key");
  const rows = await tx
    .select({
      id: auditEntry.id,
      event: auditEntry.event,
      createdAt: auditEntry.createdAt,
      position: cursorTime(auditEntry.createdAt),
      operatorName: operator.name,
      keyName: apiKey.name,
      target: sql<
        string | null
      >`coalesce(${target.name}, ${targetKey.name}, ${invite.email}, ${field("host")}, ${field("name")})`,
      detail: sql<string | null>`coalesce(${field("role")}, ${field("level")},
        (select string_agg(site, ', ') from jsonb_array_elements_text(${auditEntry.fields}->'allowedOrigins') as site))`,
    })
    .from(auditEntry)
    .leftJoin(operator, eq(operator.id, auditEntry.operatorId))
    .leftJoin(
      apiKey,
      and(eq(apiKey.workspaceId, auditEntry.workspaceId), eq(apiKey.id, auditEntry.apiKeyId)),
    )
    .leftJoin(target, sql`${target.id} = (${field("targetId")})::uuid`)
    .leftJoin(
      targetKey,
      and(
        eq(targetKey.workspaceId, auditEntry.workspaceId),
        sql`${targetKey.id} = (${field("keyId")})::uuid`,
      ),
    )
    .leftJoin(
      invite,
      and(
        eq(invite.workspaceId, auditEntry.workspaceId),
        sql`${invite.id} = (${field("inviteId")})::uuid`,
      ),
    )
    .where(
      and(
        eq(auditEntry.workspaceId, workspaceId),
        beforeCursor(before, auditEntry.createdAt, auditEntry.id),
      ),
    )
    .orderBy(desc(auditEntry.createdAt), desc(auditEntry.id))
    .limit(PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    entries: page.map(({ position: _, operatorName, keyName, event, createdAt, ...row }) => ({
      ...row,
      event: event as AuditEvent,
      createdAt: createdAt.toISOString(),
      actor:
        operatorName !== null
          ? { kind: "operator" as const, name: operatorName }
          : keyName !== null
            ? { kind: "key" as const, name: keyName }
            : null,
    })),
    next: rows.length > PAGE_SIZE && last !== undefined ? `${last.position},${last.id}` : null,
  };
}

/** What changed in a workspace and who changed it, for its owners. */
export function registerAuditRoute(app: App, db: Database): void {
  app.openapi(listRoute, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { before } = c.req.valid("query");
    return c.json(await withWorkspace(db, id, (tx) => readAudit(tx, id, before)), 200);
  });
}
