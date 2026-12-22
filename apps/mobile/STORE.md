# Release the app

The Mobile workflow (`.github/workflows/mobile.yml`) builds the app from `main` and uploads it to both stores. Start it in GitHub under Actions, Mobile, Run workflow:

- **Google Play track.** `internal` for testers, `production` for everyone, or `skip`. The release is completed at once, and Google Play reviews it before users get it.
- **Upload to TestFlight.** The build appears in App Store Connect after Apple processes it, in about 15 minutes. Then run `app-store.ts push --build <number>` and `app-store.ts submit --build <number> --yes` as in "App Store release" below, to send it to App Review. The run's summary gives the number. Pass `--build` to `check` too. Without it, the scripts look for the build of your own checkout's commit.
- **Google Play release notes.** Optional, in en-US.

A `production` run needs the Play service account to have the "Release to production" permission in Play Console, under Users and permissions.

The build number is the number of commits on `main`: `app.config.js` reads it from git, for both stores. Nobody raises it by hand. A store refuses a number it already has, so run the workflow again only after a new commit reaches `main`. Build by hand only from an up-to-date `main`: a branch has more commits than `main`, and its number would block the next workflow runs. Raise `version` in `app.config.js` when a release changes what people see, and always after Apple approves a version, because App Store Connect accepts no new build for an approved version.

The workflow reads its secrets from the `app-stores` environment, which only `main` can use. They are copies of the values in Infisical prod and 1Password below: `ANDROID_GOOGLE_SERVICES_JSON`, `ANDROID_UPLOAD_KEYSTORE_BASE64`, the three `DINGHY_UPLOAD_*` values, `PLAY_SERVICE_ACCOUNT_KEY`, `ASC_KEY` (the `.p8` file), `ASC_KEY_ID` and `ASC_ISSUER_ID`. When one changes, set it again with `gh secret set <name> --env app-stores`.

Xcode signs the iOS build with the App Store Connect API key and creates the certificate and profiles it needs, so the key must keep the Admin role.

The listing, the screenshots and the store forms stay manual.

Before the first release with replay, publish the privacy policy and update both store forms. Check whether the policy change requires an email to account owners before it takes effect. In PostHog, check recording, IP removal and retention settings. Confirm GeoIP enrichment is off for recordings or update the location disclosures before release. Inspect the device and OS fields on a native `$snapshot` event and compare them with the disclosures.

Test replay with a Cloud demo account on both platforms.

1. Decline replay and check that PostHog receives no events. Then allow replay from Settings.
2. Check inbox previews, a contact with an email address, the visitors list, a chat, a photo, the full-screen photo and a private note. On Android, also check the analytics chart.
3. Confirm that replay hides all text and images, including drafts and edits. Check that taps on the tools and Send buttons remain visible.
4. Tap Stop replay and check that recording stops. Allow replay again and sign out. Check that the sign-in screen and self-hosted sessions never appear.

# App Store release

`scripts/app-store.ts` writes the Dinghy Chat listing to App Store Connect through Apple's API. The copy lives in `store/listing.ts`. The version comes from `version` in `app.config.js`, and the build from `ios.buildNumber`, which is the commit count. Two steps stay in App Store Connect: App Privacy, because Apple's API cannot set it, and availability, because the owner picks the countries and regions.

The script needs Node 24 and nothing else. Run every command from the repository root.

## 1. Screenshots

The screenshots come from the Release app on an iPhone 6.9" simulator, signed in to a local server that holds the Harbor Coffee demo. Capture needs a Mac with Xcode and Maestro. Pick any code of 6 digits for `<code>`.

1. Start the local server with the review sign-in and a mailer. The sign-in route refuses to send a code while the server has no mailer, even for the review account, which never gets mail. So set `SMTP_URL` and `MAIL_FROM` to any local value:

   ```sh
   APP_REVIEW_EMAIL=owner@harborcoffee.example APP_REVIEW_CODE=<code> \
     SMTP_URL=smtp://localhost:1025 MAIL_FROM=dev@localhost bun run dev
   ```

