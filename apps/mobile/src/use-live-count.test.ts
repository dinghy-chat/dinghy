import { afterEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import { useLiveCount } from "./use-live-count";

const app = vi.hoisted(() => ({
  isForeground: true,
  cleanup: undefined as (() => void) | undefined,
}));
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, () => undefined],
  useEffect: (effect: () => (() => void) | undefined) => {
    app.cleanup?.();
    app.cleanup = effect();
  },
}));
vi.mock("./use-app-activity", () => ({ useForeground: () => app.isForeground }));

afterEach(() => {
  app.cleanup?.();
  vi.useRealTimers();
});

test("the count of live visitors stops under the app lock and starts again after it", async () => {
  vi.useFakeTimers();
  const liveVisitorCount = vi.fn(async () => ({ count: 1 }));
  const api = { liveVisitorCount } as unknown as DinghyApi;
  const show = (isForeground: boolean) => {
    app.isForeground = isForeground;
    useLiveCount(api, true);
  };
  show(true);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(liveVisitorCount).toHaveBeenCalledTimes(2);
  show(false);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(liveVisitorCount).toHaveBeenCalledTimes(2);
  show(true);
  expect(liveVisitorCount).toHaveBeenCalledTimes(3);
});
