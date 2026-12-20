// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

// The sign-in address can point to a local test server. Analytics must never follow that override.
const DINGHY_CLOUD_ORIGIN = "https://app.dinghy.chat";
const TIMEOUT_MS = 5_000;
type Project = { key: string; host: string };
type Screen =
  | "inbox"
  | "conversation"
  | "contacts"
  | "contact"
  | "visitors"
  | "analytics"
  | "settings";

/** One signed-in operator. Use Expo's fetch without the app's session cookie, even for metadata. */
export function mobileAnalytics(
  origin: string,
  operatorId: string,
  os: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
) {
  let project: Promise<Project | null> | undefined;
  let stopped = false;
  const pending = new Set<AbortController>();

  async function withTimeout<T>(run: (options: RequestInit) => Promise<T>) {
    const controller = new AbortController();
    pending.add(controller);
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await run({
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      pending.delete(controller);
    }
  }

  async function settings(options: RequestInit): Promise<Project | null> {
    const response = await request(`${origin}/v1/meta`, options);
    if (!response.ok) throw new Error("Analytics settings unavailable");
    const { analytics }: { analytics?: Partial<Project> | null } = await response.json();
    if (typeof analytics?.key !== "string" || !/^phc_\w+$/.test(analytics.key)) return null;
    if (typeof analytics.host !== "string" || !analytics.host.startsWith("https://")) return null;
    return { key: analytics.key, host: analytics.host };
  }

  return {
    async screen(name: Screen) {
      if (origin !== DINGHY_CLOUD_ORIGIN || stopped) return;
      project ??= withTimeout(settings).catch(() => {
        // Retry on the next view if the phone started offline.
        project = undefined;
        return null;
      });
      const analytics = await project;
      if (!analytics || stopped) return;
      await withTimeout((options) =>
        request(`${analytics.host}/i/v0/e/`, {
          ...options,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: analytics.key,
            event: "$screen",
            distinct_id: operatorId,
            properties: {
              $screen_name: name,
              $os: os === "ios" ? "iOS" : "Android",
              $geoip_disable: true,
              $ip: null,
            },
          }),
        }),
      ).catch(() => undefined);
    },
    stop() {
      stopped = true;
      for (const controller of pending) controller.abort();
    },
  };
}
