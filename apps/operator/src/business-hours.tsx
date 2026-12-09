/** @jsxImportSource react */
import { type FormEvent, useMemo, useRef, useState } from "react";
import { hoursState, knownHours } from "../../../packages/widget/src/hours.ts";
import {
  type BusinessHours,
  DAY_RANGES_MAX,
  WEEKDAYS,
} from "../../../packages/widget/src/shared.ts";
import type { BusinessHoursSettings, WorkspaceApi } from "./api.ts";
import { type Range, withBreak } from "./business-week.ts";
import { browserTimeZone, dayTime, weekdayNames } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { Select } from "./popup.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { ErrorNote, failureText, Loading, Page, SettingRow, Switch, Tip } from "./ui.tsx";

type Week = BusinessHours["week"];

// A time input has no 24:00, so its midnight ends a day when it closes a range.
const MIDNIGHT = "00:00";
const END_OF_DAY = "24:00";
// A new day's hours, and a weekday's before the first save.
const DEFAULT_RANGE: Range = ["09:00", "17:00"];

/** Every zone the browser knows, and the saved one first when the browser does not know it. */
export function zoneChoices(saved: string) {
  // An older browser cannot list them, and then offers the saved zone only.
  const known = Intl.supportedValuesOf?.("timeZone") ?? [];
  return (known.includes(saved) ? known : [saved, ...known]).map((zone) => ({
    value: zone,
    label: zone.replaceAll("_", " "),
  }));
}

/** What the page shows before the first save: off, in the browser's zone, on weekdays from 9 to 5. */
function firstHours(): BusinessHoursSettings {
  const weekday: Range[] = [DEFAULT_RANGE];
  return {
    enabled: false,
    timeZone: browserTimeZone(),
    week: {
      mon: weekday,
      tue: weekday,
      wed: weekday,
      thu: weekday,
      fri: weekday,
      sat: [],
      sun: [],
    },
  };
}

const DAY_NAMES = weekdayNames("long");

/** Each range has both times and ends after it starts, and the next one starts after it ends. */
const isValidWeek = (week: Week) =>
  WEEKDAYS.every((day) =>
    week[day].every(
      ([start, end], index, ranges) =>
        start !== "" && start < end && (ranges[index + 1]?.[0] ?? end) >= end,
    ),
  );

/** The server takes each day's ranges in order. */
const sortedWeek = (week: Week): Week =>
  Object.fromEntries(
    WEEKDAYS.map((day) => [day, [...week[day]].sort(([one], [other]) => one.localeCompare(other))]),
  ) as Week;

/** Whether the team is open now with these hours, and when that changes, in the hours' zone. */
function nowText(hours: BusinessHoursSettings): string {
  const state = hoursState(hours, Date.now());
  const at = state.open ? state.closesAt : state.reopensAt;
  if (at === null) return t(state.open ? "businessHoursOpenAlways" : "businessHoursClosedAlways");
  return t(state.open ? "businessHoursOpenNow" : "businessHoursClosedNow", {
    time: dayTime(at, hours.timeZone),
  });
}

/**
 * One day of the week: a switch that opens or closes it, its ranges, each with its two times, and
 * a button that gives an open day a break.
 */
