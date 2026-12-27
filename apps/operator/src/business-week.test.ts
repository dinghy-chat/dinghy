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

test("a day with no range of three hours takes no break", () => {
  expect(withBreak([])).toBeNull();
  expect(withBreak([["09:00", "11:00"]])).toBeNull();
});

test("a break ignores incomplete times, even beside a valid range", () => {
  expect(withBreak([["", "17:00"]])).toBeNull();
  expect(
    withBreak([
      ["", "17:00"],
      ["12:00", "17:00"],
    ]),
  ).toEqual([
    ["", "17:00"],
    ["12:00", "14:00"],
    ["15:00", "17:00"],
  ]);
});
