import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { message, workspace } from "./db/schema.ts";
import type { Transaction } from "./db/tenant.ts";
import { type Cursor, formatCursor, messageColumns, stored } from "./messages.ts";

export type HistoryPosition =
  | { after: bigint }
  | { before: bigint | null }
  | { changesAfter: Cursor | null };

/** Read the newest page or changes with a cursor. Ordinary history only needs the message query. */
export async function listConversationMessages(
  tx: Transaction,
  workspaceId: string,
  conversationId: string,
  from: HistoryPosition,
  limit: number,
) {
  const backward = "before" in from;
  const newest = backward && from.before === null;
  const byChange = "changesAfter" in from;
  // Read the cursor first. A concurrent write may appear twice but cannot fall in a gap.
  const [feed] =
    newest || byChange
      ? await tx
          .select({ generation: workspace.feedGeneration, seq: workspace.eventSeq })
          .from(workspace)
          .where(eq(workspace.id, workspaceId))
      : [];
  const cursor = byChange ? from.changesAfter : null;
  const resync = cursor !== null && cursor.generation !== feed?.generation;
  const after = "after" in from ? from.after : cursor && !resync ? cursor.seq : 0n;
  // An edit moves the message in the change feed only. Older pages always use display order.
  const position = byChange
    ? sql<bigint>`coalesce(${message.changedSeq}, ${message.seq})`
    : sql<bigint>`${message.seq}`;
  const bound = backward
    ? from.before === null
      ? undefined
      : lt(message.seq, from.before)
    : gt(position, after);
  const rows = await tx
    .select(messageColumns)
    .from(message)
    .where(
      and(eq(message.workspaceId, workspaceId), eq(message.conversationId, conversationId), bound),
    )
    .orderBy(backward ? desc(message.seq) : asc(position))
    .limit(limit + 1);
  const messages = rows.slice(0, limit).map(stored);
  if (backward) messages.reverse();
  const sync =
    feed === undefined
      ? undefined
      : {
          cursor: formatCursor({
            generation: feed.generation,
            seq: newest ? feed.seq : (messages.at(-1)?.changeSeq ?? after),
          }),
          resync,
        };
  return { messages, hasMore: rows.length > limit, sync };
}
