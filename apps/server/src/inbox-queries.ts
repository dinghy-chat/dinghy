import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import {
  type ConversationRow,
  conversationColumns,
  snoozedNow,
  withSnooze,
} from "./conversation-rows.ts";
import {
  alertDelivery,
  automation,
  type CHAT_KINDS,
  conversation,
  conversationLabel,
  conversationRead,
  draftReply,
  message,
  visitor,
} from "./db/schema.ts";
import { type Database, operatorWorkspaces, type Transaction, withWorkspace } from "./db/tenant.ts";
import {
  containing,
  conversationHasTestVisitor,
  isChat,
  joinVisitor,
  previewBody,
} from "./messages.ts";
import { RETENTION_MS } from "./time.ts";

type ChatKind = (typeof CHAT_KINDS)[number];

/** A chat message's kind, for a subquery that `isChat` already filtered. */
const chatKind = () => sql<ChatKind>`${message.kind}`.as("kind");

/** The newest chat message of a conversation, as a list shows it. */
export interface LastMessage {
  body: string | null;
  /** A file that was removed has no body, and only its kind tells it from an image. */
  kind: ChatKind;
  fromVisitor: boolean;
  createdAt: Date;
}

const conversationSubject = sql<string | null>`(
  select nullif(left(btrim(split_part(m.body, chr(10), 1)), 120), '')
  from ${message} as m
  where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
    and m.kind = 'text' and m.deleted_at is null
  order by m.seq limit 1
)`;

const hasReadyDraft = (operatorId: string | null) =>
  operatorId === null
    ? sql<boolean>`false`
    : sql<boolean>`exists (
  select 1 from ${draftReply} as d
  where d.workspace_id = ${conversation}.workspace_id and d.conversation_id = ${conversation}.id
    and d.resolved is null and d.stale_at is null
)`;

export interface ConversationSummary extends ConversationRow {
  waitingSince?: string;
  queueAt?: string;
  hasReadyDraft: boolean;
  subject: string | null;
  lastMessage: LastMessage | null;
  unread: boolean;
}

/**
 * Whether the conversation in the query has a visitor message, or a note that mentions this
 * operator, past their read position. An API key, null here, has no position, so nothing is unread
 * for it. A bot's test visitor is never unread, as it alerts nobody. Any other note is not a
 * message, so it is never unread. The probe walks message_conversation_idx from the position up.
 */
function unreadBy(operatorId: string | null) {
  if (operatorId === null) return sql<boolean>`false`;
  // Aliased, because Drizzle leaves the table off a column when a query has no join.
  return sql<boolean>`not ${conversationHasTestVisitor(sql`${conversation}`)} and exists (
    select 1 from ${message} as m
    where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
      and (m.author_visitor_id is not null or m.kind = 'note' and m.metadata->'mentions' ? ${operatorId})
      and m.deleted_at is null
      and m.seq > coalesce((
        select r.read_seq from ${conversationRead} as r
        where r.workspace_id = ${conversation}.workspace_id and r.conversation_id = ${conversation}.id
          and r.operator_id = ${operatorId}
      ), 0)
  )`;
}

/** Whether one conversation is unread for this operator. False for an API key, as null. */
export async function isUnread(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  operatorId: string | null,
): Promise<boolean> {
  const [row] = await tx
    .select({ unread: unreadBy(operatorId) })
    .from(conversation)
    .where(and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, conversationId)));
  return row?.unread === true;
}

/** Whose conversations a list holds: everyone's, one operator's, or no one's. */
export type AssigneeFilter =
  | { kind: "all" }
  | { kind: "operator"; operatorId: string }
  | { kind: "none" };

/**
 * What a list holds: whose conversations, with a label ID only those with that label, and with
 * `startedByTeam` only those an outbound message started and the visitor has not answered yet.
 */
export interface ListFilter {
  assignee: AssigneeFilter;
  queue?: "personal" | "waiting" | "snoozed" | undefined;
  /** Every listed conversation, with the longest wait for a reply first. Not beside `queue`. */
  longestWaitFirst?: boolean | undefined;
  labelId?: string | undefined;
  startedByTeam?: boolean | undefined;
  /** Only these conversations, for a list that catches up on what changed. */
  ids?: string[] | undefined;
}

