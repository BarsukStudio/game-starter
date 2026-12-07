// Moved from Muscle Clicker's scripts/web-ad-adapter-test.mjs with the two portal
// adapters (alpha.56). The bridge-level Game Ready and CrazyGames start scenarios
// stay in that game's suite: they drive its build targets and entry module.
// The web ad adapters, executed against a fake portal SDK.
//
// Everything else in `scripts/` proves wiring by reading source text. That is
// worth something for code nobody can run headlessly — the native SDKs — but it
// is not proof of behaviour, and step 2 moves the portal branches into their
// own files where the callback order is the whole content. These adapters do
// run under Node: they hold no provider state, import no SDK and reach the
// portal only through globals, so a stub is enough to drive every branch.
//
// Opening an operation on a lifecycle stays with the bridge, so the fake below
// deliberately has no `beginLoad` and no `beginShow`: an adapter reaching for
// one fails here instead of quietly taking over half the state machine.
//
// What this file does NOT prove: that the real portal ever calls these
// callbacks, in this order, or at all. That is the portal's contract, and it is
// checked against the live SDK, not here.
//
// The Yandex Game Ready case drives the real bridge, so it redirects `env.js`
// and `config.js` with `module.registerHooks()`: **requires Node >= 22.15**.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock } from 'node:test';

// The adapters read `window` at call time, so the stub has to exist before a
// module is imported.
globalThis.window = {};

// Both portal adapters keep their SDK start-up state for the lifetime of the
// module, which is the behaviour under test — so a scenario that needs a fresh
// start asks for a fresh module instead. A query string is enough to defeat the
// ESM cache, and it keeps the reset out of the adapters' own API.
let crazyInstances = 0;
const freshCrazy = () => import(`../template/platform/ads/crazygames-web.js?i=${crazyInstances++}`);
let yandexInstances = 0;
const freshYandex = () => import(`../template/platform/ads/yandex-web.js?i=${yandexInstances++}`);

// One recorder for both lifecycles and both portal side effects: the order
// across them is exactly what is under test, so they share a log.
function createHarness({ adsRemoved = false, isCurrent = () => true } = {}) {
    const log = [];
    const lifecycle = (name) => ({
        captureLoad() { return this; },
        captureShow() { return this; },
        isCurrent,
        loadSucceeded: () => log.push(`${name}.loadSucceeded`),
        loadFailed: (error) => log.push(`${name}.loadFailed:${error.message}`),
        showStarted: () => log.push(`${name}.showStarted`),
        showClosed: () => log.push(`${name}.showClosed`),
        showFailed: (error) => log.push(`${name}.showFailed:${error.message}`),
        rewardEarned: () => log.push(`${name}.rewardEarned`),
    });
    return {
        log,
        deps: {
            interstitial: lifecycle('interstitial'),
            rewarded: lifecycle('rewarded'),
            isAdsRemoved: () => adsRemoved,
            preloadInterstitial: () => log.push('deps.preloadInterstitial'),
            preloadRewarded: () => log.push('deps.preloadRewarded'),
        },
    };
}

// The failure paths below warn on purpose. Swallow that noise so a passing run
// stays silent and anything else printed is worth reading.
async function withoutWarnings(run) {
    const warn = console.warn;
    console.warn = () => { };
    try {
        return await run();
    } finally {
        console.warn = warn;
    }
}

// Lets every queued promise reaction run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// ===========================================================================
// CrazyGames web (SDK v3)
// ===========================================================================

