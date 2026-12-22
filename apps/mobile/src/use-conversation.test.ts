import { beforeEach, expect, test, vi } from "vitest";
import type { DinghyApi } from "./api";
import { dismissAlerts } from "./notifications";
import type { Conversation, Message, Thread } from "./types";
import { useConversation } from "./use-conversation.ts";

// The hook runs once, and the test reads what it stores: every value a setter got, in order.
const hooks = vi.hoisted(() => ({ stored: [] as unknown[] }));
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, (value: unknown) => hooks.stored.push(value)],
  useRef: (current: unknown) => ({ current }),
  useMemo: (make: () => unknown) => make(),
  useCallback: (callback: unknown) => callback,
  useEffect: () => undefined,
}));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Keyboard: { dismiss: vi.fn() },
  Platform: { OS: "ios" },
}));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("./notifications", () => ({ dismissAlerts: vi.fn(async () => undefined) }));
vi.mock("../outbox", () => ({
  createOutbox: () => ({
    getDraft: () => ({ body: "", removedLinks: [] }),
    list: () => [],
  }),
}));

const conversation = { id: "chat" } as Conversation;
const messages = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `message-${index}`,
    seq: String(index),
    conversationId: "chat",
  })) as Message[];
const threadOf = (list: Message[], hasMore: boolean) =>
  ({ conversation, messages: list, hasMore, visitorOnline: null }) as Thread;

const saved = vi.fn();
const markRead = vi.fn();
const dropped = vi.fn();

function open(
  api: Partial<DinghyApi>,
  { isForeground = true, scopeRef = { current: "scope" } } = {},
) {
  // biome-ignore lint/correctness/useHookAtTopLevel: the mocked hooks above run anywhere.
  return useConversation({
    session: {
      origin: "https://chat.example.com",
      session: "",
      operator: { id: "me", name: "Me" },
      workspace: { id: "workspace", name: "Support" },
    },
    api: api as DinghyApi,
    cache: { thread: () => null, saveThread: saved, dropThread: dropped } as never,
    scopeKey: "scope",
    scopeRef,
    findConversation: () => conversation,
    markRead,
    refreshInbox: async () => undefined,
    handleFailure: async (failure) => {
      throw failure;
    },
    setError: vi.fn(),
    isForeground,
    isOffline: false,
    isLive: true,
    setOffline: vi.fn(),
  });
}

const shownThreads = () =>
  hooks.stored
    .filter(
      (value): value is Thread =>
        typeof value === "object" && value !== null && "messages" in value,
    )
    .map((thread) => thread.messages.length);

beforeEach(() => {
  hooks.stored = [];
  vi.clearAllMocks();
});

test("a long conversation shows its newest messages before the rest has loaded", async () => {
  const all = messages(500);
  const whole = Promise.withResolvers<Thread>();
  const hook = open({
    newestMessages: async () => threadOf(all.slice(-50), true),
    thread: () => whole.promise,
    markRead: vi.fn(async () => undefined) as never,
  });
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(shownThreads()).toEqual([50]));

  whole.resolve(threadOf(all, false));
  await vi.waitFor(() => expect(shownThreads()).toEqual([50, 500]));
  // The phone keeps the end of it, which a later offline start can show.
  const [, kept] = saved.mock.calls[0] as [string, Thread];
  expect(kept.messages).toHaveLength(200);
  expect(kept.messages.at(-1)?.id).toBe("message-499");
  expect(kept.hasMore).toBe(true);
});

test("a refresh with nothing new marks nothing read again", async () => {
  const read = vi.fn(async () => undefined);
  const answer = threadOf(messages(3), false);
  const hook = open({
    newestMessages: async () => answer,
    thread: async () => answer,
    markRead: read as never,
  });
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(markRead).toHaveBeenCalledOnce());
  await hook.loadThread("chat", false);
  await hook.loadThread("chat", false);
  expect(read).toHaveBeenCalledExactlyOnceWith("chat", "2");
});

