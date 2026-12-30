// What the Inbox shows and keeps current: the live stream of changes and its chime, the team, who
// has which conversation open, and the list of conversations for the chosen filter.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  type Conversation,
  INBOX_PAGE_SIZE,
  type Member,
  nextMidnight,
  type OpenCounts,
  type WorkspaceApi,
} from "./api.ts";
import type { Filter, Who } from "./inbox-address.ts";
import { WHO_ASSIGNEE } from "./inbox-filters.tsx";
import {
  type InboxSnapshot,
  type ListPosition,
  nextInboxPage,
  preserveReads,
  refreshInboxPages,
} from "./inbox-pages.ts";
import { useChanges, usePresence, useTabVisible } from "./live.ts";
import { useLiveCount, useWaitingBy } from "./live-counts.ts";
import { useLatestLoad, useLoad } from "./load.ts";
import { chime, prepareSound } from "./sound.ts";
import { readStored, store } from "./stored.ts";

import { oneOrMany, t } from "./text.ts";

/** The longest delay setTimeout keeps: a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** Waits this long past a snooze's end, so the server's clock has passed it too. */
const SNOOZE_END_MARGIN_MS = 1000;

/** Whether this browser already did something once. Without storage, it reads as no. */
const remembered = (key: string) => readStored(key) !== null;
const remember = (key: string) => store(key, "1");

/**
 * The live stream, with a chime for a visitor's message in a conversation the operator is not
 * looking at, and the live counts beside it.
 */
function useLive(api: WorkspaceApi, shownConversation: string | null, onSignedOut: () => void) {
  const visible = useTabVisible();
  useEffect(prepareSound, []);
  const shown = useRef(shownConversation);
  useLayoutEffect(() => {
    shown.current = shownConversation;
  });
  const onVisitorMessage = useCallback((conversationId: string | null) => {
    const looking = document.visibilityState === "visible" && document.hasFocus();
    if (!looking || conversationId !== shown.current) chime();
  }, []);
  const changes = useChanges(api, visible, onSignedOut, onVisitorMessage);
  const liveCount = useLiveCount(api, visible);
  const waitingElsewhere = useWaitingBy(visible);
  return { visible, liveCount, waitingElsewhere, ...changes };
}

