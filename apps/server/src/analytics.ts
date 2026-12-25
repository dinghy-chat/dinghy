import { createRoute, z } from "@hono/zod-openapi";
import { type SQL, sql } from "drizzle-orm";
import { SESSION, SESSION_OR_KEY } from "./api-security.ts";
import type { App } from "./app.ts";
import { LABEL_COLORS } from "./db/schema.ts";
import type { Database, Transaction } from "./db/tenant.ts";
import { INVALID, KEY_LIMITED, MEMBER_ERRORS } from "./errors.ts";
import { WORKSPACE_PREFIX as PREFIX, workspaceParams } from "./member.ts";
import { countedConversation, isChat, messageAuthors } from "./messages.ts";
import { periodBounds, periodQuery, readInZone, UNKNOWN_ZONE } from "./periods.ts";

// Support numbers from the conversations and messages already stored. Nothing here tracks anyone.

const PERIODS = [7, 30, 90] as const;
const FAST_REPLY_SECONDS = 5 * 60;

// Seconds from the start of a conversation to its first operator reply. Null with no reply.
const medianSeconds = z.number().nullable();
// Of the conversations started, the ones with a first reply within 5 minutes.
const fast = z.number().int();

const Analytics = z
  .object({
    days: z.number().int(),
    timeZone: z.string(),
    // Conversations that started in the period. The other numbers are about these.
    started: z.number().int(),
    asOf: z.iso.datetime(),
    // Only chats with a visitor message enter the service rates.
    withVisitor: z.number().int(),
    noReplyClosed: z.number().int(),
    automated: z.number().int(),
    // Of those, the ones an outbound message started, not the visitor.
    startedByTeam: z.number().int(),
    // Of those, the ones closed now.
    closed: z.number().int(),
    // Of those, the ones with an operator's reply.
    answered: z.number().int(),
    firstReply: z.object({ medianSeconds, p90Seconds: z.number().nullable(), fast }),
    // The same numbers for a period of the same length just before, to compare with.
    previous: z.object({
      withVisitor: z.number().int(),
      started: z.number().int(),
      firstReply: z.object({ medianSeconds, fast }),
    }),
    // One entry per day of the period, oldest first, in the given time zone.
    perDay: z.array(z.object({ date: z.string(), conversations: z.number().int() })),
    // By who sent the first reply, most first: an operator, an API key, or a deleted operator.
    repliers: z.array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("operator"),
          operatorId: z.string(),
          name: z.string(),
          conversations: z.number().int(),
        }),
        z.object({
          kind: z.literal("api_key"),
          apiKeyId: z.string(),
          name: z.string(),
          conversations: z.number().int(),
        }),
        z.object({ kind: z.literal("former"), conversations: z.number().int() }),
      ]),
    ),
    // How visitors rated them, each by its newest rating.
    ratings: z.object({ good: z.number().int(), bad: z.number().int() }),
    // Conversations started, by weekday (Monday first) and hour, in the given time zone.
    hours: z.array(z.array(z.number().int()).length(24)).length(7),
    // Conversations started, by each label they have now, most first. Labels on none are left out.
    labels: z.array(
      z.object({
        labelId: z.string(),
        name: z.string(),
        color: z.enum(LABEL_COLORS),
        conversations: z.number().int(),
      }),
    ),
  })
  .openapi("Analytics");

export type AnalyticsResult = z.infer<typeof Analytics>;

/** The period and the time zone: the route's query, and MCP's `get_analytics` arguments. */
export const AnalyticsQuery = periodQuery(PERIODS, 30);

const analyticsRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{workspaceId}/analytics`,
  security: SESSION_OR_KEY,
  summary: "Support numbers for the last 7, 30 or 90 days",
  description:
    "Computed from the stored conversations and messages, for any member. A period runs from the start of the day, `days - 1` days ago, in `tz`, to now. Every number is about the conversations that started in it: a conversation's first reply time runs from the visitor's first message to the next reply from an operator or an API key, and `startedByTeam` counts those that an outbound message started, and `repliers` counts conversations by who sent that reply, and `fast` counts those whose first reply came within 5 minutes. `withVisitor` is the denominator for first reply rates. `noReplyClosed` counts closed chats with a visitor message but no first reply. `automated` counts first replies by API keys. `labels` counts them by the labels they have now. `previous` gives `started` and the first reply numbers for a period of the same length just before, which ends `days` days ago. A welcome chat on Dinghy Cloud counts nowhere.",
  request: {
    params: workspaceParams,
    query: AnalyticsQuery,
  },
  responses: {
    ...KEY_LIMITED,
    200: {
      description: "The numbers",
      content: {
        "application/json": {
          schema: Analytics,
          example: {
            days: 7,
            timeZone: "Europe/Paris",
            started: 12,
            asOf: "2026-11-08T12:00:00Z",
            withVisitor: 12,
            noReplyClosed: 0,
            automated: 0,
            startedByTeam: 2,
            closed: 9,
            answered: 11,
            firstReply: { medianSeconds: 140, p90Seconds: 1260, fast: 8 },
            previous: { withVisitor: 9, started: 9, firstReply: { medianSeconds: 180, fast: 5 } },
            perDay: [{ date: "2026-11-02", conversations: 3 }],
            repliers: [
              {
                kind: "operator",
                operatorId: "7a3e5b20-9c1d-4f6a-b8e2-4d0f1c9a6b53",
                name: "Sam",
                conversations: 11,
              },
            ],
            ratings: { good: 6, bad: 1 },
            hours: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0)),
            labels: [
              {
                labelId: "9b1f4c2e-6d3a-4e8b-a7c5-2f0d1e3b4a69",
                name: "Billing",
                color: "blue",
                conversations: 4,
              },
            ],
          },
        },
      },
    },
    ...MEMBER_ERRORS,
    ...INVALID,
  },
});

/** How many started in a period, how many got a reply within 5 minutes, and the median wait. */
interface PeriodRow {
  withVisitor: number;
  started: number;
  fast: number;
  median: number | null;
}

const periodNumbers = (period: PeriodRow | null) => ({
  withVisitor: period?.withVisitor ?? 0,
  started: period?.started ?? 0,
  firstReply: { medianSeconds: period?.median ?? null, fast: period?.fast ?? 0 },
});

type Replier = AnalyticsResult["repliers"][number];
interface ReplierRow {
  operatorId: string | null;
  apiKeyId: string | null;
  conversations: number;
}

/** Names each replier. A deleted operator's conversations add up in one `former` entry. */
async function nameRepliers(
  tx: Transaction,
  workspaceId: string,
  rows: ReplierRow[],
): Promise<Replier[]> {
  const authors = await messageAuthors(
    tx,
    workspaceId,
    rows.map((one) => ({ authorOperatorId: one.operatorId, authorApiKeyId: one.apiKeyId })),
  );
  const named: Replier[] = [];
  let former = 0;
  for (const { operatorId, apiKeyId, conversations } of rows) {
    const author = authors.get(operatorId ?? apiKeyId ?? "");
    if (author === undefined || author.isDeleted) former += conversations;
    else if (operatorId !== null) {
      named.push({ kind: "operator", operatorId, name: author.name, conversations });
    } else if (apiKeyId !== null) {
      named.push({ kind: "api_key", apiKeyId, name: author.name, conversations });
    }
  }
  if (former > 0) named.push({ kind: "former", conversations: former });
  return named.sort((one, other) => other.conversations - one.conversations);
}

interface Row extends Record<string, unknown> {
  current: PeriodRow | null;
  previous: PeriodRow | null;
  by_team: number;
  no_reply_closed: number;
  automated: number;
  closed: number;
  answered: number;
  p90: number | null;
  per_day: { date: string; conversations: number }[];
  repliers: ReplierRow[];
  ratings: AnalyticsResult["ratings"];
  hours: { dow: number; hour: number; conversations: number }[];
  labels: AnalyticsResult["labels"];
}

/**
 * Each conversation started since `since`, with its first reply: how long it waited, in seconds,
 * and who sent it. A conversation that the team started waits from the visitor's first message, and
 * has a null wait until a reply follows it, as does one with no reply yet. The welcome chat and a
 * bot's test visitor's chats are not ones.
 */
const firstReplies = (workspaceId: string, since: SQL) => sql`
  SELECT c.id, c.visitor_id, c.status, (c.started_by = 'visitor' OR asked.seq IS NOT NULL) AS has_visitor, c.created_at, c.started_by = 'team' AS by_team,
         extract(epoch FROM reply.created_at - coalesce(asked.created_at, c.created_at)) AS wait,
         reply.author_operator_id AS operator_id,
         reply.author_api_key_id AS api_key_id
  FROM conversation AS c
  LEFT JOIN LATERAL (
    SELECT m.seq, m.created_at FROM message AS m
    WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
      AND m.author_visitor_id IS NOT NULL AND ${isChat(sql`m.kind`)}
    ORDER BY m.seq LIMIT 1
  ) AS asked ON c.started_by = 'team'
  LEFT JOIN LATERAL (
    SELECT m.created_at, m.author_operator_id, m.author_api_key_id FROM message AS m
    WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
      AND (c.started_by = 'visitor' OR m.seq > asked.seq)
      AND m.author_visitor_id IS NULL AND ${isChat(sql`m.kind`)}
    ORDER BY m.seq LIMIT 1
  ) AS reply ON true
  WHERE c.workspace_id = ${workspaceId} AND c.created_at >= ${since}
    AND ${countedConversation(sql`c`)}`;

/** The median first reply time over the last `days`, as Analytics shows it. Null with no reply. */
export async function medianFirstReplySeconds(
  tx: Transaction,
  workspaceId: string,
  days: number,
): Promise<number | null> {
  const result = await tx.execute<{ median: number | null }>(sql`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY wait) AS median
    FROM (${firstReplies(workspaceId, sql`now() - make_interval(days => ${days}::int)`)}) AS f`);
  return result.rows[0]?.median ?? null;
}

/** One statement, so every number reads the same rows. The periods end at `now`. */
export async function readAnalytics(
  tx: Transaction,
  workspaceId: string,
  { days, timeZone, now }: { days: number; timeZone: string; now: Date },
): Promise<AnalyticsResult> {
  const result = await tx.execute<Row>(sql`
    WITH ${periodBounds(days, timeZone, now)}, replies AS MATERIALIZED (
      SELECT f.*, (f.created_at AT TIME ZONE ${timeZone}) AS local_at,
             f.created_at >= bounds.since AS is_current
      FROM (${firstReplies(workspaceId, sql`(SELECT previous_since FROM bounds)`)}) AS f, bounds
      WHERE (f.created_at >= bounds.since OR f.created_at < bounds.previous_until) AND f.created_at <= (SELECT now FROM clock)
    ), started AS (
      SELECT * FROM replies WHERE is_current
    ), periods AS (
      SELECT is_current,
             json_build_object(
               'started', count(*)::int,
               'withVisitor', count(*) FILTER (WHERE has_visitor)::int,
               'fast', count(*) FILTER (WHERE wait <= ${FAST_REPLY_SECONDS})::int,
               'median', percentile_cont(0.5) WITHIN GROUP (ORDER BY wait)) AS numbers
      FROM replies GROUP BY is_current
    )
    SELECT
      (SELECT numbers FROM periods WHERE is_current) AS current,
      (SELECT numbers FROM periods WHERE NOT is_current) AS previous,
      (SELECT count(*) FROM started WHERE by_team)::int AS by_team,
      (SELECT count(*) FROM started WHERE has_visitor AND wait IS NULL AND status = 'closed')::int AS no_reply_closed,
      (SELECT count(*) FROM started WHERE api_key_id IS NOT NULL)::int AS automated,
      (SELECT count(*) FROM started WHERE status = 'closed')::int AS closed,
      (SELECT count(wait) FROM started)::int AS answered,
      (SELECT percentile_cont(0.9) WITHIN GROUP (ORDER BY wait) FROM started) AS p90,
      (SELECT json_agg(json_build_object('date', to_char(g.day, 'YYYY-MM-DD'),
                                         'conversations', g.n) ORDER BY g.day)
         FROM (SELECT d.day, count(s.local_at)::int AS n
               FROM bounds, local_today,
                    generate_series(bounds.first_day, local_today.day, interval '1 day') AS d(day)
               LEFT JOIN started AS s ON s.local_at::date = d.day::date
               GROUP BY d.day) AS g) AS per_day,
      (SELECT coalesce(json_agg(json_build_object('operatorId', r.operator_id,
                                                  'apiKeyId', r.api_key_id,
                                                  'conversations', r.n)
                                ORDER BY r.n DESC, r.operator_id, r.api_key_id), '[]')
         FROM (SELECT operator_id, api_key_id, count(*)::int AS n FROM started
               WHERE wait IS NOT NULL GROUP BY operator_id, api_key_id) AS r) AS repliers,
      (SELECT json_build_object('good', count(*) FILTER (WHERE rated.rating = 'good'),
                                'bad', count(*) FILTER (WHERE rated.rating = 'bad'))
         FROM started AS s
         JOIN LATERAL (
           SELECT m.metadata->>'rating' AS rating FROM message AS m
           WHERE m.workspace_id = ${workspaceId} AND m.conversation_id = s.id AND m.metadata ? 'rating'
           ORDER BY m.seq DESC LIMIT 1
         ) AS rated ON true) AS ratings,
      (SELECT coalesce(json_agg(json_build_object('dow', h.dow, 'hour', h.hour,
                                                  'conversations', h.n)), '[]')
         FROM (SELECT extract(isodow FROM local_at)::int AS dow,
                      extract(hour FROM local_at)::int AS hour, count(*)::int AS n
               FROM started GROUP BY 1, 2) AS h) AS hours,
      (SELECT coalesce(json_agg(json_build_object('labelId', l.id, 'name', l.name,
                                                  'color', l.color, 'conversations', n.n)
                                ORDER BY n.n DESC, lower(l.name)), '[]')
         FROM (SELECT cl.label_id, count(*)::int AS n FROM started AS s
               JOIN conversation_label AS cl
                 ON cl.workspace_id = ${workspaceId} AND cl.conversation_id = s.id
               GROUP BY cl.label_id) AS n
         JOIN label AS l ON l.workspace_id = ${workspaceId} AND l.id = n.label_id) AS labels`);
  const row = result.rows[0];
  if (row === undefined) throw new Error("The analytics query returned no row");
  const hours = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const cell of row.hours) {
    const day = hours[cell.dow - 1];
    if (day !== undefined) day[cell.hour] = cell.conversations;
  }
  const current = periodNumbers(row.current);
  return {
    days,
    timeZone,
    asOf: now.toISOString(),
    withVisitor: current.withVisitor,
    noReplyClosed: row.no_reply_closed,
    automated: row.automated,
    started: current.started,
    startedByTeam: row.by_team,
    closed: row.closed,
    answered: row.answered,
    firstReply: { ...current.firstReply, p90Seconds: row.p90 },
    previous: periodNumbers(row.previous),
    perDay: row.per_day,
    repliers: await nameRepliers(tx, workspaceId, row.repliers),
    ratings: row.ratings,
    hours,
    labels: row.labels,
  };
}

/** The numbers as the Analytics page shows them, or null when Postgres does not know the zone. */
export function analyticsFor(
  db: Database,
  workspaceId: string,
  { days, tz }: z.output<typeof AnalyticsQuery>,
  signal?: AbortSignal,
): Promise<AnalyticsResult | null> {
  return readInZone(
    db,
    workspaceId,
    (tx) => readAnalytics(tx, workspaceId, { days, timeZone: tz, now: new Date() }),
    signal,
  );
}

const REPORT_PAGE_SIZE = 50;
const reportQuery = AnalyticsQuery.extend({
  asOf: z.iso.datetime().optional(),
  group: z.enum([
    "started",
    "answered",
    "fast",
    "closed",
    "noReply",
    "noReplyOpen",
    "noReplyClosed",
    "outreach",
    "campaign",
  ]),
  campaignId: z.uuid().optional(),
  offset: z.coerce.number().int().nonnegative().max(2147483647).default(0),
}).refine((q) => (q.group === "campaign" ? q.campaignId !== undefined : q.asOf !== undefined));

const reportRoute = createRoute({
  method: "get",
  path: `${PREFIX}/{workspaceId}/analytics/conversations`,
  security: SESSION,
  summary: "Inspect conversations behind a support outcome or a campaign's replies",
  description:
    "Use the report's days, tz and asOf for support outcomes. Status and replies reflect the latest data. For campaign, supply campaignId for all retained reply conversations.",
  request: { params: workspaceParams, query: reportQuery },
  responses: {
    200: {
      description: "Newest conversations first",
      content: {
        "application/json": {
          schema: z.object({
            rows: z.array(
              z.object({
                id: z.string(),
                visitorId: z.string(),
                name: z.string().nullable(),
                createdAt: z.string(),
                status: z.string(),
              }),
            ),
            more: z.boolean(),
          }),
        },
      },
    },
    ...MEMBER_ERRORS,
    ...INVALID,
  },
});

type ReportRow = {
  id: string;
  visitorId: string;
  name: string | null;
  createdAt: string;
  status: string;
};

async function reportPage(
  tx: Transaction,
  workspaceId: string,
  query: z.output<typeof reportQuery>,
) {
  const { group, days, tz, asOf, campaignId, offset } = query;
  const filters = {
    started: sql`true`,
    answered: sql`wait IS NOT NULL`,
    fast: sql`wait <= ${FAST_REPLY_SECONDS}`,
    closed: sql`status = 'closed'`,
    outreach: sql`NOT has_visitor`,
    noReply: sql`has_visitor AND wait IS NULL`,
    noReplyOpen: sql`has_visitor AND wait IS NULL AND status = 'open'`,
    noReplyClosed: sql`has_visitor AND wait IS NULL AND status = 'closed'`,
  };
  const cohort =
    group === "campaign"
      ? sql`
    SELECT c.id, c.visitor_id, c.created_at, c.status FROM conversation c
    WHERE c.workspace_id = ${workspaceId} AND ${countedConversation(sql`c`)}
    AND EXISTS (SELECT 1 FROM outbound_message o WHERE o.workspace_id = c.workspace_id
      AND o.conversation_id = c.id AND o.campaign_id = ${campaignId} AND o.replied_at IS NOT NULL)`
      : sql`WITH ${periodBounds(days, tz, new Date(asOf ?? ""))}
      SELECT * FROM (${firstReplies(workspaceId, sql`(SELECT since FROM bounds)`)}) f
      WHERE created_at <= (SELECT now FROM clock) AND ${filters[group]}`;
  const { rows } = await tx.execute<ReportRow>(sql`
    SELECT f.id, f.created_at AS "createdAt", f.status, v.id AS "visitorId", coalesce(v.name, v.email, v.user_id) AS name
    FROM (${cohort}) f JOIN visitor v ON v.workspace_id = ${workspaceId} AND v.id = f.visitor_id
    ORDER BY f.created_at DESC, f.id DESC LIMIT ${REPORT_PAGE_SIZE + 1} OFFSET ${offset}`);
  return {
    rows: rows
      .slice(0, REPORT_PAGE_SIZE)
      .map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    more: rows.length > REPORT_PAGE_SIZE,
  };
}

export function registerAnalyticsRoute(app: App, db: Database): void {
  app.openapi(reportRoute, async (c) => {
    const workspaceId = c.get("memberWorkspaceId");
    const page = await readInZone(
      db,
      workspaceId,
      (tx) => reportPage(tx, workspaceId, c.req.valid("query")),
      c.req.raw.signal,
    );
    if (page === null) return c.json(UNKNOWN_ZONE, 400);
    return c.json(page, 200);
  });
  app.openapi(analyticsRoute, async (c) => {
    const numbers = await analyticsFor(
      db,
      c.get("memberWorkspaceId"),
      c.req.valid("query"),
      c.req.raw.signal,
    );
    if (numbers === null) return c.json(UNKNOWN_ZONE, 400);
    return c.json(numbers, 200);
  });
}
