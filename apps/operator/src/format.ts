import { t } from "./text.ts";

// The times and dates the app shows.

export const MINUTE_MS = 60_000;

const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const SHORT_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const SHORT_DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };

// Making a formatter costs about as much as formatting a few hundred dates, and a thread or the
// inbox list formats a time for every row, so each set of options keeps one formatter.
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The browser's formatter for these options, the same one each time. */
function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat([], options);
    formatters.set(key, formatter);
  }
  return formatter;
}

/** The browser's IANA time zone, or UTC when it names none. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The days' names, Monday first, as the server keeps them. 2024-01-01 was a Monday. */
export const weekdayNames = (weekday: "short" | "long") =>
  Array.from({ length: 7 }, (_, index) =>
    new Date(2024, 0, 1 + index).toLocaleDateString([], { weekday }),
  );

/** "3:07 PM", in this browser's time zone or in the one given. */
export const clockTime = (at: string | Date, timeZone?: string) =>
  dateFormat(timeZone === undefined ? CLOCK : { ...CLOCK, timeZone }).format(new Date(at));

/** "Nov 11, 2026". */
export const shortDate = (iso: string) => dateFormat(SHORT_DATE).format(new Date(iso));

/** "Mon 9:00 AM", for a moment in the coming days. */
export const dayTime = (iso: string) =>
  dateFormat({ weekday: "short", ...CLOCK }).format(new Date(iso));

/** Whether a moment falls on today, in this browser's time zone. */
export const isToday = (at: Date) => at.toDateString() === new Date().toDateString();

/** "Today at 3:02 PM", or "Nov 14 at 3:02 PM" on another day. */
export function dayAndTime(iso: string): string {
  const at = new Date(iso);
  const time = clockTime(at);
  if (isToday(at)) return t("statsPeakToday", { time });
  return t("statsPeakOn", { day: dateFormat(SHORT_DAY).format(at), time });
}

/** The time today, and the date before today: "Nov 10". */
export function shortTime(iso: string): string {
  const at = new Date(iso);
  return isToday(at) ? clockTime(at) : dateFormat(SHORT_DAY).format(at);
}

/** The time today, and the date with the time before today: "Nov 10, 2026, 3:07 PM". */
export function timeOrDate(iso: string): string {
  const at = new Date(iso);
  return isToday(at) ? clockTime(at) : dateFormat({ ...SHORT_DATE, ...CLOCK }).format(at);
}

/** "45 sec", "4 min", "1.5 hr", in the browser's words. */
export function duration(seconds: number): string {
  const unit = (value: number, name: "second" | "minute" | "hour") =>
    new Intl.NumberFormat([], {
      style: "unit",
      unit: name,
      unitDisplay: "short",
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
