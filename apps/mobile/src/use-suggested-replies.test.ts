import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import { render, resetHooks } from "./test-hooks";
import type { Message, SuggestedReply } from "./types";
import { useSuggestedReplies } from "./use-suggested-replies";

vi.mock("react", async () => (await import("./test-hooks")).hooks);
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));

const draft = { id: "draft", body: "Hello" } as SuggestedReply;

function show(api: Partial<DinghyApi>, needsTimer = false) {
  const onMessage = vi.fn();
  const props = {
    api: { drafts: async () => [], ...api } as DinghyApi,
    conversationId: "chat",
    version: 0,
    isOffline: false,
    needsTimer,
    onError: vi.fn(),
    onMessage,
  };
  const rerender = () => render(() => useSuggestedReplies(props));
  return { replies: rerender(), rerender, onMessage };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetHooks();
  vi.useRealTimers();
});

test.each([true, false])("reloads suggestions on the timer only when needed (%s)", (needsTimer) => {
  const drafts = vi.fn(async () => []);
  const { rerender } = show({ drafts }, needsTimer);
  expect(drafts).toHaveBeenCalledExactlyOnceWith("chat");
  vi.advanceTimersByTime(14_999);
  rerender();
  expect(drafts).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(needsTimer ? 1 : 60_000);
  rerender();
  expect(drafts).toHaveBeenCalledTimes(needsTimer ? 2 : 1);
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
