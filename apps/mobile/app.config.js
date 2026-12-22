const { execSync } = require("node:child_process");

// The store build number is the number of commits on the branch, so every commit on main builds a
// higher number than the one before it and nobody raises it by hand. Google Play and the App Store
// refuse a number they already have, so a second upload of the same commit fails. A source archive
// has no git history, and a development build from it gets 1.
function commitCount() {
  try {
    return Number(
      execSync("git rev-list --count HEAD", { encoding: "utf8", stdio: "pipe" }).trim(),
    );
  } catch {
    return 1;
  }
}
const BUILD_NUMBER = commitCount();

module.exports = {
  name: "Dinghy Chat",
  icon: "./assets/icon.png",
  slug: "dinghy-operator",
  scheme: "dinghy",
  version: "1.0.0",
  userInterfaceStyle: "automatic",
  ios: {
    buildNumber: String(BUILD_NUMBER),
    // A link under /open on Dinghy Cloud, such as a Telegram alert's button, opens the app.
    associatedDomains: ["applinks:app.dinghy.chat"],
    config: { usesNonExemptEncryption: false },
    // The share sheet's Save Image adds a chat image to Photos.
    infoPlist: {
      "com.posthog.posthog.CAPTURE_PUSH_NOTIFICATION_OPENED": false,
      NSPhotoLibraryAddUsageDescription: "Dinghy Chat saves the images you choose to Photos.",
    },
    bundleIdentifier: "chat.dinghy.operator",
    icon: { light: "./assets/icon.png", dark: "./assets/icon.png" },
    supportsTablet: false,
  },
  android: {
    adaptiveIcon: {
      backgroundColor: "#ffc917",
      foregroundImage: "./assets/adaptive-foreground.png",
      monochromeImage: "./assets/adaptive-monochrome.png",
    },
    package: "chat.dinghy.operator",
    versionCode: BUILD_NUMBER,
    // Only links under /open, which the server keeps for the app. See app-links.ts.
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [{ scheme: "https", host: "app.dinghy.chat", path: "/open" }],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
    // Permissions that Expo's template and modules add and the app never uses. The image picker
    // uses the system photo picker, which needs no storage permission.
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      // The app shows no ads. Play Console declares that it does not use the advertising ID.
      "com.google.android.gms.permission.AD_ID",
    ],
    ...(process.env.GOOGLE_SERVICES_JSON && {
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON,
    }),
  },
  plugins: [
    [
      "expo-splash-screen",
      {
        backgroundColor: "#ffc917",
        image: "./assets/launch-mark.png",
        resizeMode: "contain",
        dark: {
          backgroundColor: "#0b2239",
          image: "./assets/launch-mark-dark.png",
        },
        ios: { imageWidth: 112 },
        android: { imageWidth: 112 },
      },
    ],
    "expo-notifications",
    [
      "expo-image-picker",
      {
        photosPermission: "Allow Dinghy to choose a photo or screenshot for a conversation.",
        cameraPermission: "Allow Dinghy to take a photo for a conversation.",
        microphonePermission: false,
      },
    ],
    [
      "expo-local-authentication",
      { faceIDPermission: "Allow Dinghy to unlock the app with Face ID." },
    ],
    "expo-secure-store",
    "expo-sqlite",
    // Signs the release build with the upload key from the environment: see STORE.md.
    "./plugins/android-release.js",
  ],
};
