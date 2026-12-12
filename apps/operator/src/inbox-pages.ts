/** The web and phone inboxes use the same ordering and continuation keys. */
type Row = { id: string; updatedAt: string; queueAt?: string };
export type ListPosition = { before: Row } | { changesAfter: string };

export interface InboxPage<T> {
  conversations: T[];
  hasMore: boolean;
  waiting: number;
  openBy: { all: number; mine: number; unassigned: number };
  snoozeEndsInMs: number | null;
  sync?: { cursor: string; refreshOlder: boolean };
}

export interface InboxSnapshot<T> extends InboxPage<T> {
  checkOlderAt: number;
}

// Read marks on a second device have no event. Bound how long an older row can keep its dot.
const CHECK_OLDER_MS = 2 * 60_000;

export function listQuery(limit: number, position: ListPosition) {
  const query = new URLSearchParams({ limit: String(limit) });
  if ("before" in position) {
    query.set("beforeUpdatedAt", position.before.queueAt ?? position.before.updatedAt);
    query.set("beforeId", position.before.id);
  } else {
    query.set("changesAfter", position.changesAfter);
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

/** A refresh never walks past the pages the operator requested. */
export async function refreshInboxPages<T extends Row>(
  current: InboxSnapshot<T> | null,
  size: number,
  read: ReadPage<T>,
  cancelled: () => boolean,
): Promise<InboxSnapshot<T>> {
  const now = Date.now();
  const older = current && current.conversations.length > size ? current : null;
  const first = await read({ changesAfter: older?.sync?.cursor ?? "0" });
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
