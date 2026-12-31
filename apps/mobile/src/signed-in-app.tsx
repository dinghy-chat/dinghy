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
import { clearLeftWorkspaces, clearOperator, createCache, createOutbox } from "../outbox";
import { AccountNotices } from "./account-notices";
import { AnalyticsScreen } from "./analytics-screen";
import { ApiError, ConnectionError, DinghyApi, outdateAccounts } from "./api";
import { clearSession, saveSession } from "./auth";
import { BottomNav, ConnectionBanner, ErrorBanner, readableError, type TabPage } from "./common";
import { ContactsScreen } from "./contacts-screen";
import { fonts } from "./fonts";
import { InboxScreen } from "./inbox-screen";
import { useKeyboardVisible } from "./keyboard-motion";
import { useLabels } from "./labels";
import { type AlertReply, setShownConversation } from "./notifications";
import { SettingsScreen } from "./settings-screen";
import { TabBarInsetContext } from "./tab-bar-inset";
import { TabPane } from "./tab-pane";
import { night, type Palette, styles, type ThemePreference } from "./theme";
import { conversationBackEdge } from "./thread-route";
import { ThreadScreen } from "./thread-screen";
import type { Me, Member, Session, Workspace } from "./types";
import { useForeground, useReconnect } from "./use-app-activity";
import { useChanges } from "./use-changes";
import { useConversation } from "./use-conversation";
import { useFailure } from "./use-failure";
import { useIconCount } from "./use-icon-count";
import { useInbox, useInboxRefresh, waitingInAll } from "./use-inbox";
import { useLiveCount } from "./use-live-count";
import { useNotificationRoutes } from "./use-notification-routes";
import { useOtherOutboxes } from "./use-other-outboxes";
import { usePresence } from "./use-presence";
import { usePush } from "./use-push";
import { useReduceMotion } from "./use-reduce-motion";
import { scopeOf, useScope } from "./use-scope";
import { VisitorsScreen } from "./visitors-screen";
import { WorkspaceWave } from "./workspace-wave";

