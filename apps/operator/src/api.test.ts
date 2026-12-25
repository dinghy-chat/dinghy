import { afterEach, expect, test, vi } from "vitest";
import { ApiError, loadInboxEarly, workspaceApi } from "./api.ts";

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

test("the today queue stops before tomorrow and ignores indefinite snoozes", async () => {
  const today = { snooze: { until: new Date().toISOString() } };
  const later = { snooze: { until: "2099-12-12T12:00:00.000Z" } };
  const asked = answer(200, {
    conversations: [today, later, { snooze: { until: null } }],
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
});
