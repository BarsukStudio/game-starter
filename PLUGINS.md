# Plugin installation and verification

Use this recipe when creating a consumer or deliberately updating its SDKs.
The version owner is [template/plugins-manifest.json](template/plugins-manifest.json).
It records a local-build reference set, not device/store certification. Never use
`latest`. Existing games may intentionally pin older sets; report differences
and review their upgrade separately instead of changing versions to make a check pass.

This guide supports the starter's current `src/js/platform` layout, Android
Groovy Gradle files and an iOS CocoaPods workspace with target `App`. It is not a
generic installer for arbitrary Xcode projects, Kotlin DSL, SPM or Electron/Tauri.

## Select what is being installed

| Manifest section | When to use |
| --- | --- |
| `platform.dependencies`, `platform.devDependencies` | Every consumer of the current full platform template, including its web builds |
| `android.dependencies`, `android.devDependencies` | Android target |
| `ios.dependencies`, `ios.devDependencies` | iOS target |
| `diagnostics.dependencies` | Optional Firebase diagnostics: Crashlytics and app configuration; Analytics belongs to `platform.dependencies` |
| `metaAppEvents.dependencies` | Optional Meta App Events for paid acquisition; AdMob/Yandex variant only |
| `remoteConfig.dependencies` | Optional Firebase Remote Config, for a game that routes its native ad network through it (`nativeAdHooks.resolveNativeAdProvider`) |

The current bridge imports the app-shell and ad adapters; even web builds of
this template must resolve their npm packages. Disabling ads or providing an
empty purchase catalogue changes runtime behavior, not npm dependency resolution.
A browser prototype that does not use this platform template does not need its
Capacitor packages. Separating all existing adapters into dependency-free feature
packages is outside this recipe.

Both native advertising variants bind the revenue collector and import Firebase
Analytics by default. Analytics therefore belongs to the base dependency set.
Crashlytics remains optional: the base template never imports
`diagnostics.js`. A consumer without diagnostics omits that file, its test and
the two lifecycle edits below. Do not rely on `isNative` to avoid installing an
imported dependency; the bundler still resolves it.

## 1. Dependencies and source files

