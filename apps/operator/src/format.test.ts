import { expect, test } from "vitest";
import { clockTime, dayTime, shortDate, timeOrDate } from "./format.ts";

const AT = "2025-03-04T15:07:00Z";
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;

test("each helper says what the browser's own date methods say", () => {
  const at = new Date(AT);
  expect(clockTime(AT)).toBe(at.toLocaleTimeString([], CLOCK));
  expect(shortDate(AT)).toBe(
    at.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }),
  );
  expect(dayTime(AT)).toBe(at.toLocaleString([], { weekday: "short", ...CLOCK }));
  expect(timeOrDate(AT)).toBe(
    at.toLocaleString([], { month: "short", day: "numeric", year: "numeric", ...CLOCK }),
  );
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
