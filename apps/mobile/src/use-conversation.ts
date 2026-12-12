import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard } from "react-native";
import type { LinkPreview } from "../../operator/src/link-preview.ts";
import { t } from "../../operator/src/text.ts";
import { createOutbox, type PendingReply, type ReplyDraft } from "../outbox";
import type { DeliveryIssue } from "../reply-queue";
import { ApiError, ConnectionError, type DinghyApi } from "./api";
import { closeThreadRoute, openThreadRoute, type ThreadRoute } from "./thread-route";
import type { Conversation, Session, Thread } from "./types";

const THREAD_CACHE_LIMIT = 5;
/**
 * The conversation on top of the tabs, with the draft it opened with, and the search's words when a
 * search found it by its messages.
 */
type OpenThread = ThreadRoute & {
  conversation: Conversation;
  initialDraft: ReplyDraft;
  find: { words: string } | null;
};

export function useConversation({
  session,
  api,
  scopeKey,
  scopeRef,
  findConversation,
  markRead,
  refreshInbox,
  handleFailure,
  setError,
  isForeground,
  isOffline,
  setOffline,
}: {
  session: Session;
  api: DinghyApi;
  scopeKey: string;
  scopeRef: RefObject<string>;
  findConversation(id: string): Conversation | undefined;
  markRead(id: string): void;
  refreshInbox(showLoading?: boolean): Promise<void>;
  handleFailure(failure: unknown): Promise<void>;
  setError(message: string): void;
  isForeground: boolean;
  isOffline: boolean;
  setOffline(value: boolean): void;
}) {
  const outbox = useMemo(
    () =>
      createOutbox({
        origin: session.origin,
        workspaceId: session.workspace.id,
        operatorId: session.operator.id,
      }),
    [session],
  );
  const [opened, setOpened] = useState<OpenThread | null>(null);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const threadSerial = useRef(0);
  const openedId = opened?.conversationId ?? null;
  const [thread, setThread] = useState<Thread | null>(null);
  const threadCache = useRef(new Map<string, Thread>());
  const [threadLoading, setThreadLoading] = useState(false);
  const [, setOutboxVersion] = useState(0);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [replyIssues, setReplyIssues] = useState<Record<string, DeliveryIssue | null>>({});
  const activeDelivery = useRef<PendingReply | null>(null);
  const threadRequest = useRef(0);
  const threadTarget = useRef<{ scope: string; conversationId: string } | null>(null);

  const loadThread = useCallback(
    async (conversationId: string, showLoading = true) => {
      const request = ++threadRequest.current;
      const requestScope = scopeKey;
      if (showLoading) setThreadLoading(true);
      try {
        const result = await api.thread(conversationId, threadCache.current.get(conversationId));
        const target = threadTarget.current;
        if (
          scopeRef.current !== requestScope ||
          threadRequest.current !== request ||
          target?.scope !== requestScope ||
          target.conversationId !== conversationId
        ) {
          return;
        }
        const cache = threadCache.current;
        cache.delete(conversationId);
        cache.set(conversationId, result);
        const first = cache.keys().next().value;
        if (cache.size > THREAD_CACHE_LIMIT && first !== undefined) cache.delete(first);
        setThread(result);
        setOpened((current) =>
          current?.conversationId === conversationId
            ? { ...current, conversation: result.conversation }
            : current,
        );
        const newest = result.messages.at(-1)?.seq;
        if (newest) {
          // The stream sends no event for a read, so the row loses its dot here.
          void api.markRead(conversationId, newest).then(
            () => {
              if (scopeRef.current === requestScope) markRead(conversationId);
            },
            () => undefined,
          );
        }
      } catch (failure) {
        const target = threadTarget.current;
        if (
          scopeRef.current === requestScope &&
          threadRequest.current === request &&
          target?.scope === requestScope &&
          target.conversationId === conversationId
        ) {
          if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
            threadCache.current.delete(conversationId);
            setThread(null);
          }
          await handleFailure(failure);
        }
      } finally {
        // The newest request ends any load, also when a quiet refresh replaced the one that showed it.
        if (scopeRef.current === requestScope && threadRequest.current === request) {
          setThreadLoading(false);
        }
      }
    },
    [api, handleFailure, markRead, scopeKey, scopeRef],
  );

  // The tabs stay mounted under the conversation, so their search, scroll and open contact are
  // still there after Back. A second open of the conversation on top refreshes it in place.
  const openConversation = useCallback(
    (conversation: Conversation, find: { words: string } | null = null) => {
      Keyboard.dismiss();
      const current = openedRef.current;
      const route = openThreadRoute(current, conversation.id, threadSerial.current + 1);
      threadTarget.current = { scope: scopeKey, conversationId: conversation.id };
      if (current !== null && route === current) {
        if (find !== null) {
          const next = { ...current, find };
          openedRef.current = next;
          setOpened(next);
        }
        void loadThread(conversation.id, false);
        return;
      }
      threadSerial.current += 1;
      threadRequest.current += 1;
      let initialDraft: ReplyDraft = { body: "", removedLinks: [] };
      try {
        initialDraft = outbox.getDraft(conversation.id);
      } catch {
        setError(t("mobileReplySaveFailed"));
      }
      const next = { ...route, conversation, initialDraft, find };
      openedRef.current = next;
      setOpened(next);
      setThread(threadCache.current.get(conversation.id) ?? null);
      void loadThread(conversation.id);
    },
    [loadThread, outbox, scopeKey, setError],
  );

  // Back, Android's back button and a finished edge swipe all end here. A swipe that the operator
  // cancels never reports, so the conversation and its draft stay as they were.
  const closeThread = useCallback((key: string) => {
    if (closeThreadRoute(openedRef.current, key)) return;
    Keyboard.dismiss();
    threadTarget.current = null;
    threadRequest.current += 1;
    openedRef.current = null;
    setThreadLoading(false);
    setOpened(null);
    setThread(null);
  }, []);

  const knownConversation = useCallback(
    (id: string) => findConversation(id) ?? threadCache.current.get(id)?.conversation,
    [findConversation],
  );
  const openById = useCallback(
    (conversationId: string, isSavedReply = false) => {
      const found = knownConversation(conversationId);
      const stub: Conversation = found ?? {
        id: conversationId,
        status: "open",
        updatedAt: new Date().toISOString(),
        assigneeOperatorId: null,
        visitor: {
          id: "",
          name: t(isSavedReply ? "mobileSavedReply" : "visitorAnonymous"),
          email: null,
          pictureUrl: null,
        },
        lastMessage: null,
        handler: null,
        unread: !isSavedReply,
        snooze: null,
      };
      openConversation(stub);
    },
    [knownConversation, openConversation],
  );

  useEffect(() => {
    if (!openedId || isOffline || !isForeground) return;
    const timer = setInterval(() => void loadThread(openedId, false), 15_000);
    return () => clearInterval(timer);
  }, [isForeground, isOffline, loadThread, openedId]);

  const deliver = useCallback(
    async (reply: PendingReply) => {
      if (isOffline || !isForeground || activeDelivery.current || scopeRef.current !== scopeKey) {
        return;
      }
      activeDelivery.current = reply;
      setSendingId(reply.clientId);
      try {
        await outbox.deliver(reply, async (pending) => {
          await api.reply(
            pending.conversationId,
            pending.clientId,
            pending.body,
            pending.replyToMessageId ?? undefined,
            pending.linkPreview ?? undefined,
          );
        });
        if (activeDelivery.current !== reply) return;
        if (threadTarget.current?.conversationId === reply.conversationId) {
          await loadThread(reply.conversationId, false);
        }
        void refreshInbox(false);
      } catch (failure) {
        if (activeDelivery.current !== reply) return;
        if (failure instanceof ApiError && failure.status === 401) {
          await handleFailure(failure);
          return;
        }
        let issue: DeliveryIssue | null = "retry";
        if (failure instanceof ConnectionError) {
          setOffline(true);
          issue = null;
        } else if (failure instanceof ApiError) {
          if (failure.code === "conversation_closed") issue = "reopen";
          else if ([400, 403, 404, 413, 422].includes(failure.status)) issue = "rejected";
        }
        try {
          outbox.setDeliveryIssue(reply, issue);
          setReplyIssues((current) => {
            if (!Object.hasOwn(current, reply.clientId)) return current;
            const next = { ...current };
            delete next[reply.clientId];
            return next;
          });
        } catch {
          setReplyIssues((current) => ({ ...current, [reply.clientId]: issue }));
        }
        if (issue === "reopen" && threadTarget.current?.conversationId === reply.conversationId) {
          void loadThread(reply.conversationId, false);
        }
      } finally {
        if (activeDelivery.current === reply) {
          activeDelivery.current = null;
          setSendingId(null);
        }
      }
    },
    [
      api,
      handleFailure,
      isForeground,
      isOffline,
      loadThread,
      outbox,
      refreshInbox,
      scopeKey,
      scopeRef,
      setOffline,
    ],
  );

  const pendingReplies = outbox
    .list()
    .map((reply) =>
      Object.hasOwn(replyIssues, reply.clientId)
        ? { ...reply, deliveryIssue: replyIssues[reply.clientId] ?? null }
        : reply,
    );
  const nextReply = pendingReplies.find((reply) => reply.deliveryIssue === null);
  useEffect(() => {
    if (!isOffline && isForeground && !sendingId && nextReply) void deliver(nextReply);
  }, [deliver, isForeground, isOffline, nextReply, sendingId]);

  const send = (
    conversationId: string,
    body: string,
    replyToMessageId: string | null,
    preview: LinkPreview | null,
  ) => {
    const target = threadTarget.current;
    if (!target || target.scope !== scopeKey || target.conversationId !== conversationId) {
      return;
    }
    try {
      const reply = outbox.enqueue(conversationId, body, replyToMessageId, preview);
      setOutboxVersion((value) => value + 1);
      return reply.clientId;
    } catch {
      setError(t("mobileReplySaveFailed"));
    }
  };

  const saveDraft = (conversationId: string, draft: ReplyDraft) => {
    const target = threadTarget.current;
    if (!target || target.scope !== scopeKey || target.conversationId !== conversationId) {
      return;
    }
    try {
      outbox.saveDraft(conversationId, draft);
    } catch {
      setError(t("mobileReplySaveFailed"));
    }
  };

  const discard = (reply: PendingReply) => {
    Alert.alert(t("mobileDiscardTitle"), t("mobileDiscardText"), [
      { text: t("mobileKeepReply"), style: "cancel" },
      {
        text: t("draftDiscard"),
        style: "destructive",
        onPress: () => {
          try {
            if (outbox.discard(reply)) setOutboxVersion((value) => value + 1);
          } catch {
            setError(t("mobileDiscardFailed"));
          }
        },
      },
    ]);
  };

  const assign = async (operatorId: string) => {
    const target = threadTarget.current;
    if (!target || target.scope !== scopeKey) return;
    try {
      await api.assign(target.conversationId, operatorId);
      if (threadTarget.current === target) await loadThread(target.conversationId);
      if (scopeRef.current === scopeKey) await refreshInbox();
    } catch (failure) {
      if (scopeRef.current === scopeKey && threadTarget.current === target) {
        await handleFailure(failure);
      }
      throw failure;
    }
  };

  const changeStatus = async () => {
    const target = threadTarget.current;
    if (!target || target.scope !== scopeKey || !opened) return;
    try {
      const status =
        (thread?.conversation ?? opened.conversation).status === "open" ? "closed" : "open";
      await api.setStatus(target.conversationId, status);
      if (threadTarget.current === target) await loadThread(target.conversationId);
      if (scopeRef.current === scopeKey) await refreshInbox();
    } catch (failure) {
      if (scopeRef.current === scopeKey && threadTarget.current === target) {
        await handleFailure(failure);
      }
    }
  };

  const resetConversation = useCallback(() => {
    threadRequest.current += 1;
    threadTarget.current = null;
    openedRef.current = null;
    setOpened(null);
    threadCache.current.clear();
    setThread(null);
    setThreadLoading(false);
    activeDelivery.current = null;
    setSendingId(null);
  }, []);
  return {
    opened,
    openConversation,
    closeThread,
    openById,
    knownConversation,
    resetConversation,
    threadTarget,
    thread,
    threadLoading,
    loadThread,
    pendingReplies,
    deliver,
    sendingId,
    send,
    saveDraft,
    discard,
    assign,
    changeStatus,
  };
}
