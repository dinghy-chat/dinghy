// Release settings for the generated Android project, which `bun x expo prebuild` makes.
// Signing: when DINGHY_UPLOAD_STORE_FILE is set at Gradle time, the release build is signed with
// the upload key that DINGHY_UPLOAD_STORE_PASSWORD, DINGHY_UPLOAD_KEY_ALIAS and
// DINGHY_UPLOAD_KEY_PASSWORD open. Without it, the release build keeps Expo's debug signing.
// Cleartext: a build for a loopback origin over http, such as the store screenshot build, may
// use plain HTTP. Store builds never set EXPO_PUBLIC_DINGHY_ORIGIN, so they never allow it.
const { withAndroidManifest, withAppBuildGradle } = require("expo/config-plugins");

const UPLOAD_SIGNING = `
        upload {
            def uploadStoreFile = System.getenv('DINGHY_UPLOAD_STORE_FILE')
            storeFile uploadStoreFile ? file(uploadStoreFile) : null
            storePassword System.getenv('DINGHY_UPLOAD_STORE_PASSWORD')
            keyAlias System.getenv('DINGHY_UPLOAD_KEY_ALIAS')
            keyPassword System.getenv('DINGHY_UPLOAD_KEY_PASSWORD')
        }`;
const RELEASE_SIGNING = /(release\s*\{[^}]*?)signingConfig signingConfigs\.debug/;

function withUploadSigning(config) {
  return withAppBuildGradle(config, (gradle) => {
    const source = gradle.modResults.contents;
    if (source.includes("DINGHY_UPLOAD_STORE_FILE")) return gradle;
    if (gradle.modResults.language !== "groovy" || !RELEASE_SIGNING.test(source)) {
      throw new Error("android-release: app/build.gradle has no release signing line to replace.");
    }
    gradle.modResults.contents = source
      .replace(/signingConfigs\s*\{/, (match) => `${match}${UPLOAD_SIGNING}`)
      .replace(
        RELEASE_SIGNING,
        "$1signingConfig System.getenv('DINGHY_UPLOAD_STORE_FILE') ? signingConfigs.upload : signingConfigs.debug",
      );
    return gradle;
  });
}

function withLoopbackCleartext(config) {
  const allowsHttp = process.env.EXPO_PUBLIC_DINGHY_ORIGIN?.startsWith("http:") === true;
  return withAndroidManifest(config, (manifest) => {
    const application = manifest.modResults.manifest.application?.[0];
    // A prebuild without --clean keeps the manifest on disk, so a store build removes the setting
    // that an earlier screenshot build added.
    if (application && allowsHttp) application.$["android:usesCleartextTraffic"] = "true";
    else if (application) delete application.$["android:usesCleartextTraffic"];
    return manifest;
  });
}

module.exports = (config) => withLoopbackCleartext(withUploadSigning(config));
