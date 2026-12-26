import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_STREAM } from "../../server/src/stream.ts";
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
    fail: (reason: unknown) => controller.error(reason),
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
  expect(on.open).toHaveBeenLastCalledWith("9", expect.any(AbortSignal));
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

describe("a connection that dies without closing", () => {
  const { heartbeatMs } = DEFAULT_STREAM;
  const HEARTBEAT = ": ping\n\n";
  const READY = event("ready", { cursor: "9" });
  /** Longer than the silence that a feed may keep, and than the first wait before a new one. */
  const LOST_MS = 2.5 * heartbeatMs + 1_000;

  /** Feeds on a network that only the test puts bytes on, and that an abort ends, as fetch does. */
  function network({ isAnswered = true } = {}) {
    const feeds: ReturnType<typeof stream>[] = [];
    const on = handlers((_after, signal) => {
      const feed = stream();
      feeds.push(feed);
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(signal.reason);
          feed.fail(signal.reason);
        });
        // As from expo/fetch: not a Response of the runtime.
        if (isAnswered) resolve({ body: feed.response.body });
      });
    });
    return { on, feeds };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("opens again from its cursor, and not while the heartbeats come", async () => {
    const { on, feeds } = network();
    void watchChanges(on, abort.signal);
    feeds[0]?.write(READY);
    for (let beat = 0; beat < 10; beat += 1) {
      await vi.advanceTimersByTimeAsync(heartbeatMs);
      feeds[0]?.write(HEARTBEAT);
    }
    await vi.advanceTimersByTimeAsync(2 * heartbeatMs);
    expect(on.onLive.mock.calls).toEqual([[true]]);
    expect(on.open).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(heartbeatMs / 2);
    expect(on.onLive.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(on.open.mock.calls.map(([after]) => after)).toEqual([null, "9"]);

    // The new feed loads what the operator missed. Nothing told them to sign in again.
    on.onBatch.mockClear();
    feeds[1]?.write(READY);
    await vi.advanceTimersByTimeAsync(200);
    expect(on.onLive).toHaveBeenLastCalledWith(true);
    expect(on.onBatch).toHaveBeenCalledExactlyOnceWith({
      conversations: "all",
      drafts: "all",
      isAccount: true,
    });
    expect(on.onRefused).not.toHaveBeenCalled();
  });

  test("opens again when the server never answers", async () => {
    const { on } = network({ isAnswered: false });
    void watchChanges(on, abort.signal);
    await vi.advanceTimersByTimeAsync(2 * heartbeatMs);
    expect(on.open).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(LOST_MS - 2 * heartbeatMs);
    expect(on.open).toHaveBeenCalledTimes(2);
    expect(on.onRefused).not.toHaveBeenCalled();
  });

  test("leaves no timer behind when the feed ends, breaks or is closed", async () => {
    const { on, feeds } = network();
    void watchChanges(on, abort.signal);
    const onlyRetryWaits = async () => {
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_000);
    };
    await vi.advanceTimersByTimeAsync(0);
    feeds[0]?.end();
    await onlyRetryWaits();
    feeds[1]?.fail(new Error("The network connection was lost."));
    await onlyRetryWaits();
    expect(feeds).toHaveLength(3);
    abort.abort();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("opens one feed when the app comes back from the background", async () => {
    const { on, feeds } = network();
    void watchChanges(on, abort.signal);
    feeds[0]?.write(READY);
    // The silence counts as a lost feed just before the app closes it.
    await vi.advanceTimersByTimeAsync(2.4 * heartbeatMs);
    expect(on.onLive).toHaveBeenLastCalledWith(false);
    abort.abort();
    abort = new AbortController();
    void watchChanges(on, abort.signal);
    for (let beat = 0; beat < 4; beat += 1) {
      feeds[1]?.write(HEARTBEAT);
      await vi.advanceTimersByTimeAsync(heartbeatMs);
    }
    expect(on.open).toHaveBeenCalledTimes(2);
  });

  test("is read where a Response holds no stream, as in React Native", async () => {
    const { on, feeds } = network();
    void watchChanges(on, abort.signal);
    const feed = feeds[0];
    vi.stubGlobal("Response", class {});
    feed?.write(READY);
    await vi.advanceTimersByTimeAsync(0);
    expect(on.onLive).toHaveBeenLastCalledWith(true);
  });
});
