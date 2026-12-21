// IndexedDB stores a File with its name and bytes. A batch commits before its first request, so
// even a response lost while closing the tab can be matched by client ID when the inbox reopens.
import type { Line } from "./thread-lines.ts";

const DATABASE = "dinghy-outbox";
const STORE = "sends";
const KEEP_MS = 24 * 60 * 60_000;
// A stalled database open or transaction must not stop chat.
const STORAGE_TIMEOUT_MS = 2000;

interface SavedSend {
  operatorId: string;
  workspaceId: string;
  conversationId: string;
  savedAt: number;
  position: number;
  line: Line;
}

let opening: Promise<IDBDatabase> | undefined;
function database() {
  if (opening) return opening;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    const timer = setTimeout(() => reject(new Error("Outbox unavailable")), STORAGE_TIMEOUT_MS);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, {
        keyPath: ["operatorId", "workspaceId", "conversationId", "line.id"],
      });
      store.createIndex("inbox", ["operatorId", "workspaceId"]);
      store.createIndex("savedAt", "savedAt");
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      // The request can finish after the timeout and a newer attempt.
      if (opening !== pending) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        reset();
      };
      db.onclose = reset;
      resolve(db);
    };
  });
  function reset() {
    if (opening === pending) opening = undefined;
  }
  opening = pending;
  void pending.catch(reset);
  return pending;
}

/** A quota error can arrive after all requests succeed. Wait for the transaction itself. */
async function write(change: (store: IDBObjectStore) => void) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const timer = setTimeout(() => {
      try {
        tx.abort();
      } catch {
        // The transaction already finished. Its event will settle the promise.
        return;
      }
      reject(new Error("Outbox transaction timed out"));
    }, STORAGE_TIMEOUT_MS);
    tx.oncomplete = () => {
      clearTimeout(timer);
      resolve();
    };
    tx.onabort = () => {
      clearTimeout(timer);
      reject(tx.error);
    };
    try {
      change(tx.objectStore(STORE));
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

/** A send saved before quotes had an image has none in its quote. */
const withQuoteImage = (line: Line): Line =>
  line.replyTo === null
    ? line
    : { ...line, replyTo: { ...line.replyTo, image: line.replyTo.image ?? null } };

export async function savedSends(operatorId: string, workspaceId: string) {
  const cutoff = Date.now() - KEEP_MS;
  let rows: SavedSend[] = [];
  await write((store) => {
    const expired = store.index("savedAt").openKeyCursor(IDBKeyRange.upperBound(cutoff));
    expired.onsuccess = () => {
      const cursor = expired.result;
      if (!cursor) return;
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
    const request = store.index("inbox").getAll([operatorId, workspaceId]);
    request.onsuccess = () => {
      rows = request.result;
    };
  });
  return rows
    .filter(
      ({ savedAt, line }) =>
        savedAt > cutoff && line.authorOperatorId === operatorId && line.seq === null,
    )
    .sort((a, b) => a.savedAt - b.savedAt || a.position - b.position)
    .map(({ line, conversationId }) => ({ line: withQuoteImage(line), conversationId }));
}

export function saveSends(
  operatorId: string,
  workspaceId: string,
  conversationId: string,
  lines: Line[],
) {
  const savedAt = Date.now();
  return write((store) => {
    lines.forEach((line, position) => {
      store.add({
        operatorId,
        workspaceId,
        conversationId,
        savedAt,
        position,
        line,
      } satisfies SavedSend);
    });
  });
}

interface Removed {
  operatorId: string;
  workspaceId: string;
  conversationId: string;
  ids: string[];
}

// Other tabs may have recovered the same send. Only share the IDs to remove.
function notify(removed: Removed | null) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(DATABASE);
  channel.postMessage(removed);
  channel.close();
}

export function watchRemovals(onRemove: (removed: Removed | null) => void) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(DATABASE);
  channel.onmessage = (event) => onRemove(event.data);
  return () => channel.close();
}

export async function forgetSends(removed: Removed) {
  const { operatorId, workspaceId, conversationId, ids } = removed;
  await write((store) => {
    for (const id of ids) store.delete([operatorId, workspaceId, conversationId, id]);
  });
  notify(removed);
}

export async function clearSavedSends() {
  // A browser that blocks storage still has to let the operator sign out.
  await write((store) => store.clear()).catch(() => {});
  notify(null);
}
