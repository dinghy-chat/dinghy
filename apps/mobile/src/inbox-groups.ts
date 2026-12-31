import type { Conversation } from "./types";

export const INBOX_SCOPES = ["all", "mine", "unassigned", "closed"] as const;
export type InboxScope = (typeof INBOX_SCOPES)[number] | "wait";

export type Group = "needsReply" | "teammates" | "waiting" | "bot" | "snoozed";
const GROUP_ORDER: readonly Group[] = ["needsReply", "teammates", "waiting", "bot", "snoozed"];

/** A follow-up from the visitor does not restart the wait. Older servers only returned the last message. */
export function rowTime(conversation: Conversation): string {
  return conversation.waitingSince ?? conversation.lastMessage?.createdAt ?? conversation.updatedAt;
}

export function isWaiting(conversation: Conversation): boolean {
  return (
    conversation.status === "open" &&
    conversation.snooze === null &&
    conversation.lastMessage?.fromVisitor === true
  );
}

function groupFor(conversation: Conversation, meId: string): Group {
  // Whoever has it, a snoozed conversation waits for nobody.
  if (conversation.snooze !== null) return "snoozed";
  if (conversation.assigneeOperatorId !== null && conversation.assigneeOperatorId !== meId) {
    return "teammates";
  }
  if (isWaiting(conversation)) return "needsReply";
  if (conversation.handler?.kind === "bot") return "bot";
  return "waiting";
}

export function isInScope(conversation: Conversation, scope: InboxScope, meId: string): boolean {
  if (scope === "closed") return conversation.status === "closed";
  if (scope === "wait") return conversation.status === "open";
  if (scope === "mine") return conversation.assigneeOperatorId === meId;
  if (scope === "unassigned") return conversation.assigneeOperatorId === null;
  return true;
}

export type InboxRow =
  | { kind: "header"; group: Group; count: number; isExpanded: boolean }
  | { kind: "conversation"; conversation: Conversation };

/** The Inbox as the flat rows of one list: each group's header, and its rows when it is open. */
export function inboxRows(
  conversations: Conversation[],
  scope: InboxScope,
  meId: string,
  expanded: Record<Group, boolean>,
): InboxRow[] {
  const shown = conversations.filter((conversation) => isInScope(conversation, scope, meId));
  const row = (conversation: Conversation): InboxRow => ({ kind: "conversation", conversation });
  // Longest wait includes teammates, so grouping would hide and reorder the first answers due.
  if (scope === "closed" || scope === "wait") return shown.map(row);
  const time = (conversation: Conversation) => Date.parse(rowTime(conversation));
  return GROUP_ORDER.flatMap((group) => {
    const members = shown.filter((conversation) => groupFor(conversation, meId) === group);
    // Snoozing is rarer than the others, so its header shows only when it holds something.
    if (members.length === 0 && (group === "snoozed" || shown.length === 0)) return [];
    const isExpanded = expanded[group];
    const header: InboxRow = { kind: "header", group, count: members.length, isExpanded };
    if (!isExpanded) return [header];
    // The visitor who waited longest comes first, and everywhere else the newest.
    const sign = group === "needsReply" ? 1 : -1;
    return [header, ...members.sort((a, b) => sign * (time(a) - time(b))).map(row)];
  });
}
