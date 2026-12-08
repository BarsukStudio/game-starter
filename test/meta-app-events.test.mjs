import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Executes the template module; only the Meta plugin, the stored UMP choices,
// the ATT answer and the environment are replaced. The consent policy is the
// real one.
const source = fs.readFileSync(new URL('../template/platform/meta-app-events.js', import.meta.url), 'utf8');
const signalsSource = fs.readFileSync(new URL('../template/platform/consent-signals.js', import.meta.url), 'utf8');
const policy = signalsSource.slice(signalsSource.indexOf('export function hasYandexConsent'));
let serial = 0;

async function fixture({ native = true, platform = 'android', signals = [{ gdprApplies: false }], init = () => Promise.resolve(),
  activate = () => Promise.resolve(), tracking = () => Promise.resolve(''), enable = () => Promise.resolve(),
  disable = () => Promise.resolve(), purchase = () => Promise.resolve() } = {}) {
  const key = `__metaFixture${++serial}`;
  const calls = [];
  const logged = [];
  const reads = [...signals];
  globalThis[key] = {
    plugin: {
      initAppEvents() { calls.push('init'); return init(); },
      logEvent(options) { calls.push(options.event); logged.push(options); return activate(); },
      logPurchase(options) { calls.push('purchase'); logged.push({ purchase: options }); return purchase(); },
      enableAdvertiserTracking() { calls.push('enable'); return enable(); },
      disableAdvertiserTracking() { calls.push('disable'); return disable(); },
    },
    tracking() { calls.push('tracking'); return tracking(); },
    read() { calls.push('read'); const next = reads.length > 1 ? reads.shift() : reads[0]; return next instanceof Error ? Promise.reject(next) : Promise.resolve(next); },
  };
  const consent = 'data:text/javascript,' + encodeURIComponent(`export const readConsentSignals = () => globalThis.${key}.read();\n${policy}`);
  const module = await import('data:text/javascript,' + encodeURIComponent(source
    .replace("import { FacebookAnalytics } from '@capgo/capacitor-facebook-analytics';", `const FacebookAnalytics = globalThis.${key}.plugin;`)
    .replace("import { readIosTrackingStatus } from './ads/native-admob.js';", `const readIosTrackingStatus = () => globalThis.${key}.tracking();`)
    .replace("import { readConsentSignals, hasMetaConsent } from './consent-signals.js';", `import { readConsentSignals, hasMetaConsent } from ${JSON.stringify(consent)};`)
    .replace("import { isNative, nativePlatform } from './env.js';", `const isNative = ${native}; const nativePlatform = '${platform}';`)));
  return { ...module, calls, logged };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

const warn = console.warn;
test.before(() => { console.warn = () => {}; });
test.after(() => { console.warn = warn; });

test('outside GDPR the SDK starts once per launch', async () => {
  const meta = await fixture();
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app']);
});

test('concurrent calls share one start', async () => {
  const meta = await fixture();
  const results = await Promise.all([meta.startMetaAppEvents(), meta.startMetaAppEvents()]);
  assert.deepEqual(results, [true, true]);
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app']);
});

test('the web never touches the SDK or the stored choices', async () => {
  const meta = await fixture({ native: false });
  assert.equal(await meta.startMetaAppEvents(), false);
  assert.deepEqual(meta.calls, []);
});

for (const [name, signals] of [
  ['unknown region', {}],
  ['GDPR without Meta consent', { gdprApplies: true, additionalConsent: '2~1033', purposeConsents: '1' }],
  ['GDPR with storage refused', { gdprApplies: true, additionalConsent: '2~89', purposeConsents: '0' }],
]) test(`${name} keeps the SDK off`, async () => {
  const meta = await fixture({ signals: [signals] });
  assert.equal(await meta.startMetaAppEvents(), false);
  assert.deepEqual(meta.calls, ['read']);
});

test('GDPR with Meta consent starts the SDK', async () => {
  const meta = await fixture({ signals: [{ gdprApplies: true, additionalConsent: '2~89', purposeConsents: '1' }] });
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app']);
});

test('a refusal is not cached: a later call after a retried consent flow checks again', async () => {
  const meta = await fixture({ signals: [{}, { gdprApplies: false }] });
  assert.equal(await meta.startMetaAppEvents(), false);
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'read', 'init', 'fb_mobile_activate_app']);
});

