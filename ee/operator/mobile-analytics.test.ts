// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test, vi } from "vitest";
import { mobileOptions, mobileProject } from "./mobile-analytics.ts";

const cloud = "https://app.dinghy.chat";
const project = { host: "https://eu.i.posthog.com", key: "phc_example" };

test.each(["ios", "android"])(
  "%s uses the web operator ID and masks recordings locally",
  async (os) => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ analytics: project }));
    const signal = new AbortController().signal;
    const settings = await mobileProject(cloud, "operator-1", request, signal);
    expect(request).toHaveBeenCalledExactlyOnceWith(`${cloud}/v1/meta`, {
      credentials: "omit",
      redirect: "error",
      signal,
    });
    expect(settings).toEqual({ ...project, operatorId: "operator-1" });
    if (!settings) throw new Error("Missing Cloud settings");
    expect(mobileOptions(settings, os)).toMatchObject({
      host: project.host,
      bootstrap: { distinctId: "operator-1", isIdentifiedId: true },
      persistence: "memory",
      customAppProperties: { $os_name: os === "ios" ? "iOS" : "Android" },
      capturePushNotificationSubscriptions: false,
      capturePushNotificationOpened: false,
      captureAppLifecycleEvents: false,
      disableGeoip: true,
      errorTracking: { autocapture: false },
      enableSessionReplay: true,
      sessionReplayConfig: {
        maskAllTextInputs: true,
        maskAllImages: true,
        maskAllSandboxedViews: true,
        verifyScreenshotMaskAlignment: true,
        captureLog: false,
        captureNetworkTelemetry: false,
      },
    });
  },
);

test.each([
  "https://app.dinghy.chat.example.org",
  "http://localhost:3000",
  "https://chat.example.org",
])("a session on %s never requests analytics settings", async (origin) => {
  const request = vi.fn();
  expect(
    await mobileProject(origin, "operator-1", request, new AbortController().signal),
  ).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

test.each([null, {}, { ...project, host: "http://example.org" }])(
  "disabled or invalid project settings stop capture",
  async (analytics) => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ analytics }));
    expect(
      await mobileProject(cloud, "operator-1", request, new AbortController().signal),
    ).toBeNull();
  },
);