test("opening a conversation with nothing new still clears its alerts, such as an edited note's", async () => {
  const read = vi.fn(async () => undefined);
  const answer = threadOf(messages(3), false);
  const hook = open({
    newestMessages: async () => answer,
    thread: async () => answer,
    markRead: read as never,
  });
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(markRead).toHaveBeenCalledOnce());
  vi.mocked(dismissAlerts).mockClear();
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(dismissAlerts).toHaveBeenCalledExactlyOnceWith("chat"));
  expect(read).toHaveBeenCalledOnce();
});

test("deleting from the Inbox drops the phone's copies, in memory and stored", async () => {
  const answer = threadOf(messages(3), false);
  const newestMessages = vi.fn(async () => answer);
  const hook = open({
    newestMessages,
    thread: async () => answer,
    markRead: vi.fn(async () => undefined) as never,
    bulk: async (ids) => ({
      results: ids.map((id) => ({ conversationId: id, result: "ok" as const })),
    }),
  });
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
  await hook.changeMany(["chat", "other"], { action: "close" });
  expect(dropped).not.toHaveBeenCalled();

  expect(await hook.changeMany(["chat", "other"], { action: "delete" })).toEqual(["ok", "ok"]);
  expect(dropped.mock.calls).toEqual([["chat"], ["other"]]);
  // Without a copy in memory, the next load starts from the newest messages again.
  await hook.loadThread("chat", false);
  expect(newestMessages).toHaveBeenCalledTimes(2);
});

test("a read mark that failed goes out again with the next refresh", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined);
  const answer = threadOf(messages(3), false);
  const hook = open({
    newestMessages: async () => answer,
    thread: async () => answer,
    markRead: read as never,
  });
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  await hook.loadThread("chat", false);
  await vi.waitFor(() => expect(markRead).toHaveBeenCalledOnce());
  expect(read).toHaveBeenCalledTimes(2);
});

test("nothing counts as read in the background or under the app lock", async () => {
  const read = vi.fn(async () => undefined);
  const answer = threadOf(messages(3), false);
  const hook = open(
    { newestMessages: async () => answer, thread: async () => answer, markRead: read as never },
    { isForeground: false },
  );
  hook.openConversation(conversation);
  await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
  await hook.loadThread("chat", false);
  expect(read).not.toHaveBeenCalled();
});

test("a load that ends after a sign-out saves nothing on the phone", async () => {
  const whole = Promise.withResolvers<Thread>();
  const scopeRef = { current: "scope" };
  const hook = open(
    { newestMessages: () => whole.promise, thread: () => whole.promise },
    { scopeRef },
  );
  hook.openConversation(conversation);
  scopeRef.current = "";
  whole.resolve(threadOf(messages(3), false));
  await hook.loadThread("chat", false);
  expect(saved).not.toHaveBeenCalled();
});

test("a confirmation reaches only the conversation it asked about", async () => {
  const deleteConversation = vi.fn(async () => undefined);
  const answer = threadOf(messages(1), false);
  const hook = open({
    newestMessages: async () => answer,
    thread: async () => answer,
    markRead: vi.fn(async () => undefined) as never,
    deleteConversation: deleteConversation as never,
  });
  const openedKey = () =>
    hooks.stored
      .filter(
        (value): value is { key: string } =>
          typeof value === "object" && value !== null && "key" in value,
      )
      .at(-1)?.key ?? "";
  hook.openConversation(conversation);
  const asked = openedKey();
  // An alert opens another conversation behind the question.
  hook.openConversation({ ...conversation, id: "other" });
  expect(openedKey()).not.toBe(asked);

  const work = vi.fn(async () => undefined);
  await hook.deleteOpened(asked);
  await expect(hook.change(asked, work)).rejects.toThrow("no longer open");
  expect(deleteConversation).not.toHaveBeenCalled();
  expect(work).not.toHaveBeenCalled();

  await hook.deleteOpened(openedKey());
  expect(deleteConversation).toHaveBeenCalledExactlyOnceWith("other");
});
