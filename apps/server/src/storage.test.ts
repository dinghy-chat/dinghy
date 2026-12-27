import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { hungServer } from "../test/hung-server.ts";
import { s3Store } from "./storage.ts";

describe("the S3 store", () => {
  let server: Awaited<ReturnType<typeof hungServer>>;
  beforeAll(async () => {
    server = await hungServer();
  });
  afterAll(() => server.close());

  const store = (endpoint = `http://${server.address}`, timeoutMs = 100) =>
    s3Store({
      endpoint,
      region: "auto",
      bucket: "images",
      accessKeyId: "test",
      secretAccessKey: "test",
      timeoutMs,
    });

  test("a store that never answers fails each call after its timeout", async () => {
    const started = Date.now();
    const timeout = "The object store did not answer in time";
    const before = server.counts.opened;
    await expect(store().put("a", new Uint8Array([1]), "image/png")).rejects.toThrow(timeout);
    await expect(store().get("a")).rejects.toThrow(timeout);
    await expect(store().delete("a")).rejects.toThrow(timeout);
    expect(server.counts.opened - before).toBe(4);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("only a successful GET keeps the response stream open", async ({ onTestFinished }) => {
    let closed = 0;
    const origin = createServer((request, response) => {
      if (request.method === "GET" && request.url === "/images/photo") {
        response.end("photo bytes");
        return;
      }
      // A discarded body which never ends only closes when the client cancels it.
      response.on("close", () => closed++);
      response.writeHead(request.url?.startsWith("/images/missing") ? 404 : 200);
      response.write("unused");
    });
    origin.listen(0, "127.0.0.1");
    onTestFinished(() => {
      origin.closeAllConnections();
      origin.close();
    });
    await once(origin, "listening");
    const address = origin.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const images = store(`http://127.0.0.1:${address.port}`, 5000);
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

  test("a caller's signal ends the call sooner", async () => {
    const caller = new AbortController();
    const deleting = store().delete("a", caller.signal);
    caller.abort(new Error("The worker is stopping"));
    await expect(deleting).rejects.toThrow("The worker is stopping");
  });
});
