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
  expect(isStepsSettled({ ...ALL_DONE, dismissed: true })).toBe(true);
});

test("the steps end without the optional ones", () => {
  const optional = { logo: false, widget: false, notifications: false, team: false };
  expect(isStepsSettled({ ...ALL_DONE, ...optional })).toBe(true);
});

test("steps still to show keep loading, and so do the empty Inbox's chat and install", () => {
  expect(isStepsSettled(null)).toBe(false);
  expect(isStepsSettled({ ...ALL_DONE, chat: false })).toBe(false);
  // Hidden, but the empty Inbox still waits for the first chat to change its scene.
  expect(isStepsSettled({ ...ALL_DONE, chat: false, dismissed: true })).toBe(false);
  expect(isStepsSettled({ ...ALL_DONE, install: false, dismissed: true })).toBe(false);
});
