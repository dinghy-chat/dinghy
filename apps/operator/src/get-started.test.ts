import { expect, test } from "vitest";
import type { GetStarted } from "./api.ts";
import { isStepsSettled } from "./get-started.tsx";

const ALL_DONE: GetStarted = {
  install: true,
  logo: true,
  widget: true,
  notifications: true,
  chat: true,
  team: false,
  dismissed: false,
};

test("done or hidden steps settle, so a chat message no longer reads them", () => {
  expect(isStepsSettled(ALL_DONE)).toBe(true);
  expect(isStepsSettled({ ...ALL_DONE, notifications: false, dismissed: true })).toBe(true);
});

test("steps still to show keep loading, and so do the empty Inbox's chat and install", () => {
  expect(isStepsSettled(null)).toBe(false);
  expect(isStepsSettled({ ...ALL_DONE, notifications: false })).toBe(false);
  expect(isStepsSettled({ ...ALL_DONE, logo: false, widget: false })).toBe(true);
  // Hidden, but the empty Inbox still waits for the first chat to change its scene.
  expect(isStepsSettled({ ...ALL_DONE, chat: false, dismissed: true })).toBe(false);
  expect(isStepsSettled({ ...ALL_DONE, install: false, dismissed: true })).toBe(false);
});
