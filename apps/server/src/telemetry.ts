import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, sql } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import serverPackage from "../package.json" with { type: "json" };
import { SESSION } from "./api-security.ts";
import type { App } from "./app.ts";
import { installationReport, telemetry } from "./db/schema.ts";
import { type Database, withWorkspace } from "./db/tenant.ts";
import {
  CLOSED_ROLE_ERRORS,
  FORBIDDEN,
  INVALID,
  jsonAnswer,
  jsonBody,
  NOT_FOUND,
  RESTRICTED_READ,
} from "./errors.ts";
import { OPEN_WHILE_CLOSED, WORKSPACE_PREFIX, workspaceParams } from "./member.ts";
import { type RateLimit, tooManyRequests } from "./rate-limit.ts";
import { HOUR_SECONDS } from "./time.ts";

const INTAKE = "/telemetry/v1";
const REPORT_TIMEOUT_MS = 5000;
const REPORT_MAX_BYTES = 1024;
const REPORTS_PER_ADDRESS_PER_HOUR = 60;
const RETENTION_DAYS = 180;
const Band = z.enum(["0", "1", "2-9", "10-49", "50-99", "100+"]);
const Report = z.strictObject({
  installationId: z.uuidv4(),
  version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/),
  activated: z.boolean(),
  conversationsLast7Days: Band,
  operators: Band,
  widget: z.boolean(),
  campaigns: z.boolean(),
  api: z.boolean(),
  articles: z.boolean(),
});

function band(count: number): z.infer<typeof Band> {
  if (count === 0) return "0";
  if (count === 1) return "1";
  if (count < 10) return "2-9";
  if (count < 50) return "10-49";
  if (count < 100) return "50-99";
  return "100+";
}

/** The preview and sender use the same allowlist. No chat text or user IDs enter the result. */
async function reportFor(db: Database, id: string) {
  return withWorkspace(db, id, async (tx) => {
    const chats = sql`from conversation c join visitor v
      on v.workspace_id = c.workspace_id and v.id = c.visitor_id
      where c.workspace_id = ${id} and not v.is_test and not c.welcome and c.started_by = 'visitor'`;
    const {
      rows: [row],
    } = await tx.execute<{
      installation_id: string;
      activated: boolean;
      conversations: number;
      operators: number;
      widget: boolean;
      campaigns: boolean;
      api: boolean;
      articles: boolean;
    }>(sql`select t.installation_id, w.widget_seen_at is not null as widget,
        exists(select 1 ${chats}) as activated,
        (select count(*)::int from (select 1 ${chats} and c.created_at >= now() - interval '168 hours' limit 100) recent) as conversations,
        (select count(*)::int from workspace_member where workspace_id = ${id} and removed_at is null) as operators,
        exists(select 1 from campaign where workspace_id = ${id} and live_at is not null) as campaigns,
        exists(select 1 from api_key where workspace_id = ${id} and last_used_at is not null) as api,
        exists(select 1 from article where workspace_id = ${id} and published_at is not null) as articles
      from telemetry t join workspace w on w.id = t.workspace_id
      where t.workspace_id = ${id} and w.deleted_at is null`);
    if (!row) return null;
    return Report.parse({
      installationId: row.installation_id,
      version: serverPackage.version,
      activated: row.activated,
      conversationsLast7Days: band(row.conversations),
      operators: band(row.operators),
      widget: row.widget,
      campaigns: row.campaigns,
      api: row.api,
      articles: row.articles,
    });
  });
}

