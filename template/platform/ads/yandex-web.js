// Yandex Games web ads, the portal review prompt and the portal's interface
// language.
//
// The SDK arrives as a `<script>` injected by `scripts/build-web.mjs`, so there
// is nothing to import — `window.YaGames.init()` is awaited once and its result
// is cached here, because every caller below needs the same handle.
//
// A missing `window.YaGames` is not an error: `ensureSdk` resolves to `null` and
// each caller reports the API as unavailable on its own attempt. Only
// `YaGames.init()` itself throwing is a failed initialization.
//
// This adapter deliberately imports nothing, `env.js` included: it would pull
// `@capacitor/core` in behind it, and every branch here is reachable from Node
// with a stubbed `window` (`npm run test:web-adapters`). Whether this target is
// the Yandex one at all is the bridge's question, asked before it ever calls in.
//
// The adapter has no module-scope side effect; besides the SDK handle and the
// injected dependencies it keeps only the moment the portal will take the next
// fullscreen ad. The bridge owns the shared ad lifecycles and opens every
// operation on them (`beginShow`, `beginLoad`); this file only reports what the
// SDK answered.
let deps = null;
let sdk = null;
let sdkInit = null;
// Game Ready: asked for by the bridge after the first screen, sent once.
let readyRequested = false;
let readySent = false;

// The portal limits how often a fullscreen ad shows and publishes no number. A
// call that comes too early ends at once with `onClose(false)` — after the game
// has already shown its warning countdown over nothing. The SDK has no readiness
// query, so the next interstitial counts as loaded only once the portal can be
// expected to show it: a minute after a shown ad, half a minute after a refusal.
const FULLSCREEN_GAP_AFTER_SHOWN_MS = 60_000;
const FULLSCREEN_GAP_AFTER_REFUSAL_MS = 30_000;
let fullscreenAllowedAt = 0;

// Overlapping callers share one `YaGames.init()` attempt. A rejected attempt is
// dropped so a later call may retry; an absent SDK is never cached, because its
// script may still arrive.
async function ensureSdk() {
  if (sdk || !window.YaGames?.init) return sdk;
  // Chained rather than called inline: a synchronous throw from `init()` must
  // reach the catch below only after `sdkInit` holds this attempt.
  sdkInit ??= Promise.resolve()
    .then(() => window.YaGames.init())
    .then((portal) => {
      sdk = portal;
      sendGameReady();
      return portal;
    })
    .catch((error) => {
      sdkInit = null;
      throw error;
    });
  return sdkInit;
}

// The portal's own interface language. Empty string means "no portal answer,
// keep the browser locale" — never a language. Callable before `init`, because
// the game asks for it as soon as the page is up.
export async function getPortalLanguage() {
  try {
    const portal = await ensureSdk();
    return String(portal?.environment?.i18n?.lang ?? '').trim().toLowerCase();
  } catch (error) {
    console.warn('Yandex portal language lookup failed', error);
    return '';
  }
}

// Returns whether the environment came up. Only a throwing `YaGames.init()`
// answers no; an absent SDK leaves the provider in place and is reported per
// attempt by the preloads and the show calls.
export async function init(injected) {
  deps = injected;
  let portal;
  try {
    portal = await ensureSdk();
  } catch (error) {
    console.warn('Yandex SDK init failed', error);
    return false;
  }
  deps.preloadInterstitial();
  deps.preloadRewarded();

  // Not awaited: the bridge's startup, and the portal language lookup the game
  // runs after it, must not wait on a banner status the portal may never answer.
  if (portal?.adv && !deps.isAdsRemoved()) void showStickyBanner(portal.adv);
  return true;
}

async function showStickyBanner(adv) {
  try {
    const status = await adv.getBannerAdvStatus();
    if (!status.stickyAdvIsShowing && !status.reason) {
      adv.showBannerAdv();
    }
  } catch (error) {
    console.warn('Yandex web banner init failed', error);
  }
}

