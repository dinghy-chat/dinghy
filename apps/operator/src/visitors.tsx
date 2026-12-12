/** @jsxImportSource react */
import { useState } from "react";
import type { LiveVisitor, Member, WorkspaceApi } from "./api.ts";
import { clockTime, MINUTE_MS } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useTabVisible } from "./live.ts";
import { useLatestLoad, usePolling } from "./load.ts";
import { Lookout } from "./lookout.tsx";
import { MessageButton } from "./outbound.tsx";
import { countryName, flag, localHour, localTime } from "./place.ts";
import { VisitorsSkeleton } from "./skeleton.tsx";
import { Sparkline, Tipped } from "./stat.tsx";
import { plural, type TextId, t } from "./text.ts";
import { Choices, FlagBadge, initials, type Option, Page } from "./ui.tsx";
import { bare, pageName, sourceName, visitorName, webLink } from "./visitor.ts";
import { type Lit, WorldMap } from "./visitor-map.tsx";

/** The live list loads again this often while the page shows. */
const REFRESH_MS = 15_000;
/** Daytime where the visitor is: from 07:00 to 20:59. */
const DAY_STARTS_HOUR = 7;
const NIGHT_STARTS_HOUR = 21;
const HOUR_MINUTES = 60;
const DB_IP_URL = "https://db-ip.com";
/** How many rows each tile shows. */
const TILE_ROWS = 4;
/** The shortest bar, in percent, so a count of one still shows a bar. */
const BAR_MIN_PERCENT = 8;
type Show = "all" | "chatting" | "waiting" | "known";

/** The live list: not loaded yet, unknown as Valkey cannot answer, or loaded. */
type VisitorList =
  | { state: "loading" }
  | { state: "unknown" }
  | { state: "ready"; visitors: LiveVisitor[]; lastHour: number[] | null };

/** Whole minutes since a moment, never below 0. */
const minutesSince = (at: string, now: number) =>
  Math.max(0, Math.floor((now - new Date(at).getTime()) / MINUTE_MS));

/** "12 min" or "1 h 5 min". */
function minutesText(minutes: number): string {
  if (minutes < HOUR_MINUTES) return t("timeMinutes", { count: minutes });
  return t("timeHours", {
    hours: Math.floor(minutes / HOUR_MINUTES),
    minutes: minutes % HOUR_MINUTES,
  });
}

/** "12 min on site", from when the tab's first beat came. */
const onSite = (startedAt: string, now: number) =>
  t("onSite", { time: minutesText(minutesSince(startedAt, now)) });

const isChatting = (one: LiveVisitor) => one.visitor?.conversationId != null;

/** Each filter: its words, its list's titles, and who it keeps. */
const FILTERS: Record<
  Show,
  {
    label: TextId;
    anywhere: TextId;
    inPlace: TextId;
    keeps(one: LiveVisitor): boolean;
  }
> = {
  all: {
    label: "visitorsEveryone",
    anywhere: "visitorsEveryone",
    inPlace: "visitorsInPlace",
    keeps: () => true,
  },
  chatting: {
    label: "chatting",
    anywhere: "visitorsChattingTitle",
    inPlace: "visitorsChattingInPlace",
    keeps: isChatting,
  },
  waiting: {
    label: "visitorsWaiting",
    anywhere: "visitorsWaitingTitle",
    inPlace: "visitorsWaitingInPlace",
    keeps: (one) => one.visitor?.waitingSince != null,
  },
  known: {
    label: "visitorsKnown",
    anywhere: "visitorsKnownTitle",
    inPlace: "visitorsKnownInPlace",
    keeps: (one) => one.visitor !== null,
  },
};

function pageTitle(one: LiveVisitor): string {
  return pageName(one.title, one.page);
}

/** Counts by a key, most first, as the rows of a tile. */
interface Tally {
  key: string;
  label: string;
  count: number;
}

/** The most common values of `key`, each shown as its first `label`. */
function tally(
  visitors: LiveVisitor[],
  key: (one: LiveVisitor) => string,
  label: (one: LiveVisitor) => string = key,
): Tally[] {
  const counts = new Map<string, Tally>();
  for (const one of visitors) {
    const found = counts.get(key(one));
    if (found === undefined) counts.set(key(one), { key: key(one), label: label(one), count: 1 });
    else found.count += 1;
  }
  return [...counts.values()].sort((one, other) => other.count - one.count).slice(0, TILE_ROWS);
}