/** Started by the team, and the visitor has written nothing in it. */
const startedByTeam = () =>
  sql`(${conversation.startedBy} = 'team' and not exists (
    select 1 from ${message} as m
    where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
      and m.author_visitor_id is not null))`;

/**
 * Only when the filter names a label, so a list without one never reads the labels. `offset 0` has
 * Postgres read the label's conversations once: else it probes them for each conversation it walks,
 * and a label that only old ones carry took 250 ms with 85,000 closed.
 */
function labelCondition(workspaceId: string, labelId: string | undefined) {
  if (labelId === undefined) return undefined;
  return inArray(
    conversation.id,
    sql`(select l.conversation_id from ${conversationLabel} as l
         where l.workspace_id = ${workspaceId} and l.label_id = ${labelId} offset 0)`,
  );
}

function assigneeCondition(assignee: AssigneeFilter) {
  if (assignee.kind === "all") return undefined;
  if (assignee.kind === "none") return isNull(conversation.assigneeOperatorId);
  return eq(conversation.assigneeOperatorId, assignee.operatorId);
}

/**
 * The message `v` that started the visitor's wait. A follow-up from the visitor does not restart
 * it. Read through message_conversation_idx.
 */
function unanswered(row: SQLWrapper, columns: SQL) {
  return sql`select ${columns} from ${message} as v
    where ${chatMessageOf("v", row)} and v.author_visitor_id is not null
      and v.seq > coalesce((
        select r.seq from ${message} as r where ${chatMessageOf("r", row)}
        and r.author_visitor_id is null order by r.seq desc limit 1), -1)
    order by v.seq limit 1`;
}

/** When that message was sent, which the triggers on `message` keep on the conversation. */
const firstUnanswered = (row: SQLWrapper) => sql<string>`${row}.waiting_since`;

/** Far past every wait, in seconds since 1970, so a time counted back from it sorts after them. */
const AFTER_WAITS_SECONDS = 253_000_000_000;

/**
 * One rising time for a list with the longest wait first: when the wait started, then for the
 * conversations that do not wait, a far time that falls as their activity gets newer.
 */
const waitThenActivity = () => sql<string>`case when ${waitsForReply(conversation)}
  then ${firstUnanswered(conversation)}
  else date_trunc('milliseconds', to_timestamp(${sql.raw(String(AFTER_WAITS_SECONDS))} - extract(epoch from ${conversation.updatedAt})))
  end`;

