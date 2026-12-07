// CrazyGames web ads and the portal's gameplay signal.
//
// The portal's SDK v3 arrives as a `<script>` injected by `scripts/build-web.mjs`,
// so there is nothing to import. It is unusable until `SDK.init()` has resolved,
// and that call is made once here and shared by every caller below. The handle
// itself is not cached: `window.CrazyGames.SDK` is read again after the shared
// start, so an SDK whose script arrives late is still found by the next call.
//
// A missing `window.CrazyGames.SDK` is not an error: `ensureSdk` resolves to
// `null` and each caller reports the API as unavailable on its own attempt. The
// same holds for the SDK's `disabled` environment (any domain that is neither
// the portal nor localhost), where every module getter throws; the SDK reports
// it only after `init()` resolves ('uninitialized' before). A failed
// `SDK.init()` is reported per attempt too, and the next attempt retries it, so
// a temporary failure never switches the ads off for the session.
//
// This adapter owns no provider state and has no module-scope side effect — the
// start-up state and the injected dependencies are all it keeps. The bridge
// decides which provider is active, owns the shared ad lifecycles and opens
// every operation on them (`beginShow`, `beginLoad`); this file only reports
// what the SDK answered. The game's callbacks never reach here.
let deps = null;
let sdkInit = null;
let sdkReady = false;
// Gameplay start: a start event leaves one pending attempt, which the first
// usable SDK consumes; a successful send happens once per page load.
let gameplayStartPending = false;
let gameplayStartSent = false;

// The usable SDK after a resolved start, or null.
function readySdk() {
  const crazySdk = window.CrazyGames?.SDK;
  if (!sdkReady || !crazySdk || crazySdk.environment === 'disabled') return null;
  return crazySdk;
}

// Overlapping callers share one `SDK.init()` attempt. A rejected attempt is
// dropped so a later call may retry; an absent SDK is never cached, because its
// script may still arrive.
async function ensureSdk() {
  if (sdkReady) return readySdk();
  const crazySdk = window.CrazyGames?.SDK;
  if (typeof crazySdk?.init !== 'function') return null;
  // Chained rather than called inline: a synchronous throw from `init()` must
  // reach the catch below only after `sdkInit` holds this attempt.
  sdkInit ??= Promise.resolve()
    .then(() => crazySdk.init())
    .then(() => {
      sdkReady = true;
      sendGameplayStart();
    })
    .catch((error) => {
      sdkInit = null;
      throw error;
    });
  await sdkInit;
  return readySdk();
}

// The page's first SDK start, made by the entry module whether or not this
// build serves ads: the gameplay signal needs a started SDK too. Never throws;
// a failed attempt is retried by the next caller.
export async function startSdk() {
  try {
    await ensureSdk();
  } catch (error) {
    console.warn('CrazyGames SDK init failed', error);
  }
}

// The portal's locale for this player (`user.systemInfo.locale`, e.g. 'en-US'),
// which CrazyGames asks games to follow over the browser's, with English when
// the portal names none. Empty string when there is no usable SDK — the caller
// then keeps its own pick.
export async function getPortalLanguage() {
  try {
    const crazySdk = await ensureSdk();
    if (!crazySdk) return '';
    return String(crazySdk.user?.systemInfo?.locale ?? '').trim().toLowerCase() || 'en';
  } catch (error) {
    console.warn('CrazyGames portal language lookup failed', error);
    return '';
  }
}

// CrazyGames requires `game.gameplayStart()` once the player reaches the game.
// The entry module calls this on the game's start event. If no usable SDK
// exists yet — the attempt failed, or the script is not there — the signal goes
// out with the first start any later caller completes. Nothing here may throw
// into that caller.
export async function notifyGameplayStart() {
  gameplayStartPending = true;
  try {
    // One immediate retry: with ads off, no other caller may ever ask again.
    await ensureSdk().catch(() => ensureSdk());
  } catch (error) {
    console.warn('CrazyGames SDK unavailable for gameplayStart; it follows the first SDK start', error);
    return;
  }
  sendGameplayStart();
}

