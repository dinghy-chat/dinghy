import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { buildWidget } from "../build.ts";

// Gzipped bytes matter on every host page for the loader, and when the chat loads on demand.
// Keep the cost of each feature small for visitors on slow connections.
const LIMITS: Record<string, number> = {
  "loader.js": 3240,
  "page.js": 1000,
  "widget.js": 31_050,
};

const files = await buildWidget();
const decoder = new TextDecoder();
const decode = (name: string) => decoder.decode(files[name]);

test("each language but English is a file of its own, and the chat holds no other", () => {
  expect(Object.keys(files).filter((name) => name.endsWith(".json"))).toEqual([
    "fr.json",
    "es.json",
    "de.json",
    "pt.json",
  ]);
  const chat = decode("widget.js");
  expect(chat).toContain("Write a message...");
  expect(chat).not.toContain("Écrivez un message");
});

test("the bundles use no API that exists only on secure pages", () => {
  // A host site can be plain HTTP, where this is undefined and a send would fail with no error.
  for (const name of Object.keys(LIMITS)) expect(decode(name), name).not.toContain("randomUUID");
});

test("the chat carries Preact's license notice, and the loader carries none", () => {
  expect(decode("widget.js")).toMatch(/^\/\*! Dinghy widget, MIT\. Includes Preact, MIT/);
  expect(decode("loader.js")).not.toContain("Preact");
});

test.each(Object.entries(LIMITS))("%s stays inside its size limit", (name, limit) => {
  const file = files[name];
  expect(file).toBeDefined();
  expect(gzipSync(file ?? new Uint8Array()).length).toBeLessThanOrEqual(limit);
});
