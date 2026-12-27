import { expect, test, vi } from "vitest";
import { readStream } from "./sse.ts";

test("a missing or interrupted stream cannot pass a check for absent events", async () => {
  await expect(readStream(new Response("unauthorized", { status: 401 }))).rejects.toThrow("401");
  await expect(readStream(new Response(null))).rejects.toThrow("body");
  const stream = new Response("event: message\n\n");
  await expect(readStream(stream)).rejects.toThrow("event: ready");
  expect(stream.body?.locked).toBe(false);
});

test("a stalled stream is cancelled even while a read is pending", async () => {
  vi.useFakeTimers();
  try {
    let cancelled = false;
    const stream = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    );
    const failed = expect(readStream(stream)).rejects.toThrow("event: ready");
    await vi.runAllTimersAsync();
    expect(cancelled).toBe(true);
    await failed;
    expect(stream.body?.locked).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("a custom marker and a multibyte character can span chunks", async () => {
  const text = "é\nevent: resync";
  const bytes = new TextEncoder().encode(text);
  const stream = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1));
        controller.enqueue(bytes.slice(1, -3));
        controller.enqueue(bytes.slice(-3));
      },
    }),
  );
  expect(await readStream(stream, "event: resync")).toBe(text);
  expect(stream.body?.locked).toBe(false);
});
