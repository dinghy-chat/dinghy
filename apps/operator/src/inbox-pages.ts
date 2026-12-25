/** The web and phone inboxes use the same ordering and continuation keys. */
type Row = { id: string; updatedAt: string; queueAt?: string };
export type ListPosition = { before: Row } | { changesAfter: string; changedOnly?: boolean };

export interface InboxPage<T> {
  conversations: T[];
  hasMore: boolean;
  waiting: number;
  openBy: { all: number; mine: number; unassigned: number };
  snoozeEndsInMs: number | null;
  /** `changed` answers `changedOnly`: each conversation that changed, listed here or not. */
  sync?: { cursor: string; refreshOlder: boolean; changed?: string[] };
}

export interface InboxSnapshot<T> extends InboxPage<T> {
  checkOlderAt: number;
}

// Read marks on a second device have no event. Bound how long a kept row can keep its dot.
const CHECK_OLDER_MS = 2 * 60_000;
/** How much of a page may be missing, after closes, before a refresh fills the list up again. */
const MISSING_PART = 1 / 5;

export function listQuery(limit: number, position: ListPosition) {
  const query = new URLSearchParams({ limit: String(limit) });
  if ("before" in position) {
    query.set("beforeUpdatedAt", position.before.queueAt ?? position.before.updatedAt);
    query.set("beforeId", position.before.id);
  } else {
    query.set("changesAfter", position.changesAfter);
    if (position.changedOnly) query.set("changedOnly", "true");
  }
  return query;
}

type ReadPage<T> = (position: ListPosition) => Promise<InboxPage<T>>;

/** Loads are serialized. Only a local read can change a row while this request is in flight. */
export function preserveReads<T extends Row & { unread: boolean }>(
  start: InboxSnapshot<T> | null,
  current: InboxSnapshot<T> | null,
  response: InboxSnapshot<T>,
) {
  if (!start || !current || start === current) return response;
  const read = new Map<string, string>();
  for (const [index, row] of current.conversations.entries()) {
    if (!row.unread && row !== start.conversations[index]) read.set(row.id, row.updatedAt);
  }
  return {
    ...response,
    conversations: response.conversations.map((row) =>
      row.unread && read.get(row.id) === row.updatedAt ? { ...row, unread: false } : row,
    ),
  };
}

/** Preserve the first page's cursor and counts, even when a write lands between pages. */
export async function nextInboxPage<T extends Row>(current: InboxSnapshot<T>, read: ReadPage<T>) {
  const before = current.conversations.at(-1);
  if (!current.hasMore || !before) return current;
  const page = await read({ before });
  const seen = new Set(current.conversations.map((row) => row.id));
  const older = page.conversations.filter((row) => !seen.has(row.id));
  return {
    ...current,
    conversations: current.conversations.concat(older),
    hasMore: page.hasMore && older.length > 0,
  };
}

/** The list's own order, as in listConversations: queues rise by `queueAt`, activity falls. */
function byListOrder(a: Row, b: Row) {
  const [one, other] = a.queueAt === undefined ? [b, a] : [a, b];
  const [time, otherTime] = [one.queueAt ?? one.updatedAt, other.queueAt ?? other.updatedAt];
  if (time !== otherTime) return time < otherTime ? -1 : 1;
  return one.id < other.id ? -1 : Number(one.id > other.id);
}

/**
 * The list with its changed rows replaced. The server decides which rows belong and what they hold,
 * so no kind of event needs its own rule here. Null when the list needs a whole page instead.
 */
function withChanges<T extends Row>(
  current: InboxSnapshot<T>,
  { conversations: listed, hasMore: _, ...answer }: InboxPage<T>,
  changed: string[],
  size: number,
  askedAt: number,
): InboxSnapshot<T> | null {
  // A snooze can end while the request is on its way, with no event.
  if (Date.now() >= current.checkOlderAt) return null;
  const last = current.conversations.at(-1);
  // Under the last loaded row there may be others that nobody asked for yet.
  const reached = current.hasMore
    ? listed.filter((row) => last !== undefined && byListOrder(row, last) <= 0)
    : listed;
  const gone = new Set(changed);
  const rows = current.conversations
    .filter((row) => !gone.has(row.id))
    .concat(reached)
    .sort(byListOrder);
  const limit = Math.max(1, Math.ceil(current.conversations.length / size)) * size;
  if (current.hasMore && rows.length < limit - size * MISSING_PART) return null;
  return {
    ...answer,
    conversations: rows.slice(0, limit),
    hasMore: current.hasMore || rows.length > limit,
    checkOlderAt: Math.min(current.checkOlderAt, askedAt + (answer.snoozeEndsInMs ?? Infinity)),
  };
}

/**
 * A refresh never walks past the pages the operator requested. With `changesOnly`, for a refresh
 * that an event asked for, it reads the changed rows alone where it can.
 */
export async function refreshInboxPages<T extends Row>(
  current: InboxSnapshot<T> | null,
  size: number,
  read: ReadPage<T>,
  cancelled: () => boolean,
  changesOnly: boolean,
): Promise<InboxSnapshot<T>> {
  const now = Date.now();
  const older = current && current.conversations.length > size ? current : null;
  const whole = { changesAfter: older?.sync?.cursor ?? "0" };
  let first: InboxPage<T>;
  if (changesOnly && current?.sync && now < current.checkOlderAt) {
    first = await read({ changesAfter: current.sync.cursor, changedOnly: true });
    // An older server, or a change to more than some conversations, answers the whole page.
    if (first.sync?.changed) {
      const merged = withChanges(current, first, first.sync.changed, size, now);
      if (merged) return merged;
      first = await read(whole);
    }
  } else first = await read(whole);
  let result = {
    ...first,
    checkOlderAt: now + Math.min(CHECK_OLDER_MS, first.snoozeEndsInMs ?? CHECK_OLDER_MS),
  };
  if (!older || !first.hasMore) return result;
  const limit = Math.ceil(older.conversations.length / size) * size;
  if (first.sync?.refreshOlder === false && now < older.checkOlderAt) {
    // A reply can lift a row from any page to the top. Keep the row it displaced.
    const newest = new Set(first.conversations.map((row) => row.id));
    const rows = first.conversations.concat(
      older.conversations.filter((row) => !newest.has(row.id)),
    );
    return {
      ...result,
      conversations: rows.slice(0, limit),
      hasMore: older.hasMore || rows.length > limit,
      checkOlderAt: Math.min(result.checkOlderAt, older.checkOlderAt),
    };
  }
  // An older row changed, the feed reset, or this server predates list cursors.
  while (result.hasMore && result.conversations.length < limit && !cancelled()) {
    result = await nextInboxPage(result, read);
  }
  return result;
}
