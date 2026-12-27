import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { ConversationRow } from "./conversation-rows.ts";
import {
  type CHAT_KINDS,
  conversation,
  conversationRead,
  draftReply,
  message,
} from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";
import { conversationHasTestVisitor, isChat } from "./messages.ts";

type ChatKind = (typeof CHAT_KINDS)[number];

/** A chat message's kind, for a subquery that `isChat` already filtered. */
const chatKind = () => sql<ChatKind>`${message.kind}`.as("kind");

export function newestMessage(tx: Transaction, workspaceId: string) {
  // One index probe per listed conversation, through message_conversation_idx backwards.
  return tx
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
}

/** The newest chat message of a conversation, as a list shows it. */
export interface LastMessage {
  body: string | null;
  /** A file that was removed has no body, and only its kind tells it from an image. */
  kind: ChatKind;
  fromVisitor: boolean;
  createdAt: Date;
}

export const conversationSubject = sql<string | null>`(
  select nullif(left(btrim(split_part(m.body, chr(10), 1)), 120), '')
  from ${message} as m
  where m.workspace_id = ${conversation}.workspace_id and m.conversation_id = ${conversation}.id
    and m.kind = 'text' and m.deleted_at is null
  order by m.seq limit 1
)`;

export const hasReadyDraft = (operatorId: string | null) =>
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
export function unreadBy(operatorId: string | null) {
  if (operatorId === null) return sql<boolean>`false`;
  // Qualify the outer conversation so the subqueries use its workspace and ID.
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
