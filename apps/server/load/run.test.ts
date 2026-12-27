import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, onTestFinished, test } from "vitest";

const script = fileURLToPath(new URL("./run.ts", import.meta.url));
const run = (base: string, ...args: string[]) =>
  promisify(execFile)(process.execPath, [script, base, "key", "https://site.example", ...args], {
    timeout: 20_000,
  });

async function serve(answer: RequestListener) {
  const server = createServer(answer);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing port");
  return `http://127.0.0.1:${address.port}`;
}

test("invalid load arguments fail before opening a connection", async () => {
  for (const args of [
    ["1", "2"],
    ["1.5", "2", "3"],
    ["1", "Infinity", "2"],
    ["1", "2", "0"],
    ["1", "0", "2", "--image-rate", "NaN"],
  ]) {
    await expect(run("http://127.0.0.1:1", ...args)).rejects.toThrow("Usage:");
  }
});

test("a failed visitor setup stops the workload before any message is sent", async () => {
  const paths: string[] = [];
  const base = await serve((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(403).end();
  });
  await expect(run(base, "1", "50", "0.1")).rejects.toThrow("visitor status 403");
  expect(paths).toEqual(["/v1/widget/key/visitors"]);
});

test("an image-only run counts a broken stream and an interrupted upload once each", async () => {
  let uploads = 0;
  const base = await serve((request, response) => {
    if (request.url?.endsWith("/visitors"))
      response.writeHead(201).end(JSON.stringify({ token: "visitor" }));
    else if (request.url?.endsWith("/stream")) response.destroy();
    else {
      uploads += 1;
      response.writeHead(201).write("partial");
      setImmediate(() => response.destroy());
    }
  });
  const { stdout } = await run(base, "1", "0", "0.6", "--image", script, "--image-rate", "10");
  const result = JSON.parse(stdout);
  expect(Object.values(result.errors)).toEqual([1]);
  expect(uploads).toBeGreaterThan(0);
  expect(Object.values(result.imageStatuses)).toEqual([uploads]);
  expect(result.imageStatuses["201"]).toBeUndefined();
  expect(result.sent).toBe(0);
}, 25_000);
