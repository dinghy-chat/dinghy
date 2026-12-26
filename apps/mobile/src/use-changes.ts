import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BOT_TYPING_MS } from "../../../packages/widget/src/shared.ts";
import type { DinghyApi } from "./api";
import { type ChangeBatch, watchChanges } from "./changes";
import type { LiveNotice } from "./types";

/** Who writes in a conversation right now: the visitor, with their words so far, or a bot. */
export type Typing = { kind: "visitor"; draft: string } | { kind: "bot"; name: string };

function typingOf(notice: Exclude<LiveNotice, { kind: "receipts" }>): Typing | null {
  if (notice.kind === "typing") {
    return notice.draft === "" ? null : { kind: "visitor", draft: notice.draft };
  }
  return notice.typing ? { kind: "bot", name: notice.name } : null;
}

/**
 * Who writes right now, and in which conversation. It lives outside React's state, as a notice comes
 * with almost every key the visitor types, and only the typing line has to draw again for it.
 */
function createLiveTyping() {
  let typing: { conversationId: string; who: Typing } | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const set = (next: typeof typing) => {
    clearTimeout(expiry);
    // Nobody says that a visitor left, so their words go after a while with no update.
    if (next !== null) expiry = setTimeout(() => set(null), BOT_TYPING_MS);
    typing = next;
    for (const listener of listeners) listener();
  };
  return {
    set,
    whoIn: (conversationId: string) =>
      typing?.conversationId === conversationId ? typing.who : null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type LiveTyping = ReturnType<typeof createLiveTyping>;

/** Who writes in a conversation right now. Only the component that calls this follows it. */
export function useTyping(live: LiveTyping, conversationId: string): Typing | null {
  return useSyncExternalStore(live.subscribe, () => live.whoIn(conversationId));
}

/**
 * The workspace's changes as they happen, while the app is in the foreground and online. `onLive`
 * says whether there is a feed: without one, the lists refresh on their timers alone. Returns who
 * writes in the open conversation, for `useTyping`.
 */
export function useChanges(
  api: DinghyApi,
  isActive: boolean,
  openedId: string | null,
  handlers: {
    onBatch(batch: ChangeBatch): void;
    onReceipts(visitorId: string): void;
    onLive(isLive: boolean): void;
    onRefused(): void;
  },
): LiveTyping {
  const [typing] = useState(createLiveTyping);
  const cursor = useRef<{ api: DinghyApi; current: string | null }>({ api, current: null });
  // Another workspace has its own feed.
  if (cursor.current.api !== api) cursor.current = { api, current: null };
  const latest = useRef(handlers);
  latest.current = handlers;
  const opened = useRef(openedId);
  opened.current = openedId;

  useEffect(() => {
    if (!isActive) return;
    const controller = new AbortController();
    void watchChanges(
      {
        cursor: cursor.current,
        open: (after, signal) => api.stream(after, signal),
        onBatch(batch) {
          const { conversations } = batch;
          const id = opened.current;
          // Their message came, or a teammate answered, so the preview of it goes.
          if (id !== null && (conversations === "all" || conversations.has(id))) typing.set(null);
          latest.current.onBatch(batch);
        },
        onNotice(notice) {
          if (notice.kind === "receipts") latest.current.onReceipts(notice.visitorId);
          else if (notice.conversationId === opened.current) {
            const who = typingOf(notice);
            typing.set(who && { conversationId: notice.conversationId, who });
          }
        },
        onLive: (isLive) => latest.current.onLive(isLive),
        onRefused: () => latest.current.onRefused(),
      },
      controller.signal,
    );
    return () => {
      controller.abort();
      // Without a feed, nothing says that they stopped.
      typing.set(null);
      latest.current.onLive(false);
    };
  }, [api, isActive, typing]);

  return typing;
}
