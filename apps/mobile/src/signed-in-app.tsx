import { fetch } from "expo/fetch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";
import { mobileAnalytics } from "../../../ee/operator/mobile-analytics.ts";
import { t } from "../../operator/src/text.ts";
import { AnalyticsScreen } from "./analytics-screen";
import { ApiError, ConnectionError, DinghyApi } from "./api";
import { clearSession, saveSession } from "./auth";
import { BottomNav, ConnectionBanner, ErrorBanner, readableError, type TabPage } from "./common";
import { ContactsScreen } from "./contacts-screen";
import { InboxScreen, SettingsScreen } from "./inbox-screens";
import { useKeyboardVisible } from "./keyboard-motion";
import { TabBarInsetContext } from "./tab-bar-inset";
import { type Palette, styles, type ThemePreference } from "./theme";
import { conversationBackEdge } from "./thread-route";
import { ThreadScreen } from "./thread-screen";
import type { Me, Member, Session } from "./types";
import { useConversation } from "./use-conversation";
import { useInbox, useInboxRefresh } from "./use-inbox";
import { useLiveCount } from "./use-live-count";
import { useNotificationRoutes } from "./use-notification-routes";
import { usePush } from "./use-push";
import { useReduceMotion } from "./use-reduce-motion";
import { VisitorsScreen } from "./visitors-screen";

const RECONNECT_INTERVAL_MS = 5_000;
const RECONNECT_TIMEOUT_MS = 5_000;
// Each screen draws its own header, so the native bar stays hidden.
const HIDDEN_HEADER = { hidden: true } as const;

export function SignedInApp({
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
  const [page, setPage] = useState<TabPage>("inbox");
  const [inboxQuery, setInboxQuery] = useState("");
  const [contactsQuery, setContactsQuery] = useState("");
  const [editingMessage, setEditingMessage] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [tabBarHeight, setTabBarHeight] = useState(0);
  const keyboardVisible = useKeyboardVisible(reduceMotion);
  // The dock floats over the list, which scrolls behind it. While the inbox search field is open,
  // the dock sits under the list instead, so the keyboard padding lifts it above the keyboard.
  const overlaysList =
    Platform.OS === "ios" &&
    !(page === "inbox" && keyboardVisible) &&
    !(page === "contacts" && contactOpen);
  const [members, setMembers] = useState<Member[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setOffline] = useState(false);
  const [isChecking, setChecking] = useState(false);
  const [isForeground, setForeground] = useState(
    () => AppState.currentState === null || AppState.currentState === "active",
  );
  const checkingScope = useRef<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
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

  const {
    conversations,
    findConversation,
    waiting,
    waitingBy,
    hasInbox,
    inboxLoading,
    markRead,
    refreshInbox,
    resetInbox,
    scope,
    setScope,
    hasMore,
    loadingMore,
    loadMore,
  } = useInbox(api, scopeKey, scopeRef, setMe, handleFailure);

  const {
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
  } = useConversation({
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
  });
  const isThreadOpen = opened !== null;
  const analytics = useRef<ReturnType<typeof mobileAnalytics> | null>(null);
  // Wait for the server to confirm the saved session before identifying the operator.
  const operatorId = me?.id;
  useEffect(() => {
    if (!operatorId) return;
    const tracker = mobileAnalytics(session.origin, operatorId, Platform.OS, fetch);
    analytics.current = tracker;
    return () => {
      tracker.stop();
      analytics.current = null;
    };
  }, [session.origin, operatorId]);
  const screen = isThreadOpen
    ? "conversation"
    : page === "contacts" && contactOpen
      ? "contact"
      : page;
  useEffect(() => {
    if (operatorId && isForeground && !isOffline) void analytics.current?.screen(screen);
  }, [operatorId, isForeground, isOffline, screen]);

  const { liveCount, setLiveCount } = useLiveCount(api, page !== "visitors" && !isThreadOpen);

  useInboxRefresh(
    page === "inbox" && !isThreadOpen && !isOffline && isForeground,
    refreshInbox,
    hasInbox,
  );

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
        if (!target && page !== "inbox") void refreshInbox(false);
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
    [api, handleFailure, isForeground, loadMembers, page, refreshInbox, scopeKey, threadTarget],
  );

  useEffect(() => {
    if (!isOffline || !isForeground) return;
    void checkConnection();
    const timer = setInterval(() => void checkConnection(), RECONNECT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [checkConnection, isForeground, isOffline]);

  const { pushStatus, syncPush, disposePush } = usePush(api, scopeKey, scopeRef, handleFailure);
  const showWorkspace = useCallback(
    (next: Session) => {
      const nextScope = `${next.origin}\n${next.workspace.id}\n${next.operator.id}`;
      scopeRef.current = nextScope;
      resetConversation();
      setLiveCount(null);
      setPage("inbox");
      setMe(null);
      setMembers([]);
      resetInbox();
      setChecking(false);
      setSession(next);
    },
    [resetInbox, resetConversation, setLiveCount],
  );
  const onNotificationReceived = useCallback(
    (conversationId: string) => {
      if (!isForeground || isOffline) return;
      const target = threadTarget.current;
      if (target?.scope === scopeKey && target.conversationId === conversationId) {
        void loadThread(conversationId, false);
      }
      if (!target && page === "inbox") void refreshInbox(false);
    },
    [isForeground, isOffline, loadThread, page, refreshInbox, scopeKey, threadTarget],
  );
  const cancelRoute = useNotificationRoutes({
    api,
    session,
    scopeKey,
    scopeRef,
    link,
    onLinkOpened,
    openById,
    onReceived: onNotificationReceived,
    showWorkspace,
    handleFailure,
  });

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
    cancelRoute();
    showWorkspace(next);
  };

  const accountDeleted = async () => {
    disposePush();
    await clearSession();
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
    disposePush();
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
            behavior={page === "inbox" && !isThreadOpen ? "padding" : undefined}
          >
            <TabBarInsetContext.Provider value={overlaysList ? tabBarHeight : 0}>
              <View style={styles.mainPage}>
                {page === "inbox" && (
                  <InboxScreen
                    // A switch starts the Inbox fresh, so no search results stay from the other workspace.
                    key={session.workspace.id}
                    api={api}
                    conversations={conversations}
                    knownConversation={knownConversation}
                    isOffline={isOffline}
                    hasInbox={hasInbox}
                    hasMore={hasMore}
                    loadingMore={loadingMore}
                    onMore={loadMore}
                    scope={scope}
                    onScope={setScope}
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
                    keyboardVisible={keyboardVisible}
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
                keyboardVisible={keyboardVisible}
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
          gestureEnabled={!editingMessage}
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
              keyboardVisible={keyboardVisible}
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
              onEditingChange={setEditingMessage}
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
