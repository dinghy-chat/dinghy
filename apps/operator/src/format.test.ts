import { afterEach, expect, test, vi } from "vitest";
import { clockTime, dayAndTime, dayTime, shortDate, shortTime, timeOrDate } from "./format.ts";
import { t } from "./text.ts";

const AT = "2025-03-04T15:07:00Z";
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;
const SHORT_DAY = { month: "short", day: "numeric" } as const;
const SHORT_DATE = { month: "short", day: "numeric", year: "numeric" } as const;

afterEach(() => {
  vi.useRealTimers();
});

test("each helper says what the browser's own date methods say, on another day", () => {
  vi.useFakeTimers({ now: new Date("2025-06-01T12:00:00Z"), toFake: ["Date"] });
  const at = new Date(AT);
  const time = at.toLocaleTimeString([], CLOCK);
  expect(clockTime(AT)).toBe(time);
  expect(clockTime(at)).toBe(time);
  expect(shortDate(AT)).toBe(at.toLocaleDateString([], SHORT_DATE));
  expect(dayTime(AT)).toBe(at.toLocaleString([], { weekday: "short", ...CLOCK }));
  expect(shortTime(AT)).toBe(at.toLocaleDateString([], SHORT_DAY));
  expect(timeOrDate(AT)).toBe(at.toLocaleString([], { ...SHORT_DATE, ...CLOCK }));
  expect(dayAndTime(AT)).toBe(
    t("statsPeakOn", { day: at.toLocaleDateString([], SHORT_DAY), time }),
  );
});

test("today, the helpers that know the day show only the time", () => {
  vi.useFakeTimers({ now: new Date(AT), toFake: ["Date"] });
  const time = new Date(AT).toLocaleTimeString([], CLOCK);
  expect(shortTime(AT)).toBe(time);
  expect(timeOrDate(AT)).toBe(time);
  expect(dayAndTime(AT)).toBe(t("statsPeakToday", { time }));
});

test("a time zone gets its own formatter, so one zone never shows another's time", () => {
  const tokyo = clockTime(AT, "Asia/Tokyo");
  const newYork = clockTime(AT, "America/New_York");
  expect(tokyo).toBe(new Date(AT).toLocaleTimeString([], { ...CLOCK, timeZone: "Asia/Tokyo" }));
  expect(newYork).toBe(
    new Date(AT).toLocaleTimeString([], { ...CLOCK, timeZone: "America/New_York" }),
  );
  expect(tokyo).not.toBe(newYork);
  expect(clockTime(AT, "Asia/Tokyo")).toBe(tokyo);
});

test("a bad date reads as the Date methods say, and does not throw", () => {
  for (const show of [clockTime, shortDate, dayTime, shortTime, timeOrDate]) {
    expect(show("not a date")).toBe("Invalid Date");
  }
});

test("a tab open across a change of the computer's time zone shows the new zone", () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = "Asia/Tokyo";
    expect(clockTime(AT)).toBe(new Date(AT).toLocaleTimeString([], CLOCK));
    process.env.TZ = "America/New_York";
    expect(clockTime(AT)).toBe(new Date(AT).toLocaleTimeString([], CLOCK));
    // Denver in winter and Phoenix all year are both 7 hours behind UTC.
    const winter = "2025-01-15T12:00:00Z";
    const summer = "2025-07-15T12:00:00Z";
    process.env.TZ = "America/Denver";
    expect(clockTime(winter)).toBe(new Date(winter).toLocaleTimeString([], CLOCK));
    process.env.TZ = "America/Phoenix";
    expect(clockTime(summer)).toBe(new Date(summer).toLocaleTimeString([], CLOCK));
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
