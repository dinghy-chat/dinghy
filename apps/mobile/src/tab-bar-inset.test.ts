import { expect, test } from "vitest";
import { dockBottomPadding } from "./tab-bar-inset";

test("the native iPhone tab bar reaches the screen edge regardless of the home indicator", () => {
  expect(dockBottomPadding(34, true, false)).toBe(0);
  expect(dockBottomPadding(0, true, false)).toBe(0);
});

test("the fallback bar clears the home indicator and search keeps only a gap above the keyboard", () => {
  expect(dockBottomPadding(34, false, false)).toBe(40);
  expect(dockBottomPadding(34, true, true)).toBe(6);
  expect(dockBottomPadding(34, false, true)).toBe(6);
});
