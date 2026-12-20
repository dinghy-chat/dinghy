// Licensed under the Dinghy Enterprise License. See ee/LICENSE.

// The sign-in address can point to a local test server. Analytics must never follow that override.
const DINGHY_CLOUD_ORIGIN = "https://app.dinghy.chat";

export type MobileProject = { key: string; host: string; operatorId: string };

/** Only the Cloud server can name a project. Never send the session cookie with this request. */
export async function mobileProject(
  origin: string,
  operatorId: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
  signal: AbortSignal,
): Promise<MobileProject | null> {
  if (origin !== DINGHY_CLOUD_ORIGIN) return null;
  const response = await request(`${origin}/v1/meta`, {
    credentials: "omit",
    redirect: "error",
    signal,
  });
  if (!response.ok) return null;
  const { analytics }: { analytics?: Partial<MobileProject> | null } = await response.json();
  if (typeof analytics?.key !== "string" || !/^phc_\w+$/.test(analytics.key)) return null;
  if (typeof analytics.host !== "string" || !analytics.host.startsWith("https://")) return null;
  return { key: analytics.key, host: analytics.host, operatorId };
}

/** Replay and screen events use the same session and the same operator as the web app. */
export function mobileOptions({ host, operatorId }: MobileProject, platform: string) {
  return {
    host,
    bootstrap: { distinctId: operatorId, isIdentifiedId: true },
    persistence: "memory",
    customAppProperties: { $os_name: platform === "ios" ? "iOS" : "Android" },
    captureAppLifecycleEvents: false,
    capturePushNotificationSubscriptions: false,
    capturePushNotificationOpened: false,
    disableSurveys: true,
    disableGeoip: true,
    sendFeatureFlagEvent: false,
    errorTracking: { autocapture: false },
    rageClickConfig: { enabled: false },
    enableSessionReplay: true,
    sessionReplayConfig: {
      maskAllTextInputs: true,
      maskAllImages: true,
      maskAllSandboxedViews: true,
      verifyScreenshotMaskAlignment: true,
      captureLog: false,
      captureNetworkTelemetry: false,
    },
  } as const;
}
