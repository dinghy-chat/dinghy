import { afterEach, expect, test, vi } from "vitest";
import {
  clockTime,
  dayAndTime,
  dayName,
  dayTime,
  duration,
  MINUTE_MS,
  mailtoHref,
  shortDate,
  shortTime,
  timeOrDate,
} from "./format.ts";
import { t } from "./text.ts";

const AT = "2025-03-04T15:07:00Z";
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;
const SHORT_DAY = { month: "short", day: "numeric" } as const;
const SHORT_DATE = { month: "short", day: "numeric", year: "numeric" } as const;

afterEach(() => {
  vi.restoreAllMocks();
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

test("a calendar day reads as the browser's own words, and its many days share one formatter", () => {
  const FULL_DAY = { weekday: "long", month: "short", day: "numeric" } as const;
  const local = new Date(2026, 10, 8);
  const words = [
    local.toLocaleDateString([], SHORT_DAY),
    local.toLocaleDateString([], FULL_DAY),
    local.toLocaleDateString([], SHORT_DATE),
  ];
  // Each of these calls makes a formatter of its own.
  const made = vi.spyOn(Date.prototype, "toLocaleDateString");
  expect([
    dayName("2026-11-08"),
    dayName("2026-11-08", FULL_DAY),
    dayName("2026-11-08", SHORT_DATE),
  ]).toEqual(words);
  expect(made).not.toHaveBeenCalled();
  const formats = vi.spyOn(Intl, "DateTimeFormat");
  expect(dayName("2026-11-08", FULL_DAY)).toBe(words[1]);
  expect(formats).not.toHaveBeenCalled();
});

test("a time zone gets its own formatter, so one zone never shows another's time", () => {
  const tokyo = clockTime(AT, "Asia/Tokyo");
  const newYork = clockTime(AT, "America/New_York");
  expect(tokyo).toBe(new Date(AT).toLocaleTimeString([], { ...CLOCK, timeZone: "Asia/Tokyo" }));
  expect(newYork).toBe(
    new Date(AT).toLocaleTimeString([], { ...CLOCK, timeZone: "America/New_York" }),
  );
  expect(clockTime(AT, "Asia/Tokyo")).toBe(tokyo);
});

test("a narrow duration is shorter than the full one, for the chip in the list", () => {
  expect([45, 19 * 60, 90 * 60].map((seconds) => duration(seconds, "narrow"))).toEqual([
    "45s",
    "19m",
    "1.5h",
  ]);
  expect(duration(19 * 60)).toBe("19 min");
});

test("a bad date reads as the Date methods say, and does not throw", () => {
  for (const show of [clockTime, shortDate, dayTime, shortTime, timeOrDate]) {
    expect(show("not a date")).toBe("Invalid Date");
  }
});

/** Runs with a fresh formatter cache, so a test does not depend on the zone an earlier one left. */
async function inZone(zone: string, run: (format: typeof import("./format.ts")) => void) {
  const before = process.env.TZ;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.resetModules();
  try {
    process.env.TZ = zone;
    run(await import("./format.ts"));
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

const inBrowserZone = (at: string) => new Date(at).toLocaleTimeString([], CLOCK);

test("a tab open across a change of the computer's time zone shows the new zone within a minute", async () => {
  // A plain move, zones whose offsets match on these dates, and zones that share both offsets.
  const moves: [string, string][] = [
    ["Asia/Tokyo", AT],
    ["America/New_York", AT],
    ["America/Denver", "2025-01-15T12:00:00Z"],
    ["America/Phoenix", "2025-07-15T12:00:00Z"],
    ["Europe/Athens", "2026-04-10T12:00:00Z"],
    ["Africa/Cairo", "2026-04-10T12:00:00Z"],
  ];
  await inZone("UTC", ({ clockTime }) => {
    for (const [zone, at] of moves) {
      process.env.TZ = zone;
      vi.advanceTimersByTime(MINUTE_MS);
      expect(clockTime(at)).toBe(inBrowserZone(at));
    }
  });
});

test("a formatter made during a brief move to another zone follows the zone back", async () => {
  const at = "2026-04-10T12:00:00Z";
  await inZone("Europe/Athens", ({ clockTime, dayTime }) => {
    vi.advanceTimersByTime(MINUTE_MS);
    expect(clockTime(at)).toBe(inBrowserZone(at));
    process.env.TZ = "Africa/Cairo";
    dayTime(at);
    process.env.TZ = "Europe/Athens";
    vi.advanceTimersByTime(MINUTE_MS);
    expect(dayTime(at)).toBe(new Date(at).toLocaleString([], { weekday: "short", ...CLOCK }));
  });
});

test("a calendar day stays the same day right after a move to another time zone", async () => {
  await inZone("Asia/Tokyo", ({ dayName }) => {
    const day = dayName("2026-11-08");
    // Before the next check of the zone, when the formatters still use the old one.
    process.env.TZ = "America/Los_Angeles";
    expect(dayName("2026-11-08")).toBe(day);
    process.env.TZ = "Pacific/Kiritimati";
    expect(dayName("2026-11-08")).toBe(day);
  });
});

test("a clock set back does not hold off the zone check", async () => {
  await inZone("Asia/Tokyo", ({ clockTime }) => {
    vi.advanceTimersByTime(MINUTE_MS);
    expect(clockTime(AT)).toBe(inBrowserZone(AT));
    vi.setSystemTime(Date.now() - 60 * MINUTE_MS);
    process.env.TZ = "America/New_York";
    expect(clockTime(AT)).toBe(inBrowserZone(AT));
  });
});

test.each(["orders#42@example.com", "a?cc=b%40x&c@example.com"])(
  "a link to %s writes to the whole address and nobody else",
  (email) => {
    const link = new URL(mailtoHref(email));
    expect(decodeURIComponent(link.pathname)).toBe(email);
    expect(link.search + link.hash).toBe("");
  },
);

test("a link to an ordinary address stays readable", () => {
  expect(mailtoHref("pat@example.com")).toBe("mailto:pat@example.com");
});
