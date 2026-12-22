import { afterEach, expect, test, vi } from "vitest";
import { useForeground, useReconnect } from "./use-app-activity";

// The refs stay between renders, and each render cleans up the effect of the one before it.
const app = vi.hoisted(() => ({
  isLocked: false,
  ref: undefined as { current: unknown } | undefined,
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock("react", () => ({
  createContext: () => null,
  useContext: () => app.isLocked,
  useRef: (current: unknown) => {
    app.ref ??= { current };
    return app.ref;
  },
  useEffect: (effect: () => (() => void) | undefined) => {
    app.cleanup?.();
    app.cleanup = effect();
  },
  useState: (initial: () => unknown) => [initial(), () => undefined],
}));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
}));

afterEach(() => {
  app.cleanup?.();
  app.cleanup = undefined;
  vi.useRealTimers();
});

test("an app under its lock counts as one in the background", () => {
  expect(useForeground()).toBe(true);
  app.isLocked = true;
  expect(useForeground()).toBe(false);
});

test("a connection that fails right after each check is checked every 5 seconds, not at once", () => {
  vi.useFakeTimers();
  const check = vi.fn(async () => undefined);
  // biome-ignore lint/correctness/useHookAtTopLevel: the mocked hooks above run anywhere.
  const show = (isOffline: boolean) => useReconnect(isOffline, check);
  show(true);
  vi.advanceTimersByTime(0);
  expect(check).toHaveBeenCalledOnce();
  for (let sends = 0; sends < 10; sends += 1) {
    // The check succeeds, a send fails, and the app is offline again.
    show(false);
    show(true);
    vi.advanceTimersByTime(100);
  }
  expect(check).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(4000);
  expect(check).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(5000);
  expect(check).toHaveBeenCalledTimes(3);
});
