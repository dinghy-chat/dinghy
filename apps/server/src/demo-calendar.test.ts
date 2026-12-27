import { expect, test, vi } from "vitest";
import { daysAgo } from "./demo-data.ts";

test("yesterday in the demo follows the local calendar across daylight saving changes", () => {
  vi.stubEnv("TZ", "America/New_York");
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-03-09T00:15:00-04:00"));
    expect(daysAgo(1, 12)).toEqual(new Date("2026-03-08T12:00:00-04:00"));
    vi.setSystemTime(new Date("2026-11-01T23:30:00-05:00"));
    expect(daysAgo(1, 12)).toEqual(new Date("2026-10-31T12:00:00-04:00"));
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});
