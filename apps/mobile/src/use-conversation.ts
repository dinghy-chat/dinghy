import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard } from "react-native";
import type { LinkPreview } from "../../operator/src/link-preview.ts";
import { mergeMessages } from "../../operator/src/message-history.ts";
import { t } from "../../operator/src/text.ts";
import { createOutbox, type LocalCache, type PendingReply, type ReplyDraft } from "../outbox";
import type { DeliveryIssue } from "../reply-queue";
import { ApiError, ConnectionError, type DinghyApi } from "./api";
import { deliveryIssueOf } from "./delivery-issue";
import { dismissAlerts } from "./notifications";
import { closeThreadRoute, openThreadRoute, type ThreadRoute } from "./thread-route";
import type { BulkAction, Conversation, Message, Session, Thread } from "./types";
import { useThreadRefresh } from "./use-thread-refresh";

const NO_DRAFT: ReplyDraft = { body: "", removedLinks: [] };
const THREAD_CACHE_LIMIT = 5;
/** The newest messages of a conversation that the phone keeps, so a long one stays quick to save. */
const SAVED_MESSAGES = 200;

/** What the phone keeps of a thread. A part of one loads again whole, so it keeps no cursor. */
function savedThread(thread: Thread): Thread {
  if (thread.messages.length <= SAVED_MESSAGES) return thread;
  const { sync: _sync, ...rest } = thread;
  return { ...rest, messages: thread.messages.slice(-SAVED_MESSAGES), hasMore: true };
}

/** The open conversation, and the search's words when a search found it by its messages. */
type OpenThread = ThreadRoute & {
  conversation: Conversation;
  /** False while `conversation` only stands in for one that an alert or a link named. */
  isLoaded: boolean;
  find: { words: string } | null;
};

