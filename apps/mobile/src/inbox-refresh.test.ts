import { afterEach, expect, test, vi } from "vitest";
import { useInboxRefresh } from "./use-inbox.ts";

// Run each transition's effect with the same refs and clean up its timer before the next one.
const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  index: 0,
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("react", () => ({
  useRef: (current: unknown) => (hooks.refs[hooks.index++] ??= { current }),
  useEffect: (effect: () => (() => void) | undefined) => {
    hooks.cleanup?.();
    hooks.cleanup = effect();
  },
}));

afterEach(() => {
  hooks.cleanup?.();
  hooks.cleanup = undefined;
  hooks.refs = [];
  vi.useRealTimers();
});

function show(visible: boolean, refresh: (loading: boolean) => Promise<void>, loaded: boolean) {
  hooks.index = 0;
  // biome-ignore lint/correctness/useHookAtTopLevel: the test runs the effect with the refs above.
  useInboxRefresh(visible, refresh, loaded);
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
