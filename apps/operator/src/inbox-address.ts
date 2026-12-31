import type { InboxSort, Queue } from "./api.ts";

export type Status = "open" | "closed";
/** Whose conversations the Inbox lists. */
export type Who = "all" | "mine" | "unassigned";

/** Who started the conversations listed: anyone, or the team with an outbound message. */
export type Started = "anyone" | "team";

/** A phone's shortcut opens the support chat only in the workspace it named. */
export function opensSupportChat(workspaceId: string, address: Pick<URL, "pathname" | "search">) {
  const query = new URLSearchParams(address.search);
  return (
    address.pathname === "/" &&
    query.get("support") === "chat" &&
    query.get("workspace") === workspaceId
  );
}

/**
 * What the Inbox lists: with a label's ID, only the conversations that have it, and with `team`
 * only those the team started that the visitor has not answered.
 */
export type Filter = {
  queue: Queue | null;
  status: Status;
  who: Who;
  label: string | null;
  started: Started;
  /** Only an open list with no queue keeps a choice: a queue has its own order, and a closed
   * conversation does not wait. */
  sort: InboxSort;
};

export const sameFilter = (one: Filter, other: Filter) =>
  one.queue === other.queue &&
  one.status === other.status &&
  one.who === other.who &&
  one.label === other.label &&
  one.started === other.started &&
  one.sort === other.sort;

/**
 * What the Inbox shows, from the address: `?view=closed`, `&who=mine` or `&who=unassigned`,
 * `&label=` a label's ID, and `&sort=wait`.
 */
export function filterInAddress(search = location.search): Filter {
  const params = new URLSearchParams(search);
  const scope = params.get("queue");
  const isOpen = params.get("view") !== "closed";
  const queue =
    isOpen &&
    (scope === "personal" || scope === "waiting" || scope === "snoozed" || scope === "today")
      ? scope
      : null;
  const who = params.get("who");
  return {
    queue,
    status: isOpen ? "open" : "closed",
    who: who === "mine" || who === "unassigned" ? who : "all",
    label: params.get("label"),
    started: !queue && params.get("started") === "team" ? "team" : "anyone",
    sort: isOpen && !queue && params.get("sort") === "wait" ? "wait" : "activity",
  };
}

/** The Inbox's address with this choice, keeping the rest of `from`, such as a conversation. */
export function filterAddress(
  { status, who, label, started, queue, sort }: Filter,
  from = location.href,
): string {
  const url = new URL(from);
  if (queue && status === "open") url.searchParams.set("queue", queue);
  else url.searchParams.delete("queue");
  if (status === "closed") url.searchParams.set("view", "closed");
  else url.searchParams.delete("view");
  if (who === "all") url.searchParams.delete("who");
  else url.searchParams.set("who", who);
  if (label === null) url.searchParams.delete("label");
  else url.searchParams.set("label", label);
  if (started === "anyone") url.searchParams.delete("started");
  else url.searchParams.set("started", started);
  if (sort === "activity") url.searchParams.delete("sort");
  else url.searchParams.set("sort", sort);
  return `${url.pathname}${url.search}`;
}

/** Every open conversation: the Inbox's own list, with no filter on it. */
export const ALL_OPEN: Filter = {
  queue: null,
  status: "open",
  who: "all",
  label: null,
  started: "anyone",
  sort: "activity",
};

/** The list is not every open conversation by newest activity. */
export const isFiltered = (filter: Filter) => !sameFilter(filter, ALL_OPEN);
