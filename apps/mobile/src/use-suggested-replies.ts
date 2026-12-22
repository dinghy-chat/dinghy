import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useState } from "react";
import { ApiError, type DinghyApi } from "./api";
import type { ChangeRequest, Message, SuggestedReply } from "./types";
import { useThreadRefresh } from "./use-thread-refresh";

const NONE: SuggestedReply[] = [];

/** `gone`: it was replaced, discarded or sent with other words meanwhile. */
export type DraftOutcome = "done" | "gone" | "failed";

/**
 * The replies that bots suggest in the open conversation, oldest first. They load again when
 * `version` goes up, and after each change here, so a late answer cannot undo what the server has.
 * With no live feed to raise it, a timer asks.
 */
export function useSuggestedReplies({
  api,
  conversationId,
  version,
  isOffline,
  needsTimer,
  onError,
  onMessage,
}: {
  api: DinghyApi;
  conversationId: string;
  version: number;
  isOffline: boolean;
  needsTimer: boolean;
  onError(failure: unknown): void;
  /** A suggestion became this message. */
  onMessage(message: Message): void;
}) {
  const [loaded, setLoaded] = useState<{ id: string; drafts: SuggestedReply[] } | null>(null);
  const [asked, setAsked] = useState(0);
  const reload = useCallback(async () => setAsked((value) => value + 1), []);
  useThreadRefresh(conversationId, needsTimer, false, reload);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version and asked ask for a load.
  useEffect(() => {
    if (isOffline) return;
    let isCurrent = true;
    api.drafts(conversationId).then(
      (drafts) => {
        if (isCurrent) setLoaded({ id: conversationId, drafts });
      },
      // The thread's own load reports a server that does not answer, and the next change retries.
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [api, conversationId, isOffline, version, asked]);

  const run = async (work: () => Promise<unknown>): Promise<DraftOutcome> => {
    try {
      await work();
      return "done";
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) return "gone";
      onError(failure);
      return "failed";
    } finally {
      void reload();
    }
  };
  const drop = (id: string) =>
    setLoaded(
      (current) =>
        current && { ...current, drafts: current.drafts.filter((draft) => draft.id !== id) },
    );
  return {
    drafts: loaded?.id === conversationId ? loaded.drafts : NONE,
    /** Sends a suggestion as it is, or with the operator's text. */
    async send(draft: SuggestedReply, body?: string): Promise<DraftOutcome> {
      let isSentAsWritten = true;
      const outcome = await run(async () => {
        const sent = await api.sendDraft(conversationId, draft.id, body);
        onMessage(sent);
        drop(draft.id);
        // The server answers with the first message sent from it, which may be a teammate's.
        isSentAsWritten = body === undefined || sent.body === body;
      });
      return isSentAsWritten ? outcome : "gone";
    },
    discard: (draft: SuggestedReply) =>
      run(async () => {
        await api.discardDraft(conversationId, draft.id);
        drop(draft.id);
      }),
    ask: (draft: SuggestedReply, instruction: string) =>
      run(() => api.askToChange(conversationId, draft.id, randomUUID(), instruction)),
    cancelAsk: (draft: SuggestedReply, request: ChangeRequest) =>
      run(() => api.cancelChangeRequest(conversationId, draft.id, request.id)),
    askAgain: (draft: SuggestedReply, request: ChangeRequest) =>
      run(async () => {
        await api.cancelChangeRequest(conversationId, draft.id, request.id);
        await api.askToChange(conversationId, draft.id, randomUUID(), request.instruction);
      }),
  };
}

export type SuggestedReplies = ReturnType<typeof useSuggestedReplies>;