/** The team, loaded again when it changes, and who else has a conversation open, by name. */
function useTeam(
  api: WorkspaceApi,
  meId: string,
  selected: string | null,
  visible: boolean,
  teamVersion: number,
) {
  const [members, setMembers] = useState<Member[]>([]);
  const loadMembers = useLatestLoad(async () => {
    setMembers((await api.members()).members);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: teamVersion asks for a load.
  useEffect(loadMembers, [loadMembers, teamVersion]);
  const { viewers, leave } = usePresence(api, selected, visible);
  /** Who else has this conversation open, by name. Someone who left the team has no name here. */
  const replying = (conversationId: string) => {
    const names = (viewers[conversationId] ?? [])
      .filter((id) => id !== meId)
      .flatMap((id) => members.find((member) => member.id === id)?.name ?? []);
    if (names.length === 0) return null;
    return t(oneOrMany(names.length, "isReplying", "areReplying"), { names: names.join(", ") });
  };
  return { members, loadMembers, replying, leavePresence: leave };
}

/**
 * The conversations for a filter, a page at a time. A new filter starts at its first page without
 * the old filter's rows. A new workspace's first open list holds only the welcome chat, which opens
 * by itself, once.
 */
function useConversationList({
  api,
  workspaceId,
  filter,
  who,
  version,
  readyVersion,
  onSignedOut,
  onWelcome,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  filter: Filter;
  who: Who;
  version: number;
  readyVersion: number;
  onSignedOut(): void;
  onWelcome(conversationId: string): void;
}) {
  const { status, label, queue, sort } = filter;
  const assignee = WHO_ASSIGNEE[who];
  const startedByTeam = filter.started === "team";
  const list = useMemo(
    () => ({
      read: (position: ListPosition) =>
        api.list(status, assignee, label, startedByTeam, position, queue, INBOX_PAGE_SIZE, sort),
      page: null as InboxSnapshot<Conversation> | null,
      /** What the next load refreshes: the whole page, or only what the feed names. */
      refresh: null as "whole" | "changes" | null,
      readyVersion: -1,
      more: false,
    }),
    [api, status, assignee, label, startedByTeam, queue, sort],
  );
  const shown = useRef(list);
  useLayoutEffect(() => {
    shown.current = list;
  }, [list]);
  const [failure, setFailure] = useState<typeof list | null>(null);
  const [loadingMore, setLoadingMore] = useState<typeof list | null>(null);
  const [rows, setRows] = useState<{ list: typeof list; conversations: Conversation[] } | null>(
    null,
  );
  const listed = rows?.list === list;
  const conversations = listed ? rows.conversations : [];
  const [waiting, setWaiting] = useState(0);
  // A new object on each load, so even the same delay sets its timer again.
  const [snoozeEnd, setSnoozeEnd] = useState<{ inMs: number } | null>(null);
  const [openBy, setOpenBy] = useState<OpenCounts | null>(null);
  const firstList = useRef(true);
  const welcomeKey = `dinghy.welcome-opened.${workspaceId}`;
  const run = useLatestLoad(async () => {
    const moved = () => shown.current !== list;
    const refresh = list.refresh;
    list.refresh = null;
    try {
      const start = list.page;
      let page = start;
      if (refresh || !page) {
        page = await refreshInboxPages(
          page,
          INBOX_PAGE_SIZE,
          list.read,
          moved,
          refresh === "changes",
        );
        if (moved()) return;
      }
      if (list.more) {
        page = await nextInboxPage(page, list.read);
        if (moved()) return;
      }
      list.more = false;
      page = preserveReads(start, list.page, page);
      list.page = page;
      setRows({ list, conversations: page.conversations });
      setFailure(null);
      setLoadingMore(null);
      if (!refresh) return;
      setWaiting(page.waiting);
      setSnoozeEnd(page.snoozeEndsInMs === null ? null : { inMs: page.snoozeEndsInMs });
      setOpenBy(page.openBy);
      if (
        firstList.current &&
        status === "open" &&
        !queue &&
        !startedByTeam &&
        assignee === null &&
        label === null
      ) {
        firstList.current = false;
        const [only, ...rest] = page.conversations;
        if (only?.welcome && rest.length === 0 && !remembered(welcomeKey)) {
          remember(welcomeKey);
          onWelcome(only.id);
        }
      }
    } catch (failure) {
      // The next event must not settle for its own changes.
      if (refresh === "whole") list.refresh = "whole";
      if (failure instanceof ApiError && failure.status === 401) onSignedOut();
      else if (!moved()) {
        setLoadingMore(null);
        setFailure(list);
      }
    }
  });
  const reload = useCallback(() => {
    list.refresh = "whole";
    run();
  }, [list, run]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each stream change asks for a refresh.
  useEffect(() => {
    // While there was no stream, a read in another tab may have changed a row with no event.
    if (list.readyVersion !== readyVersion) list.refresh = "whole";
    else list.refresh ??= "changes";
    list.readyVersion = readyVersion;
    run();
  }, [list, run, version, readyVersion]);
  // A snooze ends with no event, so the list loads again when the workspace's next one ends. The
  // server gives the delay, so this device's clock does not matter, and each load sets a new timer.
  useEffect(() => {
    if (snoozeEnd === null) return;
    const timer = setTimeout(reload, Math.min(snoozeEnd.inMs + SNOOZE_END_MARGIN_MS, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [snoozeEnd, reload]);
  useEffect(() => {
    if (queue !== "today") return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          reload();
          schedule();
        },
        nextMidnight() - Date.now() + SNOOZE_END_MARGIN_MS,
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [queue, reload]);
  const loadMore = () => {
    if (list.more) return;
    list.more = true;
    setLoadingMore(list);
    run();
  };
  // Grows with each read, so a search, which is a snapshot, asks again.
  const [reads, setReads] = useState(0);
  /** The operator read this conversation, so its row is read before the next load says so. */
  const markedRead = useCallback((conversationId: string) => {
    const list = shown.current;
    if (list.page) {
      const conversations = list.page.conversations.map((row) =>
        row.id === conversationId ? { ...row, unread: false } : row,
      );
      list.page = { ...list.page, conversations };
      setRows({ list, conversations });
    }
    setReads((current) => current + 1);
  }, []);
  return {
    conversations,
    listed,
    listFailed: failure === list,
    loadingMore: loadingMore === list,
    waiting,
    openBy,
    hasMore: list.page?.hasMore ?? false,
    reload,
    loadMore,
    markedRead,
    reads,
  };
}

/**
 * The Inbox's data, kept live. `shownConversation` is the conversation in view, which a visitor's
 * new message does not chime for.
 */
export function useInboxData({
  api,
  workspaceId,
  meId,
  filter,
  shownConversation,
  onSignedOut,
  onAccountChanged,
  onWelcome,
}: {
  api: WorkspaceApi;
  workspaceId: string;
  meId: string;
  filter: Filter;
  shownConversation: string | null;
  onSignedOut(): void;
  /** A workspace's billing, name or logo changed, so `me` must load again. */
  onAccountChanged(): void;
  onWelcome(conversationId: string): void;
}) {
  const live = useLive(api, shownConversation, onSignedOut);
  // The read-only flag is in `me`, so it loads again with the billing state.
  const seenAccountVersion = useRef(live.accountVersion);
  useEffect(() => {
    if (live.accountVersion === seenAccountVersion.current) return;
    seenAccountVersion.current = live.accountVersion;
    onAccountChanged();
  }, [live.accountVersion, onAccountChanged]);
  const team = useTeam(api, meId, shownConversation, live.visible, live.teamVersion);
  // A change to a label, a saved reply or an article is a workspace change, so they load again with `me`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: accountVersion asks for a load.
  const labels = useLoad(() => api.labels(), [api, live.accountVersion]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: accountVersion asks for a load.
  const savedReplies = useLoad(() => api.savedReplies(), [api, live.accountVersion]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: accountVersion asks for a load.
  const articles = useLoad(() => api.articles(), [api, live.accountVersion]);
  // A team of one has nothing to filter. The roster is empty only until it loads, and the
  // address's filter holds until then.
  const isTeam = team.members.length > 1;
  const who: Who = isTeam || team.members.length === 0 ? filter.who : "all";
  const list = useConversationList({
    api,
    workspaceId,
    filter,
    who,
    version: live.version,
    readyVersion: live.readyVersion,
    onSignedOut,
    onWelcome,
  });
  // A waiting visitor shows from another tab, and on the installed app's icon. A hidden tab holds
  // no stream, so its list stands still and the minute's count takes over.
  const badge = live.visible ? list.waiting : (live.waitingElsewhere[workspaceId] ?? list.waiting);
  return {
    ...live,
    badge,
    ...team,
    ...list,
    isTeam,
    who,
    labels: labels.data?.labels ?? [],
    labelsLoaded: labels.data !== null,
    reloadLabels: labels.reload,
    savedReplies: savedReplies.data?.savedReplies ?? [],
    articles: articles.data?.articles ?? [],
  };
}
