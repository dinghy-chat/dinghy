import { expect, test } from "vitest";
import { withBreak } from "./business-week.ts";

test("a break splits the day's longest range around an hour off, on the hour", () => {
  expect(withBreak([["09:00", "17:00"]])).toEqual([
    ["09:00", "12:00"],
    ["13:00", "17:00"],
  ]);
  expect(
    withBreak([
      ["08:00", "09:30"],
      ["10:30", "24:00"],
    ]),
  ).toEqual([
    ["08:00", "09:30"],
    ["10:30", "16:00"],
    ["17:00", "24:00"],
  ]);
});

test("a day of short ranges opens again an hour after it closes", () => {
  expect(withBreak([["09:00", "11:00"]])).toEqual([
    ["09:00", "11:00"],
    ["12:00", "24:00"],
  ]);
});

test("a day with no room takes no break", () => {
  expect(withBreak([])).toBeNull();
  expect(withBreak([["22:00", "24:00"]])).toBeNull();
});
