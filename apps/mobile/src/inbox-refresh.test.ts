import { afterEach, expect, test, vi } from "vitest";
import { useInboxRefresh } from "./use-inbox.ts";

// Run each transition's effect with the same refs and clean up its timer before the next one.
const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  index: 0,
  effects: 0,
  cleanups: [] as ((() => void) | undefined)[],
}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("react", () => ({
  useRef: (current: unknown) => (hooks.refs[hooks.index++] ??= { current }),
  useEffect: (effect: () => (() => void) | undefined) => {
    const at = hooks.effects++;
    hooks.cleanups[at]?.();
    hooks.cleanups[at] = effect();
  },
}));

afterEach(() => {
  for (const cleanup of hooks.cleanups) cleanup?.();
  hooks.cleanups = [];
  hooks.refs = [];
  vi.useRealTimers();
});

function show(
  visible: boolean,
  refresh: (loading: boolean) => Promise<void>,
  loaded: boolean,
  isLive = false,
  snoozeEndsInMs: number | null = null,
  active = visible,
) {
  hooks.index = 0;
  hooks.effects = 0;
  // biome-ignore lint/correctness/useHookAtTopLevel: the test runs the effect with the refs above.
  useInboxRefresh(active, visible, refresh, loaded, isLive, snoozeEndsInMs);
}

test("reconnecting after a filter change immediately loads the missing inbox", () => {
  vi.useFakeTimers();
  const all = vi.fn(async () => {});
  const mine = vi.fn(async () => {});
  show(true, all, true);
  show(false, all, true);
  show(false, mine, false);
  vi.advanceTimersByTime(60_000);
  expect(all).not.toHaveBeenCalled();
  expect(mine).not.toHaveBeenCalled();
  show(true, mine, false);
  expect(mine).toHaveBeenCalledExactlyOnceWith(true);
});

test("visible filter changes avoid duplicate requests and returning refreshes cached rows quietly", () => {
  vi.useFakeTimers();
  const mine = vi.fn(async () => {});
  show(true, async () => {}, false);
  show(true, mine, true);
  expect(mine).not.toHaveBeenCalled();
  show(false, mine, true);
  show(true, mine, true);
  expect(mine).toHaveBeenCalledExactlyOnceWith(false);
  vi.advanceTimersByTime(30_000);
  expect(mine).toHaveBeenCalledTimes(2);
});

test("with the live feed, the timer slows down, and a snooze that ends still refreshes on time", () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  show(true, refresh, true, true, 45_000);
  vi.advanceTimersByTime(44_000);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(false);
  vi.advanceTimersByTime(75_000);
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("returning on another tab refreshes the icon once without polling the hidden inbox", () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  show(false, refresh, true);
  show(false, refresh, true, false, null, true);
  vi.advanceTimersByTime(120_000);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(false);
  show(true, refresh, true);
  expect(refresh).toHaveBeenCalledTimes(2);
});