/** Queues use ascending time and ID. Indefinite snoozes sort after every scheduled return. */
export async function listConversations(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
  status: "open" | "closed",
  filter: ListFilter,
  before: { updatedAt: Date; id: string } | undefined,
  limit: number,
): Promise<{ conversations: ConversationSummary[]; hasMore: boolean }> {
  // One index probe per listed conversation, through message_conversation_idx backwards.
  const newest = tx
    .select({
      body: message.body,
      kind: chatKind(),
      metadata: message.metadata,
      authorVisitorId: message.authorVisitorId,
      createdAt: message.createdAt,
    })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isChat(),
        isNull(message.deletedAt),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("newest");
  // The page first, through its status's index, so the joins below read its rows only. Joined
  // in one query, Postgres read the newest message of every conversation with the status, then
  // sorted them: 190 ms for 35,000 closed ones.
  const queue = filter.queue;
  const waiting = queue === "waiting" || queue === "personal";
  const orderTime = waiting
    ? firstUnanswered(conversation)
    : queue === "snoozed"
      ? sql`coalesce(date_trunc('milliseconds', ${conversation.snoozedUntil}), '9999-12-31 23:59:59+00'::timestamptz)`
      : filter.longestWaitFirst === true
        ? waitThenActivity()
        : sql`${conversation.updatedAt}`;
  const rises = queue !== undefined || filter.longestWaitFirst === true;
  const order = rises ? asc : desc;
  const page = tx
    .select({ id: conversation.id, sortAt: orderTime.as("sort_at") })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.status, status),
        assigneeCondition(filter.assignee),
        queue ? eq(conversation.status, "open") : undefined,
        queue === "personal" ? canAnswer(conversation, operatorId) : undefined,
        waiting ? waitsForReply(conversation) : queue === "snoozed" ? snoozedNow() : undefined,
        labelCondition(workspaceId, filter.labelId),
        filter.startedByTeam === true ? startedByTeam() : undefined,
        filter.ids === undefined ? undefined : inArray(conversation.id, filter.ids),
        // A row comparison bounds the index scan, where an OR would not.
        before === undefined
          ? undefined
          : sql`(${orderTime}, ${conversation.id}) ${rises ? sql`>` : sql`<`} (${before.updatedAt.toISOString()}::timestamptz, ${before.id}::uuid)`,
      ),
    )
    .orderBy(order(orderTime), order(conversation.id))
    .limit(limit + 1)
    .as("page");
  const rows = await tx
    .select({
      ...conversationColumns,
      subject: conversationSubject,
      hasReadyDraft: hasReadyDraft(operatorId),
      unread: unreadBy(operatorId),
      sortAt: page.sortAt,
      waitStart: waiting
        ? page.sortAt
        : status === "open" && !queue
          ? sql`case when ${newest.authorVisitorId} is not null and not ${snoozedNow()} then ${firstUnanswered(conversation)} end`
          : sql`null`,
      lastBody: previewBody(newest.body, newest.metadata),
      lastKind: newest.kind,
      lastAuthorVisitorId: newest.authorVisitorId,
      lastCreatedAt: newest.createdAt,
    })
    .from(page)
    .innerJoin(
      conversation,
      and(eq(conversation.workspaceId, workspaceId), eq(conversation.id, page.id)),
    )
    .innerJoin(visitor, joinVisitor())
    .leftJoinLateral(newest, sql`true`)
    // The page's own columns, so the rows keep its index order with no second sort.
    .orderBy(order(page.sortAt), order(page.id));
  return {
    conversations: rows
      .slice(0, limit)
      .map(
        ({
          lastBody,
          lastKind,
          lastAuthorVisitorId,
          lastCreatedAt,
          sortAt,
          waitStart,
          ...row
        }) => ({
          ...withSnooze(row),
          ...(rises && { queueAt: new Date(String(sortAt)).toISOString() }),
          ...(waitStart != null && { waitingSince: new Date(String(waitStart)).toISOString() }),
          lastMessage:
            lastCreatedAt === null || lastKind === null
              ? null
              : {
                  body: lastBody,
                  kind: lastKind,
                  fromVisitor: lastAuthorVisitorId !== null,
                  createdAt: lastCreatedAt,
                },
        }),
      ),
    hasMore: rows.length > limit,
  };
}

/** Open conversations for each assignee filter, across all pages: one scan of the workspace's. */
export interface OpenCounts {
  all: number;
  /** The operator's own. Always 0 for an API key, which has no assignments. */
  mine: number;
  unassigned: number;
}

export async function countOpenByAssignee(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
): Promise<OpenCounts> {
  const result = await tx.execute<{ every: number; mine: number; unassigned: number }>(sql`
    select count(*)::int as every,
           count(*) filter (where assignee_operator_id = ${operatorId}::uuid)::int as mine,
           count(*) filter (where assignee_operator_id is null)::int as unassigned
    from ${conversation}
    where workspace_id = ${workspaceId} and status = 'open'`);
  const row = result.rows[0];
  return { all: row?.every ?? 0, mine: row?.mine ?? 0, unassigned: row?.unassigned ?? 0 };
}

/** A chat message, as `alias`, of the conversation `c` in a statement written by hand. */
function chatMessageOf(alias: string, row: SQLWrapper = sql`c`): SQL {
  const m = sql.identifier(alias);
  return sql`${m}.workspace_id = ${row}.workspace_id and ${m}.conversation_id = ${row}.id
    and ${isChat(sql`${m}.kind`)} and ${m}.deleted_at is null`;
}

/**
 * Whether the conversation `c` waits for a reply: it is open, not snoozed, and its newest chat
 * message is from the visitor. Written as the predicate of conversation_waiting_idx, so a count
 * reads the ones that wait and not every open one.
 */
const waitsForReply = (row: SQLWrapper) =>
  sql`${row}.status = 'open' and ${row}.waiting_since is not null and not ${snoozedNow(row)}`;

/**
 * The wait that this message started, while the team's alert for it still holds: nobody replied, the
 * visitor is not blocked, and the alert stayed on since the wait began. Null once one of them ends.
 */
