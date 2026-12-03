import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Appearance,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StatusBar,
  StyleSheet,
  useColorScheme,
  View,
} from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";
import type { LinkPreview } from "../operator/src/link-preview.ts";
import { t } from "../operator/src/text.ts";
import { createOutbox, type PendingReply, type ReplyDraft } from "./outbox";
import type { DeliveryIssue } from "./reply-queue";
import { AnalyticsScreen } from "./src/analytics-screen";
import { ApiError, ConnectionError, DinghyApi } from "./src/api";
import { clearSession, readSession, saveSession } from "./src/auth";
import {
  BottomNav,
  ConnectionBanner,
  ErrorBanner,
  readableError,
  type TabPage,
} from "./src/common";
import { ContactsScreen } from "./src/contacts-screen";
import { fontFiles } from "./src/fonts";
import { InboxScreen, SettingsScreen } from "./src/inbox-screens";
import {
  coldStartRoute,
  conversationFromRoute,
  listenForNotificationRoutes,
  type PushRegistration,
  type PushStatus,
  registerForPush,
  routeFromLink,
} from "./src/notifications";
import { SignInScreen } from "./src/sign-in-screen";
import { TabBarInsetContext } from "./src/tab-bar-inset";
import {
  day,
  displayTheme,
  night,
  type Palette,
  readThemePreference,
  saveThemePreference,
  styles,
  type ThemePreference,
} from "./src/theme";
import {
  closeThreadRoute,
  conversationBackEdge,
  openThreadRoute,
  type ThreadRoute,
} from "./src/thread-route";
import { ThreadScreen } from "./src/thread-screen";
import type { Conversation, Me, Member, NotificationRoute, Session, Thread } from "./src/types";
import { useReduceMotion } from "./src/use-reduce-motion";
import { VisitorsScreen } from "./src/visitors-screen";

const LIVE_COUNT_INTERVAL_MS = 30_000;
const RECONNECT_INTERVAL_MS = 5_000;
const RECONNECT_TIMEOUT_MS = 5_000;
const THREAD_CACHE_LIMIT = 5;
// Each screen draws its own header, so the native bar stays hidden.
const HIDDEN_HEADER = { hidden: true } as const;

/**
 * The conversation on top of the tabs, with the draft it opened with, and the search's words when a
 * search found it by its messages.
 */
type OpenThread = ThreadRoute & {
  conversation: Conversation;
  initialDraft: ReplyDraft;
  find: { words: string } | null;
};

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

