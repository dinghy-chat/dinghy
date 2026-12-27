import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { text } from "node:stream/consumers";
import { describe, expect, onTestFinished, test } from "vitest";
import { s3Store } from "./storage.ts";

async function store(handle: RequestListener, timeoutMs = 5000) {
  const origin = createServer(handle);
  origin.listen(0, "127.0.0.1");
  onTestFinished(() => {
    origin.close();
    origin.closeAllConnections();
  });
  await once(origin, "listening");
  const address = origin.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return s3Store({
    endpoint: `http://127.0.0.1:${address.port}`,
    region: "auto",
    bucket: "images",
    accessKeyId: "test",
    secretAccessKey: "test",
    timeoutMs,
  });
}

describe("the S3 store", () => {
  test("a store that never answers fails each call after its timeout", async () => {
    // Node can open replacement connections after an abort without sending another request.
    const requests: string[] = [];
    const images = await store((request) => {
      requests.push(`${request.method} ${request.url}`);
    }, 100);
    const started = Date.now();
    const timeout = "The object store did not answer in time";
    await expect(images.put("a", new Uint8Array([1]), "image/png")).rejects.toThrow(timeout);
    await expect(images.get("a")).rejects.toThrow(timeout);
    await expect(images.delete("a")).rejects.toThrow(timeout);
    expect(requests.toSorted()).toEqual([
      "DELETE /images/a",
      "DELETE /images/a-small",
      "GET /images/a",
      "PUT /images/a",
    ]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("only a successful GET keeps the response stream open", async () => {
    let closed = 0;
    const images = await store((request, response) => {
      if (request.method === "GET" && request.url === "/images/photo") {
        response.end("photo bytes");
        return;
      }
      // A discarded body which never ends only closes when the client cancels it.
      response.on("close", () => closed++);
      response.writeHead(request.url?.startsWith("/images/missing") ? 404 : 200);
      response.write("unused");
    });
    const bytes = new Uint8Array([1]);
    await images.put("photo", bytes, "image/png");
    expect(await new Response(await images.get("photo")).text()).toBe("photo bytes");
    expect(await images.get("missing")).toBeNull();
    await images.delete("missing");
    await expect(images.put("missing", bytes, "image/png")).rejects.toThrow(
      "The object store answered 404",
    );
    await expect.poll(() => closed).toBe(5);
  });

  test("retries close the discarded responses and send the same upload", async () => {
    const uploads: string[] = [];
    let closed = 0;
    const images = await store(async (request, response) => {
      uploads.push(await text(request));
      if (uploads.length > 2) {
        response.end();
        return;
      }
      response.on("close", () => closed++);
      response.writeHead(uploads.length === 1 ? 429 : 503);
      response.write("busy");
    });
    await images.put("photo", new TextEncoder().encode("bytes"), "image/png");
    expect(uploads).toEqual(["bytes", "bytes", "bytes"]);
    await expect.poll(() => closed).toBe(2);
  });

  test("a caller's signal ends the call sooner", async () => {
    const caller = new AbortController();
    const images = await store(() => caller.abort(new Error("The worker is stopping")));
    await expect(images.delete("a", caller.signal)).rejects.toThrow("The worker is stopping");
  });
});
