import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type InboxSnapshot,
  type ListPosition,
  nextInboxPage,
  preserveReads,
  refreshInboxPages,
} from "../../operator/src/inbox-pages.ts";
import { t } from "../../operator/src/text.ts";
import type { LocalCache } from "../outbox";
import { type DinghyApi, INBOX_PAGE_SIZE } from "./api";
import type { InboxScope } from "./inbox-groups";
import type { Conversation, Me } from "./types";

type InboxList = InboxSnapshot<Conversation>;
const EMPTY: Conversation[] = [];
const NO_COUNTS: Record<string, number> = {};

/**
 * The conversations that wait in the operator's workspaces, for the app's icon. `waitingBy` can be
 * older than the account, and still count a workspace that the operator left.
 */
export function waitingInAll(
  workspaces: Me["workspaces"],
  currentId: string,
  waiting: number,
  waitingBy: Record<string, number>,
) {
  const others = workspaces.filter(
    (one) => one.workspaceId !== currentId && (waitingBy[one.workspaceId] ?? 0) > 0,
  );
  const count = others.reduce((sum, one) => sum + (waitingBy[one.workspaceId] ?? 0), 0);
  const [first] = others;
  if (!first) return { total: waiting, elsewhere: null };
  return {
    total: waiting + count,
    elsewhere:
      others.length === 1
        ? t("mobileWaitingIn", { count, name: first.name })
        : t("mobileWaitingElsewhere", { count }),
  };
}

/** Keep each filter until the workspace changes, including while the phone is offline. */
export function inboxLists(api: DinghyApi) {
  const create = (scope: InboxScope) => ({
    read: (position: ListPosition) => api.conversations(position, scope),
    page: null as InboxSnapshot<Conversation> | null,
    pending: Promise.resolve(),
    /** A refresh that waits for the one before it, and answers every ask made meanwhile. */
    queued: null as { isRowsOnly: boolean } | null,
    more: false,
  });
  const lists = {
    all: create("all"),
    wait: create("wait"),
    mine: create("mine"),
    unassigned: create("unassigned"),
    closed: create("closed"),
  };
  const filters = Object.values(lists);
  return {
    ...lists,
    filters,
    find(scope: InboxScope, id: string) {
      for (const list of [lists[scope], ...filters]) {
        const row = list.page?.conversations.find((row) => row.id === id);
        if (row) return row;
      }
      return undefined;
    },
  };
}