function DayHours({
  name,
  ranges,
  onChange,
}: {
  name: string;
  ranges: Range[];
  onChange(ranges: Range[]): void;
}) {
  const isOpen = ranges.length > 0;
  // What the day held when its switch closed it, so opening it again brings the same hours back.
  const closed = useRef<Range[]>([DEFAULT_RANGE]);
  const split = ranges.length < DAY_RANGES_MAX ? withBreak(ranges) : null;
  const set = (index: number, range: Range) =>
    onChange(ranges.map((one, at) => (at === index ? range : one)));
  return (
    <li className="week-day">
      <label className="check day-switch">
        <input
          type="checkbox"
          aria-label={t("businessHoursOpenOn", { day: name })}
          checked={isOpen}
          onChange={(event) => {
            if (!event.target.checked) closed.current = ranges;
            onChange(event.target.checked ? closed.current : []);
          }}
        />
        <span aria-hidden="true">{name}</span>
      </label>
      <div className="day-ranges">
        {!isOpen && <span className="day-closed">{t("businessHoursClosed")}</span>}
        {ranges.map(([start, end], index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a range has no ID, and its place is its name.
          <span className="day-range" key={index}>
            <input
              type="time"
              aria-label={t("businessHoursOpens", { day: name })}
              value={start}
              required
              onChange={(event) => set(index, [event.target.value, end])}
            />
            <span aria-hidden="true">–</span>
            <input
              type="time"
              aria-label={t("businessHoursCloses", { day: name })}
              value={end === END_OF_DAY ? MIDNIGHT : end}
              required
              onChange={(event) =>
                set(index, [
                  start,
                  event.target.value === MIDNIGHT ? END_OF_DAY : event.target.value,
                ])
              }
            />
            {/* The switch closes a day with one range. */}
            {ranges.length > 1 && (
              <button
                type="button"
                className="icon-button"
                aria-label={t("businessHoursRemove", { day: name, start, end })}
                onClick={() => onChange(ranges.filter((_, at) => at !== index))}
              >
                <Icon name="close" size={16} />
              </button>
            )}
          </span>
        ))}
      </div>
      {split !== null && (
        <div className="day-actions">
          <Tip text={t("businessHoursBreak")}>
            {() => (
              <button
                type="button"
                className="icon-button"
                aria-label={t("businessHoursBreakOn", { day: name })}
                onClick={() => onChange(split)}
              >
                <Icon name="plus" size={18} />
              </button>
            )}
          </Tip>
        </div>
      )}
    </li>
  );
}

/**
 * Settings > Business hours: a switch, the time zone and the week, one line per day. Outside the
 * hours the widget shows the away message from Appearance. Owners and admins only.
 */
export function BusinessHoursPage({ api }: { api: WorkspaceApi }) {
  const loaded = useLoad(() => api.businessHours().then((saved) => saved ?? firstHours()), [api]);
  // Null until the first change, so the page shows what is saved until then.
  const [edited, setEdited] = useState<BusinessHoursSettings | null>(null);
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = loaded.data;
  // The browser knows hundreds of zones, so the list is built again only for another saved zone.
  const savedZone = saved?.timeZone;
  const zones = useMemo(() => (savedZone === undefined ? [] : zoneChoices(savedZone)), [savedZone]);
  if (saved === null) {
    return (
      <Page title={t("pageBusinessHours")}>
        <Loading failure={loaded.failure} />
      </Page>
    );
  }
  const hours = edited ?? saved;
  const change = (next: Partial<BusinessHoursSettings>) => {
    setEdited({ ...hours, ...next });
    setError(null);
  };
  const week = sortedWeek(hours.week);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!isValidWeek(week)) {
      setError("businessHoursInvalid");
      return;
    }
    setBusy(true);
    try {
      loaded.setData(await api.setBusinessHours({ ...hours, week }));
      setEdited(null);
      toast("businessHoursSaved");
    } catch (failure) {
      setError(failureText(failure, {}));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page title={t("pageBusinessHours")} context={t("businessHoursContext")}>
      <form className="widget-form" onSubmit={save}>
        <div className="setting-rows">
          <div className="setting-row setting-switch">
            <Switch
              label={t("businessHoursOn")}
              hint={t("businessHoursOnHelp")}
              checked={hours.enabled}
              onChange={(enabled) => change({ enabled })}
            />
          </div>
          <SettingRow label={t("businessHoursZone")} hint={t("businessHoursZoneHelp")}>
            {() => (
              <Select
                label={t("businessHoursZone")}
                side="end"
                value={hours.timeZone}
                choices={zones}
                onChange={(timeZone) => change({ timeZone })}
              />
            )}
          </SettingRow>
        </div>
        <section className="week-hours">
          <div className="week-head">
            <h3>{t("businessHoursWeek")}</h3>
            {/* An older browser may not know the zone, and then cannot tell the time there. */}
            {hours.enabled && isValidWeek(week) && knownHours(hours) !== null && (
              <span className="hint">{nowText({ ...hours, week })}</span>
            )}
          </div>
          <ul className="week-days">
            {WEEKDAYS.map((day, index) => (
              <DayHours
                key={day}
                name={DAY_NAMES[index] ?? day}
                ranges={hours.week[day]}
                onChange={(ranges) => change({ week: { ...hours.week, [day]: ranges } })}
              />
            ))}
          </ul>
        </section>
        <div className="widget-save">
          <button type="submit" className="pill dark" disabled={busy || edited === null}>
            {t("save")}
          </button>
          <ErrorNote text={error} />
        </div>
      </form>
    </Page>
  );
}