export function useConversation({
  session,
  api,
  cache,
  scopeKey,
  scopeRef,
  findConversation,
  markRead,
  refreshInbox,
  handleFailure,
  setError,
  isForeground,
  isOffline,
  isLive,
  setOffline,
}: {
  session: Session;
  api: DinghyApi;
  cache: LocalCache;
  scopeKey: string;
  scopeRef: RefObject<string>;
  findConversation(id: string): Conversation | undefined;
  markRead(id: string): void;
  refreshInbox(showLoading?: boolean): Promise<void>;
  handleFailure(failure: unknown): Promise<void>;
  setError(message: string): void;
  isForeground: boolean;
  isOffline: boolean;
  isLive: boolean;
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
  // The open conversation's reply draft, for a composer that mounts again, such as when a tablet turns.
  const draft = useRef(NO_DRAFT);
  const threadSerial = useRef(0);
  const openedId = opened?.conversationId ?? null;
  const [thread, setThread] = useState<Thread | null>(null);
  const threadCache = useRef(new Map<string, Thread>());
  // The newest message this phone marked read in each conversation.
  const readUpTo = useRef(new Map<string, string>());
  const [threadLoading, setThreadLoading] = useState(false);
  // Goes up when a queued reply came, went or changed, and the queue is read again only then.
  const [outboxVersion, setOutboxVersion] = useState(0);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [replyIssues, setReplyIssues] = useState<Record<string, DeliveryIssue | null>>({});
  const activeDelivery = useRef<PendingReply | null>(null);
  const threadRequest = useRef(0);
  const threadTarget = useRef<{ scope: string; conversationId: string } | null>(null);
  const isSeen = useRef(isForeground);
  isSeen.current = isForeground;

  /** Drops the phone's copies of conversations that are gone, so no old alert shows them again. */
  const forget = useCallback(
    (conversationIds: string[]) => {
      for (const id of conversationIds) {
        threadCache.current.delete(id);
        cache.dropThread(id);
      }
    },
    [cache],
  );

  const loadThread = useCallback(
    async (conversationId: string, showLoading = true) => {
      const request = ++threadRequest.current;
      const requestScope = scopeKey;
      const isCurrent = () => {
        const target = threadTarget.current;
        return (
          scopeRef.current === requestScope &&
          threadRequest.current === request &&
          target?.scope === requestScope &&
          target.conversationId === conversationId
        );
      };
      const show = (result: Thread) => {
        setThread(result);
        setOpened((current) =>
          current?.conversationId === conversationId
            ? { ...current, conversation: result.conversation, isLoaded: true }
            : current,
        );
      };
      if (showLoading) setThreadLoading(true);
      try {
        const kept = threadCache.current.get(conversationId);
        let isDone = false;
        if (kept === undefined) {
          // A long conversation takes many requests, so its end shows first. A failure here is the
          // whole load's to report.
          void api.newestMessages(conversationId).then(
            (newest) => {
              if (!isDone && isCurrent()) show(newest);
            },
            () => undefined,
          );
        }
        const result = await api.thread(conversationId, kept).finally(() => {
          isDone = true;
        });
        if (!isCurrent()) return;
        const threads = threadCache.current;
        threads.delete(conversationId);
        threads.set(conversationId, result);
        const first = threads.keys().next().value;
        if (threads.size > THREAD_CACHE_LIMIT && first !== undefined) threads.delete(first);
        show(result);
        if (result.messages !== kept?.messages || result.refreshedAt !== kept.refreshedAt) {
          cache.saveThread(conversationId, savedThread(result));
        }
        const newest = result.messages.at(-1)?.seq;
        // Nobody reads it in the background or under the app lock. The return loads it again.
        if (newest === undefined || !isSeen.current) return;
        // Also with nothing new: a note edited to mention the operator sends an alert.
        void dismissAlerts(conversationId);
        if (readUpTo.current.get(conversationId) !== newest) {
          readUpTo.current.set(conversationId, newest);
          // The stream sends no event for a read, so the row loses its dot here.
          void api.markRead(conversationId, newest).then(
            () => {
              if (scopeRef.current === requestScope) markRead(conversationId);
            },
            // The next load tries again.
            () => readUpTo.current.delete(conversationId),
          );
        }
      } catch (failure) {
        if (isCurrent()) {
          if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
            forget([conversationId]);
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
    [api, cache, forget, handleFailure, markRead, scopeKey, scopeRef],
  );

  /** Shows a message that the server just answered with, instead of loading the thread for it. */
  const keepMessage = useCallback((message: Message) => {
    const kept = threadCache.current.get(message.conversationId);
    if (kept === undefined) return;
    const next = { ...kept, messages: mergeMessages(kept.messages, [message]) };
    threadCache.current.set(message.conversationId, next);
    if (threadTarget.current?.conversationId === message.conversationId) setThread(next);
  }, []);

  // The tabs stay mounted under the conversation, so their search, scroll and open contact are
  // still there after Back. A second open of the conversation on top refreshes it in place.
  const openConversation = useCallback(
    (conversation: Conversation, find: { words: string } | null = null, isLoaded = true) => {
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
      draft.current = NO_DRAFT;
      try {
        draft.current = outbox.getDraft(conversation.id);
      } catch {
        setError(t("mobileReplySaveFailed"));
      }
      const kept =
        threadCache.current.get(conversation.id) ?? cache.thread<Thread>(conversation.id);
      if (kept !== null) threadCache.current.set(conversation.id, kept);
      const next = { ...route, conversation, isLoaded, find };
      openedRef.current = next;
      setOpened(next);
      setThread(kept);
      void loadThread(conversation.id);
    },
    [cache, loadThread, outbox, scopeKey, setError],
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
          userId: null,
          country: null,
          timeZone: null,
          locale: null,
        },
        lastMessage: null,
        handler: null,
        unread: !isSavedReply,
        snooze: null,
        labelIds: [],
      };
      openConversation(stub, null, found !== undefined);
    },
    [knownConversation, openConversation],
  );

  useThreadRefresh(openedId, !isOffline && isForeground, isLive, loadThread);

  const deliver = useCallback(
    async (reply: PendingReply) => {
      if (isOffline || !isForeground || activeDelivery.current || scopeRef.current !== scopeKey) {
        return;
      }
      activeDelivery.current = reply;
      setSendingId(reply.clientId);
      try {
        await outbox.deliver(reply, async (pending) => {
          const sent = await api.reply(
            pending.conversationId,
            pending.clientId,
            pending.body,
            pending.replyToMessageId ?? undefined,
            pending.linkPreview ?? undefined,
          );
          keepMessage(sent);
        });
        setOutboxVersion((value) => value + 1);
        if (activeDelivery.current !== reply) return;
        // The live feed brings this change to the thread and the Inbox.
        if (isLive) return;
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
        const issue = deliveryIssueOf(failure);
        if (failure instanceof ConnectionError) setOffline(true);
        try {
          outbox.setDeliveryIssue(reply, issue);
          setOutboxVersion((value) => value + 1);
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
      isLive,
      isOffline,
      keepMessage,
      loadThread,
      outbox,
      refreshInbox,
      scopeKey,
      scopeRef,
      setOffline,
    ],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: outboxVersion asks for a read.
  const queued = useMemo(() => outbox.list(), [outbox, outboxVersion]);
  const pendingReplies = useMemo(
    () =>
      queued.map((reply) =>
        Object.hasOwn(replyIssues, reply.clientId)
          ? { ...reply, deliveryIssue: replyIssues[reply.clientId] ?? null }
          : reply,
      ),
    [queued, replyIssues],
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
      draft.current = NO_DRAFT;
      setOutboxVersion((value) => value + 1);
      return reply.clientId;
    } catch {
      setError(t("mobileReplySaveFailed"));
    }
  };

  const saveDraft = (conversationId: string, next: ReplyDraft) => {
    const target = threadTarget.current;
    if (!target || target.scope !== scopeKey || target.conversationId !== conversationId) {
      return;
    }
    draft.current = next;
    try {
      outbox.saveDraft(conversationId, next);
    } catch {
      setError(t("mobileReplySaveFailed"));
    }
  };

  /** Reads the queue again after something outside this screen wrote to it. */
  const reloadOutbox = useCallback(() => setOutboxVersion((value) => value + 1), []);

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

  /**
   * Changes the open conversation, then shows what the server made of it. A tapped alert can open
   * another one behind a question, so `key` says which one the operator was asked about.
   */
  const change = async (key: string, work: (conversationId: string) => Promise<unknown>) => {
    const target = threadTarget.current;
    if (!target || target.scope !== scopeKey || openedRef.current?.key !== key) {
      throw new Error("The conversation is no longer open");
    }
    try {
      await work(target.conversationId);
      if (threadTarget.current === target) await loadThread(target.conversationId);
      if (scopeRef.current === scopeKey) await refreshInbox();
    } catch (failure) {
      if (scopeRef.current === scopeKey && threadTarget.current === target) {
        await handleFailure(failure);
      }
      throw failure;
    }
  };

  /** Changes the conversations selected in the Inbox, in one request. */
  const changeMany = async (conversationIds: string[], action: BulkAction) => {
    const { results } = await api.bulk(conversationIds, action);
    if (action.action === "delete") forget(conversationIds);
    return results.map((one) => one.result);
  };

  /** Deletes the open conversation, and the phone's copy of it, and goes back to the tabs. */
  const deleteOpened = async (key: string) => {
    const open = openedRef.current;
    if (open?.key !== key) return;
    try {
      await api.deleteConversation(open.conversationId);
    } catch (failure) {
      await handleFailure(failure);
      return;
    }
    forget([open.conversationId]);
    closeThread(open.key);
    await refreshInbox();
  };

  const resetConversation = useCallback(() => {
    threadRequest.current += 1;
    threadTarget.current = null;
    openedRef.current = null;
    setOpened(null);
    threadCache.current.clear();
    readUpTo.current.clear();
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
    draft,
    saveDraft,
    discard,
    change,
    changeMany,
    deleteOpened,
    keepMessage,
    reloadOutbox,
    outboxVersion,
  };
}