// A portal SDK that hands back the ad callbacks instead of calling them, so each
// terminal event can be fired by hand in the order under test. `init` counts its
// calls, because sharing one start is a contract: the SDK is unusable before it.
function installFakeSdk({
    // 'local' | 'crazygames' | 'disabled'. Disabled behaves like the real SDK
    // off-portal: init resolves, and every module getter throws.
    environment = 'local',
    // How many first `init()` calls reject before the SDK comes up.
    initFailures = 0,
    // How many first `init()` calls throw synchronously instead.
    initSyncThrows = 0,
    // An `init()` whose promise the case resolves by hand.
    deferInit = false,
    requestAdThrows = false,
    // The portal locale `user.systemInfo` reports.
    locale = 'pt-BR',
} = {}) {
    const calls = { init: 0, requestAd: [], requestBanner: [], gameplayStart: 0, gameplayStartThrows: false, gameplayStartThrown: 0, log: [] };
    let releaseInit = null;
    const modules = {
        ad: {
            requestAd: (placement, callbacks) => {
                if (requestAdThrows) throw new Error('requestAd threw');
                calls.requestAd.push({ placement, callbacks });
            },
        },
        banner: {
            requestBanner: (options, callback) => {
                calls.requestBanner.push({ options, callback });
            },
        },
        user: { systemInfo: { locale } },
        game: {
            gameplayStop: () => calls.log.push('gameplayStop'),
            gameplayStart: () => {
                // Flipped by the case: a portal call that keeps throwing for a while.
                if (calls.gameplayStartThrows) {
                    calls.gameplayStartThrown += 1;
                    throw new Error('gameplayStart threw');
                }
                calls.gameplayStart += 1;
                calls.log.push('gameplayStart');
            },
        },
    };
    const sdk = {
        environment,
        init() {
            calls.init += 1;
            if (calls.init <= initSyncThrows) throw new Error('init threw');
            if (calls.init <= initFailures) return Promise.reject(new Error('portal unreachable'));
            if (deferInit) return new Promise((resolve) => { releaseInit = resolve; });
            return Promise.resolve();
        },
    };
    for (const name of Object.keys(modules)) {
        Object.defineProperty(sdk, name, {
            get() {
                if (environment === 'disabled') throw new Error(`sdkDisabled: ${name}`);
                return modules[name];
            },
        });
    }
    globalThis.window.CrazyGames = { SDK: sdk };
    calls.releaseInit = () => releaseInit?.();
    return calls;
}

function removeFakeSdk() {
    delete globalThis.window.CrazyGames;
}

// --- interstitial: the SDK is started first, then the midgame callback order -
{
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    const sdk = installFakeSdk();
    sdk.log = log;
    assert.equal(crazyGames.init(deps), true);
    log.length = 0;

    assert.equal(await crazyGames.showInterstitial(), true, 'an available SDK must accept the show');
    assert.equal(sdk.init, 1, 'SDK.init() must be awaited before the ad is requested');
    assert.equal(sdk.requestAd.length, 1);
    assert.equal(sdk.requestAd[0].placement, 'midgame', 'interstitials use the midgame placement');
    assert.deepEqual(log, [], 'requesting the ad must not settle the lifecycle on its own');

    sdk.requestAd[0].callbacks.adStarted();
    sdk.requestAd[0].callbacks.adFinished();
    assert.deepEqual(
        log,
        [
            'gameplayStop',
            'interstitial.showStarted',
            'gameplayStart',
            'interstitial.showStarted',
            'interstitial.showClosed',
        ],
        'the portal must stop gameplay on start and restart it before closing the show'
    );
    assert.equal(sdk.init, 1, 'the show must reuse the started SDK');
}

// --- rewarded: callback order, reward before close --------------------------
{
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    const sdk = installFakeSdk();
    sdk.log = log;
    await crazyGames.init(deps);
    log.length = 0;

    assert.equal(await crazyGames.showRewarded(), true);
    assert.equal(sdk.requestAd[0].placement, 'rewarded', 'rewarded ads use the rewarded placement');

    sdk.requestAd[0].callbacks.adStarted();
    sdk.requestAd[0].callbacks.adFinished();
    assert.deepEqual(
        log,
        [
            'gameplayStop',
            'rewarded.showStarted',
            'gameplayStart',
            'rewarded.showStarted',
            'rewarded.rewardEarned',
            'rewarded.showClosed',
        ],
        'the reward must be granted before the show closes, or the lifecycle refuses it'
    );
}

// --- an ad error restarts gameplay and fails the show -----------------------
{
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    const sdk = installFakeSdk();
    sdk.log = log;
    await crazyGames.init(deps);
    log.length = 0;

    await crazyGames.showRewarded();
    sdk.requestAd[0].callbacks.adError(new Error('no fill'));
    assert.deepEqual(
        log,
        ['gameplayStart', 'rewarded.showFailed:no fill'],
        'an error must hand gameplay back before reporting the failure'
    );
}

// --- a throwing requestAd ends the show as failed ---------------------------
{
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    installFakeSdk({ requestAdThrows: true });
    await crazyGames.init(deps);
    log.length = 0;

    assert.equal(await crazyGames.showInterstitial(), false);
    assert.equal(await crazyGames.showRewarded(), false);
    assert.deepEqual(log, [
        'interstitial.showFailed:requestAd threw',
        'rewarded.showFailed:requestAd threw',
    ], 'a throwing requestAd must reach the lifecycle as a failed show');
}

