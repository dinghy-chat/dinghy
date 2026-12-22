/** @jsxImportSource react */
import { useState } from "react";
import type { Assignee, InboxSort, Label, OpenCounts, Queue } from "./api.ts";
import { Icon } from "./icons.tsx";
import { LabelDot } from "./labels.tsx";
import { Menu, type MenuItem, Popover, Select } from "./popup.tsx";
import { readStored, store } from "./stored.ts";
import { type TextId, t } from "./text.ts";
import { Choices, FormDialog, type Option } from "./ui.tsx";

export type Status = "open" | "closed";
/** Whose conversations the Inbox lists. */
export type Who = "all" | "mine" | "unassigned";

const STATUS_OPTIONS: Option<Status>[] = [
  { value: "open", label: "open" },
  { value: "closed", label: "closed" },
];
const WHO_OPTIONS: Option<Who>[] = [
  { value: "all", label: "filterAll" },
  { value: "mine", label: "filterMine" },
  { value: "unassigned", label: "unassigned" },
];
export const WHO_ASSIGNEE: Record<Who, Assignee | null> = {
  all: null,
  mine: "me",
  unassigned: "none",
};

/** The Label choice that lists every conversation. A label's ID is a UUID, so it never clashes. */
const ANY_LABEL = "any";

/** Who started the conversations listed: anyone, or the team with an outbound message. */
type Started = "anyone" | "team";
const STARTED_OPTIONS: Option<Started>[] = [
  { value: "anyone", label: "startedAnyone" },
  { value: "team", label: "startedByTeam" },
];