export async function alertedWait(
  tx: Transaction,
  {
    workspaceId,
    conversationId,
    messageId,
  }: Record<"workspaceId" | "conversationId" | "messageId", string>,
): Promise<{ startedAt: Date; minutes: number } | null> {
  const [row] = await tx
    .select({ startedAt: message.createdAt, minutes: automation.waitAlertMinutes })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .innerJoin(message, and(eq(message.workspaceId, workspaceId), eq(message.id, messageId)))
    .innerJoin(automation, eq(automation.workspaceId, workspaceId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.id, conversationId),
        waitsForReply(conversation),
        sql`(${unanswered(conversation, sql`v.id`)}) = ${messageId}`,
        isNull(visitor.blockedAt),
        gt(message.createdAt, automation.waitAlertSince),
      ),
    );
  return row === undefined || row.minutes === null
    ? null
    : { startedAt: row.startedAt, minutes: row.minutes };
}

/**
 * The visitors who have waited this many minutes for a reply, since `since`, and whom no alert
 * told of yet, the longest wait first. Each has the message that started the wait. With `assignees`,
 * only the conversations of these members and of nobody. A wait older than RETENTION_MS gets no
 * alert: the row of its first one can be pruned by then, and it would go out again.
 */
export async function longWaits(
  tx: Transaction,
  workspaceId: string,
  {
    minutes,
    since,
    assignees,
    limit,
  }: { minutes: number; since: SQL; assignees: string[] | undefined; limit: number },
) {
  const waits = await tx.execute<{
    conversationId: string;
    assignee: string | null;
    messageId: string;
    eventSeq: string;
    startedAt: string;
  }>(sql`
    select c.id as "conversationId", c.assignee_operator_id as assignee,
      started.id as "messageId", started.seq as "eventSeq",
      started.created_at as "startedAt"
    from ${conversation} as c
    join ${visitor} as p on p.workspace_id = c.workspace_id and p.id = c.visitor_id
    cross join lateral (${unanswered(sql`c`, sql`v.id, v.seq, v.created_at`)}) as started
    where c.workspace_id = ${workspaceId} and ${waitsForReply(sql`c`)}
      and not p.is_test and p.blocked_at is null
      ${assignees === undefined ? sql`` : sql`and (c.assignee_operator_id is null or c.assignee_operator_id in ${assignees})`}
      and started.created_at <= now() - make_interval(mins => ${minutes})
      and started.created_at > greatest(${since}, now() - ${RETENTION_MS}::float8 * interval '1 millisecond')
      and not exists (
        select 1 from ${alertDelivery} as d
        where d.workspace_id = c.workspace_id and d.event_seq = started.seq
          and d.channel in ('wait_push', 'wait_email'))
    order by started.seq
    limit ${limit}`);
  return waits.rows.map((row) => ({
    ...row,
    eventSeq: BigInt(row.eventSeq),
    startedAt: new Date(row.startedAt),
  }));
}

const canAnswer = (row: SQLWrapper, operatorId: string | null) =>
  operatorId === null
    ? sql`true`
    : sql`(${row}.assignee_operator_id is null or ${row}.assignee_operator_id = ${operatorId})`;

/**
 * How many open conversations wait for a reply. For an operator, only the ones assigned to them or
 * to no one, as a teammate's are not theirs to answer. An API key, with no assignments, counts them
 * all. It is not a per-operator read state.
 */
