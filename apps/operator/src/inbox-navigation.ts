import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import type { Conversation, Me, WorkspaceApi } from "./api.ts";
import { focusComposer } from "./composer.tsx";
import {
  type Filter,
  filterAddress,
  filterInAddress,
  type Status,
  sameFilter,
} from "./inbox-address.ts";
import { useInboxData } from "./inbox-data.ts";
import { NEEDS_REPLY } from "./inbox-filters.tsx";
import { leave, NAVIGATE_EVENT, pushAddress, replaceAddress } from "./nav.ts";
import { type SettingsPage, settingsAddress, settingsInAddress } from "./settings.tsx";
import { NAV, NEXT_ROW_KEY, useShortcuts } from "./shortcuts.tsx";
import type { View } from "./sidebar.tsx";
import { toast } from "./toast.tsx";

/** The views with an address of their own besides the Inbox and Settings, as `/contacts`. */
const PAGES = ["contacts", "visitors", "analytics", "campaigns"] as const;
/** The views that show one item at `/<view>/<id>`: a contact, a campaign, or a Dinghy Cloud tab. */
const ITEM_PAGES: ReadonlySet<View> = new Set(["contacts", "campaigns", "cloud"]);

/** The view in the address, and the item for `/contacts/<id>`. Settings reads its own page. */
function viewInAddress(isCloudAdmin: boolean): { view: View; itemId: string | null } {
  const [first, second, ...rest] = location.pathname.split("/").filter((part) => part !== "");
  if (first === "settings") return { view: "settings", itemId: null };
  const page = isCloudAdmin && first === "cloud" ? first : PAGES.find((one) => one === first);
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
function useViews(setFilter: Dispatch<SetStateAction<Filter>>, isCloudAdmin: boolean) {
  const [initial] = useState(() => ({ ...viewInAddress(isCloudAdmin), page: settingsInAddress() }));
  const [view, setView] = useState<View>(initial.view);
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(initial.page ?? null);
  // The contact or campaign the view shows, or null for its list.
  const [itemId, setItemId] = useState<string | null>(initial.itemId);
  useEffect(() => {
    const moved = () => {
      const page = settingsInAddress();
      if (page === undefined) {
        const shown = viewInAddress(isCloudAdmin);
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
  }, [setFilter, isCloudAdmin]);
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

/** Keeps the current view, filters and conversation in sync with the address and shortcuts. */
export function useInboxNavigation({
  api,
  workspaceId,
  me,
  onSignedOut,
  onAccountChanged,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  me: Me;
  onSignedOut(): void;
  onAccountChanged(): void;
}) {
  const [filter, setFilter] = useState(() => filterInAddress());
  const [query, setQuery] = useState("");
  // A notification opens the app on its conversation.
  const [selected, setSelected] = useState(() => linkedConversation(workspaceId));
  const { view, setView, settingsPage, setSettingsPage, itemId, setItemId } = useViews(
    setFilter,
    me.cloudAdmin === true,
  );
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
  const { who, reload, labels } = data;
  // What the list shows: a team of one has no assignee filter.
  const shownFilter = { ...filter, who };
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
  const selectConversation = (id: string, byClick: boolean, findWords: string | null) => {
    const caret = byClick && matchMedia("(pointer: fine)").matches;
    // The open chat does not load again, so its reply takes the caret now.
    if (caret && id === selected) focusComposer();
    setSelected(id);
    setClicked(caret ? id : null);
    setFound(findWords === null ? null : { id, words: findWords });
  };
  const nextAfterClose = (closing: string) => {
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
  };
  const onConversationLoaded = (conversation: Conversation) => {
    if (linked.current !== conversation.id) return;
    linked.current = null;
    showFilter({ ...shownFilter, status: conversation.status });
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

  return {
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
  };
}