2. In another terminal, seed the demo and keep its visitors live: `bun run seed -- --harbor --live`.
3. Build the Release simulator app against that server. The port is 3000 unless `DINGHY_PORT` moved it. Run this from `apps/mobile`, after `bun x expo prebuild`:

   ```sh
   EXPO_PUBLIC_DINGHY_ORIGIN=http://localhost:<port> xcodebuild \
     -workspace ios/DinghyChat.xcworkspace -scheme DinghyChat \
     -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
     DEVELOPMENT_TEAM=46DR2RY722 CODE_SIGN_IDENTITY=- -derivedDataPath <dir> build
   ```

   The build must be signed for the simulator. With `CODE_SIGNING_ALLOWED=NO`, the app has no keychain and cannot keep its session.

4. `node apps/mobile/scripts/store-screenshots.ts capture --app <dir>/Build/Products/Release-iphonesimulator/DinghyChat.app --code <code>` installs the app and saves one raw screen per slide in `apps/mobile/store/output/raw`. It resets the simulator's keychain, which clears every app's keychain on that simulator, so use a simulator you keep for screenshots. Pass `--device` to choose another one than iPhone 17 Pro Max.
5. `node apps/mobile/scripts/store-screenshots.ts compose` writes one 1320x2868 PNG per slide in `store/listing.ts` to `apps/mobile/store/output/composed/iphone-6.9`, named after the slide, such as `01-inbox.png`.

## 2. Environment

- `ASC_ISSUER_ID`: 1Password, vault Dinghy, item "App Store Connect API key (Dinghy uploads)", field `issuer_id`.
- `ASC_KEY_ID`: defaults to `B482423883`.
- `ASC_KEY_PATH`: defaults to `~/.appstoreconnect/private_keys/AuthKey_<key id>.p8`.
- `ASC_REVIEW_CONTACT_FIRST_NAME`, `ASC_REVIEW_CONTACT_LAST_NAME`, `ASC_REVIEW_CONTACT_PHONE` and `ASC_REVIEW_CONTACT_EMAIL`: Infisical.
- `ASC_DEMO_EMAIL`: `review@dinghy.chat`, the review account on Dinghy Cloud.
- `ASC_DEMO_CODE`: Infisical prod, as `CLOUD_APP_REVIEW_CODE`.

The script never prints the key, the token or the demo code.

## 3. Commands

1. `node apps/mobile/scripts/app-store.ts check` compares App Store Connect with the listing, field by field. It reads and never writes. It exits 1 while something is missing or different.
2. `node apps/mobile/scripts/app-store.ts push --dry-run` prints every write that `push` would make.
3. `node apps/mobile/scripts/app-store.ts push` writes the listing, the categories, the age rating, the review details and the screenshots, sets the price to free when the app has no price yet, and attaches the build once Apple marks it VALID. Add `--build <number>` for another build, or `--screenshots <dir>` for another folder. The build must belong to `version` in `app.config.js` and must not be for internal TestFlight testing only. It changes only a version that Apple lets you edit, and stops when the version waits in a draft review submission, which Apple locks. It refuses to change a price that is not free. Run it again after a build finishes processing. Without composed files, it leaves the screenshots on Apple as they are, and check passes when Apple holds a processed screenshot for each slide.
4. Before the first submit, set availability in App Store Connect under Pricing and Availability. `push` never sets it. Leave out the EU until the trader account is ready. `check` reports it missing until it is set.
5. `node apps/mobile/scripts/app-store.ts check` again, until it says the version is ready for review.
6. `node apps/mobile/scripts/app-store.ts submit` runs the check and shows what it would submit.
7. `node apps/mobile/scripts/app-store.ts submit --yes` submits the version for review. It finishes a draft that an earlier submit left, and resubmits a submission App Review sent back, when either holds only this version. It marks a rejected version resolved first, which Apple requires before a resubmit. It refuses while Apple reviews a submission, or while only drafts with other items are open.

The age rating answers no to every question except messaging and chat, and user-generated content, because operators read messages that website visitors write. When Apple adds a question that the script does not know, `push` names it, and you answer it in App Store Connect under App Information, Age Rating.

## 4. App Privacy

Apple's API keys cannot set App Privacy, so it goes through fastlane, which signs in with an Apple ID of the team. `store/app-privacy.json` holds the answers. Run this on a Mac, then type the Apple ID password and the two-factor code when fastlane asks. When the Apple ID belongs to several teams, fastlane also asks which team to use:

```sh
fastlane run upload_app_privacy_details_to_app_store app_identifier:chat.dinghy.operator \
  json_path:apps/mobile/store/app-privacy.json username:<apple id>
```

The answers change only when the app collects something new.

