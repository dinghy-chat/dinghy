import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard } from "react-native";
import type { LinkPreview } from "../../operator/src/link-preview.ts";
import { mergeMessages } from "../../operator/src/message-history.ts";
import { t } from "../../operator/src/text.ts";
import { createOutbox, type LocalCache, type PendingReply, type ReplyDraft } from "../outbox";
import type { DeliveryIssue } from "../reply-queue";
import { ApiError, ConnectionError, type DinghyApi, NoOlderPagesError } from "./api";
import { deliveryIssueOf } from "./delivery-issue";
import { dismissAlerts } from "./notifications";
import {
  isUnloaded,
  needsRenewal,
  reopenedThread,
  SAVED_MESSAGES,
  savedThread,
  withOlder,
  withoutCursor,
  withUpdate,
} from "./thread-history";
import { closeThreadRoute, openThreadRoute, type ThreadRoute } from "./thread-route";
import type { BulkAction, Conversation, Message, Older, Session, Thread } from "./types";
import { useThreadRefresh } from "./use-thread-refresh";

const NO_DRAFT: ReplyDraft = { body: "", removedLinks: [] };
const THREAD_CACHE_LIMIT = 5;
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
  // The newest request whose answer shows. An answer to an earlier one is out of date.
  const landedRequest = useRef(0);
  const [olderLoad, setOlderLoad] = useState<Exclude<Older, "done">>("ready");
  // What changed since the older page on its way was asked for. Null while none is.
  const pageChanges = useRef<Map<string, Message> | null>(null);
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

  /** Makes every load on its way out of date, as another conversation opens or this one closes. */
  const dropLoads = useCallback(() => {
    landedRequest.current = threadRequest.current;
    pageChanges.current = null;
    setOlderLoad("ready");
  }, []);

  const keepThread = useCallback((conversationId: string, next: Thread) => {
    const threads = threadCache.current;
    threads.delete(conversationId);
    threads.set(conversationId, next);
    const first = threads.keys().next().value;
    if (threads.size > THREAD_CACHE_LIMIT && first !== undefined) threads.delete(first);
    setThread(next);
  }, []);

  /**
   * Reads some pages above the loaded messages, or all of the loaded ones again for new attachment
   * addresses. One read runs at a time, beside the live changes, so a slow page never holds up a new
   * message. False when the history has to start over.
   */
  const loadPages = useCallback(
    async (conversationId: string, wanted: { pages: number } | "renewal") => {
      const isRenewal = wanted === "renewal";
      const kept = threadCache.current.get(conversationId);
      const oldest = kept?.messages[0];
      const newest = kept?.messages.at(-1);
      // Without a cursor, the load on its way replaces these messages.
      if (pageChanges.current !== null || !kept?.sync || !oldest || !newest) return true;
      const changes = new Map<string, Message>();
      pageChanges.current = changes;
      const isCurrent = () => pageChanges.current === changes && scopeRef.current === scopeKey;
      const refreshedAt = Date.now();
      if (!isRenewal) setOlderLoad("loading");
      try {
        const page = isRenewal
          ? await api.olderMessages(conversationId, String(BigInt(newest.seq) + 1n), {
              pages: Number.POSITIVE_INFINITY,
              until: oldest.seq,
            })
          : await api.olderMessages(conversationId, oldest.seq, wanted);
        const current = threadCache.current.get(conversationId);
        if (!isCurrent() || current === undefined) return true;
        // An older server ignores the position and sends the first page.
        if (isRenewal && page.messages.at(-1)?.id !== newest.id) throw new NoOlderPagesError();
        const next = {
          ...withOlder(current, page, changes),
          ...(isRenewal && { refreshedAt }),
        };
        keepThread(conversationId, next);
        if (isRenewal || current.messages.length < SAVED_MESSAGES) {
          cache.saveThread(conversationId, savedThread(next));
        }
        if (!isRenewal) setOlderLoad("ready");
      } catch (failure) {
        if (!isCurrent()) return true;
        if (failure instanceof NoOlderPagesError) {
          threadCache.current.set(
            conversationId,
            withoutCursor(threadCache.current.get(conversationId) ?? kept),
          );
          if (!isRenewal) setOlderLoad("failed");
          return false;
        }
        // The next refresh renews again.
        if (isRenewal) return true;
        // The app reconnects by itself, and the page is ready to load again then.
        setOlderLoad(failure instanceof ConnectionError ? "ready" : "failed");
        await handleFailure(failure);
      } finally {
        if (pageChanges.current === changes) pageChanges.current = null;
      }
      return true;
    },
    [api, cache, handleFailure, keepThread, scopeKey, scopeRef],
  );

  const loadThread = useCallback(
    async (conversationId: string, showLoading = true) => {
      const request = ++threadRequest.current;
      const requestScope = scopeKey;
      // Each new message starts a load. An earlier one still counts until a later one lands, or a
      // busy conversation on a slow network would never show, or be marked read.
      const isCurrent = () => {
        const target = threadTarget.current;
        return (
          scopeRef.current === requestScope &&
          request > landedRequest.current &&
          target?.scope === requestScope &&
          target.conversationId === conversationId
        );
      };
      if (showLoading) setThreadLoading(true);
      try {
        const cursor = threadCache.current.get(conversationId)?.sync?.cursor;
        let update = await api.thread(conversationId, cursor);
        if (!isCurrent()) return;
        const landed = threadCache.current.get(conversationId)?.sync?.cursor;
        if (cursor === undefined && landed !== undefined) {
          // Another load opened the conversation first, and older pages may be above it already.
          update = await api.thread(conversationId, landed);
          if (!isCurrent()) return;
        }
        const kept = threadCache.current.get(conversationId);
        // The cursor of these changes went away, so the messages under them may have too.
        if (!update.startsOver && kept?.sync === undefined) return;
        landedRequest.current = request;
        if (update.startsOver) {
          pageChanges.current = null;
          setOlderLoad((current) => (current === "loading" ? "ready" : current));
        } else {
          for (const message of update.messages) pageChanges.current?.set(message.id, message);
        }
        const result = withUpdate(kept, update);
        keepThread(conversationId, result);
        setOpened((current) =>
          current?.conversationId === conversationId
            ? { ...current, conversation: result.conversation, isLoaded: true }
            : current,
        );
        setThreadLoading(false);
        if (result.messages !== kept?.messages || result.refreshedAt !== kept.refreshedAt) {
          cache.saveThread(conversationId, savedThread(result));
        }
        if (needsRenewal(result)) void loadPages(conversationId, "renewal");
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
    [api, cache, forget, handleFailure, keepThread, loadPages, markRead, scopeKey, scopeRef],
  );

  /** Loads the messages above the loaded ones, a page at a time by default. */
  const loadOlder = useCallback(
    async (conversationId: string, pages = 1) => {
      if (isOffline || !threadCache.current.get(conversationId)?.hasMore) return;
      if (!(await loadPages(conversationId, { pages }))) await loadThread(conversationId, false);
    },
    [isOffline, loadPages, loadThread],
  );

  /** Shows a message that the server just answered with, instead of loading the thread for it. */
  const keepMessage = useCallback((message: Message) => {
    const kept = threadCache.current.get(message.conversationId);
    if (kept === undefined) return;
    pageChanges.current?.set(message.id, message);
    // A retry can confirm an old reply, which shows with its page.
    if (isUnloaded(kept, message)) return;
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
      dropLoads();
      draft.current = NO_DRAFT;
      try {
        draft.current = outbox.getDraft(conversation.id);
      } catch {
        setError(t("mobileReplySaveFailed"));
      }
      const stored =
        threadCache.current.get(conversation.id) ?? cache.thread<Thread>(conversation.id);
      const kept = stored && reopenedThread(stored);
      if (kept !== null) threadCache.current.set(conversation.id, kept);
      const next = { ...route, conversation, isLoaded, find };
      openedRef.current = next;
      setOpened(next);
      setThread(kept);
      void loadThread(conversation.id);
    },
    [cache, dropLoads, loadThread, outbox, scopeKey, setError],
  );

  // Back, Android's back button and a finished edge swipe all end here. A swipe that the operator
  // cancels never reports, so the conversation and its draft stay as they were.
  const closeThread = useCallback(
    (key: string) => {
      if (closeThreadRoute(openedRef.current, key)) return;
      Keyboard.dismiss();
      threadTarget.current = null;
      dropLoads();
      openedRef.current = null;
      setThreadLoading(false);
      setOpened(null);
      setThread(null);
    },
    [dropLoads],
  );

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
    dropLoads();
    threadTarget.current = null;
    openedRef.current = null;
    setOpened(null);
    threadCache.current.clear();
    readUpTo.current.clear();
    setThread(null);
    setThreadLoading(false);
    activeDelivery.current = null;
    setSendingId(null);
  }, [dropLoads]);
  const older: Older = thread?.hasMore ? olderLoad : "done";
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
    older,
    loadOlder,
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