function SignedInApp({
  session: initialSession,
  link,
  onLinkOpened,
  onSignedOut,
  palette,
  theme,
  onTheme,
}: {
  session: Session;
  /** A link that the app claims, such as a Telegram alert's button, to open once. */
  link: string | null;
  onLinkOpened(): void;
  onSignedOut(): void;
  palette: Palette;
  theme: ThemePreference;
  onTheme(theme: ThemePreference): void;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const iosThreadAnimation = reduceMotion ? "fade" : "simple_push";
  const [session, setSession] = useState(initialSession);
  const scopeKey = `${session.origin}\n${session.workspace.id}\n${session.operator.id}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const api = useMemo(() => new DinghyApi(session), [session]);
  const outbox = useMemo(
    () =>
      createOutbox({
        origin: session.origin,
        workspaceId: session.workspace.id,
        operatorId: session.operator.id,
      }),
    [session],
  );
  const [page, setPage] = useState<TabPage>("inbox");
  const [opened, setOpened] = useState<OpenThread | null>(null);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const threadSerial = useRef(0);
  const isThreadOpen = opened !== null;
  const openedId = opened?.conversationId ?? null;
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const showLiveBadge = page !== "visitors" && !isThreadOpen;
  useEffect(() => {
    if (!showLiveBadge) return;
    let active = true;
    let pending = false;
    const read = async () => {
      if (AppState.currentState !== "active" || pending) return;
      pending = true;
      try {
        const { count } = await api.liveVisitorCount();
        if (active) setLiveCount(count);
      } catch {
        if (active) setLiveCount(null);
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = setInterval(read, LIVE_COUNT_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void read();
    });
    return () => {
      active = false;
      clearInterval(timer);
      subscription.remove();
    };
  }, [api, showLiveBadge]);
  const [inboxQuery, setInboxQuery] = useState("");
  const [contactsQuery, setContactsQuery] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  const [tabBarHeight, setTabBarHeight] = useState(0);
  const [keyboardShown, setKeyboardShown] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", () => setKeyboardShown(true));
    const hide = Keyboard.addListener("keyboardWillHide", () => setKeyboardShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  // The dock floats over the list, which scrolls behind it. While the inbox search field is open,
  // the dock sits under the list instead, so the keyboard padding lifts it above the keyboard.
  const overlaysList =
    Platform.OS === "ios" &&
    !(page === "inbox" && keyboardShown) &&
    !(page === "contacts" && contactOpen);
  const [members, setMembers] = useState<Member[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [waiting, setWaiting] = useState(0);
  // Each workspace's waiting count, for the switcher. Empty with one workspace.
  const [waitingBy, setWaitingBy] = useState<Record<string, number>>({});
  const [thread, setThread] = useState<Thread | null>(null);
  const threadCache = useRef(new Map<string, Thread>());
  const [inboxLoading, setInboxLoading] = useState(false);
  const [hasInbox, setHasInbox] = useState(false);
  const [threadLoading, setThreadLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setOffline] = useState(false);
  const [isChecking, setChecking] = useState(false);
  const [isForeground, setForeground] = useState(
    () => AppState.currentState === null || AppState.currentState === "active",
  );
  const checkingScope = useRef<string | null>(null);
  const [, setOutboxVersion] = useState(0);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [replyIssues, setReplyIssues] = useState<Record<string, DeliveryIssue | null>>({});
  const activeDelivery = useRef<PendingReply | null>(null);
  const [pushStatus, setPushStatus] = useState<PushStatus>("checking");
  const [signingOut, setSigningOut] = useState(false);
  const pendingRoute = useRef<string | null>(null);
  const push = useRef<PushRegistration | null>(null);
  const consumedColdStart = useRef(false);
  const inboxRequest = useRef(0);
  const threadRequest = useRef(0);
  const routeRequest = useRef(0);
  const pushRequest = useRef(0);
  // The waiting counts: the last request sent, and the newest one whose answer shows.
  const countsRequest = useRef(0);
  const countsShown = useRef(0);
  const threadTarget = useRef<{ scope: string; conversationId: string } | null>(null);

  const handleFailure = useCallback(
    async (failure: unknown) => {
      if (failure instanceof ApiError && failure.status === 401) {
        await clearSession();
        onSignedOut();
        return;
      }
      if (failure instanceof ConnectionError) {
        setOffline(true);
        return;
      }
      setError(readableError(failure));
    },
    [onSignedOut],
  );

  const loadMembers = useCallback(async () => {
    try {
      const result = await api.members();
      if (scopeRef.current === scopeKey) setMembers(result.members);
    } catch (failure) {
      if (scopeRef.current === scopeKey) await handleFailure(failure);
    }
  }, [api, handleFailure, scopeKey]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state === "active");
    });
    return () => subscription.remove();
  }, []);

  const refreshInbox = useCallback(
    async (showLoading = true) => {
      const request = ++inboxRequest.current;
      const requestScope = scopeKey;
      if (showLoading) setInboxLoading(true);
      try {
        const [account, result] = await Promise.all([api.me(), api.conversations()]);
        if (scopeRef.current !== requestScope || inboxRequest.current !== request) return;
        setMe(account);
        setConversations(result.conversations);
        setWaiting(result.waiting);
        setHasInbox(true);
        if (account.workspaces.length > 1) {
          // The other workspaces have no stream here, so their counts load with the list.
          const countsId = ++countsRequest.current;
          void api.waitingByWorkspace().then(
            (counts) => {
              // An older answer still shows if no newer one arrived, even when a newer one failed.
              if (scopeRef.current === requestScope && countsId > countsShown.current) {
                countsShown.current = countsId;
                setWaitingBy(counts);
              }
            },
            () => undefined,
          );
        }
      } catch (failure) {
        if (scopeRef.current === requestScope && inboxRequest.current === request) {
          await handleFailure(failure);
        }
      } finally {
        if (scopeRef.current === requestScope && inboxRequest.current === request) {
          setInboxLoading(false);
        }
      }
    },
    [api, handleFailure, scopeKey],
  );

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
            () =>
              setConversations((current) =>
                current.map((row) => (row.id === conversationId ? { ...row, unread: false } : row)),
              ),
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
    [api, handleFailure, scopeKey],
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
    [loadThread, outbox, scopeKey],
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

  const openById = useCallback(
    (conversationId: string, isSavedReply = false) => {
      const found = conversations.find((item) => item.id === conversationId);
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
    [conversations, openConversation],
  );

  const openRoute = useCallback(
    async (route: NotificationRoute) => {
      const request = ++routeRequest.current;
      if (route.workspaceId && route.workspaceId !== session.workspace.id) {
        try {
          const account = await api.me();
          if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
          const workspace = account.workspaces.find(
            (item) => item.workspaceId === route.workspaceId,
          );
          if (!workspace || !route.conversationId) return;
          pendingRoute.current = route.conversationId;
          const next = {
            ...session,
            workspace: { id: workspace.workspaceId, name: workspace.name },
          };
          await saveSession(next);
          if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
          const nextScope = `${next.origin}\n${next.workspace.id}\n${next.operator.id}`;
          scopeRef.current = nextScope;
          inboxRequest.current += 1;
          threadRequest.current += 1;
          threadTarget.current = null;
          openedRef.current = null;
          setLiveCount(null);
          setPage("inbox");
          setOpened(null);
          threadCache.current.clear();
          setThread(null);
          setInboxLoading(false);
          setThreadLoading(false);
          setMe(null);
          setMembers([]);
          setHasInbox(false);
          setConversations([]);
          setWaiting(0);
          setWaitingBy({});
          setChecking(false);
          activeDelivery.current = null;
          setSendingId(null);
          setSession(next);
        } catch (failure) {
          if (routeRequest.current === request && scopeRef.current === scopeKey) {
            await handleFailure(failure);
          }
        }
        return;
      }
      if (routeRequest.current !== request || scopeRef.current !== scopeKey) return;
      const conversationId = conversationFromRoute(route, session.workspace.id);
      if (!conversationId) return;
      openById(conversationId);
    },
    [api, handleFailure, openById, scopeKey, session],
  );

  useEffect(() => {
    void refreshInbox();
  }, [refreshInbox]);

  // While the list shows, it refreshes every 30 seconds, and at once when the operator comes back
  // to it from a conversation or from another app. The first load shows its own spinner.
  const listShown = useRef(false);
  useEffect(() => {
    if (page !== "inbox" || isThreadOpen || isOffline || !isForeground) return;
    if (listShown.current) void refreshInbox(false);
    listShown.current = true;
    const timer = setInterval(() => void refreshInbox(false), LIVE_COUNT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isForeground, isOffline, isThreadOpen, page, refreshInbox]);

  useEffect(() => {
    if (!openedId || isOffline || !isForeground) return;
    const timer = setInterval(() => void loadThread(openedId, false), 15_000);
    return () => clearInterval(timer);
  }, [isForeground, isOffline, loadThread, openedId]);

  const checkConnection = useCallback(
    async (showChecking = false) => {
      if (!isForeground) return;
      if (showChecking) setChecking(true);
      if (checkingScope.current === scopeKey) return;
      checkingScope.current = scopeKey;
      try {
        await api.me(RECONNECT_TIMEOUT_MS);
        if (scopeRef.current !== scopeKey) return;
        setOffline(false);
        const target = threadTarget.current;
        if (target) void loadThread(target.conversationId, false);
        else if (page !== "inbox") void refreshInbox(false);
        void loadMembers();
      } catch (failure) {
        if (
          scopeRef.current !== scopeKey ||
          failure instanceof ConnectionError ||
          (failure instanceof ApiError && failure.status >= 500)
        )
          return;
        setOffline(false);
        await handleFailure(failure);
      } finally {
        if (checkingScope.current === scopeKey) checkingScope.current = null;
        if (scopeRef.current === scopeKey) setChecking(false);
      }
    },
    [api, handleFailure, isForeground, loadMembers, loadThread, page, refreshInbox, scopeKey],
  );

  useEffect(() => {
    if (!isOffline || !isForeground) return;
    void checkConnection();
    const timer = setInterval(() => void checkConnection(), RECONNECT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [checkConnection, isForeground, isOffline]);

  const syncPush = useCallback(
    async (requestPermission: boolean) => {
      const request = ++pushRequest.current;
      const requestScope = scopeKey;
      setPushStatus("checking");
      try {
        if (push.current) {
          const status = await push.current.refresh(requestPermission);
          if (status === "denied" || status === "unavailable") {
            await push.current.unregister();
            push.current = null;
          }
          if (pushRequest.current === request && scopeRef.current === requestScope) {
            setPushStatus(status);
          }
          return;
        }
        const setup = await registerForPush(api, requestPermission);
        if (pushRequest.current !== request || scopeRef.current !== requestScope) {
          setup.registration?.dispose();
          return;
        }
        push.current = setup.registration;
        setPushStatus(setup.status);
      } catch (failure) {
        if (pushRequest.current !== request || scopeRef.current !== requestScope) return;
        if (
          failure instanceof ApiError &&
          failure.status === 409 &&
          failure.code === "push_unavailable"
        ) {
          setPushStatus("unavailable");
          return;
        }
        if (failure instanceof ApiError && failure.status === 401) {
          await handleFailure(failure);
          return;
        }
        setPushStatus("error");
      }
    },
    [api, handleFailure, scopeKey],
  );

  useEffect(() => {
    push.current?.dispose();
    push.current = null;
    void syncPush(true);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncPush(false);
    });
    return () => {
      appState.remove();
      push.current?.dispose();
      push.current = null;
    };
  }, [syncPush]);

  useEffect(() => {
    const target = pendingRoute.current;
    if (!target) return;
    pendingRoute.current = null;
    void openRoute({ workspaceId: session.workspace.id, conversationId: target });
  }, [openRoute, session.workspace.id]);

  useEffect(() => {
    if (!consumedColdStart.current) {
      consumedColdStart.current = true;
      void coldStartRoute().then((route) => {
        if (route) void openRoute(route);
      });
    }
    return listenForNotificationRoutes((route) => void openRoute(route));
  }, [openRoute]);

  useEffect(() => {
    if (link === null) return;
    onLinkOpened();
    const route = routeFromLink(link, session.origin);
    if (route.conversationId) void openRoute(route);
  }, [link, onLinkOpened, openRoute, session.origin]);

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
    [api, handleFailure, isForeground, isOffline, loadThread, outbox, refreshInbox, scopeKey],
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

  const changeAway = async () => {
    try {
      const answer = await api.setAway(!(me?.away ?? false));
      setMe((current) => current && { ...current, away: answer.away });
    } catch (failure) {
      await handleFailure(failure);
    }
  };

  const switchWorkspace = async (workspaceId: string) => {
    setInboxQuery("");
    setContactsQuery("");
    const workspace = me?.workspaces.find((item) => item.workspaceId === workspaceId);
    if (!workspace || workspace.workspaceId === session.workspace.id) return;
    const next = {
      ...session,
      workspace: { id: workspace.workspaceId, name: workspace.name },
    };
    try {
      await saveSession(next);
    } catch (failure) {
      setError(readableError(failure));
      return;
    }
    const nextScope = `${next.origin}\n${next.workspace.id}\n${next.operator.id}`;
    scopeRef.current = nextScope;
    inboxRequest.current += 1;
    threadRequest.current += 1;
    routeRequest.current += 1;
    threadTarget.current = null;
    pendingRoute.current = null;
    openedRef.current = null;
    setLiveCount(null);
    setPage("inbox");
    setOpened(null);
    threadCache.current.clear();
    setThread(null);
    setMe(null);
    setMembers([]);
    setHasInbox(false);
    setConversations([]);
    setWaiting(0);
    setWaitingBy({});
    setChecking(false);
    activeDelivery.current = null;
    setSendingId(null);
    setInboxLoading(false);
    setThreadLoading(false);
    setSession(next);
  };

  const accountDeleted = async () => {
    push.current?.dispose();
    push.current = null;
    // The account is gone on the server, so the phone leaves it even if its storage fails.
    await clearSession().catch(() => undefined);
    Alert.alert(t("mobileDeleteAccountDeleted"));
    onSignedOut();
  };

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await api.signOut();
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.status === 401)) {
        setError(t("mobileSignOutFailed"));
        setSigningOut(false);
        return;
      }
    }
    push.current?.dispose();
    push.current = null;
    await clearSession();
    onSignedOut();
  };

  const banner = (
    <>
      {isOffline && (
        <ConnectionBanner
          isChecking={isChecking}
          onCheck={() => void checkConnection(true)}
          palette={palette}
        />
      )}
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} palette={palette} />}
    </>
  );
  const workspace =
    me?.workspaces.find((item) => item.workspaceId === session.workspace.id) ?? null;

  return (
    <ScreenStack style={[styles.app, { backgroundColor: palette.paper }]}>
      <ScreenStackItem
        activityState={2}
        contentStyle={{ backgroundColor: palette.paper }}
        headerConfig={HIDDEN_HEADER}
        // The tabs end editing as a conversation covers them. This also closes the keyboard of the
        // native inbox search field, which Keyboard.dismiss does not reach.
        hideKeyboardOnSwipe
        screenId="tabs"
        style={StyleSheet.absoluteFill}
      >
        <View style={[styles.app, { paddingTop: insets.top }]}>
          {/* The tab's pixel sky continues behind the status bar. */}
          {!(page === "contacts" && contactOpen) && (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: insets.top,
                backgroundColor: page === "inbox" ? palette.cover : palette.analyticsSky,
              }}
            />
          )}
          {banner}
          <KeyboardAvoidingView
            style={styles.mainPage}
            behavior={Platform.OS === "ios" && page === "inbox" ? "padding" : undefined}
          >
            <TabBarInsetContext.Provider value={overlaysList ? tabBarHeight : 0}>
              <View style={styles.mainPage}>
                {page === "inbox" && (
                  <InboxScreen
                    // A switch starts the Inbox fresh, so no search results stay from the other workspace.
                    key={session.workspace.id}
                    api={api}
                    conversations={conversations}
                    isOffline={isOffline}
                    hasInbox={hasInbox}
                    loading={inboxLoading}
                    me={me}
                    onOpen={openConversation}
                    onOpenPending={(id) => openById(id, true)}
                    onRefresh={() => refreshInbox(false)}
                    palette={palette}
                    pending={pendingReplies}
                    session={session}
                    meId={session.operator.id}
                    onAccount={() => setPage("settings")}
                    onWorkspace={(workspaceId) => void switchWorkspace(workspaceId)}
                    query={inboxQuery}
                    onClearSearch={() => setInboxQuery("")}
                    topInset={0}
                    waiting={waiting}
                    waitingBy={waitingBy}
                  />
                )}
                {page === "contacts" && (
                  <ContactsScreen
                    api={api}
                    palette={palette}
                    topInset={0}
                    onDetailChange={setContactOpen}
                    query={contactsQuery}
                    onQuery={setContactsQuery}
                    readOnly={workspace?.readOnly ?? true}
                    onOpenConversation={(id) => openById(id)}
                  />
                )}
                {page === "visitors" && (
                  <VisitorsScreen
                    api={api}
                    palette={palette}
                    topInset={0}
                    isCovered={isThreadOpen}
                    onOpenConversation={(id) => openById(id)}
                    onCount={setLiveCount}
                  />
                )}
                {page === "analytics" && (
                  <AnalyticsScreen api={api} palette={palette} topInset={0} />
                )}
                {page === "settings" && (
                  <SettingsScreen
                    api={api}
                    session={session}
                    topInset={0}
                    me={me}
                    members={members}
                    onAway={changeAway}
                    onEnablePush={() =>
                      pushStatus === "denied" || pushStatus === "enabled"
                        ? void Linking.openSettings()
                        : void syncPush(true)
                    }
                    onProfileSaved={(account) => {
                      setMe(account);
                      setMembers((current) =>
                        current.map((member) =>
                          member.id === account.id
                            ? {
                                ...member,
                                name: account.name,
                                email: account.email,
                                pictureUrl: account.pictureUrl,
                              }
                            : member,
                        ),
                      );
                      const next = {
                        ...session,
                        operator: { ...session.operator, name: account.name },
                      };
                      setSession(next);
                      void saveSession(next).catch(() => undefined);
                    }}
                    onAccountDeleted={() => void accountDeleted()}
                    onSessionEnded={(failure) => void handleFailure(failure)}
                    onSignOut={signOut}
                    onWorkspace={(workspaceId) => void switchWorkspace(workspaceId)}
                    onWorkspaceRenamed={(name) => {
                      const next = { ...session, workspace: { ...session.workspace, name } };
                      setSession(next);
                      setMe((current) =>
                        current === null
                          ? current
                          : {
                              ...current,
                              workspaces: current.workspaces.map((workspace) =>
                                workspace.workspaceId === session.workspace.id
                                  ? { ...workspace, name }
                                  : workspace,
                              ),
                            },
                      );
                      void saveSession(next).catch(() => undefined);
                    }}
                    onTheme={onTheme}
                    palette={palette}
                    pushStatus={pushStatus}
                    signingOut={signingOut}
                    theme={theme}
                  />
                )}
              </View>
            </TabBarInsetContext.Provider>
            <View
              pointerEvents="box-none"
              style={overlaysList ? [StyleSheet.absoluteFill, { top: undefined }] : undefined}
              onLayout={
                overlaysList
                  ? (event) => setTabBarHeight(event.nativeEvent.layout.height)
                  : undefined
              }
            >
              <BottomNav
                liveCount={liveCount}
                onPage={(next) => {
                  setInboxQuery("");
                  setContactsQuery("");
                  setPage(next);
                }}
                query={inboxQuery}
                onQuery={setInboxQuery}
                page={page}
                palette={palette}
              />
            </View>
          </KeyboardAvoidingView>
        </View>
      </ScreenStackItem>
      {opened && (
        <ScreenStackItem
          key={opened.key}
          activityState={2}
          contentStyle={{ backgroundColor: palette.paper }}
          // Use the native pan transition only within the strip reserved for Back.
          customAnimationOnSwipe={Platform.OS === "ios"}
          fullScreenSwipeEnabled={Platform.OS === "ios"}
          gestureResponseDistance={{ end: conversationBackEdge }}
          stackAnimation={Platform.OS === "ios" ? iosThreadAnimation : "default"}
          headerConfig={HIDDEN_HEADER}
          hideKeyboardOnSwipe
          onDismissed={() => closeThread(opened.key)}
          replaceAnimation="push"
          screenId={opened.key}
          style={StyleSheet.absoluteFill}
        >
          <View style={[styles.app, { paddingTop: insets.top, backgroundColor: palette.paper }]}>
            {banner}
            <ThreadScreen
              api={api}
              bottomInset={insets.bottom}
              conversation={opened.conversation}
              find={opened.find}
              isOffline={isOffline}
              loading={threadLoading}
              initialDraft={opened.initialDraft}
              meId={session.operator.id}
              members={members}
              workspace={workspace}
              onHandoff={assign}
              onAssign={() => assign(session.operator.id).catch(() => undefined)}
              onBack={() => closeThread(opened.key)}
              onDiscard={discard}
              onError={handleFailure}
              onReload={() => {
                if (threadTarget.current?.conversationId === opened.conversationId) {
                  void loadThread(opened.conversationId);
                }
              }}
              onRetry={deliver}
              onOpenConversation={(id) => openById(id)}
              onDraftChange={(draft) => saveDraft(opened.conversationId, draft)}
              onSend={(body, replyToMessageId, preview) =>
                send(opened.conversationId, body, replyToMessageId, preview)
              }
              onStatus={changeStatus}
              palette={palette}
              pending={pendingReplies.filter(
                (reply) => reply.conversationId === opened.conversationId,
              )}
              sendingId={sendingId}
              thread={thread}
            />
          </View>
        </ScreenStackItem>
      )}
    </ScreenStack>
  );
}

function AppContent() {
  const [fontsLoaded, fontError] = useFonts(fontFiles);
  const insets = useSafeAreaInsets();
  const systemTheme = useColorScheme();
  const [theme, setTheme] = useState<ThemePreference | undefined>(undefined);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // A link that the app claims waits here while the operator signs in.
  const [link, setLink] = useState<string | null>(null);
  const isNight = displayTheme(session != null, theme ?? "system", systemTheme) === "dark";
  const palette = isNight ? night : day;
  // Native alerts, action sheets and keyboards follow the app's theme, not the phone's.
  const nativeTheme =
    session == null ? "light" : theme === "light" || theme === "dark" ? theme : "unspecified";
  useEffect(() => Appearance.setColorScheme(nativeTheme), [nativeTheme]);
  useEffect(() => {
    let active = true;
    void readThemePreference().then(
      (saved) => {
        if (active) setTheme(saved);
      },
      () => {
        if (active) setTheme("system");
      },
    );
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    void readSession().then(
      (storedSession) => {
        if (active) setSession(storedSession);
      },
      () => {
        if (active) setSession(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    void Linking.getInitialURL().then((url) => {
      if (url) setLink(url);
    });
    const subscription = Linking.addEventListener("url", ({ url }) => setLink(url));
    return () => subscription.remove();
  }, []);
  const isReady =
    theme !== undefined && session !== undefined && (fontsLoaded || fontError !== null);
  useEffect(() => {
    if (isReady) SplashScreen.hide();
  }, [isReady]);
  if (!isReady) return null;
  return (
    <>
      <StatusBar barStyle={isNight ? "light-content" : "dark-content"} />
      {session === null ? (
        <SignInScreen
          topInset={insets.top}
          bottomInset={insets.bottom}
          onSignedIn={setSession}
          palette={palette}
        />
      ) : (
        <SignedInApp
          key={`${session.origin}-${session.workspace.id}-${session.operator.id}`}
          link={link}
          onLinkOpened={() => setLink(null)}
          onSignedOut={() => setSession(null)}
          onTheme={(next) => {
            setTheme(next);
            void saveThemePreference(next).catch(() => undefined);
          }}
          palette={palette}
          session={session}
          theme={theme}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}