The app shows no ads. All items below are linked to the user. None are used for tracking. Select App Functionality for all items except Usage Data. Select Analytics for User ID, Device ID, Product Interaction and Other Usage Data. On Dinghy Cloud, operators can allow PostHog to record masked sessions and count screen views. Self-hosted sessions send no analytics.

| Data type                             | What the app collects                                                    |
| ------------------------------------- | ------------------------------------------------------------------------ |
| Contact info: name                    | The operator's name on their account                                     |
| Contact info: email address           | The email address the operator signs in with                             |
| User content: photos or videos        | The operator's profile picture, and images they send in a conversation   |
| User content: emails or text messages | The replies and notes the operator writes in conversations               |
| User content: other user content      | Files the operator sends, and text such as a contact note                |
| Identifiers: user ID                  | The operator's account ID on the Dinghy server                           |
| Identifiers: device ID                | Push token for alerts and a random SDK identifier for optional analytics |
| Usage data: product interaction       | Screen names and taps on Dinghy Cloud                                    |
| Usage data: other usage data          | Masked screen layouts and platform on Dinghy Cloud                       |

Answer "No" for location, health, financial info, contacts, browsing history, search history, purchases, diagnostics and sensitive info.

The messages that website visitors send belong to the workspace, which decides how they are used. The app shows them to the operator and does not collect them for itself, so they are not listed. See `site/public/privacy.html`.

# Google Play release

`scripts/play-store.ts` writes the Dinghy Chat listing to Google Play through the Google Play Developer API and uploads release bundles. The copy lives in `PLAY_LISTING` in `store/listing.ts`. The version code comes from `android.versionCode` in `app.config.js`, which is the commit count. The App content forms stay in Play Console, because the API cannot set them.

The script needs Node 24 and nothing else. Run every command from the repository root.

## 1. Environment

Infisical prod holds every Google Play secret. Give them to a command with `infisical run --env=prod`.

- `PLAY_SERVICE_ACCOUNT_KEY`: the JSON key of `play-uploader@dinghy-chat.iam.gserviceaccount.com`, a service account in the Google Cloud project `dinghy-chat` of ops@oncebyte.com. Play Console gives it access to Dinghy Chat only: view, draft apps, testing tracks and store presence.
- `ANDROID_GOOGLE_SERVICES_JSON`: the Firebase configuration of the Android app, from the Firebase project `dinghy-chat`. Write it to a file outside the repository and pass its path in `GOOGLE_SERVICES_JSON` to prebuild.
- `ANDROID_UPLOAD_KEYSTORE_BASE64`, `DINGHY_UPLOAD_STORE_PASSWORD`, `DINGHY_UPLOAD_KEY_ALIAS` and `DINGHY_UPLOAD_KEY_PASSWORD`: the upload key. Decode the keystore to a file outside the repository and give its absolute path in `DINGHY_UPLOAD_STORE_FILE`. Google Play signs the published app with its own app signing key, so a lost upload key can be reset in Play Console under App integrity.

The script never prints the key or the token.

## 2. Build the bundle

`plugins/android-release.js` signs the release build with the upload key when `DINGHY_UPLOAD_STORE_FILE` is set at Gradle time. Without it, the release build keeps the debug key, and Google Play refuses the bundle. Run this from `apps/mobile`:

```sh
GOOGLE_SERVICES_JSON=<path> bun x expo prebuild --platform android --clean
cd android && ./gradlew bundleRelease
```

Run Gradle with the four `DINGHY_UPLOAD_*` values in the environment. The bundle is at `android/app/build/outputs/bundle/release/app-release.aab`.

## 3. Store art

The screenshots come from a release APK on a booted Android emulator, signed in to the same local server as the iOS screenshots. Capture needs the Android SDK and Maestro.

1. Start the local server and seed the demo as in steps 1 and 2 of the App Store screenshots.
2. Build a release APK against that server. The server accepts sign-in only from its own address, so forward the port and use `localhost`, not the emulator's `10.0.2.2`. The plugin lets this build use plain HTTP because the origin starts with `http:`. Gradle bundles the JavaScript, so keep the origin in the environment for both commands. Run this from `apps/mobile`:

   ```sh
   adb reverse tcp:<port> tcp:<port>
   export EXPO_PUBLIC_DINGHY_ORIGIN=http://localhost:<port>
   bun x expo prebuild --platform android --clean
   cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
   unset EXPO_PUBLIC_DINGHY_ORIGIN
   ```

