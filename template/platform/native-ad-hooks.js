// Optional hooks into native ads and purchases, for a game that needs more than
// the template's defaults. The game's platform entry (its bootstrap module) sets
// them before the game module loads; the bridge reads them when ads start. The
// game module itself never sees them: it reaches the platform only through
// `createPlatformController()`.
//
// - `resolveNativeAdProvider(locale)`: routes the native network, answering
//   `{ provider: 'admob' | 'yandex' | 'off', source, remoteConfigKey? }`. The QA
//   override still wins; without a hook, or when it fails, the `ru*` locale
//   route applies. A game that sets it also gets `bs_ad_provider_source`.
// - `onAdMobReady()`: runs, not awaited, after each AdMob start or recovery that
//   returned ready, for SDKs that must follow UMP and the iOS tracking prompt
//   (Meta App Events: PLUGINS.md §3a).
// - `onAdRevenue({ provider, format, amount, currency })`: runs, not awaited,
//   for each production impression whose network reported revenue above zero,
//   in the network's own currency. Test ads and zero or unknown values never
//   reach it.
// - `onPurchase({ productId, amount, currency })`: runs, not awaited, once for a
//   purchase the player ordered in this launch, after the store confirmed its
//   finish, at the offer price the order was placed at. A restore, a replay, an
//   App Store sandbox transaction and a purchase made outside this launch never
//   reach it.
// Both are signals for a measurement SDK, not a source of truth: a hook that
// throws is logged and nothing retries it.
export const nativeAdHooks = {
  resolveNativeAdProvider: null,
  onAdMobReady: null,
  onAdRevenue: null,
  onPurchase: null,
};