/** A filter owns its pages. A request from a previous workspace or filter cannot publish here. */
export function useInbox(
  api: DinghyApi,
  cache: LocalCache,
  scopeKey: string,
  scopeRef: RefObject<string>,
  setMe: (account: Me) => void,
  handleFailure: (failure: unknown) => Promise<void>,
) {
  const [scope, setScope] = useState<InboxScope>("all");
  const lists = useMemo(() => {
    const lists = inboxLists(api);
    // The last Inbox shows at once, and the first load brings it up to date.
    lists.all.page = cache.inbox<InboxList>();
    return lists;
  }, [api, cache]);
  const list = lists[scope];
  const active = useRef(list);
  useLayoutEffect(() => {
    active.current = list;
  }, [list]);
  const [shown, setShown] = useState<{
    list: typeof list;
    page: InboxSnapshot<Conversation>;
  } | null>(null);
  const [loading, setLoading] = useState<typeof list | null>(null);
  const [loadingMore, setLoadingMore] = useState<typeof list | null>(null);
  const [waitingBy, setWaitingBy] = useState(NO_COUNTS);
  const countsRequest = useRef(0);
  const countsShown = useRef(0);
  const hasOtherWorkspaces = useRef(true);
  const [countsVersion, setCountsVersion] = useState(0);
  // These counts belong to the account, so a change of inbox filter need not discard them.
  const refreshWaiting = useCallback(() => {
    const id = ++countsRequest.current;
    void api.waitingByWorkspace().then(
      (counts) => {
        if (scopeRef.current !== scopeKey || id <= countsShown.current) return;
        countsShown.current = id;
        setWaitingBy(counts);
        setCountsVersion((current) => current + 1);
      },
      () => undefined,
    );
  }, [api, scopeKey, scopeRef]);
  const load = useCallback(
    (more: boolean, showLoading: boolean, isRowsOnly = false) => {
      const moved = () => scopeRef.current !== scopeKey || active.current !== list;
      if (moved() || (more && list.more)) return list.pending;
      if (more) {
        list.more = true;
        setLoadingMore(list);
      } else {
        if (showLoading) setLoading(list);
        if (list.queued !== null) {
          list.queued.isRowsOnly &&= isRowsOnly;
          return list.pending;
        }
      }
      const queued = { isRowsOnly };
      if (!more) list.queued = queued;
      // A pull or a timer can overlap Load more. Advance from the last successful page.
      list.pending = list.pending.then(async () => {
        if (!more) list.queued = null;
        try {
          if (moved()) return;
          const start = list.page;
          if (more && start) {
            const page = await nextInboxPage(start, list.read);
            if (moved()) return;
            list.page = preserveReads(start, list.page, page);
          } else {
            const [account, page] = await Promise.allSettled([
              queued.isRowsOnly ? null : api.me(),
              refreshInboxPages(start, INBOX_PAGE_SIZE, list.read, moved, queued.isRowsOnly),
            ]);
            if (moved()) return;
            // Account warnings still matter if the conversation list fails.
            if (account.status === "rejected") throw account.reason;
            if (account.value !== null) {
              setMe(account.value);
              hasOtherWorkspaces.current = account.value.workspaces.length > 1;
            }
            if (page.status === "rejected") throw page.reason;
            list.page = preserveReads(start, list.page, page.value);
            if (list === lists.all) {
              cache.saveInbox({
                ...list.page,
                conversations: list.page.conversations.slice(0, INBOX_PAGE_SIZE),
                hasMore: list.page.hasMore || list.page.conversations.length > INBOX_PAGE_SIZE,
              });
            }
            // With other workspaces, the total is fresh only once their counts are here too.
            if (!hasOtherWorkspaces.current) setCountsVersion((current) => current + 1);
            else if (account.value !== null) refreshWaiting();
          }
          setShown({ list, page: list.page });
        } catch (failure) {
          if (!moved()) await handleFailure(failure);
        } finally {
          if (more) {
            list.more = false;
            setLoadingMore((previous) => (previous === list ? null : previous));
          } else setLoading((previous) => (previous === list ? null : previous));
        }
      });
      return list.pending;
    },
    [api, cache, list, lists, handleFailure, refreshWaiting, scopeKey, scopeRef, setMe],
  );

  /**
   * `isRowsOnly` is for a chat's event: it reads the rows that changed, and skips the account and
   * the other workspaces' counts, which a chat never changes.
   */
  const refreshInbox = useCallback(
    (showLoading = true, isRowsOnly = false) => load(false, showLoading, isRowsOnly),
    [load],
  );
  useEffect(() => {
    void refreshInbox(!list.page);
  }, [list, refreshInbox]);
  const markRead = useCallback(
    (id: string) => {
      for (const list of lists.filters) {
        if (!list.page) continue;
        const conversations = list.page.conversations.map((row) =>
          row.id === id ? { ...row, unread: false } : row,
        );
        list.page = { ...list.page, conversations };
        if (list === active.current) setShown({ list, page: list.page });
      }
    },
    [lists],
  );
  const findConversation = useCallback((id: string) => lists.find(scope, id), [lists, scope]);
  const resetInbox = useCallback(() => {
    setScope("all");
    setShown(null);
    setWaitingBy(NO_COUNTS);
  }, []);
  const page = shown?.list === list ? shown.page : list.page;
  return {
    conversations: page?.conversations ?? EMPTY,
    findConversation,
    hasInbox: page !== null,
    inboxLoading: loading === list,
    waiting: (shown?.page ?? page)?.waiting ?? 0,
    snoozeEndsInMs: page?.snoozeEndsInMs ?? null,
    waitingBy,
    /** Goes up each time the server answered every count behind the icon's total. */
    countsVersion,
    scope,
    setScope,
    markRead,
    refreshInbox,
    refreshWaiting,
    hasMore: page?.hasMore ?? false,
    loadingMore: loadingMore === list,
    loadMore: () => void load(true, false),
    resetInbox,
  };
}

const INBOX_REFRESH_MS = 30_000;
/**
 * While the live feed brings each change, a timer is left only for what has no event: a read mark
 * from another device, and the other workspaces' counts.
 */
const LIVE_INBOX_REFRESH_MS = 2 * 60_000;

export function useInboxRefresh(
  active: boolean,
  onInbox: boolean,
  refreshInbox: (showLoading: boolean) => Promise<void>,
  hasInbox: boolean,
  isLive: boolean,
  /** The next timed snooze ends then, with no event. */
  snoozeEndsInMs: number | null,
) {
  // Returning on any tab refreshes the icon. Only the visible list needs a timer.
  const visible = active && onInbox;
  const previous = useRef({ active, visible });
  useEffect(() => {
    const returning =
      (active && !previous.current.active) || (visible && !previous.current.visible);
    previous.current = { active, visible };
    if (returning) void refreshInbox(!hasInbox);
    if (!visible) return;
    const every = isLive ? LIVE_INBOX_REFRESH_MS : INBOX_REFRESH_MS;
    const timer = setInterval(() => void refreshInbox(false), every);
    return () => clearInterval(timer);
  }, [active, visible, refreshInbox, hasInbox, isLive]);
  useEffect(() => {
    if (!visible || snoozeEndsInMs === null || snoozeEndsInMs > LIVE_INBOX_REFRESH_MS) return;
    const timer = setTimeout(() => void refreshInbox(false), snoozeEndsInMs);
    return () => clearTimeout(timer);
  }, [visible, refreshInbox, snoozeEndsInMs]);
}