3. `node apps/mobile/scripts/store-screenshots.ts capture --platform android --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk --code <code>` puts the emulator in light mode and demo mode, with the clock at 09:41 and a full battery. It installs the APK, clears the app's data and saves one raw screen per slide in `apps/mobile/store/output/raw-android`. Pass `--device` with the adb serial to choose another emulator than the first one.
4. `node apps/mobile/scripts/store-screenshots.ts compose --platform android` writes one 1080x1920 PNG per slide to `apps/mobile/store/output/composed/android-phone`. It also writes `feature-graphic.png` at 1024x500 and `icon-512.png` at 512x512.

Prebuild the project again without `EXPO_PUBLIC_DINGHY_ORIGIN` before you build the bundle for Google Play.

## 4. Commands

1. `node apps/mobile/scripts/play-store.ts check` opens an edit, compares the contact details, the en-US listing and the images with the listing and the composed art, then deletes the edit. It exits 1 while something is missing or different.
2. `node apps/mobile/scripts/play-store.ts push --dry-run` prints every write that `push` would make.
3. `node apps/mobile/scripts/play-store.ts push` writes the contact details and the listing, replaces each image type whose files differ, and commits the edit. Add `--screenshots <dir>` for another folder.
4. `node apps/mobile/scripts/play-store.ts upload --aab <path>` uploads the bundle, adds it to the internal track and commits the edit. The track keeps its releases with another status, and the new release replaces the one with the same status. Add `--track <name>` for another track and `--notes <text>` for the en-US release notes. It refuses a bundle whose version code is not above every version code on a track. The release is a draft, because Google Play accepts only drafts until the app is first published. After that, add `--status completed`. If Google Play refuses the first bundle through the API, upload that one in Play Console under Test and release, Internal testing.

## 5. Play Console

Set these in Play Console under App content before the first review:

- Privacy policy: `https://dinghy.chat/privacy`.
- Sign in details, which Play Console called App access before: all functions need an account. Give the review account `review@dinghy.chat` as the username and the code from Infisical prod, `CLOUD_APP_REVIEW_CODE`, as the password, with the instructions below. The App Store review notes do not fit, because Play Console allows 500 characters. After you save, send the change for review in Publishing overview.
- Ads: the app has no ads.
- Content rating: answer the questionnaire as for the App Store. Users talk to each other, and the app shares no location.
- Target audience: 18 and over.
- Data safety: see below.
- Countries: the owner picks them under Production, Countries and regions.

The sign-in instructions for Play Console:

```text
Dinghy is live chat for websites. This app is for the support team.
1. Open the app and keep "Dinghy Cloud".
2. Enter the username above and tap "Email me a code".
3. Enter the password above as the code and tap "Continue". No email is needed.
The demo workspace has chats, contacts and analytics. The Visitors list is often empty, because the demo site has no live traffic.
The app creates no accounts. Delete the account in Settings, "Delete my account". It can sign in again 10 minutes later.
```

The data safety answers match the App Privacy answers. PostHog processes optional screen views and masked replays for Dinghy Cloud as a service provider. All data is encrypted in transit. Users can delete their account in the app under Settings, and Play Console also asks for a web link, which is `https://dinghy.chat/privacy`. Mark all items below as collected, not shared and not processed ephemerally. Select App functionality for all items except App interactions. Select Analytics for User IDs, Device or other IDs and App interactions. Mark App interactions as optional.

| Data type                                  | What the app collects                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| Personal info: name                        | The operator's name on their account                                     |
| Personal info: email address               | The email address the operator signs in with                             |
| Personal info: user IDs                    | The operator's account ID on the Dinghy server                           |
| Photos and videos: photos                  | The operator's profile picture, and images they send in a conversation   |
| Files and docs                             | Files the operator sends in a conversation                               |
| Messages: other in-app messages            | The replies and notes the operator writes in conversations               |
| App activity: other user-generated content | Text the operator types, such as a workspace name or a contact note      |
| App activity: app interactions             | Screen names, platform, taps and masked screen layouts on Dinghy Cloud   |
| Device or other IDs                        | Push token for alerts and a random SDK identifier for optional analytics |

Answer "No" for location, financial info, health and fitness, contacts, calendar, audio, web browsing, app info and performance, and the other app activity types.
