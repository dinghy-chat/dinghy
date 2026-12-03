import { randomUUID } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { SESSION } from "../api-security.ts";
import type { App } from "../app.ts";
import { IMPORT_STATUSES, importJob, operator, workspaceMember } from "../db/schema.ts";
import { type Database, withWorkspace } from "../db/tenant.ts";
import {
  errorAnswer,
  FORBIDDEN,
  failure,
  jsonAnswer,
  jsonBody,
  MEMBER_ERRORS,
  NOT_FOUND,
  ROLE_WRITE_ERRORS,
  zodFailure,
} from "../errors.ts";
import { OPEN_WHILE_CLOSED, WORKSPACE_PREFIX, workspaceParams } from "../member.ts";
import { type RateLimit, tooManyRequests } from "../rate-limit.ts";
import { allowed } from "../team.ts";
import { CSV_MAX_CHARS } from "./csv.ts";
import { sourceHttp, type Transport } from "./http.ts";
import { endedJob } from "./runner.ts";
import { sealCredential } from "./secret.ts";
import {
  type ImportSource,
  type Preview,
  RetryLater,
  SourceError,
  type Teammate,
} from "./source.ts";
import { SOURCE_IDS, sourceOf } from "./sources.ts";
import { COUNT_KINDS, IMPORT_ERRORS, IMPORT_KINDS, SKIP_REASONS } from "./types.ts";

const PREFIX = `${WORKSPACE_PREFIX}/{workspaceId}/imports`;
const JOBS_SHOWN = 20;
/** Two files of CSV_MAX_CHARS, with room for JSON's escapes. */
/** A start or a check carries the CSV files, which JSON may escape to several bytes a character. */
export const IMPORT_BODY_MAX_BYTES = 4 * CSV_MAX_CHARS;
const CHECKS_PER_HOUR = 60;
const IMPORT_RUNNING = failure("import_running", "An import is running. Cancel it or wait for it.");

const Source = z.enum(SOURCE_IDS).openapi({
  description:
    "The tool: `crisp`, `zendesk`, `freshdesk`, `freshchat`, `gorgias`, or `csv` for a file from any tool.",
});
const Credential = z.record(z.string(), z.string().max(CSV_MAX_CHARS)).openapi({
  description:
    "The tool's key, as the Import page asks for it. `crisp`: `websiteId`, `identifier` and `key`. `zendesk`: `subdomain`, `email` and `token`. `freshdesk`: `domain` and `apiKey`. `freshchat`: `apiUrl` and `token`. `gorgias`: `domain`, `email` and `apiKey`. `csv`: `contacts` and `savedReplies`, each a file's text. Never returned, and deleted when the import ends.",
    "The tool: `crisp`, `livechat`, `chatwoot`, `papercups`, `tidio`, or `csv` for a file from any tool.",
});
const Credential = z.record(z.string(), z.string().max(CSV_MAX_CHARS)).openapi({
  description:
    "The tool's key, as the Import page asks for it. `crisp`: `websiteId`, `identifier` and `key`. `livechat`: `accountId` and `token`. `chatwoot`: `instanceUrl`, `accountId` and `token`. `papercups`: `instanceUrl` and `apiKey`. `tidio`: `clientId` and `clientSecret`. `csv`: `contacts` and `savedReplies`, each a file's text. Never returned, and deleted when the import ends.",
  description: "The tool: `crisp`, `tawkto`, `olark`, or `csv` for a file from any tool.",
});
const Credential = z.record(z.string(), z.string().max(CSV_MAX_CHARS)).openapi({
  description:
    "The tool's key, as the Import page asks for it. `crisp`: `websiteId`, `identifier` and `key`. `csv`: `contacts` and `savedReplies`, each a file's text. `tawkto`: `exports`, the Inbox export ZIP files in base64, one per line. `olark`: `transcripts`, the transcript report CSV's text. Never returned, and deleted when the import ends.",
});
const Kind = z.enum(IMPORT_KINDS);

