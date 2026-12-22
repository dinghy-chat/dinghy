import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type ChangeHandlers, watchChanges } from "./changes";

const encoder = new TextEncoder();
const event = (name: string, data: unknown, id = "1") =>
  `event: ${name}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;

/** A stream that the test writes to and ends. */
function stream() {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(started) {
        controller = started;
      },
    }),
  );
  return {
    response,
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

function handlers(open: ChangeHandlers["open"]) {
  return {
    cursor: { current: null as string | null },
    open: vi.fn(open),
    onBatch: vi.fn(),
    onNotice: vi.fn(),
    onLive: vi.fn(),
    onRefused: vi.fn(),
  };
}

let abort: AbortController;
beforeEach(() => {
  vi.useFakeTimers();
  abort = new AbortController();
});
afterEach(() => {
  abort.abort();
  vi.useRealTimers();
});

test("a burst of changes is one batch, with the conversations and drafts it touched", async () => {
  const feed = stream();
  const on = handlers(async () => feed.response);
  void watchChanges(on, abort.signal);
  feed.write(event("change", { kind: "message.created", conversationId: "a" }, "5"));
  feed.write(event("change", { kind: "draft.created", conversationId: "b" }, "6"));
  await vi.advanceTimersByTimeAsync(200);
  expect(on.onBatch).toHaveBeenCalledExactlyOnceWith({
    conversations: new Set(["a", "b"]),
    drafts: new Set(["b"]),
    isAccount: false,
  });
  expect(on.cursor.current).toBe("6");
});

test("a dropped feed opens again from its cursor, and says it is not live meanwhile", async () => {
  const feeds = [stream(), stream()];
  let opened = 0;
  const on = handlers(async () => {
    const feed = feeds[opened++];
    if (feed === undefined) throw new Error("No more feeds");
    return feed.response;
  });
  void watchChanges(on, abort.signal);
  feeds[0]?.write(event("ready", { cursor: "9" }));
  await vi.advanceTimersByTimeAsync(200);
  expect(on.onLive).toHaveBeenLastCalledWith(true);
  expect(on.onBatch).toHaveBeenCalledWith(expect.objectContaining({ conversations: "all" }));

  feeds[0]?.end();
  await vi.advanceTimersByTimeAsync(0);
  expect(on.onLive).toHaveBeenLastCalledWith(false);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(on.open).toHaveBeenLastCalledWith("9", abort.signal);
});

test("a refused feed reports the session and waits as long as the server says", async () => {
  const on = handlers(async () => {
    throw Object.assign(new Error("Signed out"), { status: 401, retryMs: 5_000 });
  });
  void watchChanges(on, abort.signal);
  await vi.advanceTimersByTimeAsync(4_900);
  expect(on.onRefused).toHaveBeenCalledOnce();
  expect(on.open).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(200);
  expect(on.open).toHaveBeenCalledTimes(2);
});

test("nothing reaches the app after the feed is closed", async () => {
  const feed = stream();
  const on = handlers(async () => feed.response);
  void watchChanges(on, abort.signal);
  feed.write(event("change", { kind: "message.created", conversationId: "a" }));
  await vi.advanceTimersByTimeAsync(10);
  abort.abort();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(on.onBatch).not.toHaveBeenCalled();
});
