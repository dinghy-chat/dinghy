import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_STREAM } from "../../server/src/stream.ts";
import { ApiError, loadInboxEarly, STREAM_SILENCE_MS, workspaceApi } from "./api.ts";
import { newDefinition } from "./campaign-draft.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const WORKSPACE = "6f1d3c1e-8a52-4b6e-9a8f-2d1c0b7e5a41";

/** Answers every request with `status` and `body`, and keeps what was asked. */
function answer(status: number, body: unknown) {
  const asked: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  });
  return asked;
}

test("a test message posts the board's words to the workspace's test visitors", async () => {
  const asked = answer(201, { visitorId: "v1", conversationId: "c1", message: {} });
  const sent = await workspaceApi(WORKSPACE).sendTestMessage("Hello, is anyone there?");
  expect(sent).toMatchObject({ visitorId: "v1", conversationId: "c1" });
  expect(asked).toHaveLength(1);
  expect(asked[0]?.url).toBe(`/v1/operator/workspaces/${WORKSPACE}/test-visitors/messages`);
  expect(asked[0]?.init.method).toBe("POST");
  expect(JSON.parse(String(asked[0]?.init.body))).toEqual({ body: "Hello, is anyone there?" });
});

test("a test message over the limit fails with the server's 429", async () => {
  answer(429, { error: { code: "too_many_requests", message: "Retry in 30 seconds." } });
  const failure = await workspaceApi(WORKSPACE)
    .sendTestMessage("Again")
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ status: 429, code: "too_many_requests" });
});

test("a read that a busy server refused is asked once more, and a write is not", async () => {
  vi.useFakeTimers();
  const busy = () =>
    new Response(JSON.stringify({ error: { code: "busy" } }), {
      status: 503,
      headers: { "retry-after": "1" },
    });
  const fetched = vi.fn(async () => busy());
  vi.stubGlobal("fetch", fetched);
  const api = workspaceApi(WORKSPACE);

  fetched.mockResolvedValueOnce(busy()).mockResolvedValueOnce(new Response('{"members":[]}'));
  const read = api.members();
  await vi.advanceTimersByTimeAsync(999);
  expect(fetched).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1001);
  expect(await read).toEqual({ members: [] });
  expect(fetched).toHaveBeenCalledTimes(2);

  const refused = api.members().catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await refused).toMatchObject({ status: 503, code: "busy" });
  expect(fetched).toHaveBeenCalledTimes(4);

  await expect(api.sendTestMessage("Hello")).rejects.toMatchObject({ status: 503 });
  expect(fetched).toHaveBeenCalledTimes(5);
});

test("an early inbox page whose body was cut off is asked for again", async () => {
  const page = { conversations: [], hasMore: false, waiting: 0, snoozeEndsInMs: null, openBy: {} };
  const signals: (AbortSignal | null | undefined)[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    signals.push(init.signal);
    if (signals.length > 1) return new Response(JSON.stringify(page));
    const cut = new ReadableStream({ start: (stream) => stream.error(new TypeError("lost")) });
    return new Response(cut);
  });
  loadInboxEarly(WORKSPACE);
  const list = await workspaceApi(WORKSPACE).list("open", null, null, false, { changesAfter: "0" });
  // The second request is the early one asked again, within its deadline.
  expect(signals).toHaveLength(2);
  expect(signals[0]).toBeInstanceOf(AbortSignal);
  expect(signals[1]).toBe(signals[0]);
  expect(list.conversations).toEqual([]);
});

test("the next waiting page uses the queue time even after a more recent update", async () => {
  const asked = answer(200, { conversations: [], hasMore: false });
  const before = {
    id: "c1",
    updatedAt: "2026-12-12T10:00:00.000Z",
    queueAt: "2026-12-12T08:00:00.000Z",
  };
  await workspaceApi(WORKSPACE).list("open", null, null, false, { before }, "waiting");
  const query = new URL(asked[0]?.url ?? "", "http://localhost").searchParams;
  expect(query.get("beforeUpdatedAt")).toBe(before.queueAt);
  expect(query.get("beforeId")).toBe(before.id);
  expect(query.get("queue")).toBe("waiting");
});

test("campaign edits require the saved ID, version and status, and clear removed parts", async () => {
  const asked = answer(404, { error: { code: "not_found" } });
  const definition = { ...newDefinition(), key: "welcome" };
  await expect(
    workspaceApi(WORKSPACE).saveCampaign({ id: "old", version: 3, status: "draft" }, definition),
  ).rejects.toMatchObject({ status: 404 });
  expect(asked).toHaveLength(1);
  expect(asked[0]?.url).toBe(`/v1/operator/workspaces/${WORKSPACE}/campaigns/old`);
  expect(asked[0]?.init.method).toBe("PATCH");
  expect(JSON.parse(String(asked[0]?.init.body))).toEqual({
    ...definition,
    audience: null,
    variants: null,
    expectedVersion: 3,
    expectedStatus: "draft",
  });
});

test.each([new Date(2026, 11, 13).toISOString(), null])(
  "the today queue stops before %s",
  async (until) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 12));
    const today = { snooze: { until: new Date(2026, 11, 12, 23, 59, 59, 999).toISOString() } };
    const asked = answer(200, {
      conversations: [today, { snooze: { until } }],
      hasMore: true,
    });
    const result = await workspaceApi(WORKSPACE).list(
      "open",
      null,
      null,
      false,
      { changesAfter: "0" },
      "today",
    );
    expect(asked[0]?.url).toContain("queue=snoozed");
    expect(result).toEqual({ conversations: [today], hasMore: false });
  },
);

describe("a stream whose connection dies without closing", () => {
  const { heartbeatMs } = DEFAULT_STREAM;
  beforeEach(() => {
    vi.useFakeTimers();
  });

  /** Opens the stream on a network that only `send` puts bytes on, and an abort ends. */
  function open(isAnswered = true) {
    let send = (_text: string) => {};
    vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => {
      const aborted = new Promise<never>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
      if (!isAnswered) return aborted;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          send = (text) => controller.enqueue(new TextEncoder().encode(text));
          aborted.catch((reason) => controller.error(reason));
        },
      });
      return Promise.resolve(new Response(body));
    });
    const handlers = { change: vi.fn(), ready: vi.fn(), resync: vi.fn(), notice: vi.fn() };
    const lost = vi.fn();
    const { signal } = new AbortController();
    workspaceApi(WORKSPACE).stream("1.7", signal, handlers).catch(lost);
    return { handlers, lost, send: (text: string) => send(text) };
  }

  test("is lost a little after 2 missed heartbeats, and not while they come", async () => {
    const { handlers, lost, send } = open();
    await vi.advanceTimersByTimeAsync(0);
    send('event: ready\ndata: {"cursor":"1.7"}\n\n');
    for (let beat = 0; beat < 10; beat += 1) {
      await vi.advanceTimersByTimeAsync(heartbeatMs);
      send(": ping\n\n");
    }
    await vi.advanceTimersByTimeAsync(2 * heartbeatMs);
    expect(handlers.ready).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(heartbeatMs / 2);
    expect(lost).toHaveBeenCalledOnce();
  });

  test("is lost when the server never answers", async () => {
    const { lost } = open(false);
    await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS - 1);
    expect(lost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(lost).toHaveBeenCalledOnce();
  });
});