// --- a show that is no longer current after the SDK start does nothing ------
{
    const crazyGames = await freshCrazy();
    let current = true;
    const { log, deps } = createHarness({ isCurrent: () => current });
    const sdk = installFakeSdk({ deferInit: true });
    const started = crazyGames.init(deps);
    const shown = crazyGames.showRewarded();
    current = false;
    await settle();
    sdk.releaseInit();
    assert.equal(await shown, false, 'a superseded attempt must not request an ad');
    await started;
    assert.equal(sdk.requestAd.length, 0);
    assert.deepEqual(
        log.filter((entry) => entry.startsWith('rewarded.')),
        [],
        'and must not report on the newer attempt',
    );
}

// --- no SDK: every entry point reports, init still succeeds -----------------
{
    const crazyGames = await freshCrazy();
    removeFakeSdk();
    const { log, deps } = createHarness();

    assert.equal(await crazyGames.init(deps), true, 'a missing SDK is not a failed initialization');
    assert.deepEqual(
        log,
        ['deps.preloadInterstitial', 'deps.preloadRewarded'],
        'init must dispatch both preloads through the bridge'
    );

    log.length = 0;
    assert.equal(await crazyGames.showInterstitial(), false);
    assert.equal(await crazyGames.showRewarded(), false);
    crazyGames.preloadInterstitial();
    crazyGames.preloadRewarded();
    await settle();
    assert.deepEqual(log, [
        'interstitial.showFailed:CrazyGames interstitial API is unavailable',
        'rewarded.showFailed:CrazyGames rewarded API is unavailable',
        'interstitial.loadFailed:CrazyGames interstitial API is unavailable',
        'rewarded.loadFailed:CrazyGames rewarded API is unavailable',
    ], 'a missing SDK must be reported per attempt, never silently');
    assert.equal(await crazyGames.notifyGameplayStart(), undefined, 'no SDK means nothing to tell, not a throw');

    // An absent SDK is never cached: its script may still arrive.
    const sdk = installFakeSdk();
    await crazyGames.startSdk();
    assert.equal(sdk.init, 1, 'an SDK that arrives later must still be started');
    assert.equal(sdk.gameplayStart, 1, 'and receive the gameplay start that was asked for earlier');
}

// --- an available SDK reports the load as succeeded -------------------------
{
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    installFakeSdk();
    await crazyGames.init(deps);
    log.length = 0;

    crazyGames.preloadInterstitial();
    crazyGames.preloadRewarded();
    await settle();
    assert.deepEqual(
        log,
        ['interstitial.loadSucceeded', 'rewarded.loadSucceeded'],
        'there is nothing to fetch, so a started SDK is the whole load'
    );
}

// --- no banner, ever --------------------------------------------------------
for (const adsRemoved of [false, true]) {
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness({ adsRemoved });
    const sdk = installFakeSdk();
    assert.equal(await crazyGames.init(deps), true);
    assert.equal(sdk.requestBanner.length, 0, 'banners are forbidden during gameplay; init requests none');
    assert.deepEqual(log, ['deps.preloadInterstitial', 'deps.preloadRewarded']);
}

// --- one SDK.init() shared by overlapping callers ---------------------------
{
    const crazyGames = await freshCrazy();
    const { deps } = createHarness();
    const sdk = installFakeSdk({ deferInit: true });
    const pending = [
        crazyGames.startSdk(),
        crazyGames.init(deps),
        crazyGames.notifyGameplayStart(),
        crazyGames.showInterstitial(),
    ];
    crazyGames.preloadRewarded();
    await settle();
    assert.equal(sdk.init, 1, 'overlapping SDK users must share one SDK.init() call');
    assert.equal(sdk.requestAd.length, 0, 'nothing may reach the SDK before it is initialized');
    assert.equal(sdk.gameplayStart, 0, 'nor the gameplay signal');
    sdk.releaseInit();
    const [, ready, , shown] = await Promise.all(pending);
    assert.equal(ready, true);
    assert.equal(shown, true);
    assert.equal(sdk.requestAd.length, 1);
    assert.equal(sdk.init, 1);
}

