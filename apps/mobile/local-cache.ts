import { accountKey, type QueueDatabase, type ReplyScope } from "./reply-queue";

/** The Inbox, and the conversations the operator opened last, so both show before the network. */
const CACHED_THREADS = 20;
const INBOX_KEY = "inbox";
const THREAD_PREFIX = "thread:";

/** Raise this when a cached value's shape changes. An older row is dropped, and loads again. */
const CACHE_VERSION = 1;

export type LocalCache = ReturnType<typeof openLocalCache>;

export function openLocalCache(db: QueueDatabase, scope: ReplyScope) {
  createTable(db);
  const account = accountKey(scope);
  const read = <T>(key: string): T | null => {
    try {
      const row = db.getAllSync<{ value: string }>(
        "SELECT value FROM cached_view WHERE account = ? AND key = ? AND version = ?",
        account,
        key,
        String(CACHE_VERSION),
      )[0];
      return row === undefined ? null : (JSON.parse(row.value) as T);
    } catch {
      // The server has it all, so a cache that cannot be read is an empty one.
      return null;
    }
  };
  const write = (key: string, value: unknown) => {
    try {
      db.runSync(
        `INSERT INTO cached_view (account, key, version, value, usedAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account, key) DO UPDATE
         SET version = excluded.version, value = excluded.value, usedAt = excluded.usedAt`,
        account,
        key,
        String(CACHE_VERSION),
        JSON.stringify(value),
        new Date().toISOString(),
      );
      if (key.startsWith(THREAD_PREFIX)) {
        db.runSync(
          `DELETE FROM cached_view WHERE account = ?1 AND key LIKE '${THREAD_PREFIX}%' AND key NOT IN (
           SELECT key FROM cached_view WHERE account = ?1 AND key LIKE '${THREAD_PREFIX}%'
           ORDER BY usedAt DESC LIMIT ${CACHED_THREADS})`,
          account,
        );
      }
    } catch {
      // A full disk must not stop the app from showing what it just loaded.
    }
  };
  return {
    inbox: <T>() => read<T>(INBOX_KEY),
    saveInbox: (page: unknown) => write(INBOX_KEY, page),
    thread: <T>(conversationId: string) => read<T>(THREAD_PREFIX + conversationId),
    saveThread(conversationId: string, thread: unknown) {
      write(THREAD_PREFIX + conversationId, thread);
    },
    dropThread(conversationId: string) {
      db.runSync(
        "DELETE FROM cached_view WHERE account = ? AND key = ?",
        account,
        THREAD_PREFIX + conversationId,
      );
    },
  };
}

function createTable(db: QueueDatabase) {
  db.execSync(`CREATE TABLE IF NOT EXISTS cached_view (
    account TEXT NOT NULL,
    key TEXT NOT NULL,
    version TEXT NOT NULL,
    value TEXT NOT NULL,
    usedAt TEXT NOT NULL,
    PRIMARY KEY (account, key)
  )`);
}

const ALL_TABLES = ["cached_view", "pending_reply", "public_reply_draft"];

/**
 * Deletes what one operator left on the phone, in every workspace. A session that ended by itself
 * keeps the drafts and the unsent replies, because the same operator signs in again to send them.
 */
export function forgetOperator(
  db: QueueDatabase,
  { origin, operatorId }: Pick<ReplyScope, "origin" | "operatorId">,
  { keepsReplies }: { keepsReplies: boolean },
) {
  createTable(db);
  for (const table of keepsReplies ? ["cached_view"] : ALL_TABLES) {
    db.runSync(
      `DELETE FROM ${table}
       WHERE json_extract(account, '$[0]') = ? AND json_extract(account, '$[2]') = ?`,
      origin,
      operatorId,
    );
  }
}

/**
 * Deletes what one operator left on the phone in the workspaces that they are no longer in, and says
 * whether a reply that was never sent went with it.
 */
export function forgetLeftWorkspaces(
  db: QueueDatabase,
  { origin, operatorId }: Pick<ReplyScope, "origin" | "operatorId">,
  workspaceIds: string[],
): boolean {
  createTable(db);
  const where = `json_extract(account, '$[0]') = ? AND json_extract(account, '$[2]') = ?
     AND json_extract(account, '$[1]') NOT IN (SELECT value FROM json_each(?))`;
  const values = [origin, operatorId, JSON.stringify(workspaceIds)];
  const hadReply =
    db.getAllSync(`SELECT 1 FROM pending_reply WHERE ${where} LIMIT 1`, ...values).length > 0;
  for (const table of ALL_TABLES) db.runSync(`DELETE FROM ${table} WHERE ${where}`, ...values);
  return hadReply;
}