/** Reserve a day before sending, even on failure. Never queue a report or hold a lock across HTTP. */
export async function sendDueReport(worker: Database, db: Database, send = fetch) {
  const [due] = await worker
    .select({ id: telemetry.workspaceId })
    .from(telemetry)
    .where(and(telemetry.enabled, sql`${telemetry.nextAttemptAt} <= now()`));
  if (!due) return;
  const report = await reportFor(db, due.id);
  if (!report) return;
  // Check again after counting, in case the owner opted out or another worker already sent.
  const [claimed] = await withWorkspace(db, due.id, (tx) =>
    tx
      .update(telemetry)
      .set({ nextAttemptAt: sql`now() + interval '24 hours'` })
      .where(
        and(
          eq(telemetry.workspaceId, due.id),
          telemetry.enabled,
          sql`${telemetry.nextAttemptAt} <= now()`,
        ),
      )
      .returning({ id: telemetry.workspaceId }),
  );
  if (!claimed) return;
  const response = await send(`https://app.dinghy.chat${INTAKE}`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Dinghy usage report returned ${response.status}`);
}

const path = `${WORKSPACE_PREFIX}/{workspaceId}/telemetry`;
const Settings = z.object({
  enabled: z.boolean(),
  locked: z.boolean(),
  preview: Report.nullable(),
});
const get = createRoute({
  method: "get",
  path,
  security: SESSION,
  summary: "Read daily reporting settings or preview the report as the first workspace's owner",
  request: { params: workspaceParams, query: z.object({ preview: z.literal("true").optional() }) },
  responses: {
    200: jsonAnswer("Reporting settings, or null for other workspaces", Settings.nullable()),
    ...RESTRICTED_READ,
    ...INVALID,
  },
});
const change = createRoute({
  method: "post",
  path,
  security: SESSION,
  ...OPEN_WHILE_CLOSED,
  summary: "Change daily reporting as the first workspace's owner unless the server disables it",
  request: { params: workspaceParams, body: jsonBody(z.strictObject({ enabled: z.boolean() })) },
  responses: { 200: jsonAnswer("Reporting settings", Settings), ...CLOSED_ROLE_ERRORS, ...INVALID },
});

export function registerTelemetrySettings(app: App, db: Database, locked: boolean) {
  app.openapi(get, async (c) => {
    if (c.get("memberRole") !== "owner") return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const [row] = await withWorkspace(db, id, (tx) =>
      tx
        .select({ enabled: telemetry.enabled })
        .from(telemetry)
        .where(eq(telemetry.workspaceId, id)),
    );
    if (!row) return c.json(null, 200);
    const preview = c.req.valid("query").preview ? await reportFor(db, id) : null;
    return c.json({ enabled: !locked && row.enabled, locked, preview }, 200);
  });
  app.openapi(change, async (c) => {
    if (c.get("memberRole") !== "owner" || locked) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const { enabled } = c.req.valid("json");
    const [row] = await withWorkspace(db, id, (tx) =>
      tx
        .update(telemetry)
        .set({ enabled })
        .where(eq(telemetry.workspaceId, id))
        .returning({ enabled: telemetry.enabled }),
    );
    if (!row) return c.json(NOT_FOUND, 404);
    return c.json({ enabled: row.enabled, locked, preview: null }, 200);
  });
}

/** Cloud only. The receiver chooses the day. Neither addresses nor extra fields go into the table. */
export function registerReportIntake(app: App, db: Database, limit: RateLimit) {
  app.post(INTAKE, bodyLimit({ maxSize: REPORT_MAX_BYTES }), async (c) => {
    const wait = await limit.hit(
      "installation-report",
      c.get("clientIp"),
      REPORTS_PER_ADDRESS_PER_HOUR,
      HOUR_SECONDS,
    );
    if (wait !== null) return tooManyRequests(c, wait);
    const parsed = Report.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.body(null, 400);
    const { installationId, ...usage } = parsed.data;
    await db.execute(sql`insert into installation_report (installation_id, usage)
      values (${installationId}, ${JSON.stringify(usage)}::jsonb) on conflict do nothing`);
    return c.body(null, 204);
  });
}

export async function pruneReports(db: Database) {
  await db
    .delete(installationReport)
    .where(sql`day < (now() at time zone 'UTC')::date - ${RETENTION_DAYS - 1}::int`);
}
