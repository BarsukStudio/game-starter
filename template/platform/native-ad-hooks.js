// Optional hooks into the native ad startup, for a game that needs more than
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
export const nativeAdHooks = {
  resolveNativeAdProvider: null,
  onAdMobReady: null,
};
