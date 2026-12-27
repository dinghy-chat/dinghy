import { expect, test, vi } from "vitest";
import { countryName, flag, localTime, zoneCity, zoneClock } from "./place.ts";

const winter = new Date("2026-01-15T18:52:00Z");

test("flag turns a country code into its emoji, and anything else into nothing", () => {
  expect(flag("PT")).toBe("🇵🇹");
  expect(flag("US")).toBe("🇺🇸");
  expect(flag("pt")).toBe("");
  expect(flag("USA")).toBe("");
});

test("countryName names a country, and keeps a code it cannot name", () => {
  expect(countryName("FR")).toBe(new Intl.DisplayNames([], { type: "region" }).of("FR"));
  expect(countryName("not a code")).toBe("not a code");
});

test("localTime gives the time there and the offset from UTC", () => {
  const paris = winter.toLocaleTimeString([], {
    timeZone: "Europe/Paris",
    hour: "numeric",
    minute: "2-digit",
  });
  expect(localTime("Europe/Paris", winter)).toBe(`${paris}, UTC+1`);
  expect(localTime("UTC", winter)).toMatch(/UTC$/);
  expect(localTime("Mars/Olympus", winter)).toBeNull();
});

test("zoneClock splits the time from the offset, and zoneCity names the zone's place", () => {
  expect(zoneClock("Asia/Kolkata", winter)?.utc).toBe("UTC+5:30");
  expect(zoneClock("Mars/Olympus", winter)).toBeNull();
  expect(zoneCity("America/Sao_Paulo")).toBe("Sao Paulo");
  expect(zoneCity("UTC")).toBe("UTC");
});

test("a zone's formatters are made once, and follow the time, a clock change and the zone", async () => {
  vi.resetModules();
  const made = vi.spyOn(Intl, "DateTimeFormat");
  const { localHour, zoneClock: clock } = await import("./place.ts");
  const summer = new Date("2026-07-15T18:52:00Z");
  expect(clock("Europe/Paris", winter)?.utc).toBe("UTC+1");
  expect(localHour("Europe/Paris", winter)).toBe(19);
  const perZone = made.mock.calls.length;
  for (let row = 0; row < 200; row++) {
    expect(clock("Europe/Paris", summer)?.utc).toBe("UTC+2");
    expect(localHour("Europe/Paris", summer)).toBe(20);
  }
  expect(made).toHaveBeenCalledTimes(perZone);
  expect(localHour("Asia/Tokyo", winter)).toBe(3);
  expect(clock("Asia/Tokyo", winter)?.utc).toBe("UTC+9");
  expect(localHour("Mars/Olympus", winter)).toBeNull();
  made.mockRestore();
});
