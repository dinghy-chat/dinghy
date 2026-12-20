// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
import { expect, test, vi } from "vitest";
import { mobileAnalytics } from "./mobile-analytics.ts";

const cloud = "https://app.dinghy.chat";
const project = { host: "https://eu.i.posthog.com", key: "phc_example" };

test.each(["ios", "android"])(
  "%s sends only named screens under the web operator ID",
  async (os) => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ analytics: project }));
    const analytics = mobileAnalytics(cloud, "operator-1", os, request);
    await analytics.screen("inbox");
    await analytics.screen("conversation");

    expect(request).toHaveBeenCalledTimes(3);
    const options = { credentials: "omit", redirect: "error", signal: expect.any(AbortSignal) };
    expect(request).toHaveBeenNthCalledWith(1, `${cloud}/v1/meta`, options);
    for (const [index, screen] of ["inbox", "conversation"].entries()) {
      const [url, init] = request.mock.calls[index + 1] ?? [];
      expect(url).toBe(`${project.host}/i/v0/e/`);
      expect(init).toEqual({
        ...options,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: expect.any(String),
      });
      expect(JSON.parse(init.body)).toEqual({
        api_key: project.key,
        event: "$screen",
        distinct_id: "operator-1",
        properties: {
          $screen_name: screen,
          $os: os === "ios" ? "iOS" : "Android",
          $geoip_disable: true,
          $ip: null,
        },
      });
    }
  },
);

test.each([
  "https://app.dinghy.chat.example.org",
  "http://localhost:3000",
  "https://chat.example.org",
])("a session on %s never requests analytics settings or sends events", async (origin) => {
  const request = vi.fn();
  await mobileAnalytics(origin, "operator-1", "ios", request).screen("settings");
  expect(request).not.toHaveBeenCalled();
});

test.each([null, {}, { ...project, host: "http://example.org" }])(
  "disabled or invalid project settings stop capture",
  async (analytics) => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ analytics }));
    await mobileAnalytics(cloud, "operator-1", "ios", request).screen("contacts");
    expect(request).toHaveBeenCalledTimes(1);
  },
);

test("signing out while settings load drops pending views", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ analytics: project }));
  const analytics = mobileAnalytics(cloud, "operator-1", "android", request);
  const pending = analytics.screen("contact");
  analytics.stop();
  await pending;
  expect(request).toHaveBeenCalledTimes(1);
});

test("a failed lookup retries on a later view and failed captures stay out of the app", async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ analytics: project }))
    .mockRejectedValueOnce(new Error("unavailable"));
  const analytics = mobileAnalytics(cloud, "operator-1", "ios", request);
  await analytics.screen("visitors");
  await analytics.screen("analytics");
  expect(request).toHaveBeenCalledTimes(3);
});

test("rapid navigation shares one lookup and sign-out cancels captures in flight", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ analytics: project }))
    .mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("cancelled")));
        }),
    );
  const analytics = mobileAnalytics(cloud, "operator-1", "ios", request);
  const views = [analytics.screen("inbox"), analytics.screen("contacts")];
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  analytics.stop();
  await Promise.all(views);
  await analytics.screen("contact");
  expect(request).toHaveBeenCalledTimes(3);
});
