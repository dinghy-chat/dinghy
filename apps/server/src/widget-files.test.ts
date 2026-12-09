import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { OpenAPIHono } from "@hono/zod-openapi";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildWidget } from "../../../packages/widget/build.ts";
import { contentHash } from "../../../packages/widget/content-hash.ts";
import type { App } from "./app.ts";
import { registerWidgetFiles } from "./widget-files.ts";

let directory = "";
// Long enough that compression pays.
const LOADER = `// loader\n${"window.dinghy = window.dinghy || [];\n".repeat(50)}`;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "dinghy-widget-files-"));
  await writeFile(join(directory, "loader.js"), LOADER);
  await writeFile(join(directory, "fr.json"), '{"send":"Envoyer"}');
  await writeFile(join(directory, "secret.txt"), "secret");
});

afterAll(() => rm(directory, { recursive: true, force: true }));

function widgetApp(): App {
  const app: App = new OpenAPIHono();
  registerWidgetFiles(app, directory);
  return app;
}

test("a widget file is sent compressed, with its headers and an ETag a browser can check", async () => {
  const response = await widgetApp().request("/widget/loader.js", {
    headers: { "accept-encoding": "gzip, br" },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-encoding")).toBe("br");
  expect(response.headers.get("vary")).toBe("Accept-Encoding");
  expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(LOADER);
  const again = await widgetApp().request("/widget/loader.js", {
    headers: { "accept-encoding": "gzip, br", "if-none-match": response.headers.get("etag") ?? "" },
  });
  expect(again.status).toBe(304);
  expect(again.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
});

test("a language's texts answer every origin, and a client without compression gets them plain", async () => {
  const response = await widgetApp().request("/widget/fr.json");
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(await response.json()).toEqual({ send: "Envoyer" });
});

test.each(["secret.txt", "..%2Fsecret.txt", "widget.js", "gull.js"])(
  "%s is not found, because it is not listed or not built",
  async (file) => {
    expect((await widgetApp().request(`/widget/${file}`)).status).toBe(404);
  },
);

test("the loader names the chat by its hash, which the browser keeps until a release changes it", async () => {
  const built = await mkdtemp(join(tmpdir(), "dinghy-widget-built-"));
  try {
    await buildWidget(built);
    const app: App = new OpenAPIHono();
    registerWidgetFiles(app, built);
    const loader = await (await app.request("/widget/loader.js")).text();
    const hash = /widget\.js\?v=([\w-]+)/.exec(loader)?.[1];
    expect(hash).toBe(contentHash(await readFile(join(built, "widget.js"))));
    const current = await app.request(`/widget/widget.js?v=${hash}`);
    expect(current.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    // A loader cached from before a release names an older chat.
    const stale = await app.request("/widget/widget.js?v=older");
    expect(stale.headers.get("cache-control")).toBe("public, max-age=300");
  } finally {
    await rm(built, { recursive: true, force: true });
  }
});