// --- the disabled environment is "no SDK", not a failure ---------------------
{
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    const sdk = installFakeSdk({ environment: 'disabled' });
    assert.equal(await crazyGames.init(deps), true, 'a disabled SDK is not a failed initialization');
    log.length = 0;
    assert.equal(await crazyGames.showInterstitial(), false);
    assert.equal(await crazyGames.showRewarded(), false);
    crazyGames.preloadInterstitial();
    await settle();
    assert.deepEqual(log, [
        'interstitial.showFailed:CrazyGames interstitial API is unavailable',
        'rewarded.showFailed:CrazyGames rewarded API is unavailable',
        'interstitial.loadFailed:CrazyGames interstitial API is unavailable',
    ], 'its modules throw, so they must never be touched');
    assert.equal(await crazyGames.notifyGameplayStart(), undefined, 'the gameplay signal must not throw there');
    assert.equal(sdk.gameplayStart, 0);
    assert.equal(sdk.init, 1, 'a resolved start is not repeated');
}

// --- a failed SDK.init() is reported per attempt and retried by the next ----
for (const failure of [{ initFailures: 1 }, { initSyncThrows: 1 }]) {
    const crazyGames = await freshCrazy();
    const { log, deps } = createHarness();
    const sdk = installFakeSdk(failure);
    assert.equal(crazyGames.init(deps), true, 'a failed SDK start must not fail the provider');
    assert.deepEqual(log, ['deps.preloadInterstitial', 'deps.preloadRewarded']);
    log.length = 0;
    crazyGames.preloadInterstitial();
    crazyGames.preloadRewarded();
    await settle();
    const failed = failure.initFailures ? 'portal unreachable' : 'init threw';
    assert.deepEqual(log, [
        `interstitial.loadFailed:${failed}`,
        `rewarded.loadFailed:${failed}`,
    ], 'overlapping attempts share the failed start and each reports it');
    assert.equal(sdk.init, 1);
    const [shown] = await Promise.all([crazyGames.showInterstitial(), crazyGames.startSdk()]);
    assert.equal(shown, true, 'a failed start must not be cached: a later attempt retries');
    assert.equal(sdk.init, 2, 'concurrent callers after a failure must share one retry');
}
{
    const crazyGames = await freshCrazy();
    installFakeSdk({ initSyncThrows: 1 });
    assert.equal(await withoutWarnings(() => crazyGames.startSdk()), undefined, 'startSdk never throws');
}

// Every call into `game.gameplayStart()`, thrown or not. The rule is one attempt
// per start event, so the cases below count attempts exactly.
const gameplayAttempts = (sdk) => sdk.gameplayStart + sdk.gameplayStartThrown;

// --- SDK already started: one attempt per event, one send per page ----------
{
    const crazyGames = await freshCrazy();
    const { deps } = createHarness();
    const sdk = installFakeSdk();
    await crazyGames.startSdk();
    crazyGames.init(deps);
    await settle();
    assert.equal(gameplayAttempts(sdk), 0, 'a started SDK alone must not report gameplay');
    await crazyGames.notifyGameplayStart();
    assert.equal(gameplayAttempts(sdk), 1, 'one start event, one attempt');
    assert.equal(sdk.gameplayStart, 1);
    await crazyGames.notifyGameplayStart();
    await crazyGames.startSdk();
    assert.equal(gameplayAttempts(sdk), 1, 'gameplayStart must be sent exactly once per page');
}

// --- SDK already started, the attempt throws: only the next event retries ---
{
    const crazyGames = await freshCrazy();
    const sdk = installFakeSdk();
    await crazyGames.startSdk();
    sdk.gameplayStartThrows = true;
    await withoutWarnings(() => crazyGames.notifyGameplayStart());
    assert.equal(gameplayAttempts(sdk), 1, 'a throwing attempt is not repeated within the same event');
    assert.equal(sdk.gameplayStart, 0, 'a call that threw does not count as sent');
    await crazyGames.startSdk();
    assert.equal(gameplayAttempts(sdk), 1, 'no other caller may retry it without a new event');
    sdk.gameplayStartThrows = false;
    await crazyGames.notifyGameplayStart();
    assert.equal(gameplayAttempts(sdk), 2, 'the next start event makes exactly one more attempt');
    assert.equal(sdk.gameplayStart, 1);
    await crazyGames.notifyGameplayStart();
    assert.equal(gameplayAttempts(sdk), 2, 'and nothing after it went through');
}

