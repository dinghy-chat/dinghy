import { mergeMessages } from "../../operator/src/message-history.ts";
import type { Message, OlderPage, Thread, ThreadUpdate } from "./types";

/** The newest messages of a conversation that the phone keeps, so a long one stays quick to save. */
export const SAVED_MESSAGES = 200;
/** Attachment addresses expire after 15 minutes, so a copy older than this gets new ones. */
const THREAD_RENEW_MS = 10 * 60_000;

export const needsRenewal = ({ refreshedAt }: Thread) =>
  refreshedAt === undefined || Date.now() - refreshedAt >= THREAD_RENEW_MS;

/** Without its cursor, a thread still shows, and its next load starts again at the newest page. */
export function withoutCursor(thread: Thread): Thread {
  const { sync: _sync, ...rest } = thread;
  return rest;
}

/** The end of a thread, with the cursor that keeps it up to date and a gap only above it. */
export const savedThread = (thread: Thread): Thread =>
  thread.messages.length <= SAVED_MESSAGES
    ? thread
    : { ...thread, messages: thread.messages.slice(-SAVED_MESSAGES), hasMore: true };

/** The copy that shows as a conversation opens. After a while away, a new page beats every change since. */
export function reopenedThread(thread: Thread): Thread {
  const kept = savedThread(thread);
  return needsRenewal(kept) ? withoutCursor(kept) : kept;
}

/** Whether a message is above the loaded ones. It shows only with its page, never above a gap. */
export function isUnloaded(thread: Thread, message: Message): boolean {
  const oldest = thread.messages[0];
  return thread.hasMore && oldest !== undefined && BigInt(message.seq) < BigInt(oldest.seq);
}

/** A conversation without a subject takes the first words in it, once its first message is here. */
function withSubject(thread: Thread): Thread {
  if (thread.hasMore) return thread;
  const first = thread.messages.find((message) => !message.deleted && message.kind === "text");
  const subject =
    thread.conversation.subject ?? first?.body?.split("\n", 1)[0]?.trim().slice(0, 120) ?? null;
  return { ...thread, conversation: { ...thread.conversation, subject } };
}

export function withUpdate(current: Thread | undefined, update: ThreadUpdate): Thread {
  const { startsOver, ...page } = update;
  if (startsOver || current === undefined) {
    return withSubject({ ...page, messages: mergeMessages([], page.messages) });
  }
  return withSubject({
    ...page,
    refreshedAt: current.refreshedAt,
    messages: mergeMessages(
      current.messages,
      page.messages.filter((message) => !isUnloaded(current, message)),
    ),
    hasMore: current.hasMore,
  });
}

/** Adds a page of older messages. What changed while it was on its way is newer than the page. */
export function withOlder(
  current: Thread,
  page: OlderPage,
  changes: ReadonlyMap<string, Message>,
): Thread {
  return withSubject({
    ...current,
    messages: mergeMessages(
      current.messages,
      page.messages.map((message) => changes.get(message.id) ?? message),
    ),
    hasMore: page.hasMore,
  });
}
