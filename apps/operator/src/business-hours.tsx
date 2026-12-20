/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { hoursState, knownHours, nextOpening } from "../../../packages/widget/src/hours.ts";
import {
  type BusinessHours,
  DAY_RANGES_MAX,
  HOLIDAYS_MAX,
  WEEKDAYS,
} from "../../../packages/widget/src/shared.ts";
import type { BusinessHoursSettings, WorkspaceApi } from "./api.ts";
import { LeaveGuard, SettingsSave } from "./appearance.tsx";
import { type Range, withBreak } from "./business-week.ts";
import { ChoiceSearch } from "./choice-search.tsx";
import { browserTimeZone, dayTime, MINUTE_MS, weekdayNames } from "./format.ts";
import { Icon } from "./icons.tsx";
import { useLoad } from "./load.ts";
import { ScheduleField } from "./schedule-field.tsx";
import { type TextId, t } from "./text.ts";
import { toast } from "./toast.tsx";
import { DeleteButton, failureText, Loading, Page, SettingRow, Switch } from "./ui.tsx";

type Week = BusinessHours["week"];

// A time input has no 24:00, so its midnight ends a day when it closes a range.
const MIDNIGHT = "00:00";
const END_OF_DAY = "24:00";
// A new day's hours, and a weekday's before the first save.
const DEFAULT_RANGE: Range = ["09:00", "17:00"];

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
function nowText(hours: BusinessHoursSettings, now: number): string {
  const state = hoursState(hours, now);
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
  copy,
  ranges,
  onChange,
}: {
  name: string;
  copy(): void;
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
          <div className="day-range" key={index}>
            <ScheduleField
              type="time"
              inline
              label={t("businessHoursOpens", { day: name })}
              value={start}
              required
              onChange={(time) => set(index, [time, end])}
            />
            <span aria-hidden="true">–</span>
            <ScheduleField
              type="time"
              inline
              label={t("businessHoursCloses", { day: name })}
              value={end === END_OF_DAY ? MIDNIGHT : end}
              required
              onChange={(time) => set(index, [start, time === MIDNIGHT ? END_OF_DAY : time])}
            />
            {/* The switch closes a day with one range. */}
            {ranges.length > 1 && (
              <DeleteButton
                label={t("businessHoursRemove", { day: name, start, end })}
                onClick={() => onChange(ranges.filter((_, at) => at !== index))}
              />
            )}
          </div>
        ))}
      </div>
      <div className="day-actions">
        {split !== null && (
          <button
            type="button"
            className="icon-button"
            aria-label={t("businessHoursBreakOn", { day: name })}
            onClick={() => onChange(split)}
          >
            <Icon name="plus" size={18} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={t("businessHoursCopy", { day: name })}
          onClick={copy}
        >
          <Icon name="copy" size={16} />
        </button>
      </div>
    </li>
  );
}

/**
 * Settings > Business hours: a switch, the time zone and the week, one line per day. Outside the
 * hours the widget shows the away message from Appearance. Owners and admins only.
 */