// --- event before the SDK finished starting: the late start sends it once ---
{
    const crazyGames = await freshCrazy();
    const sdk = installFakeSdk({ deferInit: true });
    void crazyGames.startSdk();
    const notified = crazyGames.notifyGameplayStart();
    await settle();
    assert.equal(gameplayAttempts(sdk), 0, 'nothing may reach an SDK that has not finished init');
    sdk.releaseInit();
    await notified;
    assert.equal(gameplayAttempts(sdk), 1, 'the signal must follow the late init, exactly once');
    assert.equal(sdk.gameplayStart, 1);
    assert.equal(sdk.init, 1);
}

// --- event before the late start, and that attempt throws -------------------
{
    const crazyGames = await freshCrazy();
    const sdk = installFakeSdk({ deferInit: true });
    sdk.gameplayStartThrows = true;
    void crazyGames.startSdk();
    const notified = withoutWarnings(() => crazyGames.notifyGameplayStart());
    await settle();
    sdk.releaseInit();
    await notified;
    assert.equal(gameplayAttempts(sdk), 1, 'the start hook and the event must not both attempt it');
    assert.equal(sdk.gameplayStart, 0);
    sdk.gameplayStartThrows = false;
    await crazyGames.notifyGameplayStart();
    assert.equal(gameplayAttempts(sdk), 2, 'the next start event makes exactly one more attempt');
    assert.equal(sdk.gameplayStart, 1);
}

// --- a rejected start: the event's own retry, or a later start, sends once --
{
    const crazyGames = await freshCrazy();
    const sdk = installFakeSdk({ initFailures: 1 });
    await withoutWarnings(() => Promise.all([crazyGames.startSdk(), crazyGames.notifyGameplayStart()]));
    assert.equal(sdk.init, 2, 'the gameplay signal must retry a rejected attempt exactly once by itself');
    assert.equal(gameplayAttempts(sdk), 1);
    assert.equal(sdk.gameplayStart, 1);
}
{
    const crazyGames = await freshCrazy();
    const sdk = installFakeSdk({ initFailures: 2 });
    assert.equal(
        await withoutWarnings(() => Promise.all([crazyGames.startSdk(), crazyGames.notifyGameplayStart()])).then(() => 'ok'),
        'ok',
        'two rejected attempts must not escape the gameplay signal',
    );
    assert.equal(sdk.init, 2, 'one retry, not a loop');
    assert.equal(gameplayAttempts(sdk), 0);
    await crazyGames.startSdk();
    assert.equal(gameplayAttempts(sdk), 1, 'a later successful start must send the pending signal, exactly once');
    assert.equal(sdk.gameplayStart, 1);
    assert.equal(sdk.init, 3);
    await crazyGames.startSdk();
    assert.equal(gameplayAttempts(sdk), 1);
}

// ===========================================================================
// Yandex Games web
// ===========================================================================

// A portal SDK that hands back the fullscreen callbacks instead of calling them.
// `init` counts its calls, because caching that handle is a contract, not an
// optimization: the game asks for the portal language before the ads start.
function installFakeYaGames({
    adv = {},
    feedback = undefined,
    features = {},
    lang = 'ru',
    initThrows = false,
    // How many first `init()` calls reject before the portal comes up.
    initFailures = 0,
} = {}) {
    const calls = { init: 0, ready: 0, showFullscreen: [], showRewarded: [], banner: [] };
    const portal = {
        environment: { i18n: { lang } },
        features: features === null ? undefined : {
            LoadingAPI: {
                ready: () => {
                    calls.ready += 1;
                    if (features.readyThrows) throw new Error('ready failed');
                },
            },
        },
        adv: adv === null ? undefined : {
            // `statusNever`: a banner status call that never answers.
            getBannerAdvStatus: adv.statusNever
                ? () => new Promise(() => { })
                : async () => adv.status ?? { stickyAdvIsShowing: false },
            showBannerAdv: () => calls.banner.push('shown'),
            ...(adv.fullscreen === false ? {} : {
                showFullscreenAdv: async ({ callbacks }) => calls.showFullscreen.push(callbacks),
            }),
            ...(adv.rewarded === false ? {} : {
                showRewardedVideo: async ({ callbacks }) => calls.showRewarded.push(callbacks),
            }),
        },
        feedback,
    };
    globalThis.window.YaGames = {
        init: async () => {
            calls.init += 1;
            if (initThrows || calls.init <= initFailures) throw new Error('portal unreachable');
            return portal;
        },
    };
    return calls;
}

function removeFakeYaGames() {
    delete globalThis.window.YaGames;
}

