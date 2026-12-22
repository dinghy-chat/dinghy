import { Image } from "expo-image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";
import { t } from "../../operator/src/text.ts";
import { clearOperator, clearWorkspace, createCache, createOutbox } from "../outbox";
import { AnalyticsScreen } from "./analytics-screen";
import { ApiError, ConnectionError, DinghyApi } from "./api";
import { clearSession, saveSession } from "./auth";
import { BottomNav, ConnectionBanner, ErrorBanner, readableError, type TabPage } from "./common";
import { ContactsScreen } from "./contacts-screen";
import { fonts } from "./fonts";
import { InboxScreen } from "./inbox-screen";
import { useKeyboardVisible } from "./keyboard-motion";
import { useLabels } from "./labels";
import { openSession } from "./membership";
import {
  type AlertReply,
  dismissAllAlerts,
  setIconCount,
  setShownConversation,
} from "./notifications";
import { useReplayNotice } from "./replay-notice";
import { SettingsScreen } from "./settings-screen";
import { TabBarInsetContext } from "./tab-bar-inset";
import { TabPane } from "./tab-pane";
import { type Palette, styles, type ThemePreference } from "./theme";
import { conversationBackEdge, threadAnimation } from "./thread-route";
import { ThreadScreen } from "./thread-screen";
import type { Me, Member, Session } from "./types";
import { useForeground, useReconnect } from "./use-app-activity";
import { useChanges } from "./use-changes";
import { useConversation } from "./use-conversation";
import { useInbox, useInboxRefresh } from "./use-inbox";
import { useLiveCount } from "./use-live-count";
import { useNotificationRoutes } from "./use-notification-routes";
import { usePresence } from "./use-presence";
import { usePush } from "./use-push";
import { useReduceMotion } from "./use-reduce-motion";
import { scopeOf, useScope } from "./use-scope";
import { VisitorsScreen } from "./visitors-screen";

const RECONNECT_TIMEOUT_MS = 5_000;
/** A tablet's shorter side, in points, which no phone reaches. */
const TABLET_SIDE = 600;
/** The least width that holds the list and a conversation side by side. */
const TWO_PANES_WIDTH = 840;
const LIST_PANE_WIDTH = 380;
// Each screen draws its own header.
const HIDDEN_HEADER = { hidden: true } as const;

