import { FacebookAnalytics } from '@capgo/capacitor-facebook-analytics';
import { readIosTrackingStatus } from './ads/native-admob.js';
import { readConsentSignals, hasMetaConsent } from './consent-signals.js';
import { isNative, nativePlatform } from './env.js';

// Opt-in Meta App Events for paid acquisition: the install and launch signal
// Meta needs to attribute and optimize app install campaigns. Android and iOS
// only.
//
// The native setup removes the SDK's startup provider and turns automatic
// initialization and logging off, so this call is the SDK's only way in. Call it
// only after an AdMob startup that completed, so the consent flow and the iOS
// tracking prompt have run in this launch; an early failure has run neither.
// It reads the stored UMP choices itself: outside GDPR it starts; under GDPR only
// with storage purpose 1 and Meta's Additional Consent; anything unknown keeps
// it off. A refusal or a failure is not cached, so a later call after a retried
// consent flow checks again. Once started, the SDK runs until the process ends,
// so a withdrawn choice takes effect on the next launch. Nothing here throws or
// waits on the network, and nothing blocks ads or gameplay.
//
// On iOS the SDK reads the tracking answer from ATT itself only from iOS 17;
// below that it uses the value the app set, or else a server default, which can
// leave an allowed player at "disallowed" and drop events. So the module passes
// the answer the player gave, before the SDK starts, because the first install
// ping goes out from that start. Before initialization the value lives in memory
// only, which is enough because it is set on every launch. On iOS 17+ the
// plugin's setters do nothing. An undecided or unreadable answer sets nothing and
// leaves the SDK's own fallback.
//
// Ad revenue and purchases (`logMetaAdRevenue`, `logMetaPurchase`, set as
// `nativeAdHooks.onAdRevenue` and `onPurchase`) are what value optimization
// needs. They reach Meta only from a started SDK. The first banner can be paid
// before the start has even been asked for, so ad revenue waits in memory, a
// few events at most (a purchase only as below), until the first start of the
// launch answers: a success sends them, a
// refusal or a failure drops them, and nothing waits after that answer, so an
// event from a refused moment never reaches Meta through a later consent. A
// launch that never starts the SDK (the Yandex and `off` routes) drops them
// too. Nothing is retried.
let started = false;
let pending = null;
let answered = false;
let waiting = [];
const WAITING_LIMIT = 20;

// Meta's own ad_type values; any other format name passes through unchanged.
const META_AD_TYPES = { rewarded: 'rewarded_video' };

export function startMetaAppEvents() {
  if (!isNative || started) return Promise.resolve(started);
  pending ??= start().finally(() => { pending = null; });
  return pending;
}

async function start() {
  try {
    if (hasMetaConsent(await readConsentSignals())) {
      if (nativePlatform === 'ios') await passIosTrackingStatus();
      await FacebookAnalytics.initAppEvents();
      started = true;
      // With automatic logging off, facebook-core drops its own launch event
      // (the install ping still goes out), so Android logs it explicitly.
      // FBSDKCoreKit already logs it as an explicit event; logging it again
      // would double it. Dispatched, not awaited, together with the waiting
      // events below: the bridge keeps the order, and a slow answer cannot hold
      // them back or let a newer event overtake them.
      if (nativePlatform === 'android') deliver({ event: 'fb_mobile_activate_app' });
    }
  } catch (error) {
    console.warn('Meta App Events start failed', error);
  }
  answered = true;
  const ready = waiting;
  waiting = [];
  if (started) ready.forEach(deliver);
  return started;
}

export function logMetaAdRevenue({ format, amount, currency }) {
  send({ event: 'AdImpression', valueToSum: amount, currency, params: { ad_type: META_AD_TYPES[format] ?? format } });
}

export function logMetaPurchase({ productId, amount, currency }) {
  send({ purchase: true, amount, currency, params: { fb_content_id: productId, fb_content_type: 'product' } });
}

// A purchase waits only for a start already under way, which the consent flow
// of this launch has preceded: the store runs apart from UMP, so a purchase
// made before that flow is dropped rather than sent on a consent given later.
// Ad revenue comes only from ads that flow already allowed.
function send(event) {
  if (!isNative) return;
  if (started) deliver(event);
  else if (!answered && (!event.purchase || pending) && waiting.length < WAITING_LIMIT) waiting.push(event);
}

function deliver({ purchase, ...event }) {
  void Promise.resolve()
    .then(() => (purchase ? FacebookAnalytics.logPurchase(event) : FacebookAnalytics.logEvent(event)))
    .catch((error) => console.warn('Meta App Events delivery failed', error));
}

// A failed sync must not keep the SDK off: it would only lose the answer.
async function passIosTrackingStatus() {
  try {
    const status = await readIosTrackingStatus();
    if (status === 'authorized') await FacebookAnalytics.enableAdvertiserTracking();
    else if (status === 'denied' || status === 'restricted') await FacebookAnalytics.disableAdvertiserTracking();
  } catch (error) {
    console.warn('Meta App Events tracking status sync failed', error);
  }
}
