import type { Transaction } from "./db/tenant.ts";
import {
  countOpenByAssignee,
  countWaiting,
  type ListFilter,
  listConversations,
  nextSnoozeEndMs,
} from "./inbox-queries.ts";
import { formatCursor, listWorkspaceEvents, parseCursor } from "./messages.ts";

const MAX_CHANGES = 100;

/** Read the cursor first. A concurrent change can then appear twice but cannot fall in a gap. */
async function listChanges(tx: Transaction, workspaceId: string, after: string) {
  const cursor = after === "0" ? undefined : parseCursor(after);
  const changes = await listWorkspaceEvents(tx, workspaceId, cursor, MAX_CHANGES);
  if (changes.hasMore) {
    // A long absence costs one fresh list, without walking the entire event history.
    const current = await listWorkspaceEvents(tx, workspaceId, undefined, MAX_CHANGES);
    return { cursor: formatCursor(current.cursor), changed: null };
  }
  const changed = new Set<string>();
  const position = formatCursor(changes.cursor);
  if (!cursor || changes.resync) return { cursor: position, changed: null };
  for (const event of changes.events) {
    // Workspace changes and moderation can affect more than the named conversation.
    if (!event.conversationId || event.kind === "conversation.moderated")
      return { cursor: position, changed: null };
    changed.add(event.conversationId);
  }
  return { cursor: position, changed };
}

export async function inboxPage(
  tx: Transaction,
  workspaceId: string,
  operatorId: string | null,
  status: "open" | "closed",
  filter: ListFilter,
  before: { updatedAt: Date; id: string } | undefined,
  limit: number,
  changesAfter?: string,
  changedOnly = false,
) {
  const changes =
    changesAfter === undefined || before ? null : await listChanges(tx, workspaceId, changesAfter);
  // More changes than a page holds cost less as the page itself.
  const changed =
    changedOnly && changes?.changed && changes.changed.size <= limit
      ? [...changes.changed]
      : undefined;
  const listed = await listConversations(
    tx,
    workspaceId,
    operatorId,
    status,
    { ...filter, ids: changed },
    before,
    limit,
  );
  // Only the client knows how far it scrolled. If one change falls outside this page,
  // have it recheck the older pages it requested, including any removed rows.
  for (const row of listed.conversations) changes?.changed?.delete(row.id);
  return {
    ...listed,
    ...(changes && {
      sync: {
        cursor: changes.cursor,
        refreshOlder: changed === undefined && changes.changed?.size !== 0,
        // A changed conversation with no row here is not in the list, or no longer.
        ...(changed && { changed }),
      },
    }),
    waiting: await countWaiting(tx, workspaceId, operatorId),
    snoozeEndsInMs: await nextSnoozeEndMs(tx, workspaceId),
    openBy: await countOpenByAssignee(tx, workspaceId, operatorId),
  };
}
