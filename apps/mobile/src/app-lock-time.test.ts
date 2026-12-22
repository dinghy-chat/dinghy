import { expect, test } from "vitest";
import { locksAfter } from "./app-lock-time";

test("the app locks after a minute away, and not after a look at another app", () => {
  expect(locksAfter(null, 100_000)).toBe(false);
  expect(locksAfter(100_000, 159_000)).toBe(false);
  expect(locksAfter(100_000, 160_000)).toBe(true);
});