export function BusinessHoursPage({
  api,
  emailAvailable,
}: {
  api: WorkspaceApi;
  emailAvailable: boolean;
}) {
  const [visitorZone, setVisitorZone] = useState(browserTimeZone);
  const [date, setDate] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  const loaded = useLoad(() => api.businessHours().then((saved) => saved ?? firstHours()), [api]);
  // Null until the first change, so the page shows what is saved until then.
  const [edited, setEdited] = useState<BusinessHoursSettings | null>(null);
  const [error, setError] = useState<TextId | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = loaded.data;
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
  const holidays = hours.holidays ?? [];
  const unsaved =
    edited !== null &&
    (saved.enabled !== hours.enabled ||
      saved.timeZone !== hours.timeZone ||
      (saved.holidays ?? []).join() !== holidays.join() ||
      WEEKDAYS.some((day) => saved.week[day].join() !== hours.week[day].join()));
  const preview =
    hours.enabled && isValidWeek(week) && knownHours(hours) !== null ? { ...hours, week } : null;
  const opening = preview && nextOpening(preview, now);
  const openingTime = (timeZone: string) =>
    opening?.toLocaleString([], {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }) ?? "";
  const save = async () => {
    if (!isValidWeek(week)) {
      setError("businessHoursInvalid");
      return false;
    }
    setBusy(true);
    try {
      loaded.setData(await api.setBusinessHours({ ...hours, week }));
      setEdited(null);
      toast("businessHoursSaved");
      return true;
    } catch (failure) {
      setError(failureText(failure, {}));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page
      title={t("pageBusinessHours")}
      context={t(emailAvailable ? "businessHoursContext" : "businessHoursNoMail")}
    >
      <LeaveGuard unsaved={unsaved} save={save} busy={busy} />
      <form
        className="widget-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="widget-sections business-hours" disabled={busy}>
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
                <ChoiceSearch
                  label={t("businessHoursZone")}
                  field="timeZone"
                  value={hours.timeZone}
                  onChange={(timeZone) => change({ timeZone })}
                />
              )}
            </SettingRow>
          </div>
          <section className="week-hours">
            <div className="week-head">
              <h3>{t("businessHoursWeek")}</h3>
              {/* An older browser may not know the zone, and then cannot tell the time there. */}
              {preview && <span className="hint">{nowText(preview, now)}</span>}
            </div>
            <ul className="week-days">
              {WEEKDAYS.map((day, index) => (
                <DayHours
                  key={day}
                  name={DAY_NAMES[index] ?? day}
                  ranges={hours.week[day]}
                  copy={() =>
                    change({
                      week: Object.fromEntries(
                        WEEKDAYS.map((key) => [key, hours.week[day]]),
                      ) as Week,
                    })
                  }
                  onChange={(ranges) => change({ week: { ...hours.week, [day]: ranges } })}
                />
              ))}
            </ul>
          </section>
          <section className="week-hours">
            <h3>{t("businessHoursHolidays")}</h3>
            <p className="hint">{t("businessHoursHolidayHelp")}</p>
            <div className="widget-jumps">
              <ScheduleField
                type="date"
                inline
                label={t("businessHoursHolidays")}
                timeZone={knownHours(hours)?.timeZone ?? browserTimeZone()}
                value={date}
                onChange={setDate}
              />
              <button
                type="button"
                className="pill"
                disabled={
                  date.length !== 10 || holidays.includes(date) || holidays.length >= HOLIDAYS_MAX
                }
                onClick={() => {
                  change({ holidays: [...holidays, date].sort() });
                  setDate("");
                }}
              >
                {t("businessHoursAdd")}
              </button>
            </div>
            <div className="widget-jumps">
              {holidays.map((day) => (
                <button
                  key={day}
                  type="button"
                  className="pill"
                  aria-label={t("businessHoursRemoveDate", { date: day })}
                  onClick={() => change({ holidays: holidays.filter((other) => day !== other) })}
                >
                  {day}
                  <Icon name="trash" size={15} />
                </button>
              ))}
            </div>
          </section>
          {opening && (
            <section className="week-hours">
              <h3>{t("businessHoursNext")}</h3>
              <p>
                {t("businessHoursWorkspaceTime", {
                  zone: hours.timeZone,
                  time: openingTime(hours.timeZone),
                })}
              </p>
              <p>
                {t("businessHoursVisitorTime", {
                  zone: visitorZone,
                  time: openingTime(visitorZone),
                })}
              </p>
              <SettingRow label={t("businessHoursVisitor")}>
                {() => (
                  <ChoiceSearch
                    label={t("businessHoursVisitor")}
                    field="timeZone"
                    value={visitorZone}
                    onChange={setVisitorZone}
                  />
                )}
              </SettingRow>
            </section>
          )}
        </fieldset>
        <SettingsSave
          unsaved={unsaved}
          busy={busy}
          error={error}
          discard={() => {
            setEdited(null);
            setDate("");
            setError(null);
          }}
        />
      </form>
    </Page>
  );
}