export async function countWaiting(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
): Promise<number> {
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count
    from ${conversation} as c
    where c.workspace_id = ${workspaceId} and ${waitsForReply(sql`c`)} and ${canAnswer(sql`c`, operatorId)}`);
  return result.rows[0]?.count ?? 0;
}

/** countWaiting for each workspace of the operator. */
export async function waitingByWorkspace(db: Database, operatorId: string) {
  const memberships = await operatorWorkspaces(db, operatorId);
  return Promise.all(
    memberships.map(async ({ workspaceId }) => ({
      workspaceId,
      waiting: await withWorkspace(db, workspaceId, (tx) =>
        countWaiting(tx, workspaceId, operatorId),
      ),
    })),
  );
}

/**
 * When each of these conversations that waits for a reply started to wait: the visitor's first
 * message since the team's latest one. The ones that do not wait are left out.
 */
export async function waitingSince(tx: Transaction, workspaceId: string, ids: string[]) {
  const waiting = new Map<string, { since: string; assigneeOperatorId: string | null }>();
  if (ids.length === 0) return waiting;
  const result = await tx.execute<{ id: string; since: string; assignee: string | null }>(sql`
    select c.id, c.assignee_operator_id as assignee, ${firstUnanswered(sql`c`)} as since
    from ${conversation} as c
    where c.workspace_id = ${workspaceId} and ${inArray(sql`c.id`, ids)} and ${waitsForReply(sql`c`)}`);
  for (const { id, since, assignee } of result.rows)
    waiting.set(id, { since: new Date(since).toISOString(), assigneeOperatorId: assignee });
  return waiting;
}

/**
 * How long until the workspace's next timed snooze ends, by the database's clock, or null with none.
 * A snooze ends with no event, so a client loads the list again then. Only an open conversation has
 * a snooze, which the conversation_snooze check holds, so conversation_snooze_end_idx serves this.
 */
export async function nextSnoozeEndMs(
  tx: Transaction,
  workspaceId: string,
): Promise<number | null> {
  const result = await tx.execute<{ ms: number | null }>(sql`
    select ceil(extract(epoch from min(snoozed_until) - now()) * 1000)::float8 as ms
    from ${conversation}
    where workspace_id = ${workspaceId} and snoozed_until > now()`);
  return result.rows[0]?.ms ?? null;
}

/**
 * Conversations, open and closed, whose visitor's name, email or user ID, or one of whose messages,
 * holds the text, newest activity first. A match in a message becomes the preview, and
 * `matchCount` counts the messages and notes that hold it.
 */
export async function searchConversations(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
  text: string,
  limit: number,
): Promise<(ConversationSummary & { matchCount: number })[]> {
  const pattern = containing(text);
  // The matches first, so the previews below are read for one page of them only. The functions
  // read the trigram indexes, which a query under row-level security cannot use for ILIKE.
  const ofVisitors = sql`(select visitor_search_ids(${pattern}))`;
  const inMessages = sql`(select message_search_conversations(${pattern}))`;
  const matched = tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        or(inArray(conversation.visitorId, ofVisitors), inArray(conversation.id, inMessages)),
      ),
    )
    .orderBy(desc(conversation.updatedAt), desc(conversation.id))
    .limit(limit);
  // The newest matching message of each conversation. A note matches the search, but the preview
  // shows chat only.
  const hit = tx
    .select({ body: message.body })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isChat(),
        ilike(message.body, pattern),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("hit");
  const hits = tx
    .select({ count: sql<number>`count(*)::int`.as("count") })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isNull(message.deletedAt),
        ilike(message.body, pattern),
      ),
    )
    .as("hits");
  const newest = tx
    .select({
      body: message.body,
      kind: chatKind(),
      metadata: message.metadata,
      authorVisitorId: message.authorVisitorId,
      createdAt: message.createdAt,
    })
    .from(message)
    .where(
      and(
        eq(message.workspaceId, workspaceId),
        eq(message.conversationId, conversation.id),
        isChat(),
        isNull(message.deletedAt),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("newest");
  const rows = await tx
    .select({
      ...conversationColumns,
      subject: conversationSubject,
      hasReadyDraft: hasReadyDraft(operatorId),
      unread: unreadBy(operatorId),
      hitBody: hit.body,
      matchCount: hits.count,
      lastBody: previewBody(newest.body, newest.metadata),
      lastKind: newest.kind,
      lastAuthorVisitorId: newest.authorVisitorId,
      lastCreatedAt: newest.createdAt,
    })
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .leftJoinLateral(hit, sql`true`)
    .innerJoinLateral(hits, sql`true`)
    .leftJoinLateral(newest, sql`true`)
    .where(and(eq(conversation.workspaceId, workspaceId), inArray(conversation.id, matched)))
    .orderBy(desc(conversation.updatedAt), desc(conversation.id));
  // The matching message's text is the preview. Who wrote last and when still come from the
  // newest message, so a conversation shows as waiting only when the visitor wrote last.
  return rows.map(
    ({ hitBody, lastBody, lastKind, lastAuthorVisitorId, lastCreatedAt, ...row }) => ({
      ...withSnooze(row),
      lastMessage:
        lastCreatedAt === null || lastKind === null
          ? null
          : {
              body: hitBody ?? lastBody,
              kind: hitBody === null ? lastKind : "text",
              fromVisitor: lastAuthorVisitorId !== null,
              createdAt: lastCreatedAt,
            },
    }),
  );
}