// --- the SDK handle is fetched once and reused ------------------------------
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames();

    assert.equal(await yandex.getPortalLanguage(), 'ru', 'the portal language is readable before init');
    assert.equal(await yandex.init(deps), true);
    await yandex.getPortalLanguage();
    await yandex.requestReview();
    assert.equal(sdk.init, 1, 'YaGames.init() must be awaited once and its handle reused');
}

// --- portal language: normalized, and empty when there is no portal ---------
{
    const yandex = await freshYandex();
    installFakeYaGames({ lang: '  EN  ' });
    assert.equal(await yandex.getPortalLanguage(), 'en', 'the portal language must be trimmed and lowercased');
}
{
    const yandex = await freshYandex();
    removeFakeYaGames();
    assert.equal(
        await yandex.getPortalLanguage(),
        '',
        'no portal means no answer — the caller keeps the browser locale'
    );
}

// --- interstitial: every portal callback maps to one lifecycle event --------
{
    const yandex = await freshYandex();
    const { log, deps } = createHarness();
    const sdk = installFakeYaGames();
    await yandex.init(deps);
    log.length = 0;

    assert.equal(await yandex.showInterstitial(), true);
    const callbacks = sdk.showFullscreen[0];
    callbacks.onOpen();
    callbacks.onClose();
    assert.deepEqual(log, ['interstitial.showStarted', 'interstitial.showClosed']);

    log.length = 0;
    callbacks.onError(new Error('adv failed'));
    callbacks.onOffline();
    assert.deepEqual(log, [
        'interstitial.showFailed:adv failed',
        'interstitial.showFailed:Yandex fullscreen ad offline',
    ], 'offline is a show failure with its own message');
}

// --- interstitial: the next one is loaded only once the portal would show it --
// The portal refuses a fullscreen ad that comes too soon with `onClose(false)`,
// after the game has run its warning countdown. A preload that answered at once
// would arm that empty countdown on the very next trigger.
{
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
        const yandex = await freshYandex();
        const { log, deps } = createHarness();
        const sdk = installFakeYaGames();
        await yandex.init(deps);
        await settle();
        log.length = 0;

        yandex.preloadInterstitial();
        await settle();
        assert.deepEqual(log, ['interstitial.loadSucceeded'], 'before any show the ad is ready at once');

        await yandex.showInterstitial();
        sdk.showFullscreen[0].onOpen();
        sdk.showFullscreen[0].onClose(true);
        log.length = 0;
        yandex.preloadInterstitial();
        await settle();
        mock.timers.tick(59_999);
        assert.deepEqual(log, [], 'a minute after a shown ad has not passed yet');
        mock.timers.tick(1);
        assert.deepEqual(log, ['interstitial.loadSucceeded']);

        await yandex.showInterstitial();
        sdk.showFullscreen[1].onClose(false);
        log.length = 0;
        yandex.preloadInterstitial();
        await settle();
        mock.timers.tick(29_999);
        assert.deepEqual(log, [], 'half a minute after a refusal has not passed yet');
        mock.timers.tick(1);
        assert.deepEqual(log, ['interstitial.loadSucceeded']);

        // An error starts the next preload at once, so it sets the gap itself, and
        // a late `onClose(false)` that moves the gap holds the preload longer.
        await yandex.showInterstitial();
        sdk.showFullscreen[2].onError(new Error('no adv'));
        log.length = 0;
        yandex.preloadInterstitial();
        await settle();
        mock.timers.tick(2_000);
        sdk.showFullscreen[2].onClose(false);
        log.length = 0;
        mock.timers.tick(29_999);
        assert.deepEqual(log, [], 'the late close moved the gap to 30 s after it');
        mock.timers.tick(1);
        assert.deepEqual(log, ['interstitial.loadSucceeded']);

        // A close without `wasShown` is judged by whether the ad opened.
        await yandex.showInterstitial();
        sdk.showFullscreen[3].onClose();
        log.length = 0;
        yandex.preloadInterstitial();
        await settle();
        mock.timers.tick(30_000);
        assert.deepEqual(log, ['interstitial.loadSucceeded'], 'an ad that never opened was refused');
    } finally {
        mock.timers.reset();
    }
}

// --- rewarded: the grant lands before the close ----------------------------
{
    const yandex = await freshYandex();
    const { log, deps } = createHarness();
    const sdk = installFakeYaGames();
    await yandex.init(deps);
    log.length = 0;

    assert.equal(await yandex.showRewarded(), true);
    const callbacks = sdk.showRewarded[0];
    callbacks.onOpen();
    callbacks.onRewarded({ reward: 1 });
    callbacks.onClose();
    assert.deepEqual(
        log,
        ['rewarded.showStarted', 'rewarded.rewardEarned', 'rewarded.showClosed'],
        'a reward reported after the close would be refused by the lifecycle'
    );

    log.length = 0;
    callbacks.onError(new Error('rewarded failed'));
    assert.deepEqual(log, ['rewarded.showFailed:rewarded failed']);
}