/** Initials on a tile with a flag badge for a known person, or the flag alone for anyone else. */
function Face({ one }: { one: LiveVisitor }) {
  if (one.visitor !== null) {
    return (
      <span className="live-face known" aria-hidden="true">
        {initials(visitorName(one.visitor))}
        {one.country !== null && <FlagBadge country={one.country} />}
      </span>
    );
  }
  return (
    <span className="live-face" aria-hidden="true">
      {one.country === null ? <Icon name="globe" size={20} /> : flag(one.country)}
    </span>
  );
}

function personName(one: LiveVisitor): string {
  if (one.visitor !== null) return visitorName(one.visitor);
  if (one.country === null) return t("visitorAnonymous");
  return t("visitorFrom", { country: countryName(one.country) });
}

/** Keep anonymous tabs separate and put a waiting conversation first in each group. */
function visitorGroups(rows: LiveVisitor[], waiting: boolean) {
  const groups = new Map<string, LiveVisitor[]>();
  for (const row of rows) {
    const key = row.visitor?.id ?? `tab-${row.tab}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const priority = (row: LiveVisitor) => row.visitor?.waitingSince ?? (isChatting(row) ? "x" : "y");
  const compare = (a: LiveVisitor, b: LiveVisitor) => priority(a).localeCompare(priority(b));
  const result = Array.from(groups.values(), (group) => group.sort(compare));
  return waiting ? result.sort(([a], [b]) => (a && b ? compare(a, b) : 0)) : result;
}

function PersonRow({
  tabs,
  members,
  api,
  one,
  now,
  isLit,
  onLight,
  onOpenConversation,
  onOpenContact,
}: {
  api: WorkspaceApi;
  members: Member[];
  tabs: LiveVisitor[];
  one: LiveVisitor;
  now: number;
  isLit: boolean;
  onLight(lit: Lit): void;
  onOpenConversation(id: string): void;
  onOpenContact(visitorId: string): void;
}) {
  const time = one.timeZone === null ? null : localTime(one.timeZone, new Date(now));
  const person = one.visitor;
  const conversationId = person?.conversationId ?? null;
  const waitingSince = person?.waitingSince;
  const owner = members.find((member) => member.id === person?.assigneeOperatorId);
  const country = one.country;
  return (
    <li
      className={isLit ? "live-row lit" : "live-row"}
      onPointerEnter={() => onLight(country === null ? null : { country, from: "list" })}
      onPointerLeave={() => onLight(null)}
    >
      <Face one={one} />
      <div className="live-text">
        <div className="live-who">
          <b>{personName(one)}</b>
          {waitingSince != null ? (
            <span className="chip warn live-waiting">
              {t("waitingFor", { time: minutesText(minutesSince(waitingSince, now)) })}
            </span>
          ) : (
            conversationId !== null && <span className="chip live-chatting">{t("chatting")}</span>
          )}
        </div>
        {waitingSince != null && (
          <div className="live-owner">
            {owner ? t("handlerOwner", { name: owner.name }) : t("unassigned")}
          </div>
        )}
        {tabs.length > 1 && <span className="hint">{t("peopleMany", { count: tabs.length })}</span>}
        {tabs.map((tab) => {
          const page = webLink(tab.page);
          return (
            page !== null && (
              <div key={tab.tab} className="live-page">
                <a href={page} target="_blank" rel="noopener noreferrer" title={page}>
                  {pageTitle(tab)}
                </a>
              </div>
            )
          );
        })}
        <div className="live-meta">
          {time !== null && (
            <span>
              <Icon name="clock" size={13} />
              {time}
            </span>
          )}
          <span>{onSite(one.startedAt, now)}</span>
          {one.device !== null && (
            <span>
              <Icon name="monitor" size={13} />
              {one.device}
            </span>
          )}
          {one.referrer !== null && (
            <span>
              <Icon name="arrowRight" size={13} />
              {t("cameFrom", { site: bare(one.referrer) })}
            </span>
          )}
        </div>
      </div>
      {person !== null && (
        <div className="live-actions">
          {conversationId !== null && (
            <button
              type="button"
              className="pill small dark"
              onClick={() => onOpenConversation(conversationId)}
            >
              {t("openChat")}
            </button>
          )}
          <button type="button" className="pill small" onClick={() => onOpenContact(person.id)}>
            {t("viewContact")}
          </button>
          <MessageButton api={api} visitorId={person.id} name={personName(one)} small />
        </div>
      )}
    </li>
  );
}

/** A tile of counts drawn as bars, such as the pages people are on. */
function Bars({
  title,
  rows,
  onFilter,
  active,
}: {
  title: string;
  rows: Tally[];
  onFilter?: (row: Tally) => void;
  active?: string | undefined;
}) {
  const most = rows[0]?.count ?? 1;
  return (
    <section className="live-tile" aria-label={title}>
      <h3>{title}</h3>
      {rows.length === 0 && <p className="hint">{t("visitorsTileNothing")}</p>}
      <ol className="live-bars">
        {rows.map(({ key, label, count }) => (
          <li key={key} className="live-bars-row">
            <span
              className="live-bar"
              style={{ width: `${Math.max(BAR_MIN_PERCENT, (count / most) * 100)}%` }}
            />
            <span>{label}</span>
            <span>{count}</span>
            {onFilter && (
              <button
                type="button"
                aria-label={label}
                aria-pressed={key === active}
                onClick={() => onFilter({ key, label, count })}
              />
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The middle of the numbers, which must not be empty. */
function median(numbers: number[]): number {
  const sorted = [...numbers].sort((one, other) => one - other);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

/** The listed people's time on site and local daytime, in one line, without what is unknown. */
function PeopleSummary({ listed, now }: { listed: LiveVisitor[]; now: number }) {
  const minutes = listed.map((one) => minutesSince(one.startedAt, now));
  const hours = listed.flatMap((one) => {
    const hour = one.timeZone === null ? null : localHour(one.timeZone, new Date(now));
    return hour === null ? [] : [hour];
  });
  const daytime = hours.filter((hour) => hour >= DAY_STARTS_HOUR && hour < NIGHT_STARTS_HOUR);
  const parts = [
    minutes.length > 0 &&
      t("visitorsTimeLine", {
        median: minutesText(median(minutes)),
        longest: minutesText(Math.max(...minutes)),
      }),
    hours.length > 0 &&
      t("visitorsDayLine", { day: daytime.length, night: hours.length - daytime.length }),
  ].filter((part) => part !== false);
  if (parts.length === 0) return null;
  return <p className="live-summary">{parts.join(" ")}</p>;
}

/** Where and on what the listed people are now. */
type TileFilter = { kind: "page" | "source"; row: Tally };
function LiveTiles({
  listed,
  filter,
  onFilter,
}: {
  listed: LiveVisitor[];
  filter: TileFilter | null;
  onFilter: (filter: TileFilter | null) => void;
}) {
  return (
    <div className="live-tiles">
      <Bars
        active={filter?.kind === "page" ? filter.row.key : undefined}
        onFilter={(row) =>
          onFilter(
            filter?.kind === "page" && filter.row.key === row.key ? null : { kind: "page", row },
          )
        }
        title={t("visitorsPages")}
        rows={tally(listed, (one) => one.page, pageTitle)}
      />
      <Bars
        active={filter?.kind === "source" ? filter.row.key : undefined}
        onFilter={(row) =>
          onFilter(
            filter?.kind === "source" && filter.row.key === row.key
              ? null
              : { kind: "source", row },
          )
        }
        title={t("visitorsSources")}
        rows={tally(listed, (one) => sourceName(one.referrer))}
      />
      <Bars
        title={t("visitorsCountries")}
        rows={tally(
          listed,
          (one) => one.country ?? "",
          (one) =>
            one.country === null
              ? t("visitorsUnknownPlace")
              : `${flag(one.country)} ${countryName(one.country)}`,
        )}
      />
      <Bars
        title={t("visitorsDevices")}
        rows={tally(listed, (one) => one.device ?? t("visitorsUnknownDevice"))}
      />
    </div>
  );
}

function listTitle(show: Show, country: string | null): string {
  const titles = FILTERS[show];
  return country === null
    ? t(titles.anywhere)
    : t(titles.inPlace, { country: countryName(country) });
}

/** Who is on the site now: a map, each open tab, and which pages and sites they came through. */
function LiveVisitors({
  api,
  members,
  visitors,
  now,
  show,
  onOpenConversation,
  onOpenContact,
}: {
  api: WorkspaceApi;
  members: Member[];
  visitors: LiveVisitor[];
  now: number;
  show: Show;
  onOpenConversation(id: string): void;
  onOpenContact(visitorId: string): void;
}) {
  const [country, setCountry] = useState<string | null>(null);
  const [lit, setLit] = useState<Lit>(null);
  const [filter, setFilter] = useState<TileFilter | null>(null);
  const shown = visitors
    .filter(FILTERS[show].keeps)
    .filter(
      (one) =>
        !filter ||
        (filter.kind === "page" ? one.page : sourceName(one.referrer)) === filter.row.key,
    );
  const listed = country === null ? shown : shown.filter((one) => one.country === country);
  const groups = visitorGroups(listed, show === "waiting");
  return (
    <div className="live-layout" data-waiting={show === "waiting"}>
      <div className="live-side">
        <WorldMap
          visitors={shown}
          country={country}
          lit={lit}
          onLight={setLit}
          onCountry={setCountry}
        />
        <LiveTiles listed={listed} filter={filter} onFilter={setFilter} />
      </div>
      <section className="live-people" aria-labelledby="live-people-title">
        <h3 id="live-people-title">{listTitle(show, country)}</h3>
        {filter && (
          <button className="pill small clear-live" type="button" onClick={() => setFilter(null)}>
            {t("liveClear", { name: filter.row.label })}
          </button>
        )}
        <p className="hint">{t("liveTabsHelp")}</p>
        <PeopleSummary listed={listed} now={now} />
        {visitors.length === 0 ? (
          <Lookout kind="sonar" title={t("visitorsNone")} hint={t("visitorsNoneHint")} />
        ) : listed.length === 0 ? (
          <p className="hint">{t("visitorsNoneShown")}</p>
        ) : (
          <ul className="live-list">
            {groups.map((tabs) => {
              const one = tabs[0];
              return (
                one && (
                  <PersonRow
                    tabs={tabs}
                    members={members}
                    key={one.visitor?.id ?? one.tab}
                    api={api}
                    one={one}
                    now={now}
                    isLit={lit?.from === "map" && lit.country === one.country}
                    onLight={setLit}
                    onOpenConversation={onOpenConversation}
                    onOpenContact={onOpenContact}
                  />
                )
              );
            })}
          </ul>
        )}
        <p className="live-credit">
          <a href={DB_IP_URL} target="_blank" rel="noopener noreferrer">
            {t("geoCredit")}
          </a>
        </p>
      </section>
    </div>
  );
}

function showOptions(visitors: LiveVisitor[]): Option<Show>[] {
  return Object.entries(FILTERS).map(([value, { label, keeps }]) => ({
    value: value as Show,
    label,
    count: visitors.filter(keeps).length,
  }));
}

/**
 * "7 people on your site now.", and the last hour as a small line that ends at the count now. The
 * pointer on a minute shows its count and time.
 */
function LiveCount({
  count,
  lastHour,
  now,
}: {
  count: number;
  lastHour: number[] | null;
  /** When the server sent the counts, the last minute's time. */
  now: number;
}) {
  // The current minute holds its most tabs so far, so the line ends at the count now instead.
  const values = lastHour === null ? null : [...lastHour.slice(0, -1), count];
  return (
    <Tipped className="live-count" inline>
      <span className="live-pulse" aria-hidden="true" />
      {plural(count, "visitorsOne", "visitorsMany")}
      {values !== null && (
        <Sparkline
          values={values}
          className="live-spark"
          label={t("visitorsLastHourChart", { count })}
          tips={values.map((minute, index) => ({
            value: plural(minute, "peopleOne", "peopleMany"),
            label: clockTime(new Date(now - (values.length - 1 - index) * MINUTE_MS)),
          }))}
        />
      )}
    </Tipped>
  );
}

export function VisitorsPage({
  api,
  members,
  onOpenConversation,
  onOpenContact,
}: {
  api: WorkspaceApi;
  members: Member[];
  onOpenConversation(id: string): void;
  onOpenContact(visitorId: string): void;
}) {
  const [list, setList] = useState<VisitorList>({ state: "loading" });
  const [now, setNow] = useState(Date.now);
  const [show, setShow] = useState<Show>("all");
  const visible = useTabVisible();
  const load = useLatestLoad(async () => {
    const { visitors, lastHour } = await api.liveVisitors();
    setList(visitors === null ? { state: "unknown" } : { state: "ready", visitors, lastHour });
    setNow(Date.now());
  });
  usePolling(load, REFRESH_MS, visible);

  const count = list.state === "ready" ? list.visitors.length : 0;
  return (
    <Page
      title={t("visitors")}
      context={
        list.state === "ready" ? (
          <LiveCount count={count} lastHour={list.lastHour} now={now} />
        ) : undefined
      }
      actions={
        list.state === "ready" ? (
          <Choices<Show>
            label={t("visitorsShow")}
            variant="outlined"
            value={show}
            options={showOptions(list.visitors)}
            onChange={setShow}
          />
        ) : undefined
      }
    >
      {list.state === "loading" ? (
        <VisitorsSkeleton />
      ) : list.state === "unknown" ? (
        <p className="hint">{t("visitorsUnknown")}</p>
      ) : (
        <LiveVisitors
          members={members}
          api={api}
          visitors={list.visitors}
          now={now}
          show={show}
          onOpenConversation={onOpenConversation}
          onOpenContact={onOpenContact}
        />
      )}
    </Page>
  );
}
