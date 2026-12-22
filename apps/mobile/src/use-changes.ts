import { useEffect, useRef, useState } from "react";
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
 * The workspace's changes as they happen, while the app is in the foreground and online. `onLive`
 * says whether there is a feed: without one, the lists refresh on their timers alone. Returns who
 * writes in the open conversation right now.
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
): Typing | null {
  const [typing, setTyping] = useState<{ conversationId: string; who: Typing } | null>(null);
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
          if (id !== null && (conversations === "all" || conversations.has(id))) setTyping(null);
          latest.current.onBatch(batch);
        },
        onNotice(notice) {
          if (notice.kind === "receipts") latest.current.onReceipts(notice.visitorId);
          else if (notice.conversationId === opened.current) {
            const who = typingOf(notice);
            setTyping(who && { conversationId: notice.conversationId, who });
          }
        },
        onLive: (isLive) => latest.current.onLive(isLive),
        onRefused: () => latest.current.onRefused(),
      },
      controller.signal,
    );
    return () => {
      controller.abort();
      latest.current.onLive(false);
    };
  }, [api, isActive]);

  // Nobody says that a visitor left, so their words go after a while with no update.
  useEffect(() => {
    if (typing === null) return;
    const timer = setTimeout(() => setTyping(null), BOT_TYPING_MS);
    return () => clearTimeout(timer);
  }, [typing]);

  return typing?.conversationId === openedId ? typing.who : null;
}