// --- no SDK: reported per attempt, init still succeeds ----------------------
{
    const yandex = await freshYandex();
    const { log, deps } = createHarness();
    removeFakeYaGames();

    assert.equal(await yandex.init(deps), true, 'a missing SDK is not a failed initialization');
    assert.deepEqual(log.slice(0, 2), ['deps.preloadInterstitial', 'deps.preloadRewarded']);

    log.length = 0;
    assert.equal(await yandex.showInterstitial(), false);
    assert.equal(await yandex.showRewarded(), false);
    yandex.preloadInterstitial();
    yandex.preloadRewarded();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(log, [
        'interstitial.showFailed:Yandex fullscreen API is unavailable',
        'rewarded.showFailed:Yandex rewarded API is unavailable',
        'interstitial.loadFailed:Yandex fullscreen API is unavailable',
        'rewarded.loadFailed:Yandex rewarded API is unavailable',
    ], 'an absent portal must be reported on every attempt, never silently');
}

// --- an available SDK reports the load as succeeded -------------------------
{
    const yandex = await freshYandex();
    const { log, deps } = createHarness();
    installFakeYaGames();
    await yandex.init(deps);
    log.length = 0;

    yandex.preloadInterstitial();
    yandex.preloadRewarded();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(log, ['interstitial.loadSucceeded', 'rewarded.loadSucceeded']);
}

// --- a throwing YaGames.init() is the one failed initialization -------------
{
    const yandex = await freshYandex();
    const { log, deps } = createHarness();
    installFakeYaGames({ initThrows: true });

    assert.equal(
        await withoutWarnings(() => yandex.init(deps)),
        false,
        'only a throwing portal init answers no — the bridge turns the provider off on it'
    );
    assert.deepEqual(log, [], 'a failed init must not start the preloads');
}

// --- banner: shown when free, never to an owner -----------------------------
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames();
    await yandex.init(deps);
    assert.deepEqual(sdk.banner, ['shown'], 'a free player gets the sticky banner');
}
{
    const yandex = await freshYandex();
    const { deps } = createHarness({ adsRemoved: true });
    const sdk = installFakeYaGames();
    assert.equal(await yandex.init(deps), true);
    assert.deepEqual(sdk.banner, [], 'an owner must never be shown a banner');
}
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames({ adv: { status: { stickyAdvIsShowing: true } } });
    await yandex.init(deps);
    assert.deepEqual(sdk.banner, [], 'a banner already on screen must not be requested again');
}

// --- review: true only when the portal actually handled it ------------------
{
    const yandex = await freshYandex();
    const requested = [];
    installFakeYaGames({
        feedback: {
            canReview: async () => ({ value: true }),
            requestReview: async () => requested.push('prompted'),
        },
    });
    assert.equal(await yandex.requestReview(), true, 'a handled prompt keeps the game on the portal');
    assert.deepEqual(requested, ['prompted']);
}
{
    const yandex = await freshYandex();
    installFakeYaGames({ feedback: { canReview: async () => ({ value: false }) } });
    assert.equal(await yandex.requestReview(), false, 'a refusal must fall back to the store link');
}
{
    const yandex = await freshYandex();
    installFakeYaGames({
        feedback: {
            canReview: async () => ({ value: true }),
            requestReview: async () => { throw new Error('prompt failed'); },
        },
    });
    assert.equal(
        await withoutWarnings(() => yandex.requestReview()),
        false,
        'a prompt that threw was not handled'
    );
}
{
    const yandex = await freshYandex();
    installFakeYaGames();
    assert.equal(await yandex.requestReview(), false, 'no feedback API means no portal review');
}
{
    const yandex = await freshYandex();
    removeFakeYaGames();
    assert.equal(await yandex.requestReview(), false, 'no portal at all means the store link');
}

