/** @jsxImportSource react */
import { memo, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { markdownText } from "../../../packages/widget/src/markdown.ts";
import type {
  Conversation,
  FoundConversation,
  ImportedConversation,
  Label,
  Member,
  OpenCounts,
  WorkspaceApi,
} from "./api.ts";
import type { Draft } from "./drafts.ts";
import {
  chooseLook,
  type FirstSteps,
  type ListShows,
  lookKey,
  type PaneLook,
} from "./empty-look.ts";
import { aroundWords, wordRanges } from "./find.ts";
import { currentZone, dayTime, duration, MINUTE_MS, shortDate, shortTime } from "./format.ts";
import { rowHandler } from "./handler.tsx";
import { Icon } from "./icons.tsx";
import { fromTool } from "./import-tools.ts";
import { ImportedThread, importedTitle } from "./imported.tsx";
import { ALL_OPEN, type Filter, isFiltered } from "./inbox-address.ts";
import { emptyLook, filterName, InboxViews, ListFilters, NEEDS_REPLY } from "./inbox-filters.tsx";
import { InboxRows } from "./inbox-rows.tsx";
import { BulkBar, type Selection, useSelection, useTouchSelect } from "./inbox-select.tsx";
import { LabelPills } from "./labels.tsx";
import { ListEmpty } from "./list-empty.tsx";
import type { SendIssue } from "./outbox.ts";
import { Keys, useShortcutsOn } from "./shortcuts.tsx";
import { RowsSkeleton } from "./skeleton.tsx";
import { plural, t } from "./text.ts";
import { Avatar, FlagBadge, PageHead } from "./ui.tsx";
import { avatarLetters, isWaiting, messagePreview, title } from "./visitor.ts";

const SEARCH_WAIT_MS = 250;
const SEARCH_MIN = 3;

/** A search result's words, and how many messages hold them. */
interface RowMatch {
  words: string;
  count: number;
}

/** The text with each occurrence of the words marked. */
function Marked({ text, words }: { text: string; words: string }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of wordRanges(text, words)) {
    parts.push(text.slice(from, start), <mark key={start}>{text.slice(start, end)}</mark>);
    from = end;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

/**
 * A time with an icon for its meaning, so the labels fit beside it. The whole words are its tip, and
 * what a screen reader says.
 */
function TimeChip({
  icon,
  meaning,
  time,
  shown = time,
  isWarning = false,
}: {
  icon: "clock" | "moon";
  meaning: "waitingFor" | "snoozedUntil";
  time: string;
  /** The time on the chip, when the full one is too long for a row with 2 labels. */
  shown?: string;
  isWarning?: boolean;
}) {
  const words = t(meaning, { time });
  return (
    <span className={isWarning ? "chip warn" : "chip"} title={words}>
      <span className="visually-hidden">{words}</span>
      <Icon name={icon} size={13} />
      <span aria-hidden="true">{shown}</span>
    </span>
  );
}

/**
 * One row. Memoized, so a switch renders the two rows whose selection changed, not the whole list:
 * every prop is data, or a function the list keeps the same, which reads the list's latest render.
 */
const ConversationRow = memo(function ConversationRow({
  conversation,
  minute,
  selected,
  selection,
  picked,
  selecting,
  members,
  labels,
  replying,
  typing,
  draft,
  issue,
  matchWords,
  matchCount,
  onSelect,
}: {
  conversation: Conversation;
  minute: number;
  selected: boolean;
  /** The list's selection, the same object on each render. */
  selection: Selection;
  picked: boolean;
  /** Some rows are picked. */
  selecting: boolean;
  /**
   * Today's date and the time zone, unused here but by the times the row shows, so a row drawn
   * yesterday or in another zone draws again.
   */
  day: string;
  members: Member[];
  labels: Label[];
  replying: string | null;
  /** The visitor is typing now. */
  typing: boolean;
  /** The operator's unsent reply here. */
  draft: string | undefined;
  issue: SendIssue;
  /**
   * Set in search results, which mark the words and mix open and closed conversations, so a closed
   * one says so.
   */
  matchWords: string | null;
  matchCount: number;
  /** `clicked` is true for a pointer click, false for a key or J and K. */
  onSelect(id: string, clicked: boolean): void;
}) {
  const match: RowMatch | null =
    matchWords === null ? null : { words: matchWords, count: matchCount };
  const assignee = members.find((member) => member.id === conversation.assigneeOperatorId);
  const last = conversation.lastMessage;
  const preview = last === null ? "" : messagePreview(last.body, last.kind);
  const waits = match === null && isWaiting(conversation);
  const elapsed = conversation.waitingSince ? minute - Date.parse(conversation.waitingSince) : null;
  const { snooze } = conversation;
  const closed = match !== null && conversation.status === "closed";
  const isTest = conversation.visitor.isTest;
  const handler = rowHandler(conversation, assignee);
  // The open conversation shows its draft in the composer, and is read. A blank draft is no draft.
  const shownDraft = selected || draft?.trim() === "" ? undefined : draft;
  const unread = conversation.unread && !selected;
  const { id, labelIds } = conversation;
  const { takesClick, ...press } = useTouchSelect(selection, id);
  const keysOn = useShortcutsOn();
  return (
    <li className={picked ? "picked" : undefined}>
      <input
        type="checkbox"
        className="row-pick"
        aria-label={t("selectConversation", { name: title(conversation) })}
        checked={picked}
        readOnly
        // A tab stop once a row is chosen, or when X is off, so a keyboard can always start a
        // selection. Otherwise Tab would pass two stops on every row.
        tabIndex={selecting || !keysOn ? 0 : -1}
        // Shift picks a range, and must not select the text between.
        onMouseDown={(event) => event.shiftKey && event.preventDefault()}
        onClick={(event) => selection.toggle(id, event.shiftKey)}
        onKeyDown={selection.onBoxKey}
      />
      <button
        type="button"
        className={unread ? "row unread" : "row"}
        aria-current={selected}
        data-conversation={id}
        // J and K open the row with the words its find bar opens with.
        data-find={match !== null && match.count > 0 ? match.words : undefined}
        {...press}
        onClick={(event) => {
          if (!takesClick()) onSelect(id, event.detail > 0);
        }}
      >
        <span className="avatar-wrap">
          <Avatar
            name={title(conversation)}
            letters={avatarLetters(conversation.visitor)}
            pictureUrl={conversation.visitor.pictureUrl}
          />
          {conversation.visitor.country !== null && (
            <FlagBadge country={conversation.visitor.country} />
          )}
        </span>
        <span className="row-text">
          <span className="row-top">
            <strong>
              {match === null ? (
                title(conversation)
              ) : (
                <Marked text={title(conversation)} words={match.words} />
              )}
            </strong>
            <time dateTime={conversation.updatedAt}>{shortTime(conversation.updatedAt)}</time>
            {unread && <span className="unread-dot" role="img" aria-label={t("unread")} />}
          </span>
          {typing ? (
            <span className="preview typing">{t("visitorTyping")}</span>
          ) : shownDraft !== undefined ? (
            <span className="preview">
              <b className="draft-label">{t("draft")}</b> {markdownText(shownDraft)}
            </span>
          ) : (
            <span className="preview">
              {match === null ? (
                preview
              ) : (
                <Marked text={aroundWords(preview, match.words)} words={match.words} />
              )}
            </span>
          )}
          {(issue ||
            waits ||
            matchCount > 0 ||
            snooze !== null ||
            closed ||
            isTest ||
            replying !== null ||
            handler !== null ||
            labelIds.length > 0) && (
            <span className="row-meta">
              {issue && <span className="chip warn">{t(issue)}</span>}
              {waits &&
                (elapsed === null ? (
                  <span className="chip warn">{t("waiting")}</span>
                ) : (
                  <TimeChip
                    isWarning
                    icon="clock"
                    meaning="waitingFor"
                    {...(elapsed < MINUTE_MS
                      ? { time: t("underMinute") }
                      : {
                          time: duration(elapsed / 1000),
                          shown: duration(elapsed / 1000, "narrow"),
                        })}
                  />
                ))}
              {snooze !== null &&
                (snooze.until === null ? (
                  <span className="chip">{t("snoozed")}</span>
                ) : (
                  <TimeChip icon="moon" meaning="snoozedUntil" time={dayTime(snooze.until)} />
                ))}
              {matchCount > 0 && (
                <span className="chip">{plural(matchCount, "matchOne", "matchMany")}</span>
              )}
              {closed && <span className="chip">{t("closed")}</span>}
              {isTest && (
                <span className="chip test">
                  <Icon name="flask" size={12} />
                  {t("testChip")}
                </span>
              )}
              <LabelPills labelIds={labelIds} labels={labels} />
              {replying !== null && <em>{replying}</em>}
              {handler}
            </span>
          )}
        </span>
      </button>
    </li>
  );
});

/**
 * Searches open and closed conversations as the operator types. It waits for a pause, and a newer
 * search cancels the one before, so a slow answer never replaces a newer one. Null means no search.
 * Searching is true from the first key until the answer for the latest words arrives.
 */
function useSearch(
  api: WorkspaceApi,
  query: string,
  /** Grows when the results may have changed, such as after a read. */
  version: number,
): {
  found: FoundConversation[] | null;
  imported: ImportedConversation[];
  words: string;
  searching: boolean;
  failed: boolean;
} {
  const [found, setFound] = useState<FoundConversation[] | null>(null);
  const [imported, setImported] = useState<ImportedConversation[]>([]);
  const [answered, setAnswered] = useState("");
  // The words whose search failed, so the list says why it did not change.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  // The words the rows were found by, which a failed search leaves as they were.
  const [foundFor, setFoundFor] = useState("");
  const wanted = query.trim();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for a new search.
  useEffect(() => {
    if (wanted.length < SEARCH_MIN) {
      setFound(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search(wanted, controller.signal).then(
        (result) => {
          setFound(result.conversations);
          setImported(result.imported);
          setFoundFor(wanted);
          setAnswered(wanted);
          setFailedFor(null);
        },
        () => {
          // An aborted search has a newer one behind it, and a failed one keeps the last rows.
          if (controller.signal.aborted) return;
          setAnswered(wanted);
          setFailedFor(wanted);
        },
      );
    }, SEARCH_WAIT_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, wanted, version]);
  if (wanted.length < SEARCH_MIN)
    return { found: null, imported: [], words: "", searching: false, failed: false };
  return {
    found,
    imported,
    words: foundFor,
    searching: answered !== wanted,
    failed: failedFor === wanted,
  };
}

/** A search's conversations from another tool, under their own heading. Each opens read-only. */
function ImportedResults({
  conversations,
  words,
  onOpen,
}: {
  conversations: ImportedConversation[];
  words: string;
  onOpen(id: string): void;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h3 className="list-subhead" id={headingId}>
        {t("searchImported")}
      </h3>
      <ul className="rows">
        {conversations.map((one) => {
          const name = one.contactName ?? one.contactEmail ?? t("importedVisitor");
          const from = fromTool(one.source);
          return (
            <li key={one.id}>
              <button type="button" className="row" onClick={() => onOpen(one.id)}>
                <span className="avatar-wrap">
                  <Avatar name={name} />
                </span>
                <span className="row-text">
                  <span className="row-top">
                    <strong>
                      <Marked text={name} words={words} />
                    </strong>
                    <time dateTime={one.startedAt}>{shortDate(one.startedAt)}</time>
                  </span>
                  <span className="preview">
                    <Marked
                      text={aroundWords(markdownText(one.preview ?? importedTitle(one)), words)}
                      words={words}
                    />
                  </span>
                  {from !== null && (
                    <span className="row-meta">
                      <span className="chip">{t(from)}</span>
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The search field at the top of the list. Escape clears it. */
function SearchField({
  value,
  searching,
  onChange,
}: {
  value: string;
  searching: boolean;
  onChange(value: string): void;
}) {
  const keysOn = useShortcutsOn();
  return (
    <div className="search">
      {searching ? (
        <span className="spinner" role="status" aria-label={t("searching")} />
      ) : (
        <Icon name="search" size={18} />
      )}
      <input
        type="search"
        aria-label={t("searchLabel")}
        aria-busy={searching}
        aria-description={t("searchHint")}
        aria-keyshortcuts={keysOn ? "/" : undefined}
        title={t("searchHint")}
        placeholder={t("searchPlaceholder")}
        maxLength={100}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onChange("");
        }}
      />
      <Keys keys="/" />
    </div>
  );
}

/** The line under the search while it shows its results. */
function foundContext(count: number): string {
  return plural(count, "searchOne", "searchMany");
}

/**
 * What the list shows: rows, nothing yet, or nothing at all, from a search or not. `foundCount`
 * counts a search's imported conversations too.
 */
function listShows(foundCount: number | null, listed: boolean, count: number): ListShows {
  if (foundCount !== null) return foundCount === 0 ? "searchEmpty" : "searchRows";
  if (!listed) return "loading";
  return count === 0 ? "empty" : "rows";
}

/** The block in an empty list, which says why it is empty and offers the way out. */
function EmptyBlock({
  look,
  filter,
  query,
  onClearSearch,
  onFilter,
}: {
  look: PaneLook;
  filter: Filter;
  query: string;
  onClearSearch(): void;
  onFilter(filter: Filter): void;
}) {
  switch (look.kind) {
    case "caughtUp":
      return (
        <ListEmpty
          tone="done"
          title={t("nothingOpen")}
          hint={t("nothingOpenHint")}
          action={
            <button
              type="button"
              className="btn outline small"
              onClick={() => onFilter({ ...filter, status: "closed" })}
            >
              {t("seeClosed")}
            </button>
          }
        />
      );
    case "noMatch":
      return look.by === "search" ? (
        <ListEmpty
          tone="fog"
          title={t("noMatchSearch", { query: query.trim() })}
          hint={t("noMatchSearchTry")}
          action={
            <button type="button" className="btn outline small" onClick={onClearSearch}>
              {t("clearSearch")}
              <Keys keys="Escape" />
            </button>
          }
        />
      ) : (
        <ListEmpty
          tone="fog"
          title={t(emptyLook(filter))}
          hint={filter.status === "closed" ? t("closedHint") : null}
          action={
            <button type="button" className="btn outline small" onClick={() => onFilter(ALL_OPEN)}>
              {t("resetFilter")}
            </button>
          }
        />
      );
    case "board":
    case "waitingSetup":
      return (
        <ListEmpty
          tone="waiting"
          title={t("noConversationsYet")}
          hint={t(look.kind === "waitingSetup" ? "waitingSetupHint" : "firstLandsHere")}
        />
      );
    case "live":
      return (
        <ListEmpty
          tone="waiting"
          title={t("noConversationsYet")}
          hint={t("firstFromSiteLandsHere")}
        />
      );
    default:
      return null;
  }
}

/**
 * The Inbox's list: the search and its filters, and a row for each conversation. While rows are
 * chosen, the bar of bulk actions takes the search's place.
 */
export function InboxList({
  api,
  storageKey,
  query,
  setQuery,
  filter,
  isTeam,
  openBy,
  waiting,
  conversations,
  listed,
  listFailed,
  hasMore,
  members,
  labels,
  isWritable,
  mayDelete,
  selected,
  typing,
  drafts,
  sendIssue,
  reads,
  replying,
  steps,
  maySetUp,
  onFilter,
  onSelect,
  loadingMore,
  onMore,
  onChanged,
  onLook,
}: {
  api: WorkspaceApi;
  storageKey: string;
  query: string;
  setQuery(query: string): void;
  filter: Filter;
  isTeam: boolean;
  openBy: OpenCounts | null;
  waiting: number;
  conversations: Conversation[];
  /** The first page has arrived, so an empty list means an empty inbox. */
  listed: boolean;
  listFailed: boolean;
  hasMore: boolean;
  members: Member[];
  labels: Label[];
  /** False while the workspace is read-only or suspended, where only reading is allowed. */
  isWritable: boolean;
  /** An owner or admin of a writable workspace, who may delete conversations. */
  mayDelete: boolean;
  selected: string | null;
  /** What each visitor is typing now, by conversation. */
  typing: Record<string, string>;
  /** The operator's unsent replies and notes, by conversation. */
  drafts: Record<string, Draft>;
  sendIssue(conversationId: string): SendIssue;
  /** Grows with each conversation the operator reads. */
  reads: number;
  replying(conversationId: string): string | null;
  /** The first steps that tell a new workspace from a quiet one, once loaded. */
  steps: FirstSteps | null;
  /** An owner or admin, who may send a test message. */
  maySetUp: boolean;
  onFilter(filter: Filter): void;
  /** `findWords` are the search's words, when the conversation was found by its messages. */
  onSelect(conversationId: string, clicked: boolean, findWords: string | null): void;
  loadingMore: boolean;
  onMore(): void;
  /** A bulk action changed conversations, so the list loads again. */
  onChanged(): void;
  /** The empty state changed, so the pane beside the list can follow. */
  onLook(look: PaneLook): void;
}) {
  const [minute, setMinute] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setMinute(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  const switchView = (next: Filter) => {
    setQuery("");
    onFilter(next);
  };
  // Grows with each bulk action, so a search shows its changes too.
  const [bulkRuns, setBulkRuns] = useState(0);
  const {
    found,
    imported,
    words,
    searching,
    failed: searchFailed,
  } = useSearch(api, query, reads + bulkRuns);
  const [earlierId, setEarlierId] = useState<string | null>(null);
  const searchTooShort = query.trim().length > 0 && query.trim().length < SEARCH_MIN;
  const rows = found ?? conversations;
  const matchCounts = found === null ? null : new Map(found.map((row) => [row.id, row.matchCount]));
  const selection = useSelection(rows, selected);
  const latest = useRef({ selection, onSelect, matchCounts, words });
  latest.current = { selection, onSelect, matchCounts, words };
  // The same functions on each render, so a row renders again only when its own data changes.
  const [rowSelection] = useState<Selection>(() => ({
    get chosen() {
      return latest.current.selection.chosen;
    },
    isPicked: (id) => latest.current.selection.isPicked(id),
    toggle: (id, range) => latest.current.selection.toggle(id, range),
    clear: () => latest.current.selection.clear(),
    selectAll: () => latest.current.selection.selectAll(),
    onBoxKey: (event) => latest.current.selection.onBoxKey(event),
  }));
  const day = `${new Date().toDateString()} ${currentZone()}`;
  const [selectRow] = useState(() => (id: string, clicked: boolean) => {
    const { onSelect, matchCounts, words } = latest.current;
    const count = matchCounts?.get(id) ?? 0;
    onSelect(id, clicked, count > 0 ? words : null);
  });
  const look = chooseLook({
    shows: listShows(
      found === null ? null : found.length + imported.length,
      listed && (!listFailed || conversations.length > 0),
      conversations.length,
    ),
    isFiltered: isFiltered(filter),
    steps,
    maySetUp,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the look.
  useEffect(() => onLook(look), [lookKey(look)]);
  return (
    <section className="list" aria-label={t("inbox")}>
      <PageHead
        title={t("inbox")}
        actions={
          <>
            {listed && waiting > 0 && (
              <button
                type="button"
                className="chip warn waiting-chip"
                title={t("waitingShow")}
                onClick={() => switchView(NEEDS_REPLY)}
              >
                {t("waitingChip", { count: waiting })}
              </button>
            )}
            <InboxViews
              storageKey={storageKey}
              filter={filter}
              labels={labels}
              isTeam={isTeam}
              onChange={switchView}
            />
          </>
        }
      />
      {selection.chosen.length > 0 ? (
        <BulkBar
          api={api}
          selection={selection}
          total={rows.length}
          members={members}
          labels={labels}
          isWritable={isWritable}
          mayDelete={mayDelete}
          onDone={() => {
            setBulkRuns((current) => current + 1);
            onChanged();
          }}
        />
      ) : (
        <div className="list-tools">
          <SearchField value={query} searching={searching} onChange={setQuery} />
          <ListFilters
            filter={filter}
            isTeam={isTeam}
            openBy={openBy}
            labels={labels}
            onChange={switchView}
          />
        </div>
      )}
      {(searchTooShort || searchFailed) && (
        <p className={searchFailed ? "bad search-note" : "hint search-note"} role="status">
          {t(searchFailed ? "searchFailed" : "searchTooShort")}
        </p>
      )}
      {found === null && isFiltered(filter) && (
        <p className="search-note active-filter">
          <b>
            {filterName(filter, labels)}
            {listed && ` · ${rows.length}${hasMore ? "+" : ""}`}
          </b>
          <button type="button" className="text-button" onClick={() => switchView(ALL_OPEN)}>
            {t("queueReset")}
          </button>
        </p>
      )}
      {found !== null && !searchFailed && (
        <p className="hint search-note">
          {foundContext(found.length)} <span className="search-scope">{t("queueSearch")}</span>
        </p>
      )}
      {found === null && listFailed && (
        <div className="bad search-note">
          <span role="status">{t(listed ? "inboxStale" : "inboxLoadFailed")}</span>{" "}
          <button type="button" className="text-button" onClick={onChanged}>
            {t("retryInbox")}
          </button>
        </div>
      )}
      {found === null && !listed && !listFailed && <RowsSkeleton />}
      {listed &&
        !listFailed &&
        !hasMore &&
        selected &&
        !found &&
        isFiltered(filter) &&
        !rows.some((row) => row.id === selected) && (
          <p className="outside-view">{t("queueOutside")}</p>
        )}
      <InboxRows rows={rows} selecting={selection.chosen.length > 0} searching={searching}>
        {rows.map((conversation) => {
          return (
            <ConversationRow
              key={conversation.id}
              conversation={conversation}
              selected={conversation.id === selected}
              selection={rowSelection}
              picked={selection.isPicked(conversation.id)}
              selecting={selection.chosen.length > 0}
              day={day}
              minute={conversation.waitingSince ? minute : 0}
              members={members}
              labels={labels}
              replying={replying(conversation.id)}
              typing={conversation.id in typing}
              draft={drafts[conversation.id]?.text}
              issue={sendIssue(conversation.id)}
              matchWords={matchCounts === null ? null : words}
              matchCount={matchCounts?.get(conversation.id) ?? 0}
              onSelect={selectRow}
            />
          );
        })}
      </InboxRows>
      {found !== null && imported.length > 0 && (
        <ImportedResults conversations={imported} words={words} onOpen={setEarlierId} />
      )}
      {earlierId !== null && (
        <ImportedThread api={api} conversationId={earlierId} onClose={() => setEarlierId(null)} />
      )}
      {/* A running or failed search still holds the last query's answer, which would name the
          new query as matching nothing. The pane keeps its scene, as its words name no query. */}
      {!((searching || searchFailed) && look.kind === "noMatch" && look.by === "search") && (
        <EmptyBlock
          look={look}
          filter={filter}
          query={query}
          onClearSearch={() => setQuery("")}
          onFilter={onFilter}
        />
      )}
      {listed && hasMore && !listFailed && found === null && (
        <button type="button" className="text-button" disabled={loadingMore} onClick={onMore}>
          {t("loadMore")}
        </button>
      )}
    </section>
  );
}