1. Keep the starter pinned by exact SHA as a devDependency (see [README](README.md#install)).
   For a new version of this recipe, update to a starter artifact containing it.
2. Merge the selected manifest sections into the game's `package.json`, preserving
   existing scripts and unrelated dependencies. Keep runtime SDKs in `dependencies`.
   Run `npm install` and retain `package-lock.json`.
3. Copy the platform/build template and supply the game-owned `config.js`,
   `debug.js` and `scripts/build.config.mjs` declared in `template/manifest.js`.
   Use the existing schema and conformance checks; the SDK recipe does not replace
   the platform contract or the game's purchase-delivery integration.
4. For new mobile targets only, initialize `capacitor.config.json` with the game's
   own identity/web output and run `npx cap add android` and/or `npx cap add ios`.
   Do not run `cap add` over existing targets or replace published app identities.
5. On Android, copy `template/native/android/ExternalLinksPlugin.java` into the
   application package folder next to `MainActivity.java`, replace
   `YOUR_APPLICATION_PACKAGE` with the app namespace, and call
   `registerPlugin(ExternalLinksPlugin.class);` in `MainActivity.onCreate` before
   `super.onCreate`. Capacitor opens an external http(s) link from the WebView with
   `Bridge.launchIntent`, which catches only `ActivityNotFoundException`: when the
   default https handler is another app's non-exported activity, the launch throws
   `SecurityException` and the game crashes on a privacy, rate or store link. The
   plugin opens such links itself, falls back to the system chooser and otherwise
   stays in the game; the app's own origin and `server.allowNavigation` hosts still
   load in the WebView. The verifier checks the source and its registration. It does
   not prove that a link opens on a device.

Read the installed version table without duplicating it in another document:

```sh
node -p "JSON.stringify(require('@barsuk/game-starter/template/plugins-manifest'), null, 2)"
```

In the snippets below, `<section.key>` means **replace it with the corresponding
manifest value**. These placeholders are not valid Gradle/Ruby syntax. Merge into
existing blocks; never overwrite an entire native file with a snippet.

## 2. Native advertising and purchases

- The purchase baseline is the reviewed local archive
  `template/vendor/capacitor-plugin-cdv-purchase-13.20.0-barsuk.5.tgz`.
  Run `node tools/repack-purchase.mjs` from a source checkout with Git history to
  reproduce it from the previous reviewed archive and `patches/purchase.patch`.
  The verifier checks the shipped JS entry, Android and iOS bridge hashes.
  Billing calls retain their own responses across concurrent finishes, only a
  full snapshot removes receipts, and catalogue failures allow receipt loading
  while offer metadata retries. The same JS changes apply to the legacy bundle.
  On iOS 15, where StoreKit 2
  supports purchases/Restore but `AppTransaction` requires iOS 16, `refreshReceipts`
  supplies application metadata instead of rejecting, so Restore does not fail. A
  StoreKit transaction that failed verification is never delivered: the JS layer
  has no receipt validator and would grant it, so the update observer only logs it
  and `purchase()` rejects (nothing is marked, emitted or finished, so a later
  verified delivery still goes through). While `purchase()` waits for StoreKit,
  the `Transaction.updates` observer holds back results for that product and
  `purchase()` replays them once it has emitted its own result, so one purchase
  reaches JS as one `Purchased` (see below). `barsuk-verify-plugins` requires the
  installed `PurchasePlugin.swift` to hash to `ios.purchasePluginSourceSha256` on
  iOS and `PurchasePlugin.java` to hash to `android.purchasePluginSourceSha256` on
  Android, so a source edited after install fails even under the right pin.
  Changes require iOS 15 and iOS 16+ sandbox purchase and Restore QA.
  Duplicate `Purchased`, fixed in this archive (stock npm 13.20.0 still has it;
  seen in an automated run on an iPhone 6s, iOS 15.8.5, Sandbox, 2026-12-01):
  when the `Transaction.updates` observer delivered a purchase before
  `product.purchase()` returned, the game delivered and finished it, and the
  `purchase()` success path then emitted `Purchased` again for the same id. The
  plugin's JS model fell back to `approved` while StoreKit still treated the
  transaction as unfinished, so the next Buy tap for that product opened no sheet
  and returned the same transaction id. Nothing was granted twice (the delivery
  journal knows the id). It was a race: Miner, Zoom, Energy and Life hit it, two
  Eat&Run purchases and one in Bakery did not. The archive now holds observer
  results for a product while a `purchase()` for it is in flight (a per-product
  count, so overlapping purchases keep the hold until the last returns) and
  replays them through the observer path after `purchase()` handled its own
  result, on every exit; the existing emitted-id check drops the transaction
  `purchase()` already emitted. `test/purchase-bridge-race.test.mjs` runs both
  paths against fake StoreKit types. In an automated pilot on the same phone
  (Miner, Sandbox, 2026-12-01) eight purchases made back to back each opened a
  sheet, got a new transaction id and were finished at once, with one
  `Purchased` per id; before the change every Miner purchase had hit the race.
  iOS 16+ has not been run.
  Android purchase snapshot, changed in barsuk.4 (stock npm 13.20.0 still has the
  old code; the claims come from the plugin source and from the Billing 9.0.0
  library classes in the Gradle cache, not from a device). The JS layer takes
  `setPurchases` as everything the player owns on Google Play: it drops every
  receipt missing from the list and raises `receiptsReady`, applying lists in
  arrival order. `queryPurchases()` sends an INAPP and, where subscriptions are
  supported, a SUBS query. Billing calls each listener on a worker of its own
  thread pool, or through a `Handler` when the query times out, so the two
  answers can arrive at the same time and one listener can be called twice. The
  stock code emitted the SUBS list when INAPP failed and SUBS succeeded, which JS
  read as "no one-time purchases"; it kept both results in plugin fields shared
  by overlapping queries (one from `handleOnStart`, one from `getPurchases()`),
  so one query's INAPP answer and another's SUBS answer could finish the second
  with a list holding only subscriptions; and with no lock, a SUBS answer could
  finish a query while its INAPP answer was still being recorded. Now each query
  keeps its results to itself and decides once whether it queries SUBS; each
  answer is recorded and completion decided under the query's lock; a query
  finishes once, keeping the first answer to each of its two queries; and it
  emits `setPurchases` only when its INAPP query succeeded. A failed INAPP
  result is only logged, as when both fail, and the list, and with it Google
  Play's `receiptsReady`, waits for the next successful query.
  `test/purchase-query-race.test.mjs` runs
  the method against fake Billing types: both callback orders, either query
  failing, no subscription support, the two callbacks of one query on two
  threads, a listener called twice, and overlapping queries with different
  lists. The changed source compiled in Gym 2's Android project
  (`compileDebugJavaWithJavac`, 2026-12-07). Known limits, unchanged from
  upstream: overlapping refreshes send their snapshots independently, so an
  older read can reach JS last and replace a newer list until the next query;
  ordering them by start would be wrong, because the reads run on Billing's pool
  threads and a later-started query can read first. They are not serialised on
  purpose: an in-flight flag that never clears, because a listener is never
  called, would stop purchase refreshes for the rest of the process. A failed
  SUBS query with a successful INAPP query is still reported as a complete
  snapshot without subscriptions (no studio game sells one; revisit before the
  first subscription product), and `getPurchases()` still resolves as soon as
  the query is requested — before it answers, and before it is even sent when
  the billing service has to reconnect first. Android QA
  needed, not run: a purchase, a pending purchase replayed at start, and Remove
  Ads ownership at start.
- Put the game's ad units, provider policy, store links and product catalogue in
  its platform config. Register the real products in each store separately.
- Android AdMob needs the game's AdMob application ID in the application manifest:
  `<meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="@string/admob_app_id" />`.
  Define `admob_app_id` in `res/values/strings.xml`. This is an AdMob application
  ID, not an ad unit or Firebase app ID.
- iOS needs that platform's AdMob application ID under `GADApplicationIdentifier`
  in `Info.plist`. Configure the current SKAdNetwork entries and tracking usage
  description according to the SDKs and the game's ATT/consent flow. Provider
  consent and ATT are separate flows; copying IDs or policy from another game
  is not part of installation.
- Mediation is game-owned. Choose the actual enabled networks and mappings.
  Put Android adapter dependencies in `BUILD_CONFIG.android.moduleGradleDependencies`
  so `cap:sync:android` reapplies them. Put iOS mediation pods in `target 'App'`
  **outside** `def capacitor_pods`, which Capacitor regenerates. Preserve the
  lockfile. Do not resurrect disabled adapters or copy stale `OTHER_LDFLAGS`.
  Mediation network choice, versions and dashboard mappings are not certified by
  the plugin verifier, with one exception below.
- **Meta Audience Network (bidding)** is the one adapter with reviewed pins:
  `advertising.admob.mediation.meta` in `plugins-manifest.json`. When a game
  declares it, the verifier checks the pins, the synced Gradle line and the
  settings below; a commented-out adapter wakes no checks.
  - Android: `implementation "com.google.ads.mediation:facebook:<androidAdapter>"`
    in `moduleGradleDependencies` (it requires the pinned `play-services-ads`).
    Audience Network caches video through a local proxy, so add
    `android:networkSecurityConfig="@xml/network_security_config"` to
    `<application>` with a `domain-config` allowing cleartext to `127.0.0.1`
    only. Leave `base-config` at its default.
  - iOS: `pod 'GoogleMobileAdsMediationFacebook', '<iosAdapter>'` in
    `target 'App'`, then `pod install`. Both `skAdNetworkIds` must be in
    `SKAdNetworkItems`.
  - No code: the adapter starts with the Google Mobile Ads SDK. Meta's
    Advertiser Tracking Enabled flag is not set. Audience Network SDK 6.15+ reads
    the ATT status itself on iOS 17+. On iOS 15–16 Meta treats requests as not
    tracked, an accepted limit: the flag would have to precede the SDK start,
    which runs before the consent and ATT flow.
  - Consent: Meta is not on the IAB vendor list. It is reached through Google's
    Additional Consent, so keep Meta in the AdMob GDPR ad partner list. The
    per-game AdMob work (Meta placements, ad unit mappings, the bidding source in
    each mediation group) stays a dashboard task.
- The Yandex bridge is the reviewed local archive
  `template/vendor/capacitor-plugin-yandex-ads-1.2.2.tgz`: `npm pack` of the plugin
  repository at version 1.2.2, its integrity in `localArchives`. Request identities,
  `resetAds`, stale callback protection, the banner inside the safe area on both
  platforms, the narrow banner on landscape phones and both SDK pins live in
  the plugin. Do not patch it in `node_modules` and do not pin
  `com.yandex.android:mobileads` in the game: change the plugin, raise its version and
  replace the archive. A game that carries the earlier patches (`patch-yandex-sdk.mjs`,
  `patch-yandex-android-banner.sh`, `native-ad-request-ids.patch`,
  `yandex-ios-safe-banner-width.patch`) removes them together with their `postinstall`
  and `preSyncHooks` calls.
- The Android SDK left Maven Central after 8.6.0. Add `android.yandexAdsRepository` to
  `BUILD_CONFIG.android.rootGradleRepositories` and to `allprojects.repositories`,
  limited to its own group:

  ```groovy
  maven { url "<android.yandexAdsRepository>"; content { includeGroup "com.yandex.android" } }
  ```
- Copy `template/scripts/patch-native-ad-events.mjs`, `verify-admob.mjs`,
  `admob-files.json` and the adjacent `patches/` directory together. Merge its invocation into `postinstall` and
  `prebuild`, retaining existing hooks. The runner needs Git and the game root:

  ```sh
  node scripts/patch-native-ad-events.mjs
  node scripts/patch-native-ad-events.mjs --check
  ```

  A failed applicability check blocks native builds. Do not edit `node_modules`
  manually or turn the failure into a warning. Existing games can carry additional
  approved patches; preserve them. Banner geometry patches are shell-specific;
  decide from the intended safe area/navigation behavior, not by copying Gym blindly.

  The native release builder and Android sync run `--check` explicitly; direct
  Vite invocation does not run npm's `prebuild` hook. Keep this preflight when
  copying those scripts. AdMob uses the official pinned package: the runner applies the UMP error-metadata patch
  and verifies AdMob file hashes. The template hash manifest includes the consent-error patch;
  an approved consumer banner geometry patch may change only BannerExecutor.java's
  hash after comparison with the official integrity-verified npm archive. No custom
  initialization or request-ID patches. The consent-error patch preserves UMP's
  current `canRequestAds` and privacy requirement on errors; only explicit true
  permits requests. Transient UMP errors use three attempts (5/15 seconds), then
  retry on network/foreground signals with a 30-second cooldown, reusing SDK init.
  Completed ineligible decisions and configuration errors are not retried;
  REQUIRED with no available form remains retryable readiness.
  AdMob removes failed banners in both native plugins, so JS owns bounded
  recovery (5/10/20 seconds). Activity/network signals can reopen an exhausted
  budget after 30 seconds; healthy banners retain SDK refresh. Remove Ads and
  explicit banner removal cancel recovery.
  Yandex keeps its native banner alive after load/refresh errors; the SDK
  refreshes a banner that has loaded; the adapter retries a first load that failed.

  The baseline uses the official AdMob package. SDK targets live
  in `advertising.admob` in the plugin manifest: pin Android's
  `playServicesAdsVersion` in `android/variables.gradle`; the iOS SDK is pinned
  by the plugin podspec. For CocoaPods, install the WebView Native UI Engine
  package from `ios.dependencies` and add its local pod inside `target 'App'`,
  outside the generated `capacitor_pods` block:

  ```ruby
  pod 'WebViewNativeUIEngine', :path => '../../node_modules/@webview-native-ui/engine'
  ```

  After updating the package, update the selected iOS pod
  with CocoaPods and retain `Podfile.lock`. Refresh the hash manifest from the
  integrity-verified npm archive plus the existing approved patches. The plugin
  verifier rejects a floating/stale Android SDK pin and a stale iOS SDK lock.
  Revenue remains divided by 1,000,000; do not compensate iOS values a second time.

- Swift Package Manager instead of CocoaPods (CocoaPods trunk takes no new
  versions from 2026-12-02). CAS games stay on CocoaPods. In order:
  1. In `capacitor.config.json` set
     `experimental.ios.spm.packageOptions["@capacitor-firebase/app"].symlink`:
     SwiftPM names a local package by its folder, and `@capacitor/app` and
     `@capacitor-firebase/app` would both be `app`.
  2. `npx cap spm-migration-assistant` removes the Pods and creates
     `ios/App/CapApp-SPM` and `ios/debug.xcconfig`. Capacitor takes any project
     with a `CapApp-SPM` folder for SwiftPM and the assistant then refuses to
     run, so nothing may create that folder before it.
  3. From `ios/App`, run
     `ruby ../../node_modules/@barsuk/game-starter/tools/migrate-ios-spm.rb`
     (Ruby gem `xcodeproj`; usage in its header) with `firebase-ios-sdk` at `diagnostics.iosSpmVersion`,
     the game's `googleads-mobile-ios-mediation-*` adapters at exact tags, and
     `https://github.com/webview-native-ui/engine` at
     `ios.dependencies["@webview-native-ui/engine"]` without products: the
     AdMob plugin requires the Engine with an open `from:` range, so a fresh
     resolve takes the newest one that day (CocoaPods took the npm package). It
     links the local `CapApp-SPM` product and every package product to target
     `App`, sets `debug.xcconfig` on the project's Debug configuration, points
     the Crashlytics phase at
     `"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run"`,
     adds `-ObjC` to every App `OTHER_LDFLAGS` (the adapters are static
     Objective-C archives, no Google package passes the flag, and the CocoaPods
     xcconfig that did is gone; without it the networks silently stop serving),
     and raises the project-level `IPHONEOS_DEPLOYMENT_TARGET` to App's
     (`cap sync ios` writes CapApp-SPM's platform from the first value in
     `project.pbxproj`). Firebase products are the ones `AppDelegate` imports:
     a game importing only `FirebaseCore` links only `FirebaseCore`; the
     Analytics plugin brings Analytics itself.
  4. Add `/symlinks` to `ios/App/CapApp-SPM/.gitignore` and call
     `barsuk-link-spm-plugins` first in the game's `postinstall`: `cap sync ios`
     writes absolute links there, and a fresh clone opened before a sync has
     none; the tool does nothing without `CapApp-SPM/Package.swift`. It reads
     `capacitor.config.ts` when the game has one (Node 22.18 or newer),
     otherwise `capacitor.config.json`.
  5. `cap sync ios` regenerates `CapApp-SPM/Package.swift`, so nothing is added
     there by hand. Resolve packages in Xcode and commit
     `App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`;
     the verifier reads SDK versions from it and checks the package links,
     `-ObjC` and the exact Engine reference in `App.xcodeproj`.

  Native initialization can reject while the Android parent view is unavailable;
  retain lifecycle recovery and the independent game/store startup.

  A pending banner Promise must not block fullscreen setup. Start the store
  independently of advertising initialization, with a bounded entitlement wait
  before forced ads and ownership checks that also respect late Restore results.

For Android, merge `android.classpaths` and `android.variables` from the manifest.
The Kotlin plugin classpath is needed by the native ad stack. Keep root Gradle
classpath injections in `BUILD_CONFIG.android.rootGradleClasspaths` as well.
For iOS, set the Podfile deployment target from `ios.deploymentTarget`; align the
App target deployment setting in Xcode. Add `-weak_framework SwiftUICore` to the
App target's `OTHER_LDFLAGS` in every configuration: Xcode links SwiftUICore,
which exists only on iOS 18+, and without weak linking the app aborts at launch
on older supported systems. A conditional variant such as
`OTHER_LDFLAGS[arch=*]` replaces the plain setting, so each variant a device
build can use must carry the flag too, and the unconditional one (`[arch=*]`,
else the plain key) must exist. Native SDKs are registered by the sync in
step 4.

Firebase Analytics also needs native app configuration: on Android apply Google
Services and keep a matching `android/app/google-services.json`; on iOS bundle the
matching `GoogleService-Info.plist`, initialize FirebaseCore and add the Analytics
subspec described below. These steps apply to revenue collection even without
Crashlytics. Native app registration and real event delivery are
consumer acceptance steps; the starter supplies no Firebase identity.

## 3. Optional Firebase diagnostics

### JavaScript wiring

After installing `diagnostics.dependencies`, copy:

| Source | Game destination |
| --- | --- |
| `template/platform/diagnostics.js` | `src/js/platform/diagnostics.js` |
| `template/scripts/diagnostics-test.mjs` | `scripts/diagnostics-test.mjs` |

In `src/js/platform/index.js`, import `initializeDiagnostics` from
`./diagnostics.js` and call it at the beginning of `createPlatformController()`.
Keep the existing controller method list unchanged. In `native-shell.js`, import
`markSplashHidden` from `./diagnostics.js` and use:

```js
export async function hideSplashScreen() {
  await SplashScreen.hide();
  markSplashHidden();
}
```

The Crashlytics key `game_stage` reads `js_bootstrap` until the splash is hidden
successfully and `splash_hidden` after, so a report shows which side of startup
it came from. JS errors are non-fatal reports with bounded deduplication; native SDK failures are
consumed so diagnostics do not block gameplay. Web/portal execution sends no
diagnostic calls through this module.

The existing diagnostic test covers the copied transport with fake SDKs. In a
consumer's platform-conformance fixtures, supply the browser's `addEventListener`
surface (for example an `EventTarget`), since the real controller now registers
handlers. Keep the real controller under test; do not replace it with a stub.

### Android

1. Register the **existing Android applicationId** in the intended Firebase project.
   Download `google-services.json` to `android/app/google-services.json`. Do not
   edit the identity to fit a downloaded file.
2. Merge `diagnostics.androidVariables` into `android/variables.gradle`:

   ```gradle
   firebaseCommonVersion = '<diagnostics.androidVariables.firebaseCommonVersion>'
   firebaseAnalyticsVersion = '<diagnostics.androidVariables.firebaseAnalyticsVersion>'
   firebaseCrashlyticsVersion = '<diagnostics.androidVariables.firebaseCrashlyticsVersion>'
   ```

3. Merge `diagnostics.androidClasspaths` into `android/build.gradle`'s buildscript
   dependencies **and** `BUILD_CONFIG.android.rootGradleClasspaths.lines`:

   ```gradle
   classpath 'com.google.firebase:firebase-crashlytics-gradle:<diagnostics.androidClasspaths.com.google.firebase:firebase-crashlytics-gradle>'
   ```

   Google Services is already listed under `android.classpaths`; retain it.
4. In `android/app/build.gradle`, apply:

   ```gradle
   apply plugin: 'com.google.gms.google-services'
   apply plugin: 'com.google.firebase.crashlytics'
   ```

   Avoid duplicating an existing application of a plugin. Retain the normal
   Capacitor generated dependencies. Add this to the app dependencies:

   ```gradle
   implementation "com.google.firebase:firebase-crashlytics-ndk:$firebaseCrashlyticsVersion"
   ```

   The Capacitor plugin owns the Java Crashlytics SDK dependency. Remove obsolete
   direct declarations of it when migrating an existing integration. NDK capture does not provide symbols for third-party `.so` files;
   symbolication needs their actual unstripped symbols and separate upload setup.
5. Keep collection enabled for this profile. Check that AndroidManifest metadata
   or application code does not disable Crashlytics.

### iOS (CocoaPods)

1. Register the **App target's bundle identifier** in the intended Firebase project.
   Download `GoogleService-Info.plist` into `ios/App/App/`. In Xcode, add it to the
   App target and verify it appears under **Copy Bundle Resources**. A file on disk
   alone is insufficient; a test device must receive it inside the application.
2. `cap sync ios` in step 4 generates the Capacitor Firebase pod entries. Keep this
   additional Analytics subspec inside `target 'App'`, outside `capacitor_pods`:

   ```ruby
   pod 'CapacitorFirebaseAnalytics/Analytics', :path => '../../node_modules/@capacitor-firebase/analytics'
   ```

   Resolve Firebase Core to `diagnostics.iosCoreVersion` with CocoaPods and
   keep the result in `Podfile.lock`. The reference resolves Firebase Crashlytics to
   `diagnostics.iosSdkVersion`. For reproducible fresh installation, pin that
   native pod to that value in `target 'App'`, outside `capacitor_pods`.
   Keep `Podfile.lock`; review dependency drift instead of blindly updating pods.
3. In the existing `AppDelegate.swift`, add `import FirebaseCore` and call
   `FirebaseApp.configure()` once in `application(_:didFinishLaunchingWithOptions:)`,
   before the bridge uses Firebase. Preserve the rest of the delegate.
4. In Xcode, set **Debug Information Format → DWARF with dSYM File** for every
   App build configuration, including Debug. Add a Run Script as the **last App
   build phase**, after the CocoaPods phases:

   ```sh
   if [ "${CRASHLYTICS_SKIP_SYMBOL_UPLOAD:-NO}" = "YES" ]; then
     echo "Skipping Crashlytics symbol upload for local validation"
     exit 0
   fi
   "${PODS_ROOT}/FirebaseCrashlytics/run"
   ```

   Add these **Input Files**:

   ```text
   ${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}
   ${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${PRODUCT_NAME}
   ${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Info.plist
   $(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/GoogleService-Info.plist
   $(TARGET_BUILD_DIR)/$(EXECUTABLE_PATH)
   ```

   With both user-script sandboxing and debug dylibs enabled, also add
   `${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${PRODUCT_NAME}.debug.dylib`.
   Do not enable “Run script only when installing”. Keep the phase last after sync.
   `CRASHLYTICS_SKIP_SYMBOL_UPLOAD=YES` is only for local validation; release builds
   must run symbol upload. Do not claim upload verification after a skipped run.
5. Check that `Info.plist` or runtime code does not disable diagnostic collection.
   Review the game's diagnostic-data disclosures before publishing this new SDK set.

## 3a. Optional Meta App Events

Meta needs the install and launch signal from the app to attribute and
optimize app install campaigns, and ad revenue and purchases with their value to
optimize for value. The opt-in module starts Meta's SDK only after consent, so
the native setup below takes away every other way in. Not for the
CAS variant, where CAS owns consent.

### Consent policy

The game keeps one consent flow, UMP. `startMetaAppEvents()` reads the stored
UMP choices through ConsentSignals: outside GDPR it starts the SDK; under GDPR
only with storage purpose 1 and Google's Additional Consent for Meta (provider
89); an unknown region or unread choices keep it off. Meta is not a TCF vendor,
so provider 89 reaches the Additional Consent string only when Meta is in the
AdMob **Privacy & messaging** partner list of the GDPR message; check that before
expecting EEA events. Once started, the SDK runs until the process ends, so a
withdrawn choice takes effect on the next launch.

### JavaScript wiring

After installing `metaAppEvents.dependencies`, copy unchanged:

| Source | Game destination |
| --- | --- |
| `template/platform/meta-app-events.js` | `src/js/platform/meta-app-events.js` |
| `template/platform/consent-signals.js` | `src/js/platform/consent-signals.js` |

The module also imports `readIosTrackingStatus` from the game's
`src/js/platform/ads/native-admob.js`; a game whose adapter predates that export
merges it from the template.

Add the native ConsentSignals plugin as described in
[Local startup and native consent](#local-startup-and-native-consent). In
the game's platform entry (its bootstrap module, before the game module
loads), import `nativeAdHooks` from `./native-ad-hooks.js` and
`startMetaAppEvents`, `logMetaAdRevenue` and `logMetaPurchase`, and set
`nativeAdHooks.onAdMobReady = startMetaAppEvents`,
`nativeAdHooks.onAdRevenue = logMetaAdRevenue` and
`nativeAdHooks.onPurchase = logMetaPurchase`.
The bridge calls it without
awaiting right after the AdMob startup returns ready, and again after each
AdMob recovery that returns ready: a retried consent flow may settle the
choices only then. A ready
AdMob startup has run the UMP flow and, on iOS, the tracking prompt in this
launch; a failed one may have stopped before either, so it must not start Meta.
The Yandex and ad-free routes never run UMP and do not start Meta. On Android
the module logs the launch event itself, because facebook-core drops its own
while automatic logging is off. No controller method changes.

### Value events

Both reach Meta only from a started SDK. Events that arrive before the first
start of the launch has answered wait in memory (20 at most), because the first
banner can be paid before the start is asked for; a successful start sends them,
a refusal or a failure drops them, and nothing waits after that answer, so
nothing from a refused moment is sent after a later consent. Nothing is retried.

- **Ad revenue.** The template revenue collector (`ads/ad-revenue.js`) calls
  `onAdRevenue` for each production impression whose network reported revenue
  above zero. Meta gets the standard `AdImpression` event with the amount as
  `valueToSum`, the network's currency as `fb_currency`, and `ad_type`
  (`banner`, `interstitial`, `rewarded_video`). Test ads and AdMob's zero for a
  test bidding impression never reach it; `bs_ad_revenue` in Firebase is
  unchanged.
- **Purchases.** The template purchase adapter (`purchases/cdv-purchase.js`)
  calls `onPurchase` once for a purchase the player ordered in this launch, after
  the store confirmed its finish, at the offer price and currency the order was
  placed at. Meta gets `fb_mobile_purchase` with `fb_content_id` (the store
  product id) and `fb_content_type` `product`. Only orders placed after the
  store's first read of the player's purchases (`receiptsReady`) count, and a
  transaction the store already held at the order is never tied to it: what an
  earlier launch left unfinished sits in that read but is announced as approved
  only after a delay. An open order is tied to the first
  unsettled approval of its product stamped no earlier than ten minutes before
  the order; on the App Store an approval the plugin hands over as restored (a
  boolean `isAcknowledged`, unfinished purchases of an earlier launch included)
  is never tied. A cancelled or failed order takes only itself off. With more
  than one open order of the product the approval cannot tell which one it pays
  for: it reports nothing and clears them, so a wrong price is never sent. A
  restore, a replay, a purchase approved in one launch and finished in the next,
  and a purchase started outside the app (a Play promo code) are not reported. On the App Store only a
  transaction whose signed payload says `Production` counts, so Sandbox,
  TestFlight and Xcode purchases are left out; Google Play gives the app no mark
  for license testers, so their purchases are reported. A game that diverges
  from the template adapter must keep this rule or it counts restores as revenue.

Automatic in-app purchase logging stays off with `AutoLogAppEventsEnabled` false
on both platforms (pinned SDKs), so these purchases are not doubled. Coverage is
the AdMob route after consent: the Yandex and `off` routes never start Meta and
send neither.

### Android

In `AndroidManifest.xml`, declare `xmlns:tools`, then inside `<application>`:

```xml
<meta-data android:name="com.facebook.sdk.ApplicationId" android:value="@string/facebook_app_id" />
<meta-data android:name="com.facebook.sdk.ClientToken" android:value="@string/facebook_client_token" />
<meta-data android:name="com.facebook.sdk.AutoInitEnabled" android:value="false" />
<meta-data android:name="com.facebook.sdk.AutoLogAppEventsEnabled" android:value="false" />
<provider
    android:name="com.facebook.internal.FacebookInitProvider"
    android:authorities="${applicationId}.FacebookInitProvider"
    tools:node="remove" />
```

The SDK's startup provider calls `sdkInitialize` on every launch whatever the
flags say, so removing it is what keeps the SDK off before consent. The App ID
and client token come from the game's own Meta developer app (Settings →
Advanced → Security), not from its Audience Network placements. The client token
ships inside the app; it is not a server secret. Keep the plugin's default SDK
(`metaAppEvents.androidSdkVersion`); do not set `facebookSdkVersion`. The SDK
adds `ACCESS_ADSERVICES_CUSTOM_AUDIENCE` to the merged manifest; review the
game's data-safety declaration before release.

