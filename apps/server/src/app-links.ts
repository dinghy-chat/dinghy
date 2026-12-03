import type { App } from "./app.ts";

/**
 * The files that let the Dinghy Chat app open a conversation link, such as the button on a
 * Telegram alert, instead of the browser. The store app claims only Dinghy Cloud's domain, so on
 * another server these files change nothing and the link opens the web app.
 */
const APP_ID = "chat.dinghy.operator";
const APPLE_TEAM_ID = "46DR2RY722";
// Google Play signs the published app with its own key: Play Console, App integrity.
const PLAY_SIGNING_SHA256 =
  "00:EE:9F:4D:92:94:E8:1F:D3:DE:EB:E8:03:5E:B4:E4:03:88:0C:AF:8A:80:5C:7B:72:97:55:94:F4:1E:03:92";

// Only a conversation link, as alerts build it: /?workspace=…&conversation=…
const APPLE_APP_SITE_ASSOCIATION = {
  applinks: {
    details: [
      {
        appIDs: [`${APPLE_TEAM_ID}.${APP_ID}`],
        components: [{ "/": "/", "?": { conversation: "?*" } }],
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

export function registerAppLinks(app: App): void {
  app.get("/.well-known/apple-app-site-association", (c) => c.json(APPLE_APP_SITE_ASSOCIATION));
  app.get("/.well-known/assetlinks.json", (c) => c.json(ASSET_LINKS));
}
