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
  refreshInboxPages,
} from "../../operator/src/inbox-pages.ts";
import { type DinghyApi, INBOX_PAGE_SIZE } from "./api";
import type { Conversation, Me } from "./types";

export type InboxScope = "all" | "mine" | "unassigned";
const EMPTY: Conversation[] = [];

/** A filter owns its pages. A request from a previous workspace or filter cannot publish here. */
export function useInbox(
  api: DinghyApi,
  scopeKey: string,
  scopeRef: RefObject<string>,
  setMe: (account: Me) => void,
  handleFailure: (failure: unknown) => Promise<void>,
) {
  const [scope, setScope] = useState<InboxScope>("all");
  const list = useMemo(
    () => ({
      read: (position: ListPosition) => api.conversations(position, scope),
      page: null as InboxSnapshot<Conversation> | null,
      pending: Promise.resolve(),
      more: false,
    }),
    [api, scope],
  );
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
        if (moved()) return;
        try {
          if (more && list.page) {
            const page = await nextInboxPage(list.page, list.read);
            if (moved()) return;
            list.page = page;
          } else {
            const [account, page] = await Promise.all([
              api.me(),
              refreshInboxPages(list.page, INBOX_PAGE_SIZE, list.read, moved),
            ]);
            if (moved()) return;
            list.page = page;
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
          if (more) list.more = false;
          if (!moved()) {
            if (more) setLoadingMore(null);
            else setLoading(null);
          }
        }
      });
      return list.pending;
    },
    [api, list, handleFailure, scopeKey, scopeRef, setMe],
  );

  const refreshInbox = useCallback((showLoading = true) => load(false, showLoading), [load]);
  useEffect(() => {
    void refreshInbox();
  }, [refreshInbox]);
  const markRead = useCallback((id: string) => {
    const list = active.current;
    if (!list.page) return;
    const conversations = list.page.conversations.map((row) =>
      row.id === id ? { ...row, unread: false } : row,
    );
    list.page = { ...list.page, conversations };
    setShown({ list, page: list.page });
  }, []);
  const resetInbox = useCallback(() => {
    setScope("all");
    setShown(null);
    setWaitingBy({});
  }, []);
  const page = shown?.list === list ? shown.page : null;
  return {
    conversations: page?.conversations ?? EMPTY,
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
