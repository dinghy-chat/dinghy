/** @jsxImportSource react */
import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from "react";
import { useBilling } from "../../../ee/operator/billing.tsx";
import { AnalyticsPage } from "./analytics.tsx";
import { type Me, workspaceApi } from "./api.ts";
import { pauseBots } from "./bots.tsx";
import { CampaignsPage } from "./campaigns.tsx";
import { focusComposer, useComposerEditor } from "./composer.tsx";
import { ContactsPage } from "./contacts.tsx";
import { DemoStrip } from "./demo-strip.tsx";
import { NO_DRAFT, useDrafts } from "./drafts.ts";
import type { PaneLook } from "./empty-look.ts";
import { currentZone, mailtoHref } from "./format.ts";
import { GetStarted, isStepsSettled } from "./get-started.tsx";
import { GullPane } from "./gull.tsx";
import {
  type Filter,
  filterAddress,
  filterInAddress,
  type Status,
  sameFilter,
} from "./inbox-address.ts";
import { InboxBanners } from "./inbox-banners.tsx";
import { useInboxData } from "./inbox-data.ts";
import { NEEDS_REPLY } from "./inbox-filters.tsx";

import { InboxList } from "./inbox-list.tsx";
import { useLoad } from "./load.ts";
import { leave, NAVIGATE_EVENT, navigate, pushAddress, replaceAddress } from "./nav.ts";
import { useDeviceSync } from "./notifications.tsx";
import { useOutbox } from "./outbox.ts";
import { Settings, type SettingsPage, settingsAddress, settingsInAddress } from "./settings.tsx";
import { ShiftHandoff } from "./shift-handoff.tsx";
import { NAV, NEXT_ROW_KEY, ShortcutsDialog, useShortcuts } from "./shortcuts.tsx";
import { Sidebar, type View } from "./sidebar.tsx";
import type { StagedFile } from "./staged-files.tsx";
import { readStored, store } from "./stored.ts";
import { useWaitingBadge } from "./tab-badge.ts";
import { t } from "./text.ts";
import { Thread } from "./thread.tsx";
import type { ThreadCache } from "./thread-lines.ts";
import { toast } from "./toast.tsx";
import { VisitorsPage } from "./visitors.tsx";

const NO_FILES: StagedFile[] = [];
/** The views with an address of their own besides the Inbox and Settings, as `/contacts`. */
const PAGES = ["contacts", "visitors", "analytics", "campaigns"] as const;
/** The views that show one item at `/<view>/<id>`: a contact, or a campaign. */
const ITEM_PAGES: ReadonlySet<View> = new Set(["contacts", "campaigns"]);

/** The view in the address, and the item for `/contacts/<id>`. Settings reads its own page. */
function viewInAddress(): { view: View; itemId: string | null } {
  const [first, second, ...rest] = location.pathname.split("/").filter((part) => part !== "");
  if (first === "settings") return { view: "settings", itemId: null };
  const page = PAGES.find((one) => one === first);
  if (page === undefined) return { view: "inbox", itemId: null };
  const item = ITEM_PAGES.has(page) && rest.length === 0 ? (second ?? null) : null;
  return { view: page, itemId: item };
}

/**
 * The address of a view other than Settings, so a reload or a copied link opens the same screen.
 * The Inbox keeps its workspace and filters even when no conversation is open.
 */
function viewAddress(
  view: Exclude<View, "settings">,
  workspaceId: string,
  { selected, itemId, filter }: { selected: string | null; itemId: string | null; filter: Filter },
): string {
  if (view !== "inbox") {
    const path = ITEM_PAGES.has(view) && itemId !== null ? `/${view}/${itemId}` : `/${view}`;
    return `${path}?workspace=${workspaceId}`;
  }
  const url = new URL("/", location.origin);
  url.searchParams.set("workspace", workspaceId);
  if (selected !== null) url.searchParams.set("conversation", selected);
  return filterAddress(filter, url.href);
}

const here = () => `${location.pathname}${location.search}`;

/**
 * The view, Settings page and contact shown, which the address can open, as a reload or a link
 * does. Back and Forward move between them, and a link in the app can open one.
 */