Known first-launch noise: the plugin calls `sdkInitialize` while the manifest
flag keeps the SDK "not fully initialized" and flips the flag only in the
initialization callback, so the SDK's own startup requests (app settings,
gatekeepers) fail once with `GraphRequest can't be used when Facebook SDK isn't
fully initialized`. The callback then stores the flag, so `activateApp`, the
install ping and the launch event run on a fully initialized SDK, and later
launches read the stored flag and log nothing (facebook-core 19.0.1
`FacebookSdk.sdkInitialize`, `UserSettingsManager`; seen once in Gym's Moto run
of 2026-12-02). Calling `FacebookSdk.setAutoInitEnabled(true)` before
`sdkInitialize` in the plugin would remove it. The warnings about
`AdvertiserIDCollectionEnabled` (unset means collection is on) and package
visibility (only needed to open Facebook's own apps) are expected.

### iOS

Add to `Info.plist`: `FacebookAppID`, `FacebookClientToken`,
`FacebookDisplayName`, and `FacebookAutoInitEnabled` and
`FacebookAutoLogAppEventsEnabled` set to `false`. Do not call
`ApplicationDelegate.shared` from `AppDelegate`: the module initializes the SDK
itself. With CocoaPods `cap sync ios` resolves FBSDKCoreKit to
`metaAppEvents.iosSdkVersion`. Under Swift Package Manager the plugin asks for
the SDK with an open `from:` range, so add
`https://github.com/facebook/facebook-ios-sdk` to `App.xcodeproj` at exactly
`metaAppEvents.iosSpmVersion`, without products: the plugin links them. The
ConsentSignals plugin registers in the storyboard's controller subclass; a
`SceneDelegate` that builds the window itself must create that subclass, not
`CAPBridgeViewController`.
Meta's SKAdNetwork identifiers belong in `SKAdNetworkItems`; the AdMob list
usually carries them already.

Below iOS 17 FBSDKCoreKit reads the App Tracking Transparency answer itself
only when Meta's server configuration turns that on for earlier versions;
otherwise it uses the value the app set or a server default, which can drop
events from a player who allowed tracking. So before starting the SDK the module
reads the answer through the AdMob plugin and passes `authorized`, `denied` or
`restricted` to it; where the SDK reads ATT itself (always on iOS 17+) the
setters do nothing. After a `denied` or `restricted` answer the SDK may drop App
Events, the install ping included, depending on Meta's configuration: check that
case by the setter call, not by delivery.

### Acceptance

Run the verifier; it detects the dependency or takes `--meta`, and it brings the
ConsentSignals checks with it. Then, per platform on a device: a first launch
outside the EEA sends Meta's activation; an EEA refusal sends nothing to Meta;
an EEA acceptance sends it from that launch on; Events Manager shows the app's
install and launch events. With production ads, Test Events shows `AdImpression`
with a value and currency; a real purchase shows `fb_mobile_purchase` with the
offer price, and a restore shows nothing. A Meta developer app in development mode may not
feed ads reporting; switching it to live is a separate owner decision.

## 4. Build, sync and verify

Copy the starter's `cap-sync-android.mjs` with its required game build config and
declare `"cap:sync:android": "node scripts/cap-sync-android.mjs"`. From the game root:

```sh
npm run build
npm run cap:sync:android
npx cap sync ios
```

Run only the selected native targets. Existing release wrappers remain the owner
of production-ad selection; these generic commands do not produce release proof.
After sync inspect generated plugin registration, app identities and preserved
native injections. Never hand-edit `capacitor.build.gradle` as the durable fix.

The verifier ships with the starter; **do not copy it or its version table** into
each game. Once the starter artifact includes this tool, add these npm scripts:

```json
{
  "scripts": {
    "test:plugin-setup": "barsuk-verify-plugins --targets android,ios --diagnostics",
    "test:diagnostics": "node --test scripts/diagnostics-test.mjs"
  }
}
```

Choose `--targets web`, `android`, `ios` or a comma-separated combination. Targets
are explicit: a missing native folder must fail, not silently turn into a web-only
check. Omit `--diagnostics` and the diagnostic test for a consumer without Firebase.
If the Crashlytics plugin is declared, the verifier also checks the full bundle.
Legacy ConsentSignals checks activate when a native adapter imports `../consent-signals.js`, or with
`--consent`. For native targets they require Android registration before
`super.onCreate`, the iOS bridge methods and initial storyboard controller,
App Sources membership, and a bundled privacy manifest with UserDefaults reason
CA92.1. This checks the documented Java / CocoaPods App template layout; a custom
controller must be registered in the consent Swift source for this preflight.
It does not compile those files or prove runtime consent behavior.
For a pre-release checkout, run `node /path/to/game-starter/tools/verify-plugin-setup.mjs`
with the same flags **from the game root**, without repinning the game.

The tool verifies reference pins, lockfile/installed metadata, documented native
settings, registrations, Firebase identity, bundle inclusion, dSYM configuration,
JS wiring and the existing ad patch runner's exit status. It also checks that
Firebase Performance is absent from the configurations it reads: npm manifests,
Gradle classpath, plugin, SDK dependency, `firebasePerfVersion`, generated Gradle
dependencies and settings, Android manifest metadata, both iOS pods, Podfile.lock,
both plugin registrations and `Info.plist` keys. Comments are ignored. This is
not proof that a built artifact is free of the SDK. Missing
inputs and failed checks exit nonzero. iOS inspection uses macOS `plutil` to read the Xcode/plist
structure; it does not infer build success by finding a script name in text.
It is a source/metadata preflight, not a Gradle/Swift interpreter, dependency
integrity rehash, signing/certificate audit, mediation validator or network probe.

If the game already uses Passport, **append npm script names** to its existing
`PASSPORT_CONFIG.checks`: `test:plugin-setup` and, when enabled, `test:diagnostics`.
Do not insert shell commands or replace the game's existing checks. Run Passport
with `--verify` to execute them; without it Passport only records metadata.

### Old WebView APIs

`build.target: 'es2020'` lowers syntax only; it adds no missing API. An
`Object.hasOwn` call (Chrome 93) reached older Android WebViews this way and threw
on every progress write. `barsuk-verify-web-compat` reads `dist/assets/*.js` after
the build and fails on a call to a listed API newer than the minimum: Chrome 80,
the version es2020 syntax itself needs.

It parses the bundle with `parseSync` from the game's own Vite, resolved from the
game root (`--root`, default `.`). That requires Vite 8 or later in the game and
the Node version Vite asks for (20.19+ or 22.12+); the starter adds no dependency.
A missing Vite, a Vite without `parseSync`, a file that does not parse, a missing
`dist/assets` or one without `.js` files all fail the check.

Strings, comments, template text and regexes are not calls; `globalThis.`,
`window.`, `self.` prefixes and `.call` / `.apply` / `.bind` do not hide one.
`?.` counts only on the step right after the API property: `obj.api?.()` and
`obj.api?.call(...)` pass, while a bare global (`structuredClone?.()`, a
ReferenceError), a later step (`obj.api.call?.()`), an optional receiver
(`list?.at()`) or a chain closed by parentheses before the call
(`(obj.api?.call)(...)`) do not. `scheduler.postTask` is always reported, a
deliberate restriction: `scheduler` itself is absent before Chrome 94, so
`scheduler.postTask?.()` and `typeof scheduler.postTask` throw, and safe forms such
as `globalThis.scheduler?.postTask?.(...)` are blocked too rather than modelled.
A call passes only in the consequent of an `if` or `?:`,
or the right side of `&&`, whose condition is a positive test of the same callee:
`typeof X === 'function'`, `typeof X !== 'undefined'` or `'name' in owner`, alone
or joined by `&&`. A test does not cover a call inside a nested function, another
`${...}`, an `else`, or code after an early `return`.

Both template `build-native-release.mjs` copies run it from the installed
`@barsuk/game-starter`, never through npx, and stop before any build step when
the pin predates the tool. `--dir` and `--min-chrome` override the defaults. It
checks a fixed API list, not every API, and no WebView runs the bundle.

## 5. Acceptance beyond preflight

- Run the game's required tests and web build. Confirm a consumer without Firebase
  still builds without the optional imports/dependencies.
- Build Android and iOS for the selected native targets. A successful preflight is
  not a native build. Verify dSYM generation separately from successful upload.
- On devices, check startup, ads/consent, reward delivery, purchases/Restore and
  lifecycle for the enabled functions. For Firebase, trigger a controlled JS error
  and a native test crash in a QA build, relaunch without a debugger, and verify the
  reports, readable stacks and `js_bootstrap` in the correct Firebase app.
- Before the first release that sends ad or consent telemetry, register the
  standard GA4 custom dimensions in the game's GA4 property. Registration is not
  retroactive. The [Console list](../barsuk-studio-console/docs/analytics-workflow.md#ga4-custom-definitions)
  owns the parameters and scopes.
- Record versions, platforms, evidence and remaining gates in the game's status
  document. Keep account IDs, store state and device results out of this shared guide.


## Local startup and native consent

The copied `template/platform/startup.js` owns the local-load / next-frame /
splash-release sequence. It takes `loadGame`, `revealScreen`, and `onLoadError`
callbacks. The entry module initializes diagnostics, then calls it with a dynamic
import of the game's main module and a native-only `hideSplashScreen()` callback.
The game supplies its localized error/retry UI and reports the original error to
diagnostics; retry reloads, never clears saves. Game input must be installed only
after its handlers are ready. Start local initialization at module evaluation,
not `window.onload`. Bundle fonts locally with their license; remove external font
stylesheets. Font selection, error strings and DOM remain game-owned.

Purchases and advertising initialize independently of splash release. Retain the
consumer's Remove Ads entitlement gate before ads. A pending store, consent form,
or ad SDK must not keep the local screen hidden. The bootstrap trace now measures
local readiness; compare it with older purchase-gated traces only with that
boundary change in mind.

The AdMob/Yandex variant uses separate consent flows. AdMob initializes its stock
plugin before requesting UMP information or opening the required form, including
on iOS where the plugin needs an initialized controller. Ad requests and preloads
start only when UMP returns `canRequestAds === true`; that flag permits requesting
ads under the user's choices and does not assert consent to personalization.
Completed UMP decisions are reused within the WebView launch. On errors, the
approved native patch returns current UMP eligibility; only explicit true allows
requests. Technical failures can recover on network/foreground signals under the
bounded policy above, without repeating successful SDK initialization.

Yandex starts independently of UMP, with `userConsent: true` and
`setUserConsent({ value: true })`. It does not read UMP choices or open an AdMob
consent form. Neither a failed Yandex initialization nor a no-fill switches the
launch to AdMob: a failed initialization is retried on a network/foreground
signal, no sooner than 30 seconds later, and a no-fill stays in that format's own
Yandex retries. Both providers retain the separate iOS ATT
request when the system status is `notDetermined`; refusal or a bridge failure
does not change the Yandex consent flag. ATT permission remains separate from
data-processing consent. CAS uses its own consent flow in its variant.

The current adapters use the stock AdMob consent and privacy forms and do not
require a ConsentSignals bridge. The retained `consent-signals.js` and native
bridge sources support older consumers that explicitly use them. Such consumers
must preserve Android registration before `super.onCreate`, iOS App Sources and
controller registration, and the bundled UserDefaults privacy reason described
by the legacy preflight. Do not copy this legacy integration into a new consumer
solely to use the current adapters. SDK versions, ad IDs and store product IDs
do not change for this template update.

Before using these adapters in a native consumer:

- UMP is supplied by the pinned AdMob dependency. Keep stock AdMob initialization
  before its consent/privacy forms and preserve the iOS ATT usage description.
- Provide a localized settings entry when `getPrivacyOptionsState().available`
  is true; refresh it after initialization and when settings open. Save progress
  successfully before `showPrivacyOptions()`, refusing while purchase delivery
  owns a pending save. Before opening the form, call `resetAdsForPrivacy()` to retire Yandex native
  requests/cached ads using the matching native patch. On success reload.
  On failure keep ads stopped and allow the form to be retried. The bridge refuses
  a duplicate form or one overlapping a fullscreen ad. Cleanup has a five-second
  deadline: timeout/rejection releases the busy state for another user attempt,
  keeps ads stopped, and does not open UMP. Only a successful cleanup can open the
  form. A late cleanup completion cannot open a form or clear a newer attempt.
  The native form itself is not timed out, to avoid overlapping native forms.
  UMP update errors block AdMob requests for that initialization, without gating
  Yandex startup.

The independent consent policy matches Gym and the saved pre-CAS Gym2 adapters.
Template tests check initialization order, UMP eligibility, Yandex independence,
ATT refusal and privacy cleanup. Real consent/ATT, ads and purchase behavior still
require device QA. Existing pinned consumers need an explicit migration. A template edit
never rewrites connected games automatically. Package publication/pin updates for
new template changes are a separate step.


## Game events

Extracted from Gym, Gym2 and Miner, which shipped the same mechanism under three
copies. The split:

| Owner | What |
| --- | --- |
| Game, `src/js/game-events.js` | event names, the fields of each, `schemaRevision`, which events count once per launch, patterns for fields that are not short tokens, and every emit point |
| Template, `platform/game-event-channel.js` | the `bs_` prefix, `schema_revision` on every event, value rules, Analytics name/parameter/value limits, listener isolation |
| Template, `platform/native-analytics.js` | Android/iOS-only delivery: one event at a time, no queue or retry, failures stop in the transport |

The registry is the game's only events module and imports no package, so Node
tests import it and the web build never reaches an SDK through it:

```js
// src/js/game-events.js
import { createGameEventChannel } from './platform/game-event-channel.js';

export const { emitGameEvent, subscribeGameEvents } = createGameEventChannel({
  schemaRevision: 1,
  events: { game_ready: [], level_up: ['level'], purchase_start: ['product'] },
  oncePerLaunch: ['game_ready'],
  // Fields absent here are lowercase tokens of at most 40 characters.
  valuePatterns: { product: /^[a-z0-9_.-]{1,100}$/ },
});
```

The entry module, `src/js/platform/bootstrap.js`, subscribes the transport
before it imports the game module, so no event emitted while the game loads is
lost:

```js
import { logNativeAnalytics } from './native-analytics.js';
import { subscribeGameEvents } from '../game-events.js';

subscribeGameEvents(logNativeAnalytics);
void startGame(() => import('../main.js'), revealScreen, onLoadError);
```

`emitGameEvent(name, values)` returns whether the event was published. An
undeclared name, a repeated once-per-launch event, or any declared field that is
missing, not a short token (or its declared pattern), longer than 100 characters,
or not a finite nonnegative number publishes nothing; undeclared fields are
dropped. A once-per-launch event counts only when it is actually published. A
throwing listener never reaches the game. A malformed declaration — including a
field named with a prefix Analytics reserves (`firebase_`, `google_`, `ga_`) —
throws when the module is first imported, so the game's own tests fail before a
build.

Collection and consent settings stay native and SDK-owned; neither module
enables, gates or queues on consent. Firebase supplies app version, session and
install identity; do not send a second `first_open`, `session_start`, purchase
or `ad_impression`.

User properties go through `setNativeUserProperty(key, value)` in the same
transport. The template sets two: `bridge.js` records the native ad route of the
launch as `bs_ad_provider` (`yandex` or `admob`, or a QA override), and
`platform/device-time-zone.js` records the device's IANA zone as `bs_time_zone`
when the entry module calls it before the game loads:

```js
import { recordDeviceTimeZone } from './device-time-zone.js';

recordDeviceTimeZone();
```

GA4 reports show only string parameters of app events as custom dimensions; a
number registered as a dimension reads `(not set)`. Send a categorical field —
a location, a tier, a level id — as a string, and keep numbers for metrics and
BigQuery.

When `src/js/game-events.js` or `src/js/platform/game-event-channel.js` exists,
the plugin verifier requires both template modules byte for byte, the registry
built with `createGameEventChannel` and importing no package, and in
`bootstrap.js` the subscription as a top-level statement before its first
dynamic import. The game module is imported by a single string literal, and
every local module reached from `bootstrap.js` is named by its file
(`'../main.js'`, not `'../main'` or an alias): the check does not resolve paths
the way the bundler does. Static imports run before any statement of the module,
so the dynamically imported game module must not be reachable through
`bootstrap.js`'s static imports, directly or through other local modules. The
verifier reads these files with comments and string bodies blanked; it is a
source check that runs without the game's bundler, not a parser or an
execution. That is wiring only. The game's tests own the emit conditions — a confirmed change after its
successful save, an action at the action, no duplicates, context reset — and
delivery is a device check: DebugView on Android and iOS, then the events in a
normal GA4 report or the BigQuery export. Register the game's parameters as GA4
custom definitions before the first release that sends them; registration is
not retroactive.


## AdMob/Yandex Android and iOS ad revenue collector

`template/platform/ads/ad-revenue.js` is the shared consumer-neutral collector
originally exercised in Gym and adopted unchanged in Gym2. `template/scripts/ad-revenue-test.mjs` ships its normalization suite for
consumer `scripts/`. Fresh AdMob exports include the collector, both native
adapter bindings and the required Firebase Analytics dependency. Existing
consumers adopt these changes through an explicit template migration. It collects custom revenue on Android and iOS; web does not bind native listeners. This is adapter transport, not headless runtime.
The [Console integration guide](../barsuk-studio-console/docs/analytics-workflow.md#connect-android-ad-revenue-collection-in-another-game)
owns event schema, listener mappings, native forwarding requirements and export
acceptance. Keep game IDs, releases and account state in consumer status files.

Both native adapters import the binding:

```js
import { bindAdRevenueEvents } from './ad-revenue.js';
```

After successful SDK initialization and before any preload, they bind the
matching events (including when remove-ads is owned):

```js
// native-admob.js
await bindAdRevenueEvents(AdMob, 'admob', {
  banner: BannerAdPluginEvents.AdPaid,
  interstitial: InterstitialAdPluginEvents.AdImpression,
  rewarded: RewardAdPluginEvents.AdImpression,
}, config.testMode || config.useSampleAds || config.testingDevices?.length > 0);

// native-yandex.js, after setUserConsent
await bindAdRevenueEvents(YandexAds, 'yandex', {
  banner: 'bannerImpression',
  interstitial: 'interstitialImpression',
  rewarded: 'rewardedImpression',
}, APP_CONFIG.ads.nativeTestMode);
```

When `src/js/platform/ads/ad-revenue.js` exists, the shared plugin verifier checks
its exact bytes, both JS adapter bindings, and Android/iOS Yandex forwarding for all three
formats. The native patch preserves request identity and forwards the iOS SDK
raw JSON as `impressionData`, or `null` when absent; missing revenue stays unknown. Copy `template/scripts/ad-revenue-wiring-check.mjs` into consumer scripts
and run it: it drives all six real adapter bindings through the real collector
to a fake Analytics SDK. Include it in `verify:js`. On a template update, review schema compatibility and migrate consumers
explicitly; do not silently update a consumer from another checkout. The verifier
proves source parity only, never Firebase receipt or revenue coverage. Existing
published starter pins do not acquire these local additions automatically.

## Candidate migration checks

Contract 0.3.0 adds native lifecycle source strings and bound late reward tests.
Read the current README for fixture controls and three-way template comparison.
A native release requires consumer-owned `verify:js` and `verify:native` npm
scripts; missing scripts fail the release rather than silently skipping checks.
Do not copy consent policy from another game while applying transport fixes.
Gym's owner-selected Yandex policy remains independent, without a consent form,
with `userConsent: true`; this is an explicit consumer override, not an outcome
inferred from UMP, ATT, locale, or this verifier.

## CAS native stack

Choose `--native-stack cas` with `barsuk-export-template`; keep the consumer's
`ads.nativeStack: 'cas'` in config. Set explicit `ads.cas.audience` (`children`,
`notChildren` or `undefined`) and `ads.cas.android.casId` / `ads.cas.ios.casId`.
Do not include legacy AdMob/Yandex native IDs or provider-switch storage keys.
The `admob` template selection preserves the existing two-provider routing.

Use the CAS package pins and reviewed local archive integrity in
`template/plugins-manifest.json`; the runtime baseline is the 0.6.0 source
archive pinned by full SHA. Earlier reviewed runtime revisions remain accepted
through the manifest's `acceptedPins`; CAS requires
`setAvailability` and rejects a runtime without it. Consumers retain their
existing pins until explicitly migrated. CAS telemetry requires Firebase Analytics.

CAS telemetry goes through the shared `native-analytics.js`, which forwards
events directly, without a CMP queue or a CAS completion gate. Native startup enables technical collection even when CAS
is unavailable, explicitly overriding the technical `false` persisted by older
releases. This app policy assumes no separate user-facing collection opt-out;
a consumer adding one must honor it at native startup. Collection enablement
never grants `analytics_storage`, `ad_storage`, `ad_user_data` or
`ad_personalization`. Persisted consent and regional defaults remain in force.
CAS `obtained` means completion, not permission for personalized advertising.
Native CMP/Firebase propagation must be verified separately for acceptance,
refusal, withdrawal and restart on each platform; iOS remains a device gate.
Crashlytics bootstrap diagnostics remain separate.

In AndroidManifest.xml, set `firebase_analytics_collection_enabled=true`,
`google_analytics_tcf_data_enabled=true`. For an explicitly `notChildren` CAS
audience, set `google_analytics_default_allow_ad_storage=true` and set
`google_analytics_default_allow_ad_user_data` and
`google_analytics_default_allow_ad_personalization_signals` to the string
`eu_consent_policy`. Child/unspecified audiences keep all three defaults false.
The regional policy is resolved by Firebase; do not translate CAS `obtained`
or `notRequired` into blanket runtime grants. TCF choices override manifest
defaults, including persisted refusal. UMP applies consent-mode updates for
users subject to EU regulations; other users rely on the configured defaults
([UMP consent mode](https://developers.google.com/admob/android/privacy/consent-mode)).
A global manifest denial is not a
regional policy: Firebase's TCF mapper does not update consent when
`gdprApplies=0`, so that denial can persist after a successful CAS flow.
See [Firebase consent defaults](https://developers.google.com/tag-platform/security/guides/app-consent?platform=android).
Register the consumer's Application class and call
`FirebaseAnalytics.getInstance(this).setAnalyticsCollectionEnabled(true)` from
its `onCreate`, before WebView startup, to recover persisted technical disablement.
Add `implementation "com.google.firebase:firebase-analytics:$firebaseAnalyticsVersion"`
to app/build.gradle, using the reviewed Firebase version in variables.gradle.
For iOS use the same values with uppercase equivalents in Info.plist
(`eu_consent_policy` must be a string, not a boolean):
`FIREBASE_ANALYTICS_COLLECTION_ENABLED`, `GOOGLE_ANALYTICS_TCF_DATA_ENABLED`,
`GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_STORAGE`,
`GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_USER_DATA`, and
`GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_PERSONALIZATION_SIGNALS`.
After `FirebaseApp.configure()` in AppDelegate, call
`Analytics.setAnalyticsCollectionEnabled(true)` before creating the WebView.
The verifier checks these native prerequisites and independent JS transport. Defaults and
local compilation do not prove effective consent or Firebase delivery: check
clean install, subsequent launch, refusal and revocation on Android/iOS.

Android uses the manifest's CAS Gradle plugin version, applies
`com.cleveradssolutions.gradle-plugin`, and selects `includeOptimalAds = true`
with the consumer CAS ID. iOS adds the CAS Specs source and pins
`CleverAdsSolutions-SDK/Optimal` to the manifest SDK version. Remove standalone
AdMob/Yandex Capacitor bridges and ConsentSignals registration, then sync using
the consumer workflow. Mediated Google/Yandex SDKs supplied by CAS are separate
from those removed bridges. Keep consumer Firebase/app/store IDs unchanged.

`barsuk-verify-plugins --targets android,ios` checks plugin archive bytes,
lock/installed metadata, registration, SDK pins, collector parity and legacy
bridge absence. CAS owns consent/ATT and Autoload; the game owns explicit show
policy, rewards and Remove Ads. Successful privacy changes retire old inventory
and rebuild readiness before new ads. Default builds use test ads; release
scripts require `verify:js` and `verify:native`, force production mode and inspect
the built assets before sync. Account activation, audience selection, native
privacy forms and exactly one standard Firebase `ad_impression` sender require
separate device/account acceptance. JS sends only diagnostic `bs_ad_revenue`.

For CAS iOS releases, `build-native-release.mjs ios` runs
`prepare-cas-ios.mjs` after consumer verification and before asset generation.
Export includes `native/ios/casconfig.rb`, the reviewed script 2.2 with
`OTHER_LDFLAGS` normalization for Capacitor scalar settings; preparation
copies this seed into `ios/App` only when no script is present. An existing
script must match the reviewed hash. Configuration uses the numeric literal
`ads.cas.ios.casId` from the consumer platform config, then checks completion,
CAS ID, Google Ads App ID matching the downloaded CAS settings, SKAdNetwork
entries, a nonempty JSON resource and its membership in the
App target. The vendor's 12-hour configuration cache remains in effect.
Failures stop the release before assets or sync; debug builds do not execute
this step. Updating the Ruby script requires explicit review and a new hash.
Ruby with the existing CocoaPods `xcodeproj` gem and configuration-service
connectivity are required; no executable latest script is fetched during build.

The configuration refresh may replace the iOS `GADApplicationIdentifier` with
the ID assigned by CAS in its downloaded settings. This is mediated Google SDK
configuration, not a change to the game CAS ID, bundle ID, Firebase project or
purchase products. CAS requires its assigned ID rather than a standalone AdMob
ID: https://docs.page/cleveradssolutions/docs/iOS/Manually-configure-project
