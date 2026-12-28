# @barsuk/game-starter

The versioned platform contract and the starter template shared by Barsuk Studio
games. Plain ES modules, no build step, no dependencies.

**Status: pre-alpha.** The contract manifest and its conformance suite are
canonical. `template/` carries two trees cut from Muscle Clicker — `platform/`,
the transport layer a game bundles, and `scripts/`, the build, sync and release
scripts it runs under Node — plus `schemas/`, which states what a consumer's two
config files must provide and is imported from this package rather than copied.

Current contract: **0.8.0**; package: **0.1.0-alpha.62**.
Alpha.58 lets a Swift Package Manager game adopt Meta App Events: the manifest
gains the reviewed `metaAppEvents.iosSpmVersion`, and the verifier requires it
as the resolved version and as an exact package reference, and rejects an empty
client token resource on Android. A game that declares
`@capacitor-firebase/remote-config` now has that plugin's pin and native
registration checked, and a `SceneDelegate` that would bypass the
ConsentSignals registration fails. Template files and the contract are
unchanged.
Alpha.57 sends ad revenue and purchases to Meta App Events for value
optimization. `native-ad-hooks.js` gains `onAdRevenue`, which the revenue
collector calls for production impressions with revenue above zero, and
`onPurchase`, which the purchase adapter calls once for a purchase ordered in
this launch after the store confirmed its finish, at the order's offer price;
App Store sandbox purchases, restores and replays never reach it. The Meta
module adds `logMetaAdRevenue` and `logMetaPurchase` for those hooks, and the
verifier requires a Meta game to set both (PLUGINS.md §3a). The controller API
and the contract are unchanged.
Alpha.56 takes the portal and native-routing work Muscle Clicker carried as
template divergences. The Yandex Games adapter shares one `YaGames.init()`,
sends Game Ready (`LoadingAPI.ready()`) once the game's `firstScreenReady`
fulfills (a Yandex build must pass it), starts the sticky banner without
holding startup, and counts the next interstitial as loaded only 60 s after an
ad that opened and 30 s after a call that ended without opening. The
CrazyGames adapter moves to SDK v3 with one shared `SDK.init()`,
`notifyGameplayStart()`, the portal language, no banner and the build's
`runtimeTarget.ads` switch; the entry module starts the SDK for the gameplay
signal. On both portal builds the store links do not navigate. A new
`platform/native-ad-hooks.js`, which the bridge imports, lets the game's
platform entry route the native network (`resolveNativeAdProvider`; the locale
route stays the default and the fallback) and start SDKs after a ready AdMob
start (`onAdMobReady`); Meta App Events now starts through it (PLUGINS.md §3a).
The controller API and the contract are unchanged. Games that build only the
generic target see no portal change; a game that updates its CrazyGames copies
must add the gameplay-start subscription, and either portal build needs a check
on the portal.
Alpha.40 pins the Meta Audience Network bidding adapter (Android and iOS
6.22.1.0, matching the pinned Google Mobile Ads SDKs). PLUGINS.md describes the
setup: one Gradle line, one pod, a localhost-only cleartext exception for Meta's
media cache, and Meta's SKAdNetwork IDs. No code is added. When a game declares
the adapter, the verifier checks all of it, including a line that build.config
still declares but the generated Gradle file lost. The contract is unchanged.
Alpha.39 fixes two gaps in the opt-in Meta App Events module. On Android it now
logs the launch event (`fb_mobile_activate_app`) after starting the SDK, since
facebook-core drops its own while automatic logging is off; iOS already sent it.
PLUGINS.md §3a now starts Meta only after an AdMob startup or recovery that
returned ready, so the UMP flow and the iOS tracking prompt have run in that
launch. The contract is unchanged.
Alpha.38 (contract 0.8.0) lets a game hold native ad startup for its first
screen. `initializePlatformServices` accepts an optional `firstScreenReady`
thenable; on a native build no ad SDK starts and the initializer does not
resolve before it settles (a rejection still starts ads), while portal builds and
games that omit it start at once, as before. Purchases are not held. A refused
second fullscreen format now reports no failure callback. The AdMob adapter
re-checks UMP `canRequestAds` on every request and show, and the bridge refuses a
second AdMob presentation, both taken from Gym2. New `barsuk-verify-template`
fails on copied template files that differ from the pinned template without a
reviewed entry in the game's `template-divergence.json`.
Alpha.37 adds opt-in Meta App Events for paid acquisition in the AdMob/Yandex
variant: `platform/meta-app-events.js` starts Meta's SDK only after UMP consent
(outside GDPR, or under GDPR with storage purpose 1 and Additional Consent for
Meta, provider 89), `consent-signals.js` exports `hasMetaConsent`, the plugin
manifest gains a `metaAppEvents` section, and the plugin verifier checks the
gated native setup when the dependency is declared or with `--meta`. Setup is in
PLUGINS.md §3a. Gym is the first consumer. The contract is unchanged.
Alpha.36 makes the ad test flag readable in GA4 reports and records two user
properties. GA4 shows only string parameters of app events as custom
dimensions, so the numeric `test_ads` read `(not set)` there; ad revenue and
banner events now also carry `ad_mode` (`production` or `test`; the CAS variant
adds `unknown`), and `test_ads` stays for BigQuery collectors.
`platform/native-analytics.js` exports `setNativeUserProperty`; `bridge.js`
records the native ad route of each launch as `bs_ad_provider`, and the new
`platform/device-time-zone.js`, extracted from Gym and Gym2, records
`bs_time_zone` when `bootstrap.js` calls it. Register `ad_mode`,
`bs_ad_provider` and `bs_time_zone` in each game's GA4 property before the
release that sends them. Consumers migrate explicitly. The contract is
unchanged.
Alpha.33 lets `barsuk-verify-web-compat` accept a feature test whose string is
a template without substitutions: a minified Vite 8 bundle writes
`typeof x == \`function\``, and the check reported those guarded calls as
unguarded. A template with a substitution still proves nothing. The contract is
unchanged.
Alpha.32 moves the game-event transport into the template, extracted from Gym,
Gym2 and Miner. `platform/game-event-channel.js` publishes the events a game
declares in its own `src/js/game-events.js` and owns the shared rules: the `bs_`
prefix, `schema_revision`, value rules, Analytics limits and listener isolation.
`platform/native-analytics.js`, formerly CAS-only, is now the transport for both
native stacks. Event names, fields and emit points stay with the game. The plugin
verifier checks both modules byte for byte and the entry module's subscription
before the game loads; see [PLUGINS.md](PLUGINS.md#game-events). Consumers
migrate explicitly. The contract is unchanged.
Alpha.31 widens the plugin verifier's Performance check, which in alpha.30
missed a direct SDK dependency, `firebasePerfVersion`, the generated Gradle
dependency and settings, and collection settings. It now checks each file that
owns a Performance setting — npm manifests, the root, app, variables and
generated Gradle files, both Android manifests, the Podfile (both pods),
Podfile.lock, both plugin registrations and `Info.plist` — ignores comments, and
names the file and the leftover it found. This is a source check of those
configurations; it does not prove a built artifact is free of the SDK. The
verifier now reads `android/capacitor.settings.gradle`. The contract is
unchanged.
Alpha.30 removes Firebase Performance from the platform. Its data went unread,
and removing an optional SDK lets its effect on ANRs be measured. The template's
`diagnostics.js` keeps Crashlytics — error reports and the `game_stage` key — and
drops the `js_bootstrap` trace; `finishBootstrapTrace` is renamed
`markSplashHidden`, since it now only moves `game_stage` to `splash_hidden`.
`testing/native-ads.mjs` no longer exports a `FirebasePerformance` stand-in.
The plugin verifier rejects the Performance setup it checks. A consumer
removes the npm package, the `perf-plugin` classpath, the `firebase-perf` Gradle
plugin, `firebasePerfVersion`, Performance collection settings in
`AndroidManifest.xml` and `Info.plist`, then syncs both platforms and reinstalls
pods. The contract is unchanged.
Alpha.29 accepts the runtime 0.5.0 source revision, which adds
`rewarded-request-context`, and removes the template's own copy of that
coordinator: a game now imports it from the runtime and keeps its placements and
amounts. The runtime version requires `createRequestId` and reports a throwing
handler through `onWarn`. The contract is unchanged.
Alpha.28 accepts the published runtime 0.4.0 source revision in native plugin
verification, which adds `purchase-ledger`. It also drops the unused
`recordConsentSignalsError` from the template's consent telemetry and lists the
GA4 custom dimensions to register before a game's first release. The contract
is unchanged.
Alpha.27 adds `barsuk-verify-web-compat`, which parses a built bundle with the
game's own Vite 8+ and fails on a call to a listed browser API newer than Chrome
80 outside a positive feature test of that callee. Both template native release
scripts run it from the installed starter. The contract is unchanged.
Alpha.26 also requires the setting a device build falls back to — `[arch=*]`,
else plain `OTHER_LDFLAGS` — to exist with the flag, so a flag kept only in a
single-architecture variant no longer passes.
Alpha.25 closes a gap in the SwiftUICore check: every linker-flag variant a
device build can resolve to (`OTHER_LDFLAGS`, `[arch=*]`, device-SDK conditions)
must weak-link it, because a conditional setting replaces the plain one; only a
simulator-only variant is exempt. The contract is unchanged.
Contract 0.7 documents that `finishPurchaseTransaction` resolves only on the
store's settlement, never on dispatch; a rejection means settlement was not
confirmed, so the delivery record stays and nothing is granted again. Two
native-store cases check it: a dispatched finish stays open until the store
settles it, and one the store never settles ends as a rejection. Native-store
fixtures now need `store.settleFinished(productId)`, the store's own report that
the most recently finished transaction for that product is closed. It also adds
the cases that a rewarded ad ended without a confirmed reward pays nothing —
by watchdog, through a bound callback, and, in both native environments, by the
provider's own dismissal on the legacy and bound paths. Native fixtures now need
`ads.rewarded.dismiss()`; `testing/native-ads.mjs` provides it. Alpha.24
also lets the template's production-ads release gate read the config markers in
both the declared and the bundler-inlined form, retries a template Yandex banner
whose load failed (the SDK refreshes only a loaded banner), and makes the plugin
verifier require `-weak_framework SwiftUICore` in every iOS App configuration.
Native plugin verification also accepts the published runtime 0.3.0 source
revision, which adds `purchase-restore-session`.
Alpha.23 accepts the published runtime 0.2.2 source revision in native plugin
verification. Exact accepted pins remain owned by `template/plugins-manifest.json`;
other SDK, revenue and native registration checks are unchanged.
Contract 0.6 defines refusal semantics in `contract/manifest.js` and runs the same
ad cases in `portal-ads`, `native-admob-ads` and `native-yandex-ads`. Native fixtures
must retain the real controller and adapters; `testing/native-ads.mjs` provides
optional SDK stand-ins shared by consumers. Native cases also check exclusion of
both fullscreen formats through JS timeout until the native terminal event.
The template includes Yandex recovery without provider fallback, Yandex banner
telemetry, privacy telemetry and AdMob cross-format presentation exclusion.
AdMob/Yandex custom revenue collection supports Android and iOS; the reviewed
plugin archive forwards nullable Yandex iOS impression data for all three ad formats.
Contract 0.5 adds the synchronous, side-effect-free `describePurchaseTransaction(handle)`
method. Its plain `{ productId, transactionId, pending }` result identifies delivery
without exposing SDK fields or verifying/finishing the transaction. Missing identity
is an empty string; an absent handle returns empty IDs and `pending: false`.
Ad conformance waits one event-loop turn after driven SDK outcomes, so synchronous
and Promise-delivered callbacks meet the same assertions.
Contract 0.4 permits privacy inventory refresh without a WebView reload; old-choice
ads must always be retired. Contract 0.3 added optional ad-availability callbacks, request-bound late reward
confirmation, and independent native lifecycle source identities. Consumer fixtures
must expose `controls.lifecycle.appState(bool)`, `pause()` and `resume()` in
`native-store`. Run the canonical suite against the real controller before repinning.
Consumer rollout and device evidence live in each game's status document.

## The layer this owns

```
game        gameplay, engine, economy, UI, saves, ids, placement policy
   |
versioned platform contract     <- this repository
   |                               createPlatformController + capabilities
environment adapters               + machine-checked conformance
   |                               Capacitor / AdMob / Yandex / purchases / portals
@barsuk/game-runtime            headless logic only: no SDK, no window, no storage
```

The contract is the method list, the callback bags, the arguments, the terminal
outcomes, a version, and a conformance suite. It is checked by a machine, because
a copied file with a version constant in it is not protected from drift by the
constant.

The implementation behind the contract — the local `platform/` directory, the
adapters, the SDK wiring — may be copied into each game and may diverge. The
required *result* may not.

## Contents

| Path | What it is |
| --- | --- |
| `contract/manifest.js` | the canonical method list, capability groups, callback bags and `CONTRACT_VERSION` |
| `contract/runner.mjs` | runs the cases against a consumer's real controller: redirection, per-case isolation, skips |
| `contract/fixtures-schema.js` | what a consumer must supply, and what it may never substitute |
| `contract/cases/` | the canonical cases — surface, startup, ads, purchases, lifecycle and links |
| `contract/plain-data.js` | whether a value is something a game could have written down itself |
| `fixtures/`, `test/` | miniature consumers, the seam stand-ins the template's own suites run against, and the tests |
| `LEGACY_AUDIT_PROMPT.md` | read-only inventory workflow for already published legacy games |

A consumer supplies fixtures — the environment, the SDKs, the external events —
and the runner imports that consumer's real `createPlatformController()`. It may
not supply a controller or the module composing one; the schema refuses a fixture
that tries, however the substitution is dressed up.

A case that does not apply to a consumer is skipped rather than failed: a game
that sells nothing is not in breach of a purchase contract.

## Plugin setup

[PLUGINS.md](PLUGINS.md) is the installation and verification recipe for new
consumers, including optional Firebase diagnostics. It distinguishes package
requirements from runtime feature flags and local checks from device acceptance.

## Install

A game vendors the starter as an archive of one commit, named by its full SHA,
and pins it as a devDependency:

```json
"devDependencies": {
  "@barsuk/game-starter": "file:vendor/game-starter-<full-sha>.tgz"
}
```

Build the archive from a clone of this repository and commit it with the game:

```bash
git archive --format=tar.gz --prefix=package/ <full-sha> \
  LICENSE PLUGINS.md contract package.json template testing tools \
  > /path/to/game/vendor/game-starter-<full-sha>.tgz
```

This command reproduced the archives Gym, Gym 2 and Miner carry byte for byte
(git 2.47). A local archive lets a starter candidate be installed and verified in
a game before its commit may be pushed; the lockfile records an sha512
`integrity` for it, as it does for a URL.

`@barsuk/game-runtime` stays a GitHub archive URL pinned by full SHA, in
`dependencies`:

```json
"@barsuk/game-runtime": "https://github.com/BarsukStudio/game-runtime/archive/<full-sha>.tar.gz"
```

Not `github:owner/repo#sha`: that is recorded in the lockfile as `git+ssh://`, so
the install needs git and leans on the machine's ssh-to-https fallback, and npm
skips the integrity check for a git dependency. The runtime revisions the plugin
verifier accepts are listed in `template/plugins-manifest.json`.

Nothing in a shipped bundle may import the starter — consumers assert that in
their own contract tests.

## Updating a consumer

Preserve the previous installed starter package before installing a candidate
(for example, unpack the game's current `vendor/game-starter-<sha>.tgz`). Build
the candidate's archive as in [Install](#install), point the devDependency at it
and run `npm install`, so `package-lock.json` records its integrity. When the
candidate's `template/plugins-manifest.json` names a new reviewed archive under
`template/vendor/`, copy it into the game's `vendor/` and repin it the same way.
Run `barsuk-compare-template --root /path/to/game --baseline /path/to/previous-starter`.
Pass `--native-stack cas` for a CAS consumer; comparison uses the selected overlay.
The report distinguishes unchanged files, consumer-only changes, template updates,
and files changed on both sides. It never overwrites game policy or native settings.
Review `review-both` files and missing optional modules explicitly; copying the
whole platform tree is not an update strategy. Native patch changes travel with
their adapters and regression tests.

After the update, `barsuk-verify-template --root /path/to/game` must pass (AdMob
consumers). It fails on any copied file that differs from the pinned template
unless `template-divergence.json` records a reason and the sha256 of both sides,
so an edit to either side needs a fresh review. The failure prints the hashes.

Runtime 0.2.2 adds SDK inventory availability without resetting presentations or
rewards. Runtime 0.2.1 fixes confirmation deadlines and dispatch-attempt identity in
`purchase-finish`. Published consumers keep their existing exact SHA until an
explicit release and migration; do not fabricate a future SHA or a device pass.

The native release script requires consumer `verify:js` and `verify:native --
<ios|android>` scripts. They must fail before build/sync if a mandatory check fails.
Local development builds remain independent of this release gate.

Reward placements are consumer-owned values. The template coordinator accepts an
opaque placement and snapshotted payload. Pass its `captureReward()` callback to
`showRewardedAd(callback)`; late confirmation may pay that original request after
UI finalization. Call `invalidate()` after a successful progress reset.
`onAdUnavailable({format, reason: 'unresolved-presentation'})` and `onAdAvailable()`
report native presentation availability; they never authorize a second concurrent
native show. SDK-specific request identities and patch policy live in [PLUGINS.md](PLUGINS.md).

## Rules

The full contract for contributors is in `AGENTS.md`. The short version:

- No game is identifiable in here — no ids, no keys, no marker globals, no UI.
- Canonical cases run against the consumer's real `createPlatformController()`,
  never against an SDK.
- Product meaning is not the contract.
- `CONTRACT_VERSION` and the package version are separate fields on purpose.

## Licence

MIT.

## Native advertising variants

Select the native stack explicitly when creating a project:

```bash
barsuk-export-template --native-stack cas --cas-archive /path/to/reviewed-plugin.tgz --out /path/to/empty-seed
# Or --native-stack admob for the existing AdMob/Yandex routing.
```

Both variants share this package and canonical contract. CAS overlays the provider
bridge, revenue/consent telemetry and release scripts; portals, purchases, runtime
and shell stay shared. The export omits the other native stack and its patches.
Consumer config sets `ads.nativeStack` to the same selection. Existing consumers
without that field retain the AdMob/Yandex schema. Export refuses nonempty output.

The seed needs consumer config/debug/build seams, npm pins from
`template/plugins-manifest.json`, native configuration from [PLUGINS.md](PLUGINS.md),
and consumer `verify:js` / `verify:native` release gates. It does not install SDKs,
sync native projects or overwrite existing game policy. The CAS overlay was
extracted from Gym2; device and account acceptance stays consumer-owned.

Both advertising variants include Firebase Analytics revenue binding. Starter
tests execute the freshly exported AdMob wiring check and the CAS Android release
preflight/sync script with external native commands mocked. They verify the
exported code path; native builds and device delivery remain separate checks.

When Ruby and `xcodeproj` are available, the iOS preparation tests also execute
the exported wrapper against real temporary Xcode projects. Same-path CAS JSON
references are collapsed after configuration refresh; distinct configuration
files stop preparation. Repeated preparation preserves linker flags and resources.

## Portfolio check

From a trusted checkout, run `node tools/portfolio.mjs /path/to/games --contracts`
to compare local pins, reviewed purchase archives, native wiring, recorded
template exceptions and conformance across installed games. Omit `--contracts`
for just the pin and configuration checks. This runs each game's local tools.
It neither installs packages nor reads store or provider settings.
