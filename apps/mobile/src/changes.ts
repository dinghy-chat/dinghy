import { readStream } from "../../../packages/widget/src/stream.ts";
import type { LiveNotice } from "./types";

const FIRST_RETRY_MS = 1000;
const RETRY_LIMIT_MS = 30_000;
/**
 * A stream with no byte for this long is lost, as after a change of network that closed nothing. It
 * is a little more than 2 of the server's heartbeats (`heartbeatMs` in apps/server/src/stream.ts).
 */
const SILENCE_LIMIT_MS = 60_000;
/** A close or a busy chat makes several events at once, and one refresh answers them all. */
const BATCH_MS = 150;

type Change = { kind: string; conversationId?: string | null };

/** What the changes of one batch ask the app to load again. */
export type ChangeBatch = {
  /** The conversations that changed, or "all" when anything may have. */
  conversations: Set<string> | "all";
  /** The conversations whose suggested replies changed, or "all". */
  drafts: Set<string> | "all";
  /** The workspace, the team or the plan changed, which the account and the member list show. */
  isAccount: boolean;
};

export type ChangeHandlers = {
  /** The feed's position, kept so a new stream catches up from there. */
  cursor: { current: string | null };
  open(after: string | null, signal: AbortSignal): Promise<Pick<Response, "body">>;
  onBatch(batch: ChangeBatch): void;
  onNotice(notice: LiveNotice): void;
  onLive(isLive: boolean): void;
  /** The server refused the stream or ended it because the session may be over. */
  onRefused(): void;
};

const emptyBatch = (): ChangeBatch => ({
  conversations: new Set(),
  drafts: new Set(),
  isAccount: false,
});

function addChange(batch: ChangeBatch, { kind, conversationId = null }: Change) {
  if (kind === "team.changed" || kind === "workspace.changed" || kind === "billing.changed") {
    batch.isAccount = true;
  }
  // A block is on the visitor, so it changes every one of their conversations.
  if (conversationId === null || kind === "conversation.moderated") batch.conversations = "all";
  else if (batch.conversations !== "all") batch.conversations.add(conversationId);
  if (kind.startsWith("draft.") && conversationId !== null && batch.drafts !== "all") {
    batch.drafts.add(conversationId);
  }
}

const statusOf = (failure: unknown) =>
  typeof failure === "object" && failure !== null
    ? (failure as { status?: number; retryMs?: number })
    : {};

/**
 * Reads one stream until it ends, and resolves with the reason the server gave. It rejects when the
 * connection breaks, goes silent or never answers, and when `signal` ends it.
 */
async function readFeed(
  open: ChangeHandlers["open"],
  after: string | null,
  signal: AbortSignal,
  handlers: Parameters<typeof readStream<Change>>[2],
) {
  const connection = new AbortController();
  let silence: ReturnType<typeof setTimeout> | undefined;
  const drop = () => {
    clearTimeout(silence);
    connection.abort();
  };
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(drop, SILENCE_LIMIT_MS);
  };
  signal.addEventListener("abort", drop);
  heard();
  try {
    const { body } = await open(after, connection.signal);
    // Every byte counts, as a heartbeat is a comment, which readStream skips.
    const bytes = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, out) {
        heard();
        out.enqueue(chunk);
      },
    });
    // Not a new Response: React Native's has no body for a stream.
    return await readStream<Change>({ body: body?.pipeThrough(bytes) ?? null }, "change", handlers);
  } finally {
    clearTimeout(silence);
    signal.removeEventListener("abort", drop);
  }
}

/** Holds the workspace's change feed until `signal` ends it, and opens it again when it drops. */
export async function watchChanges(
  { cursor, open, onBatch, onNotice, onLive, onRefused }: ChangeHandlers,
  signal: AbortSignal,
) {
  let batch = emptyBatch();
  let flushing: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    flushing = undefined;
    const ready = batch;
    batch = emptyBatch();
    if (!signal.aborted) onBatch(ready);
  };
  const schedule = () => {
    flushing ??= setTimeout(flush, BATCH_MS);
  };
  signal.addEventListener("abort", () => clearTimeout(flushing), { once: true });

  let retryMs = FIRST_RETRY_MS;
  while (!signal.aborted) {
    let refusedMs: number | undefined;
    try {
      const reason = await readFeed(open, cursor.current, signal, {
        data(change, next) {
          if (signal.aborted) return;
          cursor.current = next;
          addChange(batch, change);
          schedule();
        },
        ready(next) {
          if (signal.aborted) return;
          cursor.current = next;
          retryMs = FIRST_RETRY_MS;
          onLive(true);
          // What changed before this point is in the lists, and what changes after is on the feed.
          batch = { conversations: "all", drafts: "all", isAccount: true };
          schedule();
        },
        // The events after the old cursor are gone. `ready` follows, and loads everything.
        resync(next) {
          if (!signal.aborted) cursor.current = next;
        },
        notice(value) {
          if (!signal.aborted) onNotice(value as LiveNotice);
        },
      });
      // The server ends a long stream on purpose, and the next one goes on from the cursor.
      if (reason === "lifetime") continue;
      if (reason === "unauthorized" && !signal.aborted) onRefused();
    } catch (failure) {
      if (signal.aborted) return;
      const { status, retryMs: asked } = statusOf(failure);
      if (status === 401 || status === 404) onRefused();
      refusedMs = asked;
    }
    if (signal.aborted) return;
    onLive(false);
    // A refused stream waits as long as the server says, and anything else backs off.
    const wait = refusedMs ?? retryMs * (0.5 + Math.random() / 2);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, wait);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done);
    });
    if (refusedMs === undefined) retryMs = Math.min(retryMs * 2, RETRY_LIMIT_MS);
  }
}