const RECONNECT_TIMEOUT_MS = 5_000;
/** A tablet's shorter side, in points, which no phone reaches. */
const TABLET_SIDE = 600;
/** The least width that holds the list and a conversation side by side. */
const TWO_PANES_WIDTH = 840;
const LIST_PANE_WIDTH = 380;
// Each screen draws its own header.
/** One list, so a workspace with no pins does not sort a contact's details on every render. */
const NO_PINS: string[] = [];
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
  isRevealed,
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
  /** False while the launch scene covers the app. */
  isRevealed: boolean;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const iosThreadAnimation = reduceMotion ? "fade" : "simple_push";
  const window = useWindowDimensions();
  const isWide =
    Math.min(window.width, window.height) >= TABLET_SIDE && window.width >= TWO_PANES_WIDTH;
  const [session, setSession] = useState(initialSession);
  const { scopeKey, scopeRef, endScope } = useScope(session);
  const [error, setError] = useState<string | null>(null);
  const owner = useMemo(
    () => ({ origin: session.origin, operatorId: session.operator.id }),
    [session.origin, session.operator.id],
  );
  // Every account the server sends says which workspaces' chats may stay on the phone.
  const keepWorkspaces = useCallback(
    (account: Me) => {
      const ids = account.workspaces.map((item) => item.workspaceId);
      if (clearLeftWorkspaces(owner, ids)) setError(t("mobileReplyLeftWorkspace"));
    },
    [owner],
  );
  const api = useMemo(() => new DinghyApi(session, keepWorkspaces), [keepWorkspaces, session]);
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
  /** The workspace the operator picked, while the wave that brings it is on screen. */
  const [arriving, setArriving] = useState<Workspace | null>(null);
  const [isOffline, setOffline] = useState(false);
  const [isChecking, setChecking] = useState(false);
  const isForeground = useForeground();
  const checkingScope = useRef<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [isLive, setLive] = useState(false);
  // Set below, as it needs what the hooks under this return.
  const leaveWorkspace = useRef<(next: Session | null) => Promise<void>>(async () => undefined);
  const { checkMembership, handleFailure } = useFailure({
    api,
    session,
    owner,
    scopeKey,
    scopeRef,
    endScope,
    leaveWorkspace,
    onSignedOut,
    setOffline,
    setError,
  });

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
    countsVersion,
    hasInbox,
    inboxLoading,
    markRead,
    refreshInbox,
    refreshWaiting,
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
  const isTabCovered = isThreadOpen && !isWide;
  const { liveCount, setLiveCount } = useLiveCount(api, page !== "visitors" && !isTabCovered);

  useInboxRefresh(
    isForeground && !isOffline,
    page === "inbox" && !isTabCovered,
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

  const { total, elsewhere } = waitingInAll(
    me?.workspaces ?? [],
    session.workspace.id,
    waiting,
    waitingBy,
  );
  useIconCount(hasInbox, total, countsVersion);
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
    [api, handleFailure, isForeground, loadMembers, scopeKey, scopeRef],
  );

  useReconnect(isOffline && isForeground, checkConnection);

  const { pushStatus, syncPush, disposePush } = usePush(api, scopeKey, scopeRef, handleFailure);
  const showWorkspace = useCallback(
    (next: Session) => {
      scopeRef.current = scopeOf(next);
      resetConversation();
      setLiveCount(null);
      setPage("inbox");
      setInboxQuery("");
      setContactsQuery("");
      setMe(null);
      setMembers([]);
      resetInbox();
      setChecking(false);
      // An alert or a lost membership can open another workspace than the one the wave brings.
      setArriving((current) => (current?.workspaceId === next.workspace.id ? current : null));
      setSession(next);
    },
    [resetInbox, resetConversation, scopeRef, setLiveCount],
  );
  const onNotificationReceived = useCallback(
    (conversationId: string | null) => {
      if (!isForeground || isOffline) return;
      // The live feed covers only the current workspace.
      if (isLive && conversationId !== null) return;
      const target = threadTarget.current;
      if (target?.scope === scopeKey && target.conversationId === conversationId) {
        void loadThread(conversationId, false);
      }
      void refreshInbox(false);
    },
    [isForeground, isLive, isOffline, loadThread, refreshInbox, scopeKey, threadTarget],
  );
  const queueAlertReply = useCallback(
    ({ workspaceId, conversationId, body }: AlertReply) => {
      try {
        outdateAccounts();
        createOutbox({ ...owner, workspaceId }).enqueueFromAlert(conversationId, body);
        reloadOutbox();
      } catch {
        setError(t("mobileReplySaveFailed"));
      }
    },
    [owner, reloadOutbox],
  );
  const refuseAlertReply = useCallback(() => setError(t("mobileReplyOtherAccount")), []);
  useOtherOutboxes({
    session,
    isActive: isForeground && !isOffline,
    version: outboxVersion,
    onOffline: useCallback(() => setOffline(true), []),
    onIssue: useCallback(() => setError(t("mobileReplyOtherWorkspace")), []),
  });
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

  const pinDetail = async (name: string, pinned: boolean) => {
    const workspaceId = session.workspace.id;
    try {
      const { pinnedDetails } = await api.pinDetail(name, pinned);
      setMe(
        (current) =>
          current && {
            ...current,
            workspaces: current.workspaces.map((one) =>
              one.workspaceId === workspaceId ? { ...one, pinnedDetails } : one,
            ),
          },
      );
    } catch (failure) {
      await handleFailure(failure);
    }
  };

  const pickWorkspace = (workspaceId: string) => {
    const picked = me?.workspaces.find((item) => item.workspaceId === workspaceId);
    if (picked && picked.workspaceId !== session.workspace.id) setArriving(picked);
  };

  const switchWorkspace = async (workspace: Workspace) => {
    const next = {
      ...session,
      workspace: { id: workspace.workspaceId, name: workspace.name },
    };
    try {
      await saveSession(next);
    } catch (failure) {
      setArriving(null);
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
    clearOperator(owner, { keepsReplies: false });
    await Promise.allSettled([Image.clearDiskCache(), Image.clearMemoryCache()]);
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
    setError(t("mobileWorkspaceLeft", { name: left.name }));
    await Promise.allSettled([saveSession(next), Image.clearDiskCache(), Image.clearMemoryCache()]);
  };

  const workspace =
    me?.workspaces.find((item) => item.workspaceId === session.workspace.id) ?? null;
  const canWrite = workspace?.active === true && !workspace.readOnly && !workspace.suspended;
  const banner = (
    <>
      {isOffline && (
        <ConnectionBanner
          isChecking={isChecking}
          onCheck={() => void checkConnection(true)}
          palette={palette}
        />
      )}
      {me && (
        <AccountNotices
          key={scopeKey}
          api={api}
          me={me}
          workspace={isThreadOpen && !canWrite ? null : workspace}
          palette={palette}
          onRefresh={() => refreshInbox(false)}
          onError={handleFailure}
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
      onOlder={(pages) => void loadOlder(opened.conversationId, pages)}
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
      older={older}
    />
  );
  const wave = arriving && (
    <WorkspaceWave
      key={arriving.workspaceId}
      workspace={arriving}
      isArrived={arriving.workspaceId === session.workspace.id}
      onCovered={() => void switchWorkspace(arriving)}
      onDone={() => setArriving(null)}
      palette={palette}
      reduceMotion={reduceMotion}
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
                canWrite={canWrite}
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
                onBulk={changeMany}
                onWorkspace={pickWorkspace}
                query={inboxQuery}
                onClearSearch={() => setInboxQuery("")}
                waiting={waiting}
                waitingBy={waitingBy}
                elsewhere={elsewhere}
                onOpenWorkspaces={refreshWaiting}
              />
            </TabPane>
            <TabPane isShown={page === "contacts"} key={`contacts-${session.workspace.id}`}>
              <ContactsScreen
                keyboardVisible={keyboardVisible}
                api={api}
                palette={palette}
                onDetailChange={setContactOpen}
                query={contactsQuery}
                onQuery={setContactsQuery}
                readOnly={!canWrite}
                onOpenConversation={(id) => openById(id)}
                onPin={
                  canWrite && workspace.pinnedDetails
                    ? (name, pinned) => void pinDetail(name, pinned)
                    : null
                }
                pinnedDetails={workspace?.pinnedDetails ?? NO_PINS}
              />
            </TabPane>
            <TabPane isShown={page === "visitors"} key={`visitors-${session.workspace.id}`}>
              <VisitorsScreen
                api={api}
                palette={palette}
                isCovered={isTabCovered || page !== "visitors"}
                onOpenConversation={(id) => openById(id)}
                onCount={setLiveCount}
              />
            </TabPane>
            <TabPane isShown={page === "analytics"} key={`analytics-${session.workspace.id}`}>
              <AnalyticsScreen
                api={api}
                palette={palette}
                onOpenConversation={(id) => openById(id)}
              />
            </TabPane>
            {page === "settings" && (
              <SettingsScreen
                key={session.workspace.id}
                api={api}
                session={session}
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
                onWorkspace={pickWorkspace}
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
      {!isWide && wave}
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
        {wave}
      </View>
    );
  }
  // On iOS, a screen without its own style takes the phone's theme, as the launch scene does.
  const statusBarStyle = !isRevealed ? undefined : palette === night ? "light" : "dark";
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
        statusBarStyle={statusBarStyle}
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
          stackAnimation={Platform.OS === "ios" ? iosThreadAnimation : "default"}
          headerConfig={HIDDEN_HEADER}
          hideKeyboardOnSwipe
          onDismissed={() => closeThread(opened.key)}
          replaceAnimation="push"
          screenId={opened.key}
          statusBarStyle={statusBarStyle}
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
