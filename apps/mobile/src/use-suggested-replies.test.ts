import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import type { Message, SuggestedReply } from "./types";
import { useSuggestedReplies } from "./use-suggested-replies";

// Each effect runs once, and the test reads what the setters got.
const hooks = vi.hoisted(() => ({
  stored: [] as unknown[],
  cleanups: [] as (undefined | (() => void))[],
}));
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, (value: unknown) => hooks.stored.push(value)],
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => undefined | (() => void)) => {
    hooks.cleanups.push(effect());
  },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const draft = { id: "draft", body: "Hello" } as SuggestedReply;

function show(api: Partial<DinghyApi>, needsTimer = false) {
  const onMessage = vi.fn();
  // biome-ignore lint/correctness/useHookAtTopLevel: the mocked hooks above run anywhere.
  const replies = useSuggestedReplies({
    api: { drafts: async () => [], ...api } as DinghyApi,
    conversationId: "chat",
    version: 0,
    isOffline: false,
    needsTimer,
    onError: vi.fn(),
    onMessage,
  });
  return { replies, onMessage };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const cleanup of hooks.cleanups) cleanup?.();
  hooks.cleanups = [];
  hooks.stored = [];
  vi.useRealTimers();
});

const asksToLoad = () => hooks.stored.filter((value) => typeof value === "function").length;

test("without the live feed, a timer loads the suggestions again", () => {
  show({});
  vi.advanceTimersByTime(60_000);
  expect(asksToLoad()).toBe(0);
  show({}, true);
  vi.advanceTimersByTime(15_000);
  expect(asksToLoad()).toBe(1);
});

test("an edit that lost to a teammate's is not taken for sent", async () => {
  const sent = { id: "message", body: "Hello from Ben" } as Message;
  const { replies, onMessage } = show({ sendDraft: async () => sent });
  expect(await replies.send(draft, "Hello from Anna")).toBe("gone");
  // The chat still shows what the visitor got.
  expect(onMessage).toHaveBeenCalledWith(sent);
  expect(await replies.send(draft, "Hello from Ben")).toBe("done");
  expect(await replies.send(draft)).toBe("done");
});