const SORT_OPTIONS: Option<InboxSort>[] = [
  { value: "activity", label: "sortActivity" },
  { value: "wait", label: "sortWait" },
];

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
  const queue =
    params.get("view") === "closed"
      ? null
      : scope === "personal" || scope === "waiting" || scope === "snoozed" || scope === "today"
        ? scope
        : null;
  const who = params.get("who");
  const isOpen = params.get("view") !== "closed";
  return {
    queue,
    status: params.get("view") === "closed" ? "closed" : "open",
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

/** What a filter that found nothing says. Every open conversation is no filter, so is not here. */
export function emptyLook({ status, who, label, started, queue }: Filter): TextId {
  if (queue) return queue === "snoozed" || queue === "today" ? "noneSnoozed" : "noneWaiting";
  if (started === "team") return "noStartedByTeam";
  if (label !== null) return "noLabeled";
  if (who === "mine") return "noMine";
  if (who === "unassigned" && status === "open") return "noUnassigned";
  return "noClosed";
}

/**
 * The filter button beside the search, and its card: Open or Closed, for a team All, Mine or
 * Unassigned, each with its count of open conversations, and a label once the team has some. The
 * assignee counts show only on the Open list. A dot on the button says the list is not the default
 * one.
 */
export function ListFilters({
  filter,
  isTeam,
  openBy,
  labels,
  onChange,
}: {
  filter: Filter;
  isTeam: boolean;
  openBy: OpenCounts | null;
  labels: Label[];
  onChange(filter: Filter): void;
}) {
  const { status, who, label, started } = filter;
  const filtered = isFiltered(filter);
  return (
    <Popover
      label={t(filtered ? "listFiltered" : "listFilter")}
      title={t("listFilter")}
      buttonClass={filtered ? "filter-button filtered" : "filter-button"}
      buttonContent={<Icon name="filter" size={18} />}
    >
      <p className="popover-label" aria-hidden="true">
        {t("listStatus")}
      </p>
      <Choices
        label={t("listStatus")}
        variant="outlined"
        full
        value={status}
        options={STATUS_OPTIONS.map((option) =>
          option.value === "open" && openBy !== null ? { ...option, count: openBy[who] } : option,
        )}
        onChange={(next) => onChange({ ...filter, status: next, queue: null, sort: "activity" })}
      />
      {status === "open" && (
        <>
          <p className="popover-label" aria-hidden="true">
            {t("queueFilter")}
          </p>
          <Select
            label={t("queueFilter")}
            className="wide"
            value={filter.queue ?? "all"}
            choices={[
              { value: "all", label: t("queueAll") },
              { value: "personal", label: t("queuePersonal") },
              { value: "waiting", label: t("queueTeam") },
              { value: "snoozed", label: t("snoozed") },
              { value: "today", label: t("queueToday") },
            ]}
            onChange={(value: "all" | Queue) =>
              onChange({
                ...filter,
                queue: value === "all" ? null : value,
                started: "anyone",
                sort: "activity",
              })
            }
          />
        </>
      )}
      {status === "open" && filter.queue === null && (
        <>
          <p className="popover-label" aria-hidden="true">
            {t("listSort")}
          </p>
          <Choices
            label={t("listSort")}
            variant="outlined"
            full
            value={filter.sort}
            options={SORT_OPTIONS}
            onChange={(next) => onChange({ ...filter, sort: next })}
          />
        </>
      )}
      {isTeam && (
        <>
          <p className="popover-label" aria-hidden="true">
            {t("listAssignee")}
          </p>
          <Choices
            label={t("listAssignee")}
            variant="outlined"
            full
            value={who}
            options={WHO_OPTIONS.map((option) =>
              status === "open" && openBy !== null
                ? { ...option, count: openBy[option.value] }
                : option,
            )}
            onChange={(next) => onChange({ ...filter, who: next })}
          />
        </>
      )}
      <p className="popover-label" aria-hidden="true">
        {t("listStarted")}
      </p>
      <Choices
        label={t("listStarted")}
        variant="outlined"
        full
        value={started}
        options={STARTED_OPTIONS}
        onChange={(next) => onChange({ ...filter, started: next, queue: null })}
      />
      {(labels.length > 0 || label !== null) && (
        <>
          <p className="popover-label" aria-hidden="true">
            {t("listLabel")}
          </p>
          <Select
            label={t("listLabel")}
            className="wide"
            value={label ?? ANY_LABEL}
            choices={[
              { value: ANY_LABEL, label: t("anyLabel") },
              ...labels.map((one) => ({
                value: one.id,
                label: one.name,
                lead: <LabelDot color={one.color} />,
              })),
            ]}
            onChange={(next) => onChange({ ...filter, label: next === ANY_LABEL ? null : next })}
          />
        </>
      )}
    </Popover>
  );
}

export const NEEDS_REPLY: Filter = { ...ALL_OPEN, queue: "personal" };

export function filterName(filter: Filter, labels: Label[]) {
  const name = labels.find((one) => one.id === filter.label)?.name;
  return (
    [
      filter.queue === "personal"
        ? t("queuePersonal")
        : filter.queue === "waiting"
          ? t("queueTeam")
          : filter.queue === "today"
            ? t("queueToday")
            : filter.queue === "snoozed"
              ? t("snoozed")
              : filter.status === "closed"
                ? t("closed")
                : null,
      filter.who === "mine"
        ? t("filterMine")
        : filter.who === "unassigned"
          ? t("unassigned")
          : null,
      filter.started === "team" ? t("startedByTeam") : null,
      name,
      filter.sort === "wait" ? t("sortWait") : null,
    ]
      .filter(Boolean)
      .join(" · ") || t("queueAll")
  );
}

// Store just the filters, never a conversation ID, search text or a visitor's name.
function readViews(key: string): { name: string; query: string }[] {
  try {
    const data: unknown = JSON.parse(readStored(key) ?? "[]");
    if (Array.isArray(data))
      return data.filter(
        (item) => typeof item?.name === "string" && typeof item.query === "string",
      );
  } catch {
    return [];
  }
  return [];
}

export function InboxViews({
  filter,
  labels,
  isTeam,
  storageKey,
  onChange,
}: {
  filter: Filter;
  labels: Label[];
  isTeam: boolean;
  storageKey: string;
  onChange(filter: Filter): void;
}) {
  const [views, setViews] = useState(() => readViews(storageKey));
  const [name, setName] = useState<string | null>(null);
  const update = (items: typeof views) => {
    setViews(items);
    store(storageKey, JSON.stringify(items));
  };
  const choices: Filter[] = [
    ALL_OPEN,
    NEEDS_REPLY,
    ...(isTeam ? [{ ...ALL_OPEN, who: "mine" as const }] : []),
    { ...ALL_OPEN, queue: "waiting" },
    { ...ALL_OPEN, queue: "snoozed" },
    { ...ALL_OPEN, queue: "today" },
    { ...ALL_OPEN, status: "closed" },
  ];
  const items: MenuItem[] = choices.map((next) => ({
    label: filterName(next, labels),
    checked: sameFilter(next, filter),
    onSelect: () => onChange(next),
  }));
  for (const [index, view] of views.entries()) {
    const next = filterInAddress(view.query);
    items.push({
      label: view.name,
      divider: index === 0,
      checked: sameFilter(next, filter),
      onSelect: () => onChange(next),
    });
  }
  if (isFiltered(filter))
    items.push({
      label: t("queueSave"),
      divider: true,
      onSelect: () => setName(filterName(filter, labels)),
    });
  if (views.length > 0)
    items.push({
      label: t("queueRemove"),
      lead: <Icon name="trash" size={18} />,
      submenu: views.map((view) => ({
        label: view.name,
        danger: true,
        onSelect: () => update(views.filter((other) => other !== view)),
      })),
    });
  return (
    <>
      <Menu
        label={t("queueViews")}
        placement="floating"
        buttonClass="pill small view-picker"
        items={items}
      >
        {t("queueViews")}
        <Icon name="chevron" size={12} />
      </Menu>
      {name !== null && (
        <FormDialog
          title={t("queueSave")}
          help={t("queueSavedHelp")}
          failure={
            views.some((view) => view.name.toLowerCase() === name.trim().toLowerCase())
              ? "duplicateView"
              : null
          }
          submitLabel={t("save")}
          submitDisabled={
            !name.trim() ||
            views.some((view) => view.name.toLowerCase() === name.trim().toLowerCase())
          }
          onClose={() => setName(null)}
          onSubmit={(close) => {
            const query = new URL(filterAddress(filter, location.origin), location.origin).search;
            update([...views, { name: name.trim(), query }]);
            close();
          }}
        >
          <label className="identity-field">
            {t("queueName")}
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} />
          </label>
        </FormDialog>
      )}
    </>
  );
}