test('signal and SDK failures are contained and retried by the next call', async () => {
  let failInit = true;
  const meta = await fixture({ signals: [Error('no bridge'), { gdprApplies: false }],
    init: () => (failInit ? Promise.reject(Error('sdk')) : Promise.resolve()) });
  assert.equal(await meta.startMetaAppEvents(), false);
  assert.equal(await meta.startMetaAppEvents(), false);
  failInit = false;
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'read', 'init', 'read', 'init', 'fb_mobile_activate_app']);
});

test('iOS starts without a second launch event: FBSDKCoreKit logs its own', async () => {
  const meta = await fixture({ platform: 'ios' });
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'tracking', 'init']);
});

// Below iOS 17 FBSDKCoreKit takes the tracking answer only from the app
// (Settings.advertisingTrackingStatus without domain handling), and the install
// ping goes out from initialization, so the answer has to be set before it.
for (const [status, setter] of [['authorized', 'enable'], ['denied', 'disable'], ['restricted', 'disable']]) {
  test(`iOS passes an ATT answer of ${status} to the SDK before it starts`, async () => {
    const meta = await fixture({ platform: 'ios', tracking: () => Promise.resolve(status) });
    assert.equal(await meta.startMetaAppEvents(), true);
    assert.deepEqual(meta.calls, ['read', 'tracking', setter, 'init']);
  });
}

for (const status of ['notDetermined', '']) {
  test(`iOS leaves the SDK's fallback alone for an ATT answer of ${JSON.stringify(status)}`, async () => {
    const meta = await fixture({ platform: 'ios', tracking: () => Promise.resolve(status) });
    assert.equal(await meta.startMetaAppEvents(), true);
    assert.deepEqual(meta.calls, ['read', 'tracking', 'init']);
  });
}

test('a refused consent reads no ATT answer on iOS', async () => {
  const meta = await fixture({ platform: 'ios', signals: [{}], tracking: () => Promise.resolve('authorized') });
  assert.equal(await meta.startMetaAppEvents(), false);
  assert.deepEqual(meta.calls, ['read']);
});

for (const [name, options, setter] of [
  ['a rejected tracking setter', { tracking: () => Promise.resolve('authorized'), enable: () => Promise.reject(Error('setter')) }, 'enable'],
  ['a rejected disabling setter', { tracking: () => Promise.resolve('denied'), disable: () => Promise.reject(Error('setter')) }, 'disable'],
]) test(`${name} does not keep the SDK off`, async () => {
  const meta = await fixture({ platform: 'ios', ...options });
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'tracking', setter, 'init']);
});

test('a failed ATT read does not keep the SDK off', async () => {
  const meta = await fixture({ platform: 'ios', tracking: () => Promise.reject(Error('att')) });
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'tracking', 'init']);
});

test('Android neither reads the ATT answer nor sets it', async () => {
  const meta = await fixture({ tracking: () => Promise.resolve('authorized') });
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app']);
});

test('a failed Android launch event leaves the started SDK alone', async () => {
  const meta = await fixture({ activate: () => Promise.reject(Error('log')) });
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.equal(await meta.startMetaAppEvents(), true);
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app']);
});

// Value signals: what Meta's value optimization reads, and only from a started SDK.
const banner = { provider: 'admob', format: 'banner', amount: 0.0125, currency: 'USD' };
const pack = { productId: 'store.pack', amount: 1.99, currency: 'EUR' };

test('a started SDK logs ad revenue as AdImpression with value, currency and Meta ad type', async () => {
  const meta = await fixture();
  await meta.startMetaAppEvents();
  meta.logMetaAdRevenue(banner);
  meta.logMetaAdRevenue({ ...banner, format: 'rewarded' });
  meta.logMetaAdRevenue({ ...banner, format: 'interstitial' });
  await flush();
  assert.deepEqual(meta.logged.slice(1), ['banner', 'rewarded_video', 'interstitial'].map((adType) => ({
    event: 'AdImpression', valueToSum: 0.0125, currency: 'USD', params: { ad_type: adType },
  })));
});