// One attempt per start event: the attempt consumes the pending request, so
// when the SDK start completes for a waiting event, the start hook makes the
// attempt and the event's own call finds nothing left to send. A call that
// threw is not a send; the next start event attempts it again. Succeeds at most
// once per page load.
function sendGameplayStart() {
  if (!gameplayStartPending || gameplayStartSent) return;
  const crazySdk = readySdk();
  if (!crazySdk) return;
  gameplayStartPending = false;
  try {
    crazySdk.game.gameplayStart();
    gameplayStartSent = true;
  } catch (error) {
    console.warn('CrazyGames gameplayStart failed', error);
  }
}

// Never fails the provider: an SDK that is absent, disabled or failed to start
// is reported per attempt by the preloads it dispatches here and by the show
// calls, and each of those attempts retries the shared start. Only an exception
// thrown out of here reaches the bridge's catch and turns the provider off.
export function init(injected) {
  deps = injected;
  deps.preloadInterstitial();
  deps.preloadRewarded();
  return true;
}

export async function showInterstitial() {
  const lifecycle = deps.interstitial.captureShow();
  const crazySdk = await ensureSdk();
  if (!lifecycle.isCurrent()) return false;
  if (typeof crazySdk?.ad?.requestAd !== 'function') {
    lifecycle.showFailed(new Error('CrazyGames interstitial API is unavailable'));
    return false;
  }
  try {
    crazySdk.ad.requestAd('midgame', {
      adStarted: () => {
        if (!lifecycle.isCurrent()) return;
        crazySdk.game?.gameplayStop?.();
        lifecycle.showStarted();
      },
      adFinished: () => {
        if (!lifecycle.isCurrent()) return;
        crazySdk.game?.gameplayStart?.();
        lifecycle.showStarted();
        lifecycle.showClosed();
      },
      adError: (error) => {
        if (!lifecycle.isCurrent()) return;
        crazySdk.game?.gameplayStart?.();
        lifecycle.showFailed(error);
      },
    });
  } catch (error) {
    lifecycle.showFailed(error);
    return false;
  }
  return true;
}

export async function showRewarded() {
  const lifecycle = deps.rewarded.captureShow();
  const crazySdk = await ensureSdk();
  if (!lifecycle.isCurrent()) return false;
  if (typeof crazySdk?.ad?.requestAd !== 'function') {
    lifecycle.showFailed(new Error('CrazyGames rewarded API is unavailable'));
    return false;
  }
  try {
    crazySdk.ad.requestAd('rewarded', {
      adStarted: () => {
        if (!lifecycle.isCurrent()) return;
        crazySdk.game?.gameplayStop?.();
        lifecycle.showStarted();
      },
      adFinished: () => {
        // Confirmation belongs to this request even after the UI watchdog.
        // Late presentation signals must never resume a newer ad.
        if (!lifecycle.isCurrent()) {
          if (lifecycle.rewardConfirmationBound) lifecycle.rewardEarned();
          return;
        }
        crazySdk.game?.gameplayStart?.();
        lifecycle.showStarted();
        lifecycle.rewardEarned();
        lifecycle.showClosed();
      },
      adError: (error) => {
        if (!lifecycle.isCurrent()) return;
        crazySdk.game?.gameplayStart?.();
        lifecycle.showFailed(error);
      },
    });
  } catch (error) {
    lifecycle.showFailed(error);
    return false;
  }
  return true;
}

// There is nothing to prepare — the portal fetches the ad inside `requestAd` —
// so a preload only reports whether the started SDK is there to be called. The
// load is already open by the time these run: the bridge owns `beginLoad`.
export function preloadInterstitial() {
  const lifecycle = deps.interstitial.captureLoad();
  void ensureSdk()
    .then((crazySdk) => {
      if (typeof crazySdk?.ad?.requestAd !== 'function') {
        throw new Error('CrazyGames interstitial API is unavailable');
      }
      lifecycle.loadSucceeded();
    })
    .catch((error) => lifecycle.loadFailed(error));
}

export function preloadRewarded() {
  const lifecycle = deps.rewarded.captureLoad();
  void ensureSdk()
    .then((crazySdk) => {
      if (typeof crazySdk?.ad?.requestAd !== 'function') {
        throw new Error('CrazyGames rewarded API is unavailable');
      }
      lifecycle.loadSucceeded();
    })
    .catch((error) => lifecycle.loadFailed(error));
}
