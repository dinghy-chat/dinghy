import { t } from "./text.ts";

// The times and dates the app shows.

export const MINUTE_MS = 60_000;

const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const SHORT_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const SHORT_DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };

// Making a formatter costs about as much as formatting a few hundred dates, and a thread or the
// inbox list formats a time for every row, so each set of options keeps one formatter.
const formatters = new Map<string, Intl.DateTimeFormat>();
// A formatter keeps the time zone it was made in. Reading the zone's name costs a formatter, so the
// cache checks it once a minute, and a tab open across a change of the computer's zone follows it.
// Each formatter is made in the zone last checked, so all of them change zone together, and a clock
// set back checks again at once.
const ZONE_CHECK_MS = MINUTE_MS;
let zone = "";
let zoneCheckedAt = Number.NEGATIVE_INFINITY;

/** The zone the formatters use, checked at most once a minute. */
export function currentZone(): string {
  const now = Date.now();
  if (now < zoneCheckedAt || now - zoneCheckedAt >= ZONE_CHECK_MS) {
    zoneCheckedAt = now;
    const current = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (current !== zone) {
      zone = current;
      formatters.clear();
    }
  }
  return zone;
}

/**
 * A moment in the browser's words for these options, with one formatter per set of options. A bad
 * date reads "Invalid Date", as the Date methods say, where a formatter would throw.
 */
function formatted(options: Intl.DateTimeFormatOptions, at: string | Date): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return String(date);
  currentZone();
  const key = JSON.stringify(options);
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat([], { timeZone: zone, ...options });
    formatters.set(key, formatter);
  }
  return formatter.format(date);
}

/** The browser's IANA time zone, or UTC when it names none. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The days' names, Monday first, as the server keeps them. 2024-01-01 was a Monday. */
export const weekdayNames = (weekday: "short" | "long") =>
  Array.from({ length: 7 }, (_, index) =>
    new Date(2024, 0, 1 + index).toLocaleDateString([], { weekday }),
  );

/**
 * A calendar day, "2026-11-08", as "Nov 8". It has no time zone, so its midnight is read and written
 * in UTC, and a move to another zone cannot show the day before.
 */
export const dayName = (date: string, options: Intl.DateTimeFormatOptions = SHORT_DAY) =>
  formatted({ ...options, timeZone: "UTC" }, date);

/** "3:07 PM", in this browser's time zone or in the one given. */
export const clockTime = (at: string | Date, timeZone?: string) =>
  formatted(timeZone === undefined ? CLOCK : { ...CLOCK, timeZone }, at);

/** "Nov 11, 2026". */
export const shortDate = (iso: string) => formatted(SHORT_DATE, iso);

/** "Mon 9:00 AM", for a moment in the coming days, in this browser's time zone or the one given. */
export const dayTime = (at: string | Date, timeZone?: string) =>
  formatted({ weekday: "short", ...CLOCK, ...(timeZone === undefined ? {} : { timeZone }) }, at);

/** Whether a moment falls on today, in this browser's time zone. */
export const isToday = (at: Date) => at.toDateString() === new Date().toDateString();

/** "Today at 3:02 PM", or "Nov 14 at 3:02 PM" on another day. */
export function dayAndTime(iso: string): string {
  const at = new Date(iso);
  const time = clockTime(at);
  if (isToday(at)) return t("statsPeakToday", { time });
  return t("statsPeakOn", { day: formatted(SHORT_DAY, at), time });
}

/** The time today, and the date before today: "Nov 10". */
export function shortTime(iso: string): string {
  const at = new Date(iso);
  return isToday(at) ? clockTime(at) : formatted(SHORT_DAY, at);
}

/** The time today, and the date with the time before today: "Nov 10, 2026, 3:07 PM". */
export function timeOrDate(iso: string): string {
  const at = new Date(iso);
  return isToday(at) ? clockTime(at) : formatted({ ...SHORT_DATE, ...CLOCK }, at);
}

/** "45 sec", "4 min", "1.5 hr", in the browser's words. Narrow is "45s", "4m", "1.5h". */
export function duration(seconds: number, unitDisplay: "short" | "narrow" = "short"): string {
  const unit = (value: number, name: "second" | "minute" | "hour") =>
    new Intl.NumberFormat([], {
      style: "unit",
      unit: name,
      unitDisplay,
      maximumFractionDigits: name === "hour" ? 1 : 0,
    }).format(value);
  if (seconds < 60) return unit(Math.round(seconds), "second");
  if (seconds < 3600) return unit(Math.round(seconds / 60), "minute");
  return unit(seconds / 3600, "hour");
}

/** A time as a date and time field shows it, on this browser's clock. */
export function dateTimeInput(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const shifted = new Date(at.getTime() - at.getTimezoneOffset() * MINUTE_MS);
  return shifted.toISOString().slice(0, 16);
}

/** A link that writes to the address, also when it holds a character with a meaning in links, as #. */
export const mailtoHref = (email: string): string =>
  `mailto:${email.split("@").map(encodeURIComponent).join("@")}`;
