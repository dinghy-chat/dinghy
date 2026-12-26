import { afterEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import { usePresence } from "./use-presence";

// The hook runs once, and the test counts each new value, as that draws the whole app again.
const hooks = vi.hoisted(() => ({
  viewers: {} as unknown,
  draws: 0,
  cleanups: [] as (() => void)[],
}));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    hooks.viewers = initial;
    const set = (update: (shown: unknown) => unknown) => {
      const next = update(hooks.viewers);
      if (!Object.is(next, hooks.viewers)) hooks.draws += 1;
      hooks.viewers = next;
    };
    return [initial, set];
  },
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => (() => void) | undefined) => {
    const cleanup = effect();
    if (cleanup) hooks.cleanups.push(cleanup);
  },
}));

afterEach(() => {
  for (const cleanup of hooks.cleanups) cleanup();
  vi.useRealTimers();
});

test("a beat draws only when someone opened or left a conversation", async () => {
  vi.useFakeTimers();
  const beat = vi.fn<DinghyApi["beat"]>();
  const api = { beat, leave: async () => ({ ok: true }) } as unknown as DinghyApi;
  const answer = async (viewers: Record<string, string[]>) => {
    beat.mockResolvedValueOnce({ viewers });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hooks.viewers).toEqual(viewers);
    return hooks.draws;
  };
  beat.mockResolvedValueOnce({ viewers: { chat: ["me", "ana"], other: ["bo"] } });
  usePresence(api, "chat", true);
  await vi.advanceTimersByTimeAsync(0);
  expect(hooks.draws).toBe(1);

  expect(await answer({ chat: ["me", "ana"], other: ["bo"] })).toBe(1);
  beat.mockResolvedValueOnce({ viewers: { other: ["bo"], chat: ["ana", "me"] } });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(hooks.draws, "in another order").toBe(1);

  expect(await answer({ chat: ["me", "ana", "bo"] }), "Bo came here").toBe(2);
  expect(await answer({ chat: ["me", "bo"] }), "Ana left").toBe(3);
  expect(await answer({ chat: ["me"], other: ["bo"] }), "Bo went elsewhere").toBe(4);
  expect(await answer({ chat: ["me"] }), "Bo closed the app").toBe(5);
});
