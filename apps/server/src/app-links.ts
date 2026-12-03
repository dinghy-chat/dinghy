import type { App } from "./app.ts";

/**
 * Links that the Dinghy Chat app opens instead of the browser, such as the button on a Telegram
 * alert. They have a path of their own, so the app never takes a link that needs the web, such as
 * Stripe's way back to the root page. The store app claims only Dinghy Cloud's domain, so on
 * another server these files change nothing and the link opens the web app.
 */
const APP_LINK_PATH = "/open";
const APP_ID = "chat.dinghy.operator";
const APPLE_TEAM_ID = "46DR2RY722";
// Google Play signs the published app with its own key: Play Console, App integrity.
const PLAY_SIGNING_SHA256 =
  "00:EE:9F:4D:92:94:E8:1F:D3:DE:EB:E8:03:5E:B4:E4:03:88:0C:AF:8A:80:5C:7B:72:97:55:94:F4:1E:03:92";

const APPLE_APP_SITE_ASSOCIATION = {
  applinks: {
    details: [
      {
        appIDs: [`${APPLE_TEAM_ID}.${APP_ID}`],
        components: [{ "/": APP_LINK_PATH }],
      },
    ],
  },
};

const ASSET_LINKS = [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: APP_ID,
      sha256_cert_fingerprints: [PLAY_SIGNING_SHA256],
    },
  },
];

/** An alert's link to a page of the web app, as the app can claim it. */
export function appLink(path: string, publicUrl: string): string {
  const url = new URL(path, publicUrl);
  url.pathname = APP_LINK_PATH;
  return url.href;
}

export function registerAppLinks(app: App): void {
  app.get("/.well-known/apple-app-site-association", (c) => c.json(APPLE_APP_SITE_ASSOCIATION));
  app.get("/.well-known/assetlinks.json", (c) => c.json(ASSET_LINKS));
  // Without the app, the link opens the same page of the web app.
  app.get(APP_LINK_PATH, (c) => c.redirect(`/${new URL(c.req.url).search}`));
}
