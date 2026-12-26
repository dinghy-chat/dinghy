import { beforeEach, expect, test, vi } from "vitest";
import { BOT_TYPING_MS } from "../../../packages/widget/src/shared.ts";
import type { DinghyApi } from "./api";
import { useChanges, useTyping } from "./use-changes";

// The hook keeps its state and runs its effect again when what it depends on changed, as in the app.
// A value set in React's state counts, as it would draw the whole app again.
const hooks = vi.hoisted(() => ({
  slots: [] as { current: unknown }[],
  index: 0,
  effect: null as { deps: unknown[]; cleanup: () => void } | null,
  appDraws: 0,
}));
vi.mock("react", () => {
  const useRef = (initial: unknown) => (hooks.slots[hooks.index++] ??= { current: initial });
  return {
    useRef,
    useState: (initial: unknown) => {
      const slot = useRef(undefined);
      slot.current ??= typeof initial === "function" ? initial() : initial;
      const set = (value: unknown) => {
        slot.current = value;
        hooks.appDraws += 1;
      };
      return [slot.current, set];
    },
    useEffect: (run: () => (() => void) | undefined, deps: unknown[]) => {
      if (hooks.effect?.deps.every((dep, index) => dep === deps[index])) return;
      hooks.effect?.cleanup();
      hooks.effect = { deps, cleanup: run() ?? (() => undefined) };
    },
    useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  };
});

const encoder = new TextEncoder();

/** A workspace whose feed the test writes to. */
function workspace() {
  let feed: ReadableStreamDefaultController<Uint8Array>;
  const api = {
    stream: async () => ({
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          feed = controller;
        },
      }),
    }),
  } as unknown as DinghyApi;
  const send = async (event: string, data: unknown) => {
    feed.enqueue(encoder.encode(`event: ${event}\nid: 5\ndata: ${JSON.stringify(data)}\n\n`));
    await vi.advanceTimersByTimeAsync(0);
  };
  return {
    api,
    types: (conversationId: string, draft: string) =>
      send("notice", { kind: "typing", conversationId, draft }),
    botTypes: (conversationId: string, name: string, typing = true) =>
      send("notice", { kind: "bot_typing", conversationId, name, typing }),
    messageIn: async (conversationId: string) => {
      await send("change", { kind: "message.created", conversationId });
      // A burst of changes is one batch.
      await vi.advanceTimersByTimeAsync(200);
    },
  };
}

const handlers = {
  onBatch: vi.fn(),
  onReceipts: vi.fn(),
  onLive: vi.fn(),
  onRefused: vi.fn(),
};
let live: ReturnType<typeof useChanges>;
async function show(api: DinghyApi, openedId: string | null, isActive = true) {
  hooks.index = 0;
  // biome-ignore lint/correctness/useHookAtTopLevel: the mocked hooks above run anywhere.
  live = useChanges(api, isActive, openedId, handlers);
  await vi.advanceTimersByTimeAsync(0);
}
/** What the typing line of a conversation shows. */
const lineIn = (conversationId: string) => useTyping(live, conversationId);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(hooks, { slots: [], index: 0, effect: null, appDraws: 0 });
  return () => {
    hooks.effect?.cleanup();
    vi.useRealTimers();
  };
});

test("a visitor's words draw only what follows them, not the app", async () => {
  const { api, types } = workspace();
  await show(api, "chat");
  const line = vi.fn();
  const stop = live.subscribe(line);
  await types("chat", "Hel");
  await types("chat", "Hello");
  expect(lineIn("chat")).toEqual({ kind: "visitor", draft: "Hello" });
  expect(line).toHaveBeenCalledTimes(2);
  expect(hooks.appDraws).toBe(0);
  stop();
  await types("chat", "Hello there");
  expect(line).toHaveBeenCalledTimes(2);
});

test("a bot that types shows its name until it stops", async () => {
  const { api, botTypes } = workspace();
  await show(api, "chat");
  await botTypes("chat", "Harbor bot");
  expect(lineIn("chat")).toEqual({ kind: "bot", name: "Harbor bot" });
  await botTypes("chat", "Harbor bot", false);
  expect(lineIn("chat")).toBeNull();
});

test("the line goes when the message arrives, and stays for a message elsewhere", async () => {
  const { api, types, messageIn } = workspace();
  await show(api, "chat");
  await types("chat", "Hello");
  await messageIn("other");
  expect(lineIn("chat")).not.toBeNull();
  await messageIn("chat");
  expect(lineIn("chat")).toBeNull();
});

test("the line goes when the visitor clears the field, or after a while with no word", async () => {
  const { api, types } = workspace();
  await show(api, "chat");
  await types("chat", "Hello");
  await types("chat", "");
  expect(lineIn("chat")).toBeNull();

  await types("chat", "Hello");
  await vi.advanceTimersByTimeAsync(BOT_TYPING_MS - 1);
  await types("chat", "Hello again");
  await vi.advanceTimersByTimeAsync(BOT_TYPING_MS - 1);
  expect(lineIn("chat")).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(lineIn("chat")).toBeNull();
});

test("another chat does not show the words of the one before", async () => {
  const { api, types } = workspace();
  await show(api, "chat");
  await types("chat", "Hello");
  await show(api, "other");
  expect(lineIn("other")).toBeNull();
  // A late notice of the chat before says nothing about this one.
  await types("chat", "Hello again");
  expect(lineIn("other")).toBeNull();
});

test("the line goes when the feed stops", async () => {
  const { api, types } = workspace();
  const isTypingShown = async () => {
    await show(api, "chat");
    await types("chat", "Hello");
    return lineIn("chat") !== null;
  };

  expect(await isTypingShown()).toBe(true);
  await show(api, "chat", false);
  expect(lineIn("chat"), "in the background").toBeNull();

  expect(await isTypingShown()).toBe(true);
  await show(workspace().api, null);
  expect(lineIn("chat"), "in another workspace").toBeNull();

  expect(await isTypingShown()).toBe(true);
  hooks.effect?.cleanup();
  expect(lineIn("chat"), "after a sign-out").toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
