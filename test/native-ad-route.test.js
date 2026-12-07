// The two optional native hooks (template/platform/native-ad-hooks.js): a
// game's own ad route and its AdMob-ready hook. The functions are
// read out of the template bridge and run in a sandbox, like
// native-consent.test.js does, so no SDK or game module is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const bridge = readFileSync(new URL('../template/platform/bridge.js', import.meta.url), 'utf8');
const slice = (from, to) => {
  const start = bridge.indexOf(from);
  return bridge.slice(start, bridge.indexOf(to, start));
};
const route = slice('function resolveNativeAdProvider', 'function normalizeActiveNativeAdProvider');
const ready = slice('function notifyAdMobReady', 'async function initializeAds');

function sandbox({ callbacks = {}, debugOverride = '' } = {}) {
  const warnings = [];
  const state = { remoteConfigKey: null };
  const context = {
    state,
    nativeAdHooks: callbacks,
    readDebugNativeAdProviderOverride: () => debugOverride,
    shouldUseNativeYandexAds: (locale) => String(locale).startsWith('ru'),
    console: { warn: (...args) => warnings.push(args) },
    Promise,
  };
  const api = vm.runInNewContext(`${route}\n${ready}\n({ resolveNativeAdProvider, notifyAdMobReady });`, context);
  return { api, state, warnings };
}

test('without a game route the locale decides at once, as before', () => {
  const { api, state } = sandbox();
  // Synchronous on purpose: the recovery listeners bind before the initializer returns.
  assert.deepEqual({ ...api.resolveNativeAdProvider('ru-RU') }, { provider: 'yandex', source: 'locale', debugOverride: 'auto' });
  assert.deepEqual({ ...api.resolveNativeAdProvider('en-US') }, { provider: 'admob', source: 'locale', debugOverride: 'auto' });
  assert.equal(state.remoteConfigKey, null);
});

test('a game route decides and names its Remote Config key', async () => {
  const seen = [];
  const { api, state } = sandbox({ callbacks: {
    resolveNativeAdProvider: async (locale) => {
      seen.push(locale);
      return { provider: 'admob', source: 'remote', remoteConfigKey: 'native_ad_provider' };
    },
  } });
  assert.deepEqual({ ...await api.resolveNativeAdProvider('ru-RU') }, { provider: 'admob', source: 'remote', debugOverride: 'auto' });
  assert.deepEqual(seen, ['ru-RU']);
  assert.equal(state.remoteConfigKey, 'native_ad_provider');
});

test('the QA override wins over a game route, which is not asked', async () => {
  let asked = false;
  const { api } = sandbox({ debugOverride: 'off', callbacks: { resolveNativeAdProvider: async () => { asked = true; return {}; } } });
  assert.deepEqual({ ...api.resolveNativeAdProvider('en-US') }, { provider: 'off', source: 'debug', debugOverride: 'off' });
  assert.equal(asked, false);
});

test('a failing game route falls back to the locale route', async () => {
  const { api, state, warnings } = sandbox({ callbacks: { resolveNativeAdProvider: async () => { throw new Error('remote config down'); } } });
  assert.deepEqual({ ...await api.resolveNativeAdProvider('ru-RU') }, { provider: 'yandex', source: 'locale', debugOverride: 'auto' });
  assert.equal(state.remoteConfigKey, null);
  assert.equal(warnings[0][0], 'Game ad route failed; using the locale route');
});

test('onAdMobReady follows a ready AdMob start and a ready recovery, nothing else', () => {
  const initialize = slice('async function initializeAds(callbacks)', "  if (runtimeTarget.target === 'yandex')");
  const admobStart = initialize.slice(initialize.indexOf("state.provider = 'admob-native';"));
  assert.match(admobStart, /if \(!await nativeAdmob\.init\(createAdAdapterDeps\(\)\)\) state\.provider = 'none';[\s\S]*if \(state\.provider === 'admob-native'\) notifyAdMobReady\(\);/);
  const recovery = slice('void nativeAdmob.init(createAdAdapterDeps()).then(ready => {', ".catch(error => {");
  assert.match(recovery, /if \(!ready\) state\.provider = 'none';\s*\/\/[^\n]*\n\s*else notifyAdMobReady\(\);/);
  assert.equal(bridge.match(/notifyAdMobReady\(\);/g).length, 2, 'only those two call sites');
});

test('onAdMobReady runs without being awaited, and its failure stays its own', async () => {
  const calls = [];
  const { api, warnings } = sandbox({ callbacks: { onAdMobReady: () => { calls.push('ready'); throw new Error('meta down'); } } });
  assert.equal(api.notifyAdMobReady(), undefined, 'nothing to await');
  assert.deepEqual(calls, [], 'the hook runs after the caller has moved on');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['ready']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], 'onAdMobReady failed');
});

test('without onAdMobReady nothing happens', async () => {
  const { api, warnings } = sandbox();
  api.notifyAdMobReady();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(warnings, []);
});

// Yandex Game Ready in both bridges: sent from the first-screen signal's success
// branch only, so a game that passes none, or one whose signal is refused, never
// reports a screen it has not shown. Exercised on the extracted branch.
for (const file of ['../template/platform/bridge.js', '../template/variants/cas/platform/bridge.js']) {
  test(`Yandex Game Ready waits for a settled first screen (${file.split('/').slice(-3).join('/')})`, async () => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const start = source.indexOf('    if (callbacks.firstScreenReady) {');
    const block = source.slice(start, source.indexOf('\n    }\n', start) + 6);
    assert.ok(start > 0 && block.includes('notifyGameReady'));
    assert.equal(source.match(/notifyGameReady\(\)/g).length, 1, 'no other call site');
    const run = async (firstScreenReady) => {
      const sent = [];
      const warnings = [];
      vm.runInNewContext(block, {
        callbacks: { firstScreenReady }, Promise,
        yandexWeb: { notifyGameReady: () => sent.push('ready') },
        console: { warn: (...args) => warnings.push(args[0]) },
      });
      await new Promise((resolve) => setImmediate(resolve));
      return { sent, warnings };
    };
    assert.deepEqual((await run(undefined)).sent, [], 'no signal, no Game Ready');
    assert.deepEqual((await run(Promise.resolve())).sent, ['ready']);
    const refused = await run(Promise.reject(new Error('intro failed')));
    assert.deepEqual(refused.sent, []);
    assert.deepEqual(refused.warnings, ['First-screen signal failed; Yandex Game Ready not sent']);
  });
}
