/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState } from "react";
import { useBilling } from "../../../ee/operator/billing.tsx";
import { CloudPage } from "../../../ee/operator/cloud.tsx";
import { useSupportChat } from "../../../ee/operator/support-chat.ts";
import { AnalyticsPage } from "./analytics.tsx";
import { type Me, workspaceApi } from "./api.ts";
import { pauseBots } from "./bots.tsx";
import { CampaignsPage } from "./campaigns.tsx";
import { useComposerEditor } from "./composer.tsx";
import { ContactsPage } from "./contacts.tsx";
import { DemoStrip } from "./demo-strip.tsx";
import { NO_DRAFT, useDrafts } from "./drafts.ts";
import type { PaneLook } from "./empty-look.ts";
import { currentZone } from "./format.ts";
import { GetStarted, isStepsSettled } from "./get-started.tsx";
import { GullPane } from "./gull.tsx";
import { InboxBanners } from "./inbox-banners.tsx";
import { InboxList } from "./inbox-list.tsx";
import { useInboxNavigation } from "./inbox-navigation.ts";
import { useLoad } from "./load.ts";
import { navigate } from "./nav.ts";
import { useDeviceSync } from "./notifications.tsx";
import { useOutbox } from "./outbox.ts";
import { Settings } from "./settings.tsx";
import { ShiftHandoff } from "./shift-handoff.tsx";
import { ShortcutsDialog } from "./shortcuts.tsx";
import { Sidebar } from "./sidebar.tsx";
import type { StagedFile } from "./staged-files.tsx";
import { readStored, store } from "./stored.ts";
import { useWaitingBadge } from "./tab-badge.ts";
import { t } from "./text.ts";
import { Thread } from "./thread.tsx";
import type { ThreadCache } from "./thread-lines.ts";
import { toast } from "./toast.tsx";
import { failureText } from "./ui.tsx";
import { PinnedDetails } from "./visitor-panel.tsx";
import { VisitorsPage } from "./visitors.tsx";

const NO_FILES: StagedFile[] = [];