function useViews(setFilter: Dispatch<SetStateAction<Filter>>) {
  const [initial] = useState(() => ({ ...viewInAddress(), page: settingsInAddress() }));
  const [view, setView] = useState<View>(initial.view);
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(initial.page ?? null);
  // The contact or campaign the view shows, or null for its list.
  const [itemId, setItemId] = useState<string | null>(initial.itemId);
  useEffect(() => {
    const moved = () => {
      const page = settingsInAddress();
      if (page === undefined) {
        const shown = viewInAddress();
        setView(shown.view);
        setItemId(shown.itemId);
        const next = filterInAddress();
        setFilter((current) => (sameFilter(current, next) ? current : next));
        return;
      }
      setView("settings");
      setSettingsPage(page);
    };
    addEventListener(NAVIGATE_EVENT, moved);
    return () => removeEventListener(NAVIGATE_EVENT, moved);
  }, [setFilter]);
  return { view, setView, settingsPage, setSettingsPage, itemId, setItemId };
}

/**
 * The row `by` rows from the open conversation in the list as shown, search results included.
 * With none open, it is the first row.
 */
function rowFrom(by: 1 | -1): HTMLElement | undefined {
  const rows = [...document.querySelectorAll<HTMLElement>(".list .rows .row[data-conversation]")];
  const at = rows.findIndex((row) => row.getAttribute("aria-current") === "true");
  return rows[at === -1 ? 0 : at + by];
}

