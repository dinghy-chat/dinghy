// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { buildOperator } from "../../apps/operator/build.ts";
import { identifyOperator, maskCustomerText, startAnalytics, stripPrivate } from "./analytics.ts";

afterEach(() => vi.unstubAllGlobals());

/** An element inside the places these selectors match. */
const inside = (...places: string[]) =>
  ({
    closest: (selector: string) =>
      selector.split(", ").some((one) => places.includes(one)) ? {} : null,
  }) as unknown as Element;

test("a replay keeps the app's own words, and stars the rest, such as a workspace's name", () => {
  expect(maskCustomerText("Settings", inside(".side"))).toBe("Settings");
  expect(maskCustomerText("Acme Ltd", inside(".side"))).toBe("**** ***");
  expect(maskCustomerText("(2) Inbox · Acme · Dinghy", inside("title"))).not.toMatch(/Acme|2/);
  expect(maskCustomerText("Settings", inside(".msg"))).toBe("********");
});

test("an event leaves without the page's title and without an address's query", () => {
  vi.stubGlobal("location", { origin: "https://app.example.com" });
  const event = {
    event: "$pageview",
    properties: {
      title: "(2) Inbox · Acme · Dinghy",
      $current_url: "https://app.example.com/link?token=secret",
    },
  };
  expect(stripPrivate(event)).toEqual({
    event: "$pageview",
    properties: { $current_url: "https://app.example.com/link" },
  });
  expect(stripPrivate(null)).toBeNull();
});

test("PostHog gets a link to who the operator is, and no name or email", () => {
  const id = "0b9e4a4e-6f1c-4f7e-9d3a-5c2b1a0f8e7d";
  const script: { onload?: () => void } = {};
  const posthog = { init: vi.fn(), identify: vi.fn() };
  vi.stubGlobal("location", { origin: "https://app.example.com" });
  vi.stubGlobal("window", { posthog });
  vi.stubGlobal("document", { createElement: () => script, head: { append: () => {} } });
  startAnalytics({ key: "phc_test", host: "https://eu.i.posthog.com" });
  identifyOperator(id);
  script.onload?.();
  const link = { admin_page: `https://app.example.com/cloud/${id}` };
  expect(posthog.identify.mock.calls).toEqual([[id, link]]);
  // The link leaves whole.
  const event = { properties: { $set: link } };
  expect(stripPrivate(event)).toEqual(event);
});

test("PostHog and its recorder come in a bundle of their own, apart from the app's", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dinghy-operator-"));
  try {
    await buildOperator(directory);
    const [app, posthog] = await Promise.all(
      ["app.js", "posthog.js"].map((file) => readFile(join(directory, file), "utf8")),
    );
    expect(posthog).toContain("initSessionRecording");
    expect(app).not.toContain("initSessionRecording");
  } finally {
    await rm(directory, { recursive: true });
  }
});