test('a started SDK logs a purchase with its amount, currency and product', async () => {
  const meta = await fixture({ platform: 'ios' });
  await meta.startMetaAppEvents();
  meta.logMetaPurchase(pack);
  await flush();
  assert.deepEqual(meta.logged, [{ purchase: {
    amount: 1.99, currency: 'EUR', params: { fb_content_id: 'store.pack', fb_content_type: 'product' },
  } }]);
});

test('ad revenue before the start waits for it and follows the Android launch event', async () => {
  const meta = await fixture();
  meta.logMetaAdRevenue(banner);
  assert.deepEqual(meta.calls, []);
  await meta.startMetaAppEvents();
  await flush();
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app', 'AdImpression']);
});

// The store runs apart from UMP: a purchase before the consent flow of this
// launch must not ride a consent given later.
test('a purchase before the start is asked for is dropped, not kept for it', async () => {
  const meta = await fixture();
  meta.logMetaPurchase(pack);
  await meta.startMetaAppEvents();
  await flush();
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app']);
});

test('a slow Android launch event neither holds the waiting events nor lets a newer one overtake them', async () => {
  const meta = await fixture({ activate: () => new Promise(() => {}) });
  meta.logMetaAdRevenue(banner);
  const starting = meta.startMetaAppEvents();
  await flush();
  meta.logMetaAdRevenue({ ...banner, format: 'interstitial' });
  await flush();
  assert.deepEqual(meta.logged.map(({ event, params }) => params?.ad_type ?? event),
    ['fb_mobile_activate_app', 'banner', 'interstitial']);
  assert.equal(await starting, true);
});

test('an event during a pending start goes out once the start succeeds', async () => {
  const meta = await fixture();
  const starting = meta.startMetaAppEvents();
  meta.logMetaPurchase(pack);
  await starting;
  await flush();
  assert.deepEqual(meta.calls, ['read', 'init', 'fb_mobile_activate_app', 'purchase']);
});

test('a refusal drops the waiting events, and nothing waits for a later consent', async () => {
  const meta = await fixture({ signals: [{}, { gdprApplies: false }] });
  meta.logMetaAdRevenue(banner);
  assert.equal(await meta.startMetaAppEvents(), false);
  meta.logMetaPurchase(pack);
  assert.equal(await meta.startMetaAppEvents(), true);
  meta.logMetaAdRevenue(banner);
  await flush();
  assert.deepEqual(meta.calls, ['read', 'read', 'init', 'fb_mobile_activate_app', 'AdImpression']);
});

test('a failed start drops the waiting events too', async () => {
  const meta = await fixture({ init: () => Promise.reject(Error('sdk')) });
  meta.logMetaPurchase(pack);
  assert.equal(await meta.startMetaAppEvents(), false);
  await flush();
  assert.deepEqual(meta.calls, ['read', 'init']);
});

test('only a bounded number of events waits for a start', async () => {
  const meta = await fixture();
  for (let i = 0; i < 25; i += 1) meta.logMetaAdRevenue(banner);
  await meta.startMetaAppEvents();
  await flush();
  assert.equal(meta.calls.filter((call) => call === 'AdImpression').length, 20);
});

test('the web never logs a value event', async () => {
  const meta = await fixture({ native: false });
  meta.logMetaAdRevenue(banner);
  meta.logMetaPurchase(pack);
  await meta.startMetaAppEvents();
  await flush();
  assert.deepEqual(meta.calls, []);
});

test('a failed delivery is contained and does not stop the next event', async () => {
  let fail = true;
  const meta = await fixture({ platform: 'ios', purchase: () => (fail ? Promise.reject(Error('bridge')) : Promise.resolve()) });
  await meta.startMetaAppEvents();
  meta.logMetaPurchase(pack);
  await flush();
  fail = false;
  meta.logMetaPurchase(pack);
  await flush();
  assert.deepEqual(meta.calls, ['read', 'tracking', 'init', 'purchase', 'purchase']);
});