export function Inbox({
  me,
  workspaceId,
  canCreate,
  emailAvailable,
  onSignedOut,
  onSwitch,
  onAccountChanged,
  deletedName,
  onWorkspaceDeleted,
  onCloseDeleted,
  onAccountDeleted,
}: {
  me: Me;
  workspaceId: string;
  /** Dinghy Cloud lets an operator make another workspace. */
  canCreate: boolean;
  /** The server sends email, so invites go by email. */
  emailAvailable: boolean;
  onSignedOut(): void;
  onSwitch(id: string): void;
  /** The operator's name, or a workspace's billing, name or logo changed, so `me` must load again. */
  onAccountChanged(): void;
  /** The workspace the operator just deleted, for a note, or null. */
  deletedName: string | null;
  onWorkspaceDeleted(name: string): void;
  onCloseDeleted(): void;
  onAccountDeleted(): void;
}) {
  // One editor for every thread: a switch moves it, as building one was a third of a switch's script.
  const composer = useComposerEditor("draft");
  const [leavingShift, setLeavingShift] = useState(false);
  const api = useMemo(() => workspaceApi(workspaceId), [workspaceId]);
  const supportChat = useSupportChat(api, me);
  useDeviceSync();
  const [compact, setCompact] = useState(() => readStored("dinghy.compact") ?? "auto");
  const [laptop] = useState(() => matchMedia("(max-width: 1330px)"));
  const [narrow, setNarrow] = useState(laptop.matches);
  useEffect(() => {
    const resize = () => setNarrow(laptop.matches);
    laptop.addEventListener("change", resize);
    return () => laptop.removeEventListener("change", resize);
  }, [laptop]);
  const [drafts, setDraft] = useDrafts(me.id, workspaceId);
  const outbox = useOutbox(me.id, workspaceId);
  // The Inbox remounts on a change of workspace or operator.
  const [threadCache] = useState<ThreadCache>(() => new Map());
  // Files cannot go in stored drafts, so they stay in memory, by conversation.
  const [staged, setStaged] = useState<Record<string, StagedFile[]>>({});
  const {
    view,
    settingsPage,
    itemId,
    setItemId,
    query,
    setQuery,
    shownFilter,
    showFilter,
    selected,
    setSelected,
    clicked,
    found,
    selectConversation,
    nextAfterClose,
    onConversationLoaded,
    openSettings,
    openContact,
    openConversation,
    openView,
    showWaiting,
    openLongest,
    keysSheet,
    setKeysSheet,
    openKeys,
    data,
  } = useInboxNavigation({ api, workspaceId, me, onSignedOut, onAccountChanged });
  const { members, waiting, version, reload, loadMembers, accountVersion, labels } = data;
  const membership = me.workspaces.find((one) => one.workspaceId === workspaceId);
  const name = membership?.name ?? t("appName");
  const waitingBy = { ...data.waitingElsewhere, [workspaceId]: waiting };
  const hasWaitingElsewhere = me.workspaces.some(
    (one) => one.workspaceId !== workspaceId && (waitingBy[one.workspaceId] ?? 0) > 0,
  );
  useWaitingBadge(data.badge, hasWaitingElsewhere, name, t(view));
  const logoUrl = membership?.logoUrl ?? null;
  // The roster is newer than `me`, because a role can change while this page is open.
  const role = members.find((member) => member.id === me.id)?.role ?? membership?.role ?? "member";
  const readOnly = membership?.readOnly ?? false;
  const suspended = membership?.suspended ?? false;
  const isWritable = !readOnly && !suspended;
  const waitsForCloud = membership?.waiting ?? false;
  const botsPaused = membership?.botsPaused ?? false;
  const botsPausedBy = membership?.botsPausedBy ?? null;
  // Only owners and admins pause or resume the bots.
  const setBotsPaused =
    role === "member" ? null : (paused: boolean) => void pauseBots(api, paused, onAccountChanged);
  const pinnedDetails = {
    names: membership?.pinnedDetails ?? [],
    onPin: (name: string, pinned: boolean) =>
      void api.pinDetail(name, pinned).then(onAccountChanged, (failure: unknown) => {
        toast(failureText(failure, {}, "actionFailed"), false);
      }),
  };
  const billing = useBilling(api, me.billing && role === "owner", accountVersion);
  // The first steps, for the sidebar's Get started and for the empty Inbox's scene. Once they
  // settle, a change in the workspace no longer reads them, as each chat message would.
  const stepsSettled = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  const steps = useLoad(() => (stepsSettled.current ? null : api.getStarted()), [api, version]);
  stepsSettled.current = isStepsSettled(steps.data);
  const [look, setLook] = useState<PaneLook>({ kind: "loading" });
  const setupHint =
    steps.data && !steps.data.install && isWritable ? (
      <div className="replying widget-jumps">
        {role === "member" ? (
          t("testInboxMember")
        ) : (
          <>
            {t("testInboxReady")}
            <button type="button" className="text-button" onClick={() => openSettings("install")}>
              {t("stepInstall")}
            </button>
          </>
        )}
      </div>
    ) : null;
  return (
    <div className="shell">
      {leavingShift && (
        <ShiftHandoff
          api={api}
          workspace={name}
          members={members.filter((member) => member.id !== me.id)}
          onClose={() => setLeavingShift(false)}
          onChanged={() => {
            setLeavingShift(false);
            onAccountChanged();
            reload();
          }}
        />
      )}
      {keysSheet !== null && (
        <ShortcutsDialog
          key={keysSheet}
          onClose={() => setKeysSheet((shown) => (shown === keysSheet ? null : shown))}
        />
      )}
      <div
        data-compact={compact === "auto" ? narrow : compact === "yes"}
        className={view !== "inbox" ? "app paging" : selected === null ? "app" : "app showing"}
      >
        <Sidebar
          me={me}
          role={role}
          name={name}
          logoUrl={logoUrl}
          workspaceId={workspaceId}
          canCreate={canCreate}
          view={view}
          isProfile={view === "settings" && settingsPage === "profile"}
          waiting={waiting}
          waitingBy={waitingBy}
          hasWaitingElsewhere={hasWaitingElsewhere}
          liveCount={data.liveCount}
          steps={
            role === "member" ? null : <GetStarted api={api} steps={steps} onOpen={openSettings} />
          }
          supportChat={supportChat}
          onGoAway={data.isTeam && isWritable ? () => setLeavingShift(true) : null}
          onWaiting={showWaiting}
          onToggleNav={(collapse) => {
            const preference = collapse ? "yes" : "no";
            store("dinghy.compact", preference);
            setCompact(preference);
          }}
          onView={openView}
          onShortcuts={openKeys}
          onSettings={openSettings}
          onSwitch={onSwitch}
          onStatusChanged={onAccountChanged}
          onLeavePresence={data.leavePresence}
          onSignedOut={onSignedOut}
        />
        <div className="stage">
          <InboxBanners
            lost={data.lost}
            deletedName={deletedName}
            onCloseDeleted={onCloseDeleted}
            api={api}
            me={me}
            workspaceId={workspaceId}
            isOwner={role === "owner"}
            readOnly={readOnly}
            suspended={suspended}
            waitsForCloud={waitsForCloud}
            billing={billing}
            botsPaused={botsPaused}
            botsPausedBy={botsPausedBy}
            botsPausedAt={membership?.botsPausedAt ?? null}
            onResumeBots={setBotsPaused && (() => setBotsPaused(false))}
            onRemovalCancelled={onAccountChanged}
          />
          <main className="panel">
            <PinnedDetails value={pinnedDetails}>
              <DemoStrip />
              {view === "settings" && (
                <Settings
                  api={api}
                  me={me}
                  role={role}
                  members={members}
                  onMembersChanged={loadMembers}
                  workspaceName={name}
                  logoUrl={logoUrl}
                  billing={billing}
                  waiting={waitsForCloud}
                  botsPaused={botsPaused}
                  botsPausedBy={botsPausedBy}
                  onBotsPaused={setBotsPaused}
                  emailAvailable={emailAvailable}
                  page={settingsPage}
                  onPage={openSettings}
                  onLeft={() => navigate("/")}
                  onWorkspaceDeleted={onWorkspaceDeleted}
                  onProfileChanged={() => {
                    // The name shows on assignments and in the dropdown too, which read the members.
                    onAccountChanged();
                    loadMembers();
                  }}
                  onAccountDeleted={onAccountDeleted}
                />
              )}
              {view === "cloud" && <CloudPage me={me} tab={itemId} onTab={setItemId} />}
              {view === "analytics" && (
                <AnalyticsPage api={api} day={`${new Date().toDateString()} ${currentZone()}`} />
              )}
              {view === "visitors" && (
                <VisitorsPage
                  members={members}
                  api={api}
                  onOpenConversation={(id) => openConversation(id, "open")}
                  onOpenContact={openContact}
                />
              )}
              {view === "contacts" && (
                <ContactsPage
                  api={api}
                  role={role}
                  contactId={itemId}
                  version={version}
                  onContact={(id) => (id === null ? setItemId(null) : openContact(id))}
                  onOpenConversation={openConversation}
                />
              )}
              {view === "campaigns" && (
                <CampaignsPage
                  api={api}
                  me={me}
                  role={role}
                  members={members}
                  workspace={{ id: workspaceId, name, pictureUrl: logoUrl }}
                  campaignId={itemId}
                  version={data.campaignVersion}
                  onCampaign={setItemId}
                  onOpenConversation={(id) => openConversation(id, "open")}
                />
              )}
              <div className="split">
                <InboxList
                  api={api}
                  inView={view === "inbox"}
                  storageKey={`dinghy.views.${me.id}.${workspaceId}`}
                  query={query}
                  setQuery={setQuery}
                  filter={shownFilter}
                  isTeam={data.isTeam}
                  openBy={data.openBy}
                  waiting={waiting}
                  conversations={data.conversations}
                  listed={data.listed}
                  listFailed={data.listFailed}
                  hasMore={data.hasMore}
                  members={members}
                  labels={labels}
                  isWritable={isWritable}
                  mayDelete={role !== "member" && isWritable}
                  selected={selected}
                  typing={data.typing}
                  drafts={drafts}
                  sendIssue={outbox.issue}
                  reads={data.reads}
                  replying={data.replying}
                  steps={steps.data}
                  maySetUp={role !== "member" && isWritable}
                  onFilter={showFilter}
                  onSelect={selectConversation}
                  loadingMore={data.loadingMore}
                  onMore={data.loadMore}
                  onChanged={reload}
                  onLook={setLook}
                />
                {selected === null ? (
                  <div className="thread">
                    {data.conversations.some((row) => row.visitor.isTest) && setupHint}
                    <GullPane
                      onLongest={waiting > 0 && !query ? openLongest : null}
                      look={look}
                      rowCount={data.conversations.length}
                      api={api}
                    />
                  </div>
                ) : (
                  <Thread
                    setupHint={setupHint}
                    key={selected}
                    cache={threadCache}
                    api={api}
                    meId={me.id}
                    draft={drafts[selected] ?? NO_DRAFT}
                    outbox={outbox.forConversation(selected)}
                    setDraft={(draft) => setDraft(selected, draft)}
                    staged={staged[selected] ?? NO_FILES}
                    setStaged={(update) =>
                      setStaged((current) => ({
                        ...current,
                        [selected]: update(current[selected] ?? NO_FILES),
                      }))
                    }
                    members={members}
                    labels={labels}
                    onLabelAdded={data.reloadLabels}
                    replying={data.replying(selected)}
                    isAdmin={role !== "member" && isWritable}
                    emailAvailable={emailAvailable}
                    readOnly={readOnly}
                    suspended={suspended}
                    conversationId={selected}
                    composer={composer}
                    listedVisitorId={
                      data.conversations.find((row) => row.id === selected)?.visitor.id ?? null
                    }
                    version={data.threadVersion(selected)}
                    receiptsVersion={data.receiptsVersion}
                    savedReplies={data.savedReplies}
                    articles={data.articles}
                    onOpenContact={openContact}
                    onOpenConversation={openConversation}
                    typingDraft={data.typing[selected] ?? null}
                    botTyping={data.botTyping[selected] ?? null}
                    draftsVersion={data.draftsVersion(selected)}
                    onBack={() => setSelected(null)}
                    nextAfterClose={nextAfterClose}
                    onChanged={reload}
                    inView={view === "inbox"}
                    clicked={clicked === selected}
                    find={found?.id === selected ? found : null}
                    onRead={data.markedRead}
                    onLoaded={onConversationLoaded}
                  />
                )}
              </div>
            </PinnedDetails>
          </main>
        </div>
      </div>
    </div>
  );
}
