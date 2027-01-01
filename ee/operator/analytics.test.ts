// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { buildOperator } from "../../apps/operator/build.ts";
import { maskCustomerText, stripPrivate } from "./analytics.ts";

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

const project = { key: "phc_test", host: "https://eu.i.posthog.com" };
const admin = { id: "admin", excludeFromAnalytics: true } as const;

async function browser() {
  vi.resetModules();
  const script: { onload?: () => void } = {};
  const posthog = {
    init: vi.fn(),
    identify: vi.fn(),
    capture: vi.fn(),
    reset: vi.fn(),
    opt_out_capturing: vi.fn(),
    clear_opt_in_out_capturing: vi.fn(),
  };
  vi.stubGlobal("location", { origin: "https://app.example.com", hostname: "app.dinghy.chat" });
  vi.stubGlobal("window", { posthog });
  const append = vi.fn();
  vi.stubGlobal("document", { cookie: "", createElement: () => script, head: { append } });
  return { ...(await import("./analytics.ts")), posthog, script, append };
}

test("the Cloud admin leaves the recorder unloaded and the site opted out until another sign-in", async () => {
  const { syncAnalytics, trackEvent, posthog, script, append } = await browser();
  syncAnalytics(project, admin);
  expect(document.cookie).toContain("dinghy_analytics=0");
  expect(document.cookie).toContain("Domain=dinghy.chat");
  syncAnalytics(project, null);
  trackEvent("signup email sent");
  expect(append).not.toHaveBeenCalled();
  syncAnalytics(project, { id: "customer" });
  script.onload?.();
  expect(posthog.capture).not.toHaveBeenCalled();
  expect(posthog.reset).toHaveBeenCalledWith(true);
  expect(posthog.clear_opt_in_out_capturing).toHaveBeenCalledOnce();
  expect(posthog.identify).toHaveBeenCalledExactlyOnceWith("customer", expect.anything());
});

test("an account change cancels pending capture and stops a recorder already running", async () => {
  const { syncAnalytics, trackEvent, posthog, script } = await browser();
  syncAnalytics(project, null);
  trackEvent("signup email sent");
  syncAnalytics(project, admin);
  script.onload?.();
  expect(posthog.init).not.toHaveBeenCalled();
  syncAnalytics(project, { id: "customer" });
  script.onload?.();
  syncAnalytics(project, admin);
  trackEvent("workspace created");
  expect(posthog.opt_out_capturing).toHaveBeenCalledOnce();
  expect(posthog.capture).not.toHaveBeenCalled();
  expect(posthog.identify).toHaveBeenCalledExactlyOnceWith("customer", expect.anything());
});

test("PostHog gets a link to who the operator is, and no name or email", async () => {
  const id = "0b9e4a4e-6f1c-4f7e-9d3a-5c2b1a0f8e7d";
  const { syncAnalytics, posthog, script } = await browser();
  syncAnalytics(project, { id });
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
