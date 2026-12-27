// Where a visitor is, in the browser's own words: a country's flag and name, their local time, and
// the language their chat speaks.

import { clockTime } from "./format.ts";

/** The flag emoji of an ISO 3166-1 alpha-2 code, made of two regional indicator letters. */
export function flag(country: string): string {
  if (!/^[A-Z]{2}$/.test(country)) return "";
  const REGIONAL_A = 0x1f1e6;
  return String.fromCodePoint(
    ...[...country].map((letter) => REGIONAL_A + letter.charCodeAt(0) - "A".charCodeAt(0)),
  );
}

// Made on first use: the phone app loads this file too, and its engine has no Intl.DisplayNames.
let countries: Intl.DisplayNames | undefined;

/** "Portugal" for PT, in the operator's language, or the code when the browser does not know it. */
export function countryName(country: string): string {
  try {
    countries ??= new Intl.DisplayNames([], { type: "region" });
    return countries.of(country) ?? country;
  } catch {
    return country;
  }
}

/** "French" for fr, in the operator's language. */
export const languageName = (locale: string): string =>
  new Intl.DisplayNames([], { type: "language" }).of(locale) ?? locale;

/**
 * One formatter per time zone, since making one costs far more than using it and Visitors reads each
 * person's zone. The server takes only zones it knows, so there are at most a few hundred.
 */
function perZone(options: Intl.DateTimeFormatOptions) {
  const made = new Map<string, Intl.DateTimeFormat>();
  return (timeZone: string) => {
    const found = made.get(timeZone) ?? new Intl.DateTimeFormat("en-US", { timeZone, ...options });
    made.set(timeZone, found);
    return found;
  };
}

const offsetIn = perZone({ timeZoneName: "shortOffset" });
const hourIn = perZone({ hour: "numeric", hourCycle: "h23" });

/**
 * The time where the visitor is, and its offset from UTC: "7:52 PM" and "UTC+1". Null for a time
 * zone the browser does not know.
 */
export function zoneClock(
  timeZone: string,
  now = new Date(),
): { time: string; utc: string } | null {
  try {
    const time = clockTime(now, timeZone);
    const offset = offsetIn(timeZone)
      .formatToParts(now)
      .find((part) => part.type === "timeZoneName")?.value;
    return { time, utc: (offset ?? "GMT").replace("GMT", "UTC").replace(/^UTC[+-]0$/, "UTC") };
  } catch {
    return null;
  }
}

/** The time where the visitor is, with its offset from UTC: "7:52 PM, UTC+1", or null. */
export function localTime(timeZone: string, now = new Date()): string | null {
  const clock = zoneClock(timeZone, now);
  return clock === null ? null : `${clock.time}, ${clock.utc}`;
}

/** The hour, 0 to 23, where the visitor is, or null for a time zone the browser does not know. */
export function localHour(timeZone: string, now = new Date()): number | null {
  try {
    return Number(hourIn(timeZone).format(now));
  } catch {
    return null;
  }
}

/** The place an IANA zone is named after: "Sao Paulo" for America/Sao_Paulo. */
export const zoneCity = (timeZone: string) =>
  timeZone.slice(timeZone.lastIndexOf("/") + 1).replaceAll("_", " ");
