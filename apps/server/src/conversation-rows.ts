import { and, eq, inArray, type SQLWrapper, sql } from "drizzle-orm";
import type { Locale } from "../../../packages/widget/src/shared.ts";
import { conversation, visitor } from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";
import { joinVisitor, type Snooze } from "./messages.ts";

export interface ConversationRow {
  id: string;
  status: "open" | "closed";
  updatedAt: Date;
  assigneeOperatorId: string | null;
  startedPage: string | null;
  /** `team` when an outbound message started it. */
  startedBy: "visitor" | "team";
  welcome: boolean;
  visitorId: string;
  visitorBlockedAt: Date | null;
  visitorEmail: string | null;
  visitorUserId: string | null;
  visitorName: string | null;
  visitorAttributes: unknown;
  visitorPageContext: unknown;
  visitorDevice: string | null;
  visitorLastPage: string | null;
  visitorLastSeenAt: Date | null;
  visitorCountry: string | null;
  visitorTimeZone: string | null;
  visitorLocale: Locale | null;
  /** A test visitor, made by a bot's simulated message. */
  visitorIsTest: boolean;
  /** Since when a person handles it, so bots stay quiet. */
  humanSince: Date | null;
  /** The assignee's name, for the handler. */
  assigneeName: string | null;
  /** The key that took part last, whoever handles it now, or null when none did. */
  botKey: KeyName | null;
  /** Null unless it is snoozed now. */
  snooze: Snooze | null;
  /** Its labels' IDs. */
  labelIds: string[];
}

/** A key's ID and name. */
interface KeyName {
  id: string;
  name: string;
}

/** The assignee's name, read in the same statement as each listed row. */
const assigneeName = sql<string | null>`(
  select o.name from operator as o where o.id = "conversation"."assignee_operator_id")`;

/**
 * The key that wrote the conversation's newest message, draft or note, or handed it off. A note is a
 * message, so one probe reads both. Read in the same statement as each listed row, with one backward
 * index probe per table and no sort.
 */
const botKey = sql<KeyName | null>`(
  select json_build_object('id', k.id, 'name', k.name) from api_key as k
  where k.workspace_id = "conversation"."workspace_id" and k.id = coalesce((
    select case greatest(by_message.at, by_draft.at)
      when by_message.at then by_message.key_id
      when by_draft.at then by_draft.key_id end
    from (select 1) as one
    left join lateral (
      select m.author_api_key_id as key_id, m.created_at as at from message as m
      where m.workspace_id = "conversation"."workspace_id" and m.conversation_id = "conversation"."id"
        and m.author_api_key_id is not null
      order by m.seq desc limit 1) as by_message on true
    left join lateral (
      select d.api_key_id as key_id, d.created_at as at from draft_reply as d
      where d.workspace_id = "conversation"."workspace_id" and d.conversation_id = "conversation"."id"
      order by d.created_at desc limit 1) as by_draft on true
  ), "conversation"."handoff_by_api_key_id"))`;

/**
 * Whether a conversation is snoozed now: an operator snoozed it and its time, if any, has not come.
 * A visitor message, a close and a reopen clear the snooze, so only the time is read here. `row` names
 * the conversation in a statement written by hand, such as sql`c`.
 */
export const snoozedNow = (row: SQLWrapper = conversation) =>
  sql<boolean>`(${row}.snoozed_at is not null and (${row}.snoozed_until is null or ${row}.snoozed_until > now()))`;

/**
 * The conversation's labels, read in the same statement as each listed row. The primary key's order,
 * so the probe needs no sort.
 */
const labelIds = sql<string[]>`array(
  select l.label_id from conversation_label as l
  where l.workspace_id = "conversation"."workspace_id" and l.conversation_id = "conversation"."id"
  order by l.label_id)`;

export const conversationColumns = {
  id: conversation.id,
  status: conversation.status,
  updatedAt: conversation.updatedAt,
  assigneeOperatorId: conversation.assigneeOperatorId,
  startedPage: conversation.startedPage,
  startedBy: conversation.startedBy,
  welcome: conversation.welcome,
  visitorId: conversation.visitorId,
  visitorBlockedAt: visitor.blockedAt,
  visitorEmail: visitor.email,
  visitorUserId: visitor.userId,
  visitorName: visitor.name,
  visitorAttributes: visitor.attributes,
  visitorPageContext: visitor.pageContext,
  visitorDevice: visitor.device,
  visitorLastPage: visitor.lastPage,
  visitorLastSeenAt: visitor.lastSeenAt,
  visitorCountry: visitor.country,
  visitorTimeZone: visitor.timeZone,
  visitorLocale: visitor.locale,
  visitorIsTest: visitor.isTest,
  humanSince: conversation.humanSince,
  assigneeName,
  botKey,
  snoozed: snoozedNow(),
  snoozedUntil: conversation.snoozedUntil,
  labelIds,
};

/** A row with its snooze as one value, so an ended snooze's time never reads as a snooze. */
export function withSnooze<Row extends { snoozed: boolean; snoozedUntil: Date | null }>({
  snoozed,
  snoozedUntil,
  ...row
}: Row) {
  return { ...row, snooze: snoozed ? { until: snoozedUntil } : null };
}

export async function findConversation(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
): Promise<ConversationRow | null> {
  return (await findConversations(tx, workspaceId, [conversationId])).get(conversationId) ?? null;
}

/** The conversations of these IDs that exist, by ID, in one query. */
export async function findConversations(
  tx: Transaction,
  workspaceId: string,
  conversationIds: string[],
): Promise<Map<string, ConversationRow>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await tx
    .select(conversationColumns)
    .from(conversation)
    .innerJoin(visitor, joinVisitor())
    .where(
      and(eq(conversation.workspaceId, workspaceId), inArray(conversation.id, conversationIds)),
    );
  return new Map(rows.map((row) => [row.id, withSnooze(row)]));
}
