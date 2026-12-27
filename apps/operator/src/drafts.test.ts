import { afterEach, expect, test, vi } from "vitest";
import { DRAFT_SAVE_MS, laterSave } from "./drafts.ts";

afterEach(() => {
  vi.useRealTimers();
});

test("typing saves the draft once, with the last text, when the keys pause", () => {
  vi.useFakeTimers();
  const saved: string[] = [];
  const later = laterSave((text) => saved.push(text));
  for (const text of ["H", "He", "Hel", "Hell", "Hello"]) {
    later.queue(text);
    vi.advanceTimersByTime(DRAFT_SAVE_MS / 2);
  }
  expect(saved).toEqual([]);
  vi.advanceTimersByTime(DRAFT_SAVE_MS);
  expect(saved).toEqual(["Hello"]);
});

test("a flush saves the waiting text at once, and only once", () => {
  vi.useFakeTimers();
  const saved: string[] = [];
  const later = laterSave((text) => saved.push(text));
  later.flush();
  later.queue("Before I switch");
  later.flush();
  expect(saved).toEqual(["Before I switch"]);
  vi.advanceTimersByTime(DRAFT_SAVE_MS);
  expect(saved).toEqual(["Before I switch"]);
});

test("a send drops the waiting text, so it cannot come back into the empty box", () => {
  vi.useFakeTimers();
  const saved: string[] = [];
  const later = laterSave((text) => saved.push(text));
  later.queue("Sent already");
  later.cancel();
  vi.advanceTimersByTime(DRAFT_SAVE_MS);
  later.flush();
  expect(saved).toEqual([]);
});
