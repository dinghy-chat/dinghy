import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Message } from "./api.ts";
import { forgetSends, savedSends, saveSends, watchRemovals } from "./saved-sends.ts";
import type { TextId } from "./text.ts";
import type { Line } from "./thread-lines.ts";
import { toast } from "./toast.tsx";

export type SendIssue = "notSent" | "checkSend" | null;
type OpenThread = { id: string; confirm(message: Message): void };

export interface Outbox {
  open: RefObject<OpenThread | null>;
  lines: Line[];
  ready: RefObject<Promise<void>>;
  enqueue(lines: Line[]): Promise<void>;
  mark(ids: string[], status: "sending" | "failed", problem?: TextId): boolean;
  remove(ids: Set<string>): void;
}

const EMPTY: Line[] = [];
type Waiting = Record<string, Line[]>;

/** Only the operator's own sends for this workspace. The inbox remounts when either changes. */
export function useOutbox(operatorId: string, workspaceId: string) {
  const [byConversation, setByConversation] = useState<Waiting>({});
  const current = useRef(byConversation);
  const open = useRef<OpenThread | null>(null);
  const ready = useRef(Promise.resolve());
  const update = useCallback((id: string, lines: Line[]) => {
    const next = { ...current.current };
    if (lines.length === 0) delete next[id];
    else next[id] = lines;
    current.current = next;
    setByConversation(next);
  }, []);
  useLayoutEffect(() => {
    let active = true;
    const stop = watchRemovals((removed) => {
      if (removed === null) {
        current.current = {};
        setByConversation({});
      } else if (removed.operatorId === operatorId && removed.workspaceId === workspaceId) {
        const { conversationId, ids } = removed;
        const lines = current.current[conversationId];
        if (lines)
          update(
            conversationId,
            lines.filter((line) => !ids.includes(line.id)),
          );
      }
    });
    ready.current = savedSends(operatorId, workspaceId)
      .then((rows) => {
        if (!active) return;
        const waiting: Waiting = {};
        for (const { line, conversationId } of rows) {
          waiting[conversationId] ??= [];
          waiting[conversationId].push({ ...line, status: "failed", recovered: true });
        }
        current.current = waiting;
        setByConversation(waiting);
      })
      .catch(() => {
        // Storage may be disabled. A failed send then explains that it only lives in this tab.
      });
    return () => {
      active = false;
      stop?.();
    };
  }, [operatorId, workspaceId, update]);

  const forConversation = (id: string): Outbox => ({
    open,
    lines: byConversation[id] ?? EMPTY,
    ready,
    async enqueue(lines) {
      update(id, [...(current.current[id] ?? []), ...lines]);
      try {
        await saveSends(operatorId, workspaceId, id, lines);
      } catch {
        update(
          id,
          (current.current[id] ?? []).map((line) =>
            lines.includes(line) ? { ...line, memoryOnly: true } : line,
          ),
        );
      }
    },
    mark(ids, status, problem) {
      const waiting = current.current[id];
      if (!waiting?.some((line) => ids.includes(line.id))) return false;
      update(
        id,
        waiting.map((line) =>
          ids.includes(line.id) ? { ...line, status, problem, recovered: false } : line,
        ),
      );
      return true;
    },
    remove(ids) {
      const waiting = current.current[id];
      if (!waiting) return;
      const removed = waiting.filter((line) => ids.has(line.id));
      if (!removed.length) return;
      update(
        id,
        waiting.filter((line) => !ids.has(line.id)),
      );
      const saved = removed.filter((line) => !line.memoryOnly).map((line) => line.id);
      if (saved.length) {
        void forgetSends({ operatorId, workspaceId, conversationId: id, ids: saved }).catch(() =>
          toast("outboxRemoveFailed", false),
        );
      }
    },
  });
  const issue = (id: string): SendIssue => {
    const lines = byConversation[id];
    if (lines?.some((line) => line.recovered)) return "checkSend";
    return lines?.some((line) => line.status === "failed") ? "notSent" : null;
  };
  return { forConversation, issue };
}