export async function showInterstitial() {
  const lifecycle = deps.interstitial.captureShow();
  const portal = await ensureSdk();
  if (!lifecycle.isCurrent()) return false;
  if (typeof portal?.adv?.showFullscreenAdv !== 'function') {
    lifecycle.showFailed(new Error('Yandex fullscreen API is unavailable'));
    return false;
  }
  // Each terminal callback sets the gap before it reports, because the report
  // starts the next preload. The portal may still send `onClose` after `onError`;
  // a `wasShown` it leaves out is judged by whether this ad opened. A gap only
  // grows, so a stale callback of an earlier ad cannot cut a later one's.
  let opened = false;
  const holdFullscreen = (shown) => {
    fullscreenAllowedAt = Math.max(fullscreenAllowedAt, Date.now()
      + (shown ? FULLSCREEN_GAP_AFTER_SHOWN_MS : FULLSCREEN_GAP_AFTER_REFUSAL_MS));
  };
  await portal.adv.showFullscreenAdv({
    callbacks: {
      onOpen: () => {
        opened = true;
        lifecycle.showStarted();
      },
      onClose: (wasShown) => {
        holdFullscreen(wasShown ?? opened);
        lifecycle.showClosed();
      },
      onError: (error) => {
        holdFullscreen(opened);
        lifecycle.showFailed(error);
      },
      onOffline: () => {
        holdFullscreen(opened);
        lifecycle.showFailed(new Error('Yandex fullscreen ad offline'));
      },
    },
  });
  return true;
}

export async function showRewarded() {
  const lifecycle = deps.rewarded.captureShow();
  const portal = await ensureSdk();
  if (!lifecycle.isCurrent()) return false;
  if (typeof portal?.adv?.showRewardedVideo !== 'function') {
    lifecycle.showFailed(new Error('Yandex rewarded API is unavailable'));
    return false;
  }
  await portal.adv.showRewardedVideo({
    callbacks: {
      onOpen: () => lifecycle.showStarted(),
      onRewarded: (payload) => lifecycle.rewardEarned(payload),
      onClose: () => lifecycle.showClosed(),
      onError: (error) => lifecycle.showFailed(error),
    },
  });
  return true;
}

// Yandex moderation requires `LoadingAPI.ready()` at the moment the player can
// start (requirement 1.19.2); until then the portal keeps its own loader up. The
// bridge calls this once, after the game's first screen. If no SDK handle exists
// yet — the attempt failed, or the script is not there — the signal goes out
// with the first handle any later caller obtains. Nothing here may throw into
// the bridge or into that caller.
export async function notifyGameReady() {
  readyRequested = true;
  try {
    // One immediate retry: after a failed attempt no other caller may ever ask
    // again (a saved language skips the lookup, a failed init stops the ads).
    await ensureSdk().catch(() => ensureSdk());
  } catch (error) {
    console.warn('Yandex SDK unavailable for Game Ready; it follows the first SDK handle', error);
    return;
  }
  sendGameReady();
}

// Sends at most once, and only after the bridge asked for it.
function sendGameReady() {
  if (!readyRequested || readySent || !sdk) return;
  readySent = true;
  try {
    sdk.features?.LoadingAPI?.ready?.();
  } catch (error) {
    console.warn('Yandex LoadingAPI.ready failed', error);
  }
}

// The portal prepares the ad inside the show call, so a preload proves the API
// is reachable and waits out the portal's gap (see `fullscreenAllowedAt`). A wait
// longer than the bridge's load budget ends in `loadFailed` and the game's retry,
// which comes back here for the rest of it. The load is already open: the bridge
// owns `beginLoad`.
export function preloadInterstitial() {
  const lifecycle = deps.interstitial.captureLoad();
  void ensureSdk()
    .then((portal) => {
      if (typeof portal?.adv?.showFullscreenAdv !== 'function') {
        throw new Error('Yandex fullscreen API is unavailable');
      }
      whenFullscreenAllowed(() => lifecycle.loadSucceeded());
    })
    .catch((error) => lifecycle.loadFailed(error));
}

// Reads the gap again when the wait ends: a late `onClose` may have moved it.
function whenFullscreenAllowed(run) {
  const wait = fullscreenAllowedAt - Date.now();
  if (wait > 0) setTimeout(() => whenFullscreenAllowed(run), wait);
  else run();
}

export function preloadRewarded() {
  const lifecycle = deps.rewarded.captureLoad();
  void ensureSdk()
    .then((portal) => {
      if (typeof portal?.adv?.showRewardedVideo !== 'function') {
        throw new Error('Yandex rewarded API is unavailable');
      }
      lifecycle.loadSucceeded();
    })
    .catch((error) => lifecycle.loadFailed(error));
}

// True only when the portal actually handled the request: it said the player may
// review, and the prompt itself came back without throwing. Everything else —
// no SDK, no `feedback`, a refusal, any error — is false. On the Yandex build
// the bridge returns that answer as it is; it never opens a store link there.
export async function requestReview() {
  try {
    const portal = await ensureSdk();
    const result = await portal?.feedback?.canReview?.();
    if (result?.value) {
      await portal.feedback.requestReview();
      return true;
    }
  } catch (error) {
    console.warn('Yandex review request failed', error);
  }
  return false;
}
