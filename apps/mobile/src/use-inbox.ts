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
import { type DinghyApi, INBOX_PAGE_SIZE } from "./api";
import type { Conversation, Me } from "./types";

export type InboxScope = "all" | "mine" | "unassigned";
const EMPTY: Conversation[] = [];

/** Keep the three filters until the workspace changes, including while the phone is offline. */
export function inboxLists(api: DinghyApi) {
  const create = (scope: InboxScope) => ({
    read: (position: ListPosition) => api.conversations(position, scope),
    page: null as InboxSnapshot<Conversation> | null,
    pending: Promise.resolve(),
    more: false,
  });
  const lists = { all: create("all"), mine: create("mine"), unassigned: create("unassigned") };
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
  scopeKey: string,
  scopeRef: RefObject<string>,
  setMe: (account: Me) => void,
  handleFailure: (failure: unknown) => Promise<void>,
) {
  const [scope, setScope] = useState<InboxScope>("all");
  const lists = useMemo(() => inboxLists(api), [api]);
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
  const [waitingBy, setWaitingBy] = useState<Record<string, number>>({});
  const countsRequest = useRef(0);
  const countsShown = useRef(0);
  const load = useCallback(
    (more: boolean, showLoading: boolean) => {
      const moved = () => scopeRef.current !== scopeKey || active.current !== list;
      if (moved() || (more && list.more)) return list.pending;
      if (more) {
        list.more = true;
        setLoadingMore(list);
      } else if (showLoading) setLoading(list);
      // A pull or a timer can overlap Load more. Advance from the last successful page.
      list.pending = list.pending.then(async () => {
        try {
          if (moved()) return;
          const start = list.page;
          if (more && start) {
            const page = await nextInboxPage(start, list.read);
            if (moved()) return;
            list.page = preserveReads(start, list.page, page);
          } else {
            const [account, page] = await Promise.all([
              api.me(),
              refreshInboxPages(start, INBOX_PAGE_SIZE, list.read, moved),
            ]);
            if (moved()) return;
            list.page = preserveReads(start, list.page, page);
            setMe(account);
            if (account.workspaces.length > 1) {
              const id = ++countsRequest.current;
              void api.waitingByWorkspace().then(
                (counts) => {
                  if (!moved() && id > countsShown.current) {
                    countsShown.current = id;
                    setWaitingBy(counts);
                  }
                },
                () => undefined,
              );
            }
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
    [api, list, handleFailure, scopeKey, scopeRef, setMe],
  );

  const refreshInbox = useCallback((showLoading = true) => load(false, showLoading), [load]);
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
    setWaitingBy({});
  }, []);
  const page = shown?.list === list ? shown.page : list.page;
  return {
    conversations: page?.conversations ?? EMPTY,
    findConversation,
    hasInbox: page !== null,
    inboxLoading: loading === list,
    waiting: shown?.page.waiting ?? 0,
    waitingBy,
    scope,
    setScope,
    markRead,
    refreshInbox,
    hasMore: page?.hasMore ?? false,
    loadingMore: loadingMore === list,
    loadMore: () => void load(true, false),
    resetInbox,
  };
}

const INBOX_REFRESH_MS = 30_000;

export function useInboxRefresh(
  visible: boolean,
  refreshInbox: (showLoading: boolean) => Promise<void>,
) {
  // While the list shows, it refreshes every 30 seconds, and at once when the operator comes back
  // to it from a conversation or from another app. The first load shows its own spinner.
  const lastInbox = useRef(refreshInbox);
  const listShown = useRef(false);
  useEffect(() => {
    if (!visible) return;
    if (listShown.current && lastInbox.current === refreshInbox) void refreshInbox(false);
    lastInbox.current = refreshInbox;
    listShown.current = true;
    const timer = setInterval(() => void refreshInbox(false), INBOX_REFRESH_MS);
    return () => clearInterval(timer);
  }, [visible, refreshInbox]);
}