/** The conversation the address names, when it is in this workspace, as a notification's link. */
function linkedConversation(workspaceId: string): string | null {
  const params = new URLSearchParams(location.search);
  return params.get("workspace") === workspaceId ? params.get("conversation") : null;
}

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
  useDeviceSync();
  const [filter, setFilter] = useState(() => filterInAddress());
  const [query, setQuery] = useState("");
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
  // A notification opens the app on its conversation.
  const [selected, setSelected] = useState(() => linkedConversation(workspaceId));
  const { view, setView, settingsPage, setSettingsPage, itemId, setItemId } = useViews(setFilter);
  // The conversation a click on its row opened, whose reply takes the caret. J and K, a
  // notification and a phone leave it out.
  const [clicked, setClicked] = useState<string | null>(null);
  // The conversation a search found by its messages, and the words its find bar opens with.
  const [found, setFound] = useState<{ id: string; words: string } | null>(null);
  // Any other way out of that conversation or the Inbox spends the click, so a return leaves it out.
  useEffect(() => {
    setClicked((id) => (id === selected && view === "inbox" ? id : null));
    // A notification or a contact's page opens a conversation without the search's words.
    setFound((current) => (current?.id === selected ? current : null));
  }, [selected, view]);
  // Each opening of the shortcuts is a new sheet. A dialog's close event comes a moment after
  // Escape, so a quick ? must not meet the old sheet's late close.
  const selectedNow = useRef(selected);
  selectedNow.current = selected;
  const [keysSheet, setKeysSheet] = useState<number | null>(null);
  const keysSheets = useRef(0);
  const openKeys = () => {
    keysSheets.current += 1;
    setKeysSheet(keysSheets.current);
  };
  const data = useInboxData({
    api,
    workspaceId,
    meId: me.id,
    filter,
    // A page such as Analytics hides the thread, so its conversation is not in view then.
    shownConversation: view === "inbox" ? selected : null,
    onSignedOut,
    onAccountChanged,
    onWelcome: (id) => setSelected((current) => current ?? id),
  });
  const { members, waiting, version, who, reload, loadMembers, accountVersion, labels } = data;
  // What the list shows: a team of one has no assignee filter.
  const shownFilter = { ...filter, who };
  const membership = me.workspaces.find((one) => one.workspaceId === workspaceId);
  const name = membership?.name ?? t("appName");
  useWaitingBadge(data.badge, name, t(view));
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
  const billing = useBilling(api, me.billing && role === "owner", accountVersion);
  // The first steps, for the sidebar's Get started and for the empty Inbox's scene. Once they
  // settle, a change in the workspace no longer reads them, as each chat message would.
  const stepsSettled = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a load.
  const steps = useLoad(() => (stepsSettled.current ? null : api.getStarted()), [api, version]);
  stepsSettled.current = isStepsSettled(steps.data);
  const [look, setLook] = useState<PaneLook>({ kind: "loading" });
  // The conversation a link opened, whose status picks Open or Closed once it loads.
  const linked = useRef(selected);
  // A notification clicked while the app is open, or Back and Forward, open the address's
  // conversation.
  useEffect(() => {
    const moved = () => {
      const id = linkedConversation(workspaceId);
      if (id === selectedNow.current) return;
      linked.current = id;
      setSelected(id);
    };
    addEventListener(NAVIGATE_EVENT, moved);
    return () => removeEventListener(NAVIGATE_EVENT, moved);
  }, [workspaceId]);

  /** Shows a view, and a Settings page in it, and puts it in the address for Back and reloads. */
  const showView = (next: View, page: SettingsPage | null = null, item = itemId) => {
    setSettingsPage(page);
    // The account's delete reads who owns what, which can change in Settings.
    if (page === "profile") onAccountChanged();
    setView(next);
    const address =
      next === "settings"
        ? settingsAddress(page, workspaceId)
        : viewAddress(next, workspaceId, { selected, itemId: item, filter: shownFilter });
    if (address !== here()) pushAddress(address);
  };
  const openSettings = (page: SettingsPage | null) => leave(() => showView("settings", page));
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
  // The conversation and the contact on screen stay in the address, in place, so a reload keeps
  // them and Back does not step through each one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a filter writes its own address.
  useEffect(() => {
    if (view === "settings") {
      // Older bookmarks can omit the workspace. Keep page options such as Billing's plan comparison.
      const url = new URL(location.href);
      if (url.searchParams.get("workspace") !== workspaceId) {
        url.searchParams.set("workspace", workspaceId);
        replaceAddress(url.href);
      }
      return;
    }
    const address = viewAddress(view, workspaceId, { selected, itemId, filter: shownFilter });
    if (address !== here()) replaceAddress(address);
  }, [view, workspaceId, selected, itemId]);

  /** Shows another filter, and puts it in the address, so a reload or a shared link keeps it. */
  const showFilter = (next: Filter) => {
    if (next.status === "closed") next = { ...next, queue: null, sort: "activity" };
    if (sameFilter(next, shownFilter)) return;
    replaceAddress(filterAddress(next));
    setFilter(next);
  };
  // A label deleted while the list shows only its conversations would leave the list empty.
  const isLabelGone =
    data.labelsLoaded && filter.label !== null && !labels.some((one) => one.id === filter.label);
  useEffect(() => {
    if (isLabelGone) showFilter({ ...shownFilter, label: null });
  });

  /** Opens a contact's page, from a conversation's panel or from Visitors. */
  const openContact = (visitorId: string) =>
    leave(() => {
      setItemId(visitorId);
      showView("contacts", null, visitorId);
    });
  /** Opens a conversation in the Inbox, under Open or Closed as it is. */
  const openConversation = (conversationId: string, conversationStatus: Status) =>
    leave(() => {
      showView("inbox");
      setSelected(conversationId);
      showFilter({ ...shownFilter, status: conversationStatus });
    });

  /**
   * Opens the chat with Dinghy's founder, and reopens a closed one. An email takes its place when
   * that chat cannot take a message.
   */
  const chatWithUs = async (address: string) => {
    try {
      const { chat } = await api.welcomeChat();
      // A read-only workspace still replies there, but cannot reopen it.
      if (chat === null || suspended || (chat.status === "closed" && readOnly)) {
        location.href = mailtoHref(address);
        return;
      }
      if (chat.status === "closed") await api.setStatus(chat.id, "open");
      openConversation(chat.id, "open");
      if (!matchMedia("(pointer: fine)").matches) return;
      // The open chat does not load again, so its reply takes the caret now.
      if (view === "inbox" && chat.id === selectedNow.current) focusComposer();
      setClicked(chat.id);
    } catch {
      toast("actionFailed", false);
    }
  };

  /**
   * Opens a row's conversation as J, K and a close do. It selects the conversation itself, as a
   * click could land in a touch selection.
   */
  const openRow = (row: HTMLElement | undefined) => {
    const id = row?.dataset.conversation;
    if (row === undefined || id === undefined) return;
    setSelected(id);
    setClicked(null);
    const words = row.dataset.find;
    setFound(words === undefined ? null : { id, words });
    row.scrollIntoView({ block: "nearest" });
  };

  /** Shows a view from the sidebar or the keyboard. Contacts opens on its list. */
  const openView = (next: View) => {
    if (next !== view || ITEM_PAGES.has(next)) {
      leave(() => {
        setItemId(null);
        showView(next, null, null);
      });
    }
  };
  const showWaiting = () =>
    leave(() => {
      setQuery("");
      setSelected(null);
      setFilter(NEEDS_REPLY);
      setView("inbox");
      if (view !== "inbox")
        pushAddress(
          viewAddress("inbox", workspaceId, { selected: null, itemId: null, filter: NEEDS_REPLY }),
        );
      else replaceAddress(filterAddress(NEEDS_REPLY));
    });
  const openLongest = async () => {
    const result = await api
      .list("open", null, null, false, { changesAfter: "0" }, "personal", 1)
      .catch(() => null);
    if (result === null) {
      toast("actionFailed", false);
      return;
    }
    const first = result.conversations[0];
    if (first && selectedNow.current === null && location.pathname === "/") {
      setQuery("");
      showFilter(NEEDS_REPLY);
      setSelected(first.id);
    } else reload();
  };
  useShortcuts({
    "?": openKeys,
    "/": () =>
      [...document.querySelectorAll<HTMLElement>("input[type='search']")]
        .find((field) => field.getClientRects().length > 0)
        ?.focus(),
    ...Object.fromEntries(NAV.map(({ keys, view }) => [keys, () => openView(view)])),
    ...(view === "inbox" && {
      [NEXT_ROW_KEY]: () => openRow(rowFrom(1)),
      k: () => openRow(rowFrom(-1)),
    }),
  });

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
          waitingBy={{ ...data.waitingElsewhere, [workspaceId]: waiting }}
          liveCount={data.liveCount}
          botsPaused={botsPaused}
          onBotsPaused={setBotsPaused}
          steps={
            role === "member" ? null : <GetStarted api={api} steps={steps} onOpen={openSettings} />
          }
          welcomeShown={
            view === "inbox" && data.conversations.some((row) => row.id === selected && row.welcome)
          }
          onChatWithUs={me.contact === null ? null : chatWithUs.bind(null, me.contact)}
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
                onSelect={(id, byClick, findWords) => {
                  const caret = byClick && matchMedia("(pointer: fine)").matches;
                  // The open chat does not load again, so its reply takes the caret now.
                  if (caret && id === selected) focusComposer();
                  setSelected(id);
                  setClicked(caret ? id : null);
                  setFound(findWords === null ? null : { id, words: findWords });
                }}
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
                  mayDeleteAnyone={role !== "member" && isWritable}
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
                  onOpenContact={openContact}
                  onOpenConversation={openConversation}
                  typingDraft={data.typing[selected] ?? null}
                  botTyping={data.botTyping[selected] ?? null}
                  draftsVersion={data.draftsVersion(selected)}
                  onBack={() => setSelected(null)}
                  nextAfterClose={(closing) => {
                    // Chosen now, as the close's update may take its row out of the list first.
                    const next = rowFrom(1) ?? rowFrom(-1);
                    return () => {
                      // The operator moved on while the close saved, as with J or a second E.
                      if (selectedNow.current !== closing) return;
                      // A row that left the list meanwhile gives way to the rows still in it.
                      const row = next?.isConnected ? next : (rowFrom(1) ?? rowFrom(-1));
                      if (row) openRow(row);
                      else setSelected(null);
                    };
                  }}
                  onChanged={reload}
                  inView={view === "inbox"}
                  clicked={clicked === selected}
                  find={found?.id === selected ? found : null}
                  onRead={data.markedRead}
                  onLoaded={(conversation) => {
                    if (linked.current !== conversation.id) return;
                    linked.current = null;
                    showFilter({ ...shownFilter, status: conversation.status });
                  }}
                />
              )}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