const ImportJobSchema = z
  .object({
    id: z.string(),
    source: z.string(),
    status: z.enum(IMPORT_STATUSES),
    bring: z.array(Kind),
    appUserIdsConfirmed: z.boolean(),
    counts: z.partialRecord(z.enum(COUNT_KINDS), z.number().int()),
    skipped: z.array(z.object({ name: z.string(), reason: z.enum(SKIP_REASONS) })),
    error: z
      .string()
      .nullable()
      .openapi({
        description: `Why it failed: ${IMPORT_ERRORS.map((code) => `\`${code}\``).join(", ")}, or the tool's own message.`,
      }),
    // A rate limit or a failure: the next page waits until then.
    retryAt: z.string().nullable(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .openapi("ImportJob");

const PreviewSchema = z
  .object({
    // Estimates from a sample. Null when the tool cannot say before the import runs.
    counts: z.partialRecord(Kind, z.number().int().nullable()),
    sampleAppUserIds: z.array(z.string()),
    teammates: z.array(
      z.object({
        sourceId: z.string(),
        name: z.string(),
        email: z.string().nullable(),
        // The member with the same email, whose name the imported replies take.
        operatorId: z.string().nullable(),
      }),
    ),
  })
  .openapi("ImportPreview");

const importParams = workspaceParams.extend({ importId: z.uuid() });
const CheckBody = z.object({ source: Source, credential: Credential });
const StartBody = CheckBody.extend({
  bring: z.array(Kind).min(1),
  appUserIdsConfirmed: z.boolean().default(false).openapi({
    description: "The team confirmed that the tool's user IDs are its app's own.",
  }),
});
const SOURCE_REFUSED = errorAnswer(
  "source_refused: the tool refused the key or failed, in its own words. invalid_request: a field is missing",
);

const listRoute = createRoute({
  method: "get",
  path: PREFIX,
  security: SESSION,
  summary: "List the latest imports, newest first. Owners and admins only",
  request: { params: workspaceParams },
  responses: {
    200: jsonAnswer("At most 20 imports", z.object({ imports: z.array(ImportJobSchema) })),
    ...MEMBER_ERRORS,
    403: errorAnswer("forbidden: only owners and admins import"),
  },
});

const checkRoute = createRoute({
  method: "post",
  path: `${PREFIX}/check`,
  security: SESSION,
  summary: "Test a tool's key and estimate what it holds. Owners and admins only",
  request: { params: workspaceParams, body: jsonBody(CheckBody) },
  responses: {
    200: jsonAnswer("What the key can read", PreviewSchema),
    ...ROLE_WRITE_ERRORS,
    422: SOURCE_REFUSED,
    429: errorAnswer("too_many_requests: over 60 checks an hour. Retry after `retry-after`"),
  },
});

const startRoute = createRoute({
  method: "post",
  path: PREFIX,
  security: SESSION,
  summary: "Start an import. Owners and admins only",
  description:
    "Checks the key, matches the tool's teammates to members by email, and starts the job, which the worker runs a page at a time. Running it again later adds only what is new.",
  request: { params: workspaceParams, body: jsonBody(StartBody) },
  responses: {
    201: jsonAnswer("The import", ImportJobSchema),
    ...ROLE_WRITE_ERRORS,
    409: errorAnswer("import_running: one import runs at a time"),
    422: SOURCE_REFUSED,
    429: errorAnswer("too_many_requests: over 60 checks an hour. Retry after `retry-after`"),
  },
});

const getRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{importId}`,
  security: SESSION,
  summary: "Get an import's progress or summary. Owners and admins only",
  request: { params: importParams },
  responses: {
    200: jsonAnswer("The import", ImportJobSchema),
    ...MEMBER_ERRORS,
    403: errorAnswer("forbidden: only owners and admins import"),
  },
});

const cancelRoute = createRoute({
  method: "post",
  ...OPEN_WHILE_CLOSED,
  path: `${PREFIX}/{importId}/cancel`,
  security: SESSION,
  summary: "Cancel a running import. What came in stays. Owners and admins only",
  request: { params: importParams },
  responses: { 200: jsonAnswer("The import", ImportJobSchema), ...ROLE_WRITE_ERRORS },
});

type JobRow = typeof importJob.$inferSelect;

const jobView = (row: JobRow) => ({
  id: row.id,
  source: row.source,
  status: row.status,
  bring: row.options.bring,
  appUserIdsConfirmed: row.options.appUserIdsConfirmed,
  counts: row.counts,
  skipped: row.skipped,
  error: row.error,
  retryAt: row.status === "running" ? (row.cursor.retryAt ?? null) : null,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

/** The members with these emails, for the teammate match. */
async function membersByEmail(db: Database, workspaceId: string, emails: string[]) {
  if (emails.length === 0) return new Map<string, string>();
  const rows = await withWorkspace(db, workspaceId, (tx) =>
    tx
      .select({ id: operator.id, email: operator.email })
      .from(workspaceMember)
      .innerJoin(operator, eq(operator.id, workspaceMember.operatorId))
      .where(
        and(
          eq(workspaceMember.workspaceId, workspaceId),
          isNull(workspaceMember.removedAt),
          inArray(operator.email, emails),
        ),
      ),
  );
  return new Map(rows.map((row) => [row.email.toLowerCase(), row.id]));
}

type MatchedPreview = Omit<Preview, "teammates"> & {
  teammates: (Teammate & { operatorId: string | null })[];
};

type Checked =
  | { source: ImportSource<unknown>; credential: unknown; preview: MatchedPreview }
  | { refused: ReturnType<typeof failure>; status: 400 | 422 };

/** Parses the key, runs the tool's check and matches its teammates. */
async function checkSource(
  db: Database,
  workspaceId: string,
  input: z.infer<typeof CheckBody>,
  transport: Transport | undefined,
): Promise<Checked> {
  const source = sourceOf(input.source);
  const parsed = source?.credential.safeParse(input.credential);
  if (source === undefined || parsed === undefined || !parsed.success) {
    return {
      refused:
        parsed?.success === false
          ? zodFailure(parsed.error)
          : failure("invalid_request", "Unknown tool."),
      status: 400,
    };
  }
  try {
    const http = await sourceHttp(source, parsed.data, transport);
    const preview = await source.check(parsed.data, http);
    const emails = preview.teammates.flatMap((one) => one.email?.toLowerCase() ?? []);
    const members = await membersByEmail(db, workspaceId, emails);
    const teammates = preview.teammates.map((one) => ({
      ...one,
      operatorId: (one.email && members.get(one.email.toLowerCase())) || null,
    }));
    return { source, credential: parsed.data, preview: { ...preview, teammates } };
  } catch (error) {
    if (error instanceof SourceError)
      return { refused: failure("source_refused", error.message), status: 422 };
    if (error instanceof RetryLater) {
      return {
        refused: failure("source_refused", "The tool asked to wait. Try again in a minute."),
        status: 422,
      };
    }
    throw error;
  }
}

interface ImportRouteOptions {
  db: Database;
  /** AUTH_SECRET, which seals each job's key. */
  authSecret: string;
  rateLimit: RateLimit;
  /** Where Check's requests go. Tests replace it, because the tools are on the internet. */
  transport?: Transport | undefined;
}

/** Settings > Import, for owners and admins. The worker runs the jobs. */
export function registerImportRoutes(
  app: App,
  { db, authSecret, rateLimit, transport }: ImportRouteOptions,
): void {
  const thisJob = (workspaceId: string, importId: string) =>
    and(eq(importJob.workspaceId, workspaceId), eq(importJob.id, importId));
  const readJob = (workspaceId: string, importId: string) =>
    withWorkspace(db, workspaceId, (tx) =>
      tx.select().from(importJob).where(thisJob(workspaceId, importId)),
    );

  app.openapi(listRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const rows = await withWorkspace(db, id, (tx) =>
      tx
        .select()
        .from(importJob)
        .where(eq(importJob.workspaceId, id))
        .orderBy(desc(importJob.createdAt))
        .limit(JOBS_SHOWN),
    );
    return c.json({ imports: rows.map(jobView) }, 200);
  });

  app.openapi(checkRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const id = c.get("memberWorkspaceId");
    const wait = await rateLimit.hit("import-check", id, CHECKS_PER_HOUR, 3600);
    if (wait !== null) return tooManyRequests(c, wait);
    const checked = await checkSource(db, id, c.req.valid("json"), transport);
    if ("refused" in checked) return c.json(checked.refused, checked.status);
    return c.json(checked.preview, 200);
  });

  app.openapi(startRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const workspaceId = c.get("memberWorkspaceId");
    const input = c.req.valid("json");
    const running = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .select({ id: importJob.id })
        .from(importJob)
        .where(and(eq(importJob.workspaceId, workspaceId), eq(importJob.status, "running"))),
    );
    if (running.length > 0) return c.json(IMPORT_RUNNING, 409);
    const wait = await rateLimit.hit("import-check", workspaceId, CHECKS_PER_HOUR, 3600);
    if (wait !== null) return tooManyRequests(c, wait);
    const checked = await checkSource(db, workspaceId, input, transport);
    if ("refused" in checked) return c.json(checked.refused, checked.status);
    const jobId = randomUUID();
    const teammates = Object.fromEntries(
      checked.preview.teammates.flatMap((one) =>
        one.operatorId === null ? [] : [[one.sourceId, one.operatorId]],
      ),
    );
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx
        .insert(importJob)
        .values({
          workspaceId,
          id: jobId,
          source: input.source,
          sourceAccount: checked.source.account(checked.credential),
          options: {
            bring: [...new Set(input.bring)],
            teammates,
            appUserIdsConfirmed: input.appUserIdsConfirmed,
          },
          secret: sealCredential(authSecret, jobId, checked.credential),
          createdBy: c.get("operatorId"),
        })
        .onConflictDoNothing()
        .returning(),
    );
    if (row === undefined) return c.json(IMPORT_RUNNING, 409);
    return c.json(jobView(row), 201);
  });

  app.openapi(getRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const { importId } = c.req.valid("param");
    const [row] = await readJob(c.get("memberWorkspaceId"), importId);
    if (row === undefined) return c.json(NOT_FOUND, 404);
    return c.json(jobView(row), 200);
  });

  app.openapi(cancelRoute, async (c) => {
    if (!allowed.settings(c.get("memberRole"))) return c.json(FORBIDDEN, 403);
    const workspaceId = c.get("memberWorkspaceId");
    const { importId } = c.req.valid("param");
    await withWorkspace(db, workspaceId, (tx) =>
      tx
        .update(importJob)
        .set(endedJob("cancelled"))
        .where(and(thisJob(workspaceId, importId), eq(importJob.status, "running"))),
    );
    const [row] = await readJob(workspaceId, importId);
    if (row === undefined) return c.json(NOT_FOUND, 404);
    return c.json(jobView(row), 200);
  });
}
