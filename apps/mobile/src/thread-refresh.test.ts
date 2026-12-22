import { afterEach, expect, test, vi } from "vitest";
import { useThreadRefresh } from "./use-thread-refresh.ts";

// Run each transition's effect with the same refs and clean up its timer before the next one.
const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  index: 0,
  cleanup: undefined as (() => void) | undefined,
}));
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

function show(
  openedId: string | null,
  active: boolean,
  loadThread: (id: string, loading: boolean) => Promise<void>,
  isLive = false,
) {
  hooks.index = 0;
  // biome-ignore lint/correctness/useHookAtTopLevel: the test runs the effect with the refs above.
  useThreadRefresh(openedId, active, isLive, loadThread);
}

test("returning to the foreground refreshes an open chat immediately instead of waiting for the interval", () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => {});
  show(null, true, load);
  // Opening a chat starts its own initial load, so this hook avoids duplicating it.
  show("chat-1", true, load);
  expect(load).not.toHaveBeenCalled();

  // App goes to background: polling stops.
  show("chat-1", false, load);
  vi.advanceTimersByTime(60_000);
  expect(load).not.toHaveBeenCalled();

  // App returns to foreground: refreshes right away, then resumes polling every 15 s.
  show("chat-1", true, load);
  expect(load).toHaveBeenCalledExactlyOnceWith("chat-1", false);
  vi.advanceTimersByTime(15_000);
  expect(load).toHaveBeenCalledTimes(2);
});

test("opening a chat while backgrounded refreshes once the app becomes active", () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => {});
  show(null, false, load);
  show("chat-1", false, load);
  expect(load).not.toHaveBeenCalled();

  show("chat-1", true, load);
  expect(load).toHaveBeenCalledExactlyOnceWith("chat-1", false);
});

test("switching directly to another open chat does not duplicate its initial load", () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => {});
  show("chat-1", true, load);
  show("chat-2", true, load);
  expect(load).not.toHaveBeenCalled();

  vi.advanceTimersByTime(15_000);
  expect(load).toHaveBeenCalledExactlyOnceWith("chat-2", false);
});

test("the live feed brings each message, so the timer slows down", () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => {});
  show("chat-1", true, load, true);
  vi.advanceTimersByTime(59_000);
  expect(load).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(load).toHaveBeenCalledOnce();
});
