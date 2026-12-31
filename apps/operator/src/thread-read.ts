import { useEffect, useRef } from "react";
import type { ReplyReceipts, WorkspaceApi } from "./api.ts";
import { useTabVisible } from "./live.ts";
import type { InfoLine } from "./message.tsx";
import { receiptOf } from "./receipt-state.ts";
import { hasReceipt } from "./receipts.tsx";
import type { Line } from "./thread-lines.ts";

/**
 * Marks the conversation read up to its newest saved line while the operator can see it, and
 * again for each newer line. A failure is silent: the next line or visit tries again.
 */
export function useMarkRead(
  api: WorkspaceApi,
  conversationId: string,
  lines: Line[],
  historyVersion: number,
  inView: boolean,
  onRead: (conversationId: string) => void,
) {
  const visible = useTabVisible();
  const newest = lines.reduce<bigint | null>(
    (max, line) => (line.seq !== null && (max === null || line.seq > max) ? line.seq : max),
    null,
  );
  const sent = useRef<{ historyVersion: number; seq: bigint } | null>(null);
  useEffect(() => {
    if (!visible || !inView || newest === null) return;
    if (sent.current?.historyVersion === historyVersion && sent.current.seq >= newest) return;
    const mark = { historyVersion, seq: newest };
    sent.current = mark;
    onRead(conversationId);
    // Again once saved, as a list load that left before the save may have brought the dot back.
    api.markRead(conversationId, newest.toString()).then(
      () => onRead(conversationId),
      () => {
        if (sent.current === mark) sent.current = null;
      },
    );
  }, [api, conversationId, newest, historyVersion, visible, inView, onRead]);
}

export function infoOf(
  line: Line,
  author: string,
  receipts: ReplyReceipts | null,
): InfoLine | null {
  if (line.createdAt === undefined) return null;
  return {
    id: line.id,
    createdAt: line.createdAt,
    author,
    via: line.via,
    receipt:
      !hasReceipt(line) || receipts === null
        ? null
        : { isRead: receiptOf(line.seq, receipts) === "read" },
  };
}