// --- Game Ready: LoadingAPI.ready, and never a throw -------------------------
{
    const yandex = await freshYandex();
    const sdk = installFakeYaGames();
    await yandex.notifyGameReady();
    assert.equal(sdk.ready, 1, 'Game Ready must reach LoadingAPI.ready()');
}
{
    const yandex = await freshYandex();
    removeFakeYaGames();
    assert.equal(await yandex.notifyGameReady(), undefined, 'no portal means nothing to tell, not a throw');
}
{
    const yandex = await freshYandex();
    installFakeYaGames({ features: null });
    assert.equal(await yandex.notifyGameReady(), undefined, 'a portal without features must not throw');
}
{
    const yandex = await freshYandex();
    const sdk = installFakeYaGames({ features: { readyThrows: true } });
    await withoutWarnings(() => yandex.notifyGameReady());
    assert.equal(sdk.ready, 1, 'a throwing LoadingAPI.ready() is swallowed after the call');
}
{
    const yandex = await freshYandex();
    installFakeYaGames({ initThrows: true });
    assert.equal(
        await withoutWarnings(() => yandex.notifyGameReady()),
        undefined,
        'a throwing YaGames.init() must not escape Game Ready',
    );
}

// --- Game Ready: never before it is asked for, never twice -------------------
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames();
    await yandex.init(deps);
    await yandex.getPortalLanguage();
    assert.equal(sdk.ready, 0, 'an SDK handle alone must not report Game Ready');
    await yandex.notifyGameReady();
    await yandex.notifyGameReady();
    await yandex.getPortalLanguage();
    assert.equal(sdk.ready, 1, 'Game Ready must be sent exactly once');
}

// --- Game Ready survives a rejected attempt: one retry of its own ------------
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames({ initFailures: 1 });
    // The first screen is up while the first attempt is still in flight, and
    // nothing else will ask the SDK again afterwards.
    await withoutWarnings(() => Promise.all([yandex.init(deps), yandex.notifyGameReady()]));
    assert.equal(sdk.init, 2, 'Game Ready must retry a rejected attempt exactly once by itself');
    assert.equal(sdk.ready, 1, 'the retried handle must carry Game Ready');
    await yandex.getPortalLanguage();
    await yandex.notifyGameReady();
    assert.equal(sdk.ready, 1, 'and only once');
    assert.equal(sdk.init, 2);
}
// --- both attempts rejected: Game Ready waits for the next handle -----------
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames({ initFailures: 2 });
    await withoutWarnings(() => Promise.all([yandex.init(deps), yandex.notifyGameReady()]));
    assert.equal(sdk.init, 2, 'one retry, not a loop');
    assert.equal(sdk.ready, 0, 'a rejected attempt has no handle to report through');
    assert.equal(await yandex.getPortalLanguage(), 'ru');
    assert.equal(sdk.ready, 1, 'a later successful SDK call must send the pending Game Ready');
    await yandex.getPortalLanguage();
    assert.equal(sdk.ready, 1, 'and only once');
}
{
    const yandex = await freshYandex();
    removeFakeYaGames();
    await yandex.notifyGameReady();
    const sdk = installFakeYaGames();
    await yandex.getPortalLanguage();
    assert.equal(sdk.ready, 1, 'an SDK that arrives after Game Ready was asked for must receive it');
}

// --- one YaGames.init() per attempt, shared by overlapping callers ----------
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames();
    const [ready, , lang] = await Promise.all([
        yandex.init(deps),
        yandex.notifyGameReady(),
        yandex.getPortalLanguage(),
    ]);
    assert.equal(ready, true);
    assert.equal(lang, 'ru');
    assert.equal(sdk.ready, 1);
    assert.equal(sdk.init, 1, 'overlapping SDK users must share one YaGames.init() call');
}
{
    const yandex = await freshYandex();
    const { deps } = createHarness();
    const sdk = installFakeYaGames({ initFailures: 1 });
    assert.equal(await withoutWarnings(() => yandex.init(deps)), false);
    const [lang] = await Promise.all([yandex.getPortalLanguage(), yandex.notifyGameReady()]);
    assert.equal(lang, 'ru', 'a rejected init must not be cached: a later call retries');
    assert.equal(sdk.ready, 1);
    assert.equal(sdk.init, 2, 'concurrent callers after a rejected init must share one retry');
}
{
    const yandex = await freshYandex();
    removeFakeYaGames();
    assert.equal(await yandex.getPortalLanguage(), '');
    const sdk = installFakeYaGames();
    assert.equal(
        await yandex.getPortalLanguage(),
        'ru',
        'an absent SDK must not be cached: its script may arrive later',
    );
    assert.equal(sdk.init, 1);
}

