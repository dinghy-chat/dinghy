# Dinghy for iOS and Android

Download Dinghy Chat for [iPhone](https://apps.apple.com/app/id6836451908) or [Android](https://play.google.com/store/apps/details?id=chat.dinghy.operator). See the [operator guide](../../docs/operator-guide.md#phone-notifications) for setup.

Operators sign in with a code sent by email. Operators with two-step verification then enter an authenticator or recovery code. Sign-in does not open a browser or WebView.

The app follows the workspace's change stream, as the web app does, and reads its lists on a slower timer beside it. SQLite on the phone keeps the last inbox, the open chats, each conversation's draft and the outbox. Sending moves the text into the outbox until the server accepts it. Signing out clears all of it. Photos, files and private notes need a connection to send.

## Run a development build

Install the repository dependencies with `bun install`. From `apps/mobile`, run `bun run ios` on a Mac with Xcode or `bun run android` with the Android SDK. Each command builds the native app and starts Metro. A pull request that changes `apps/mobile` or `bun.lock` bundles the JavaScript in CI. When it changes a native input, such as `package.json`, `app.config.js`, `plugins`, `modules`, `assets` or `bun.lock`, CI also compiles both apps, without running them.

Use a server that includes the mobile sign-in routes. To use a local server, run `DINGHY_PORT=4620 bun run dev` from the repository root. Set `EXPO_PUBLIC_DINGHY_ORIGIN=http://localhost:4620` when starting Metro. For an Android emulator, also run `adb reverse tcp:4620 tcp:4620`. Release builds use the Dinghy Cloud address for the Cloud sign-in option, unless `EXPO_PUBLIC_DINGHY_ORIGIN` holds a loopback address at build time, as in the simulator build for the App Store screenshots.

## Push alerts

The iOS bundle identifier and Android application ID are `chat.dinghy.operator`. Configure the provider for the platforms you use in the server's `settings`. The example settings list the Apple and Firebase fields. A phone receives alerts while its operator session is valid. Signing in again restores alerts after expiry. Apple development builds use the sandbox. A distribution build needs the matching production entitlement and provider environment.

For Android, set `GOOGLE_SERVICES_JSON` to the path of the Firebase Android configuration before generating the native project. Re-run `bun x expo prebuild` and build the app after changing native configuration. Keep signing files and provider credentials outside the repository.

## Store releases

`STORE.md` gives the release steps for the App Store and Google Play, from screenshots to upload.

## Check delivery on a phone

1. Sign in, allow notifications, enable push for incoming conversations, and lock the phone.
2. Send a message from the widget. Tap its alert and check the visitor and message.
3. Disconnect the network and send a reply. Quit and reopen the app.
4. Reconnect with the app open. Check that the banner clears, the saved reply sends automatically, and the widget receives it once.
5. On both platforms, reply from an alert with the app in the background. Repeat with the app closed and app lock on. Check that the app opens, waits for unlock, sends once and removes the alert. An alert about a note must have no **Reply** action.
6. Open a conversation and send a message to it from the widget. Check that no alert shows for it, and that its older alerts are gone.
7. Sign out. Send another visitor message and check that the signed-out phone receives no alert.
