import { readFile } from "node:fs/promises";
import { afterEach, expect, test, vi } from "vitest";

const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

function worker() {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  const openWindow = vi.fn(async (url: string) => ({ id: new URL(url).pathname }));
  new Function("self", source)({
    addEventListener: (name: string, listener: (event: Record<string, unknown>) => void) =>
      listeners.set(name, listener),
    location: { origin: "https://chat.example.com" },
    clients: { matchAll: async () => [], openWindow },
  });
  function click(url: string) {
    return new Promise<void>((resolve) => {
      listeners.get("notificationclick")?.({
        notification: { close() {}, data: { url } },
        waitUntil: resolve,
      });
    });
  }
  function ready(id: string) {
    const postMessage = vi.fn();
    listeners.get("message")?.({ data: { type: "dinghy:ready" }, source: { id, postMessage } });
    return postMessage;
  }
  return { openWindow, click, ready };
}

afterEach(() => {
  vi.useRealTimers();
});

test("each window gets only its own click, even when it starts before openWindow resolves", async () => {
  const { openWindow, click, ready } = worker();
  const first = Promise.withResolvers<{ id: string }>();
  openWindow.mockReturnValueOnce(first.promise);
  const a = click("/a");
  const b = click("/b");
  await vi.advanceTimersByTimeAsync(0);
  expect(openWindow).toHaveBeenCalledTimes(2);
  const other = ready("unrelated");
  const replyA = ready("/a");
  const replyB = ready("/b");
  first.resolve({ id: "/a" });
  await vi.runAllTimersAsync();
  await Promise.all([a, b]);
  expect(other).not.toHaveBeenCalled();
  for (const [reply, path] of [
    [replyA, "/a"],
    [replyB, "/b"],
  ] as const) {
    expect(reply).toHaveBeenCalledExactlyOnceWith({
      type: "dinghy:open",
      url: `https://chat.example.com${path}`,
      started: true,
    });
  }
});

test("an expired click leaves a later click waiting for its own window", async () => {
  const { click, ready } = worker();
  const a = click("/a");
  await vi.advanceTimersByTimeAsync(5000);
  const b = click("/b");
  await vi.advanceTimersByTimeAsync(5000);
  await a;
  const reply = ready("/b");
  await vi.runAllTimersAsync();
  await b;
  expect(reply).toHaveBeenCalledWith({
    type: "dinghy:open",
    url: "https://chat.example.com/b",
    started: true,
  });
});
