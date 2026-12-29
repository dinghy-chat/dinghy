import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { OpenAPIHono } from "@hono/zod-openapi";
import { expect, test } from "vitest";
import { contentHash } from "../../../packages/widget/content-hash.ts";
import type { App } from "./app.ts";
import { registerOperatorApp } from "./operator-app.ts";

// The public folder has the same layout as the built one, for every file these tests read.
const PUBLIC = fileURLToPath(new URL("../../operator/public/", import.meta.url));
const FONT = "fonts/gabarito-latin-wght-normal.woff2";

function operatorApp(analyticsHost?: string, signup = false): App {
  const app: App = new OpenAPIHono();
  registerOperatorApp(app, PUBLIC, { analyticsHost, signup });
  return app;
}

test("a font is served as its exact bytes, with its type and a long cache", async () => {
  const response = await operatorApp().request(`/assets/${FONT}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("font/woff2");
  expect(response.headers.get("cache-control")).toBe("public, max-age=31536000");
  const served = Buffer.from(await response.arrayBuffer());
  expect(served.equals(await readFile(`${PUBLIC}${FONT}`))).toBe(true);
});

test("the page's CSP allows fonts from this server and no inline style", async () => {
  const response = await operatorApp().request("/");
  const csp = response.headers.get("content-security-policy");
  expect(csp).toContain("font-src 'self'");
  expect(csp).toContain("style-src 'self';");
});

test("the page sends to PostHog, and takes no script from it, only when the server names a host", async () => {
  const csp = async (analyticsHost?: string) =>
    (await operatorApp(analyticsHost).request("/")).headers.get("content-security-policy");
  const off = await csp();
  expect(off).toContain("script-src 'self';");
  expect(off).toContain("connect-src 'self';");
  expect(off).toContain("worker-src 'self';");
  const on = await csp("https://eu.i.posthog.com");
  expect(on).toContain("script-src 'self';");
  expect(on).toContain(
    "connect-src 'self' https://eu.i.posthog.com https://eu-assets.i.posthog.com;",
  );
  expect(on).toContain("worker-src 'self' blob:;");
});

test("the Dinghy Cloud page has an address on the cloud only", async () => {
  for (const path of ["/cloud", "/cloud/revenue"]) {
    expect((await operatorApp(undefined, true).request(path)).status).toBe(200);
    expect((await operatorApp().request(path)).status).toBe(404);
  }
});

test.each([
  "/settings",
  "/settings/team",
  "/settings/workspace",
  "/contacts",
  "/contacts/0b9e4a4e-6f1c-4f7e-9d3a-5c2b1a0f8e7d",
  "/visitors",
  "/analytics",
  "/campaigns",
  "/campaigns/0b9e4a4e-6f1c-4f7e-9d3a-5c2b1a0f8e7d",
])("%s opens the app, so each screen has an address of its own", async (path) => {
  const response = await operatorApp().request(path);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
});

test.each(["fonts/OFL.txt", "fonts/../index.html", "sw.js"])(
  "the asset route serves only its fixed list, so %s is not found",
  async (file) => {
    const response = await operatorApp().request(`/assets/${file}`);
    expect(response.status).toBe(404);
  },
);

test("every icon the manifest and the page name is served, and both use one theme color", async () => {
  const manifest: {
    theme_color: string;
    icons: { src: string; type: string; purpose?: string }[];
  } = JSON.parse(await readFile(`${PUBLIC}manifest.webmanifest`, "utf8"));
  const page = await readFile(`${PUBLIC}index.html`, "utf8");
  const touch = page.match(/rel="apple-touch-icon" href="([^"]+)"/)?.[1];
  expect(touch).toBeDefined();
  expect(page).toContain(`<meta name="theme-color" content="${manifest.theme_color}" />`);
  expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
  for (const { src, type } of [...manifest.icons, { src: touch ?? "", type: "image/png" }]) {
    const response = await operatorApp().request(src);
    expect(response.status, src).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
  }
});

test("the OAuth consent page opens the app, and no other site may frame it", async () => {
  const response = await operatorApp().request(
    "/oauth/authorize?response_type=code&client_id=x&redirect_uri=https%3A%2F%2Fa.example%2Fcb",
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
});

test("the stylesheet is sent compressed in the best form the browser takes, with a strong ETag", async () => {
  const css = await readFile(`${PUBLIC}app.css`);
  const get = (encoding: string) =>
    operatorApp().request("/assets/app.css", { headers: { "accept-encoding": encoding } });
  const br = await get("gzip, deflate, br");
  expect(br.headers.get("content-encoding")).toBe("br");
  expect(br.headers.get("vary")).toBe("Accept-Encoding");
  expect(br.headers.get("x-content-type-options")).toBe("nosniff");
  expect(brotliDecompressSync(Buffer.from(await br.arrayBuffer())).equals(css)).toBe(true);
  const gzip = await get("gzip, br;q=0");
  expect(gzip.headers.get("content-encoding")).toBe("gzip");
  expect(gunzipSync(Buffer.from(await gzip.arrayBuffer())).equals(css)).toBe(true);
  const plain = await get("identity");
  expect(plain.headers.get("content-encoding")).toBeNull();
  expect(Buffer.from(await plain.arrayBuffer()).equals(css)).toBe(true);
  const tags = [br, gzip, plain].map((response) => response.headers.get("etag"));
  expect(tags.every((tag) => tag?.startsWith('"'))).toBe(true);
  expect(new Set(tags).size).toBe(3);
});

test("a browser that holds the file gets 304 with no body", async () => {
  const first = await operatorApp().request("/assets/app.css", {
    headers: { "accept-encoding": "br" },
  });
  const etag = first.headers.get("etag") ?? "";
  const again = await operatorApp().request("/assets/app.css", {
    headers: { "accept-encoding": "br", "if-none-match": `W/"other", ${etag}` },
  });
  expect(again.status).toBe(304);
  expect(again.headers.get("etag")).toBe(etag);
  expect(await again.text()).toBe("");
  // Another form has its own ETag, so it is sent in full.
  const plain = await operatorApp().request("/assets/app.css", {
    headers: { "if-none-match": etag },
  });
  expect(plain.status).toBe(200);
});

test("the page names the stylesheet by its hash, which alone is kept for a year", async () => {
  const page = await (await operatorApp().request("/")).text();
  const href = page.match(/href="(\/assets\/app\.css\?v=[\w-]+)"/)?.[1];
  expect(href).toBeDefined();
  const versioned = await operatorApp().request(href ?? "");
  expect(versioned.status).toBe(200);
  const css = Buffer.from(await versioned.arrayBuffer());
  expect(href).toBe(`/assets/app.css?v=${contentHash(css)}`);
  expect(versioned.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  for (const stale of ["/assets/app.css", "/assets/app.css?v=old"]) {
    const response = await operatorApp().request(stale);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  }
});

test("an image that is compressed already is sent as it is", async () => {
  const response = await operatorApp().request("/assets/icon-192.png", {
    headers: { "accept-encoding": "br, gzip" },
  });
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("vary")).toBeNull();
  expect(response.headers.get("etag")).not.toBeNull();
});