export function SignedInApp({
  session: initialSession,
  link,
  onLinkOpened,
  onSignedOut,
  palette,
  theme,
  onTheme,
  hasAppLock,
  onAppLock,
}: {
  session: Session;
  /** A link that the app claims, such as a Telegram alert's button, to open once. */
  link: string | null;
  onLinkOpened(): void;
  onSignedOut(): void;
  palette: Palette;
  theme: ThemePreference;
  onTheme(theme: ThemePreference): void;
  hasAppLock: boolean;
  /** Turns the app lock on or off. It rejects when the phone has no passcode to ask for. */
  onAppLock(isOn: boolean): Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const window = useWindowDimensions();
  const isWide =
    Math.min(window.width, window.height) >= TABLET_SIDE && window.width >= TWO_PANES_WIDTH;
  const [session, setSession] = useState(initialSession);
  const { scopeKey, scopeRef, endScope } = useScope(session);
  const api = useMemo(() => new DinghyApi(session), [session]);
  const cache = useMemo(
    () =>
      createCache({
        origin: session.origin,
        workspaceId: session.workspace.id,
        operatorId: session.operator.id,
      }),
    [session],
  );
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
  const isForeground = useForeground();
  const checkingScope = useRef<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [isLive, setLive] = useState(false);
  // Set below, as it needs what the hooks under this return.
  const leaveWorkspace = useRef<(next: Session | null) => Promise<void>>(async () => undefined);
  const owner = useMemo(
    () => ({ origin: session.origin, operatorId: session.operator.id }),
    [session.origin, session.operator.id],
  );
  /** Closes this workspace when the operator is no longer in it, and says whether they still are. */
  const checkMembership = useCallback(async () => {
    const account = await api.me();
    if (scopeRef.current !== scopeKey) return false;
    const next = openSession(account, session);
    if (next === session) return true;
    await leaveWorkspace.current(next);
    return false;
  }, [api, scopeKey, scopeRef, session]);
  const handleFailure = useCallback(
    async (failure: unknown) => {
      // A removed member gets the same answer as for a conversation that is gone.
      if (failure instanceof ApiError && failure.status === 404) {
        if (!(await checkMembership().catch(() => true))) return;
      }
      if (failure instanceof ApiError && failure.status === 401) {
        endScope();
        clearOperator(owner, { keepsReplies: true });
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
    [checkMembership, endScope, onSignedOut, owner],
  );

  const loadMembers = useCallback(async () => {
    try {
      const result = await api.members();
      if (scopeRef.current === scopeKey) setMembers(result.members);
    } catch (failure) {
      if (scopeRef.current === scopeKey) await handleFailure(failure);
    }
  }, [api, handleFailure, scopeKey, scopeRef]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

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
    snoozeEndsInMs,
  } = useInbox(api, cache, scopeKey, scopeRef, setMe, handleFailure);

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
    draft,
    saveDraft,
    discard,
    change,
    deleteOpened,
    keepMessage,
    reloadOutbox,
  } = useConversation({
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
  });
  const isThreadOpen = opened !== null;
  const openedId = opened?.conversationId ?? null;
  const { notice, replayEnabled } = useReplayNotice(
    session.origin,
    me?.id,
    isForeground,
    isOffline,
    page === "contacts" && contactOpen ? "contact" : page,
    opened?.key,
    palette,
  );
  const isTabCovered = isThreadOpen && !isWide;
  const { liveCount, setLiveCount } = useLiveCount(api, page !== "visitors" && !isTabCovered);

  useInboxRefresh(
    page === "inbox" && !isTabCovered && !isOffline && isForeground,
    refreshInbox,
    hasInbox,
    isLive,
    snoozeEndsInMs,
  );
  const [draftsVersion, setDraftsVersion] = useState(0);
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const labels = useLabels(api, workspaceVersion);
  const typing = useChanges(api, isForeground && !isOffline, openedId, {
    onBatch({ conversations: changed, drafts, isAccount }) {
      const isOpened = (ids: typeof changed) =>
        openedId !== null && (ids === "all" || ids.has(openedId));
      if (openedId !== null && isOpened(changed)) void loadThread(openedId, false);
      if (isOpened(drafts)) setDraftsVersion((current) => current + 1);
      // Also behind a conversation or another tab, as the icon shows the waiting count.
      void refreshInbox(false, !isAccount);
      if (!isAccount) return;
      void loadMembers();
      setWorkspaceVersion((current) => current + 1);
    },
    onReceipts(visitorId) {
      if (openedId !== null && visitorId === opened?.conversation.visitor.id) {
        void loadThread(openedId, false);
      }
    },
    onLive: setLive,
    // Reading the account settles it: the session or the membership ended, or the feed opens again.
    onRefused: () => void checkMembership().catch(handleFailure),
  });
  const { viewers, leave } = usePresence(api, openedId, isForeground && !isOffline);

  const waitingTotal = Object.values({ ...waitingBy, [session.workspace.id]: waiting }).reduce(
    (sum, count) => sum + count,
    0,
  );
  useEffect(() => {
    if (hasInbox) setIconCount(waitingTotal);
  }, [hasInbox, waitingTotal]);
  useEffect(() => {
    setShownConversation(isForeground ? openedId : null);
    return () => setShownConversation(null);
  }, [isForeground, openedId]);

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
    [
      api,
      handleFailure,
      isForeground,
      loadMembers,
      page,
      refreshInbox,
      scopeKey,
      threadTarget,
      scopeRef,
    ],
  );

  useReconnect(isOffline && isForeground, checkConnection);

  const { pushStatus, syncPush, disposePush } = usePush(api, scopeKey, scopeRef, handleFailure);
  const showWorkspace = useCallback(
    (next: Session) => {
      scopeRef.current = scopeOf(next);
      resetConversation();
      setLiveCount(null);
      setPage("inbox");
      setMe(null);
      setMembers([]);
      resetInbox();
      setChecking(false);
      setSession(next);
    },
    [resetInbox, resetConversation, scopeRef, setLiveCount],
  );
  const onNotificationReceived = useCallback(
    (conversationId: string) => {
      // The live feed brought the same message.
      if (!isForeground || isOffline || isLive) return;
      const target = threadTarget.current;
      if (target?.scope === scopeKey && target.conversationId === conversationId) {
        void loadThread(conversationId, false);
      }
      if (!target && page === "inbox") void refreshInbox(false);
    },
    [isForeground, isLive, isOffline, loadThread, page, refreshInbox, scopeKey, threadTarget],
  );
  const queueAlertReply = useCallback(
    ({ workspaceId, conversationId, body }: AlertReply) => {
      try {
        createOutbox({ ...owner, workspaceId }).enqueueFromAlert(conversationId, body);
        reloadOutbox();
      } catch {
        setError(t("mobileReplySaveFailed"));
      }
    },
    [owner, reloadOutbox],
  );
  const refuseAlertReply = useCallback(() => setError(t("mobileReplyOtherAccount")), []);
  const cancelRoute = useNotificationRoutes({
    api,
    session,
    scopeKey,
    scopeRef,
    link,
    onLinkOpened,
    openById,
    onReceived: onNotificationReceived,
    onReply: queueAlertReply,
    onForeignReply: refuseAlertReply,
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

  /** Leaves nothing of the account on the phone. */
  const forget = async () => {
    endScope();
    disposePush();
    setIconCount(0);
    clearOperator(owner, { keepsReplies: false });
    await Promise.allSettled([
      dismissAllAlerts(),
      Image.clearDiskCache(),
      Image.clearMemoryCache(),
    ]);
    await clearSession();
  };

  const accountDeleted = async () => {
    await forget();
    Alert.alert(t("mobileDeleteAccountDeleted"));
    onSignedOut();
  };

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    const comeBack = await leave();
    try {
      await api.signOut();
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.status === 401)) {
        comeBack();
        setError(t("mobileSignOutFailed"));
        setSigningOut(false);
        return;
      }
    }
    await forget();
    onSignedOut();
  };

  leaveWorkspace.current = async (next) => {
    const left = session.workspace;
    if (next === null) {
      // The server has nothing more to show this account, so its session ends too.
      void api.signOut().catch(() => undefined);
      await forget();
      Alert.alert(t("noWorkspace"));
      onSignedOut();
      return;
    }
    cancelRoute();
    showWorkspace(next);
    clearWorkspace({ ...owner, workspaceId: left.id });
    setError(t("mobileWorkspaceLeft", { name: left.name }));
    await Promise.allSettled([saveSession(next), Image.clearDiskCache(), Image.clearMemoryCache()]);
  };

  const banner = (
    <>
      {notice}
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
  const openReplies = useMemo(
    () => pendingReplies.filter((reply) => reply.conversationId === openedId),
    [openedId, pendingReplies],
  );
  const openViewers = (openedId === null ? [] : (viewers[openedId] ?? []))
    .filter((id) => id !== session.operator.id)
    .map((id) => members.find((member) => member.id === id)?.name ?? t("aTeammate"));
  const workspace =
    me?.workspaces.find((item) => item.workspaceId === session.workspace.id) ?? null;

  const threadPane = opened && (
    <ThreadScreen
      key={opened.key}
      keyboardVisible={keyboardVisible}
      api={api}
      bottomInset={insets.bottom}
      conversation={opened.conversation}
      draftsVersion={draftsVersion}
      needsDraftTimer={isForeground && !isOffline && !isLive}
      find={opened.find}
      isLoaded={opened.isLoaded}
      isOffline={isOffline}
      labels={labels}
      loading={threadLoading}
      initialDraft={draft.current}
      meId={session.operator.id}
      members={members}
      typing={typing}
      viewers={openViewers}
      workspace={workspace}
      onBack={() => closeThread(opened.key)}
      onChange={(work) => change(opened.key, work)}
      onDelete={() => deleteOpened(opened.key)}
      onDiscard={discard}
      onError={handleFailure}
      onMessage={keepMessage}
      onReload={() => {
        if (threadTarget.current?.conversationId === opened.conversationId) {
          void loadThread(opened.conversationId);
        }
      }}
      onRetry={deliver}
      onOpenConversation={(id) => openById(id)}
      onDraftChange={(next) => saveDraft(opened.conversationId, next)}
      onSend={(body, replyToMessageId, preview) =>
        send(opened.conversationId, body, replyToMessageId, preview)
      }
      onEditingChange={setEditingMessage}
      palette={palette}
      pending={openReplies}
      sendingId={sendingId}
      thread={thread}
    />
  );
  const tabs = (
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
      {!isWide && banner}
      <KeyboardAvoidingView
        style={styles.mainPage}
        behavior={page === "inbox" && !isTabCovered ? "padding" : undefined}
      >
        <TabBarInsetContext.Provider value={overlaysList ? tabBarHeight : 0}>
          <View style={styles.mainPage}>
            {/* A switch starts each tab fresh, so nothing stays from the other workspace. */}
            <TabPane isShown={page === "inbox"} key={`inbox-${session.workspace.id}`}>
              <InboxScreen
                api={api}
                bottomInset={insets.bottom}
                canDelete={workspace !== null && workspace.role !== "member"}
                canWrite={workspace?.active === true && !workspace.readOnly && !workspace.suspended}
                conversations={conversations}
                labels={labels}
                members={members}
                openedId={isWide ? openedId : null}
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
                onError={(failure) => void handleFailure(failure)}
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
            </TabPane>
            <TabPane isShown={page === "contacts"} key={`contacts-${session.workspace.id}`}>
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
            </TabPane>
            <TabPane isShown={page === "visitors"} key={`visitors-${session.workspace.id}`}>
              <VisitorsScreen
                api={api}
                palette={palette}
                topInset={0}
                isCovered={isTabCovered || page !== "visitors"}
                onOpenConversation={(id) => openById(id)}
                onCount={setLiveCount}
              />
            </TabPane>
            <TabPane isShown={page === "analytics"} key={`analytics-${session.workspace.id}`}>
              <AnalyticsScreen api={api} palette={palette} topInset={0} />
            </TabPane>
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
                hasAppLock={hasAppLock}
                onAppLock={onAppLock}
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
            overlaysList ? (event) => setTabBarHeight(event.nativeEvent.layout.height) : undefined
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
  );

  if (isWide) {
    return (
      <View style={[styles.app, { backgroundColor: palette.paper }]}>
        <View style={panes.row}>
          <View style={[panes.list, { borderColor: palette.line }]}>{tabs}</View>
          <View style={[styles.app, { paddingTop: insets.top }]}>
            {banner}
            {threadPane ?? (
              <View style={styles.loading}>
                <Text style={{ color: palette.sub, fontFamily: fonts.body, fontSize: 16 }}>
                  {t("pickOne")}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    );
  }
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
        {tabs}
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
          stackAnimation={threadAnimation(Platform.OS, reduceMotion, replayEnabled)}
          headerConfig={HIDDEN_HEADER}
          hideKeyboardOnSwipe
          onDismissed={() => closeThread(opened.key)}
          replaceAnimation="push"
          screenId={opened.key}
          style={StyleSheet.absoluteFill}
        >
          <View style={[styles.app, { paddingTop: insets.top, backgroundColor: palette.paper }]}>
            {banner}
            {threadPane}
          </View>
        </ScreenStackItem>
      )}
    </ScreenStack>
  );
}

const panes = StyleSheet.create({
  row: { flex: 1, flexDirection: "row" },
  list: { width: LIST_PANE_WIDTH, borderRightWidth: StyleSheet.hairlineWidth },
});
