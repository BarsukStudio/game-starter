// The template's purchase adapter, executed against two catalogues that agree
// about nothing.
//
// The consuming game proves this adapter against its own store and its own five
// products. What that cannot prove is the property the template depends on: that
// the adapter has no opinion about the catalogue at all. A key written into the
// adapter passes every assertion a single-catalogue suite can make, and fails the
// first game that names its products differently — which is the one thing this
// repository exists to prevent.
//
// So both catalogues run the same assertions, and every expectation is derived
// from the catalogue data rather than written out. An adapter that remembered
// anything about one of them is wrong about the other.
//
// Requires Node >= 22.15 for `module.registerHooks()`: the seams this adapter
// imports — the game's config, env and delivery modules — do not exist in this
// repository, so they are supplied by resolution rather than by an injection
// seam that only a test would use. Below that floor the cases skip and the floor
// itself is still asserted.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as nodeModule from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { REQUIRED_NODE } from '../contract/runner.mjs';
import {
  CATALOGUES,
  EMPTY_STORE_KEY,
  SELLING_STORE_KEYS,
  entriesOf,
  keysOf,
  nonConsumableKeysOf,
} from '../fixtures/purchase-adapter/catalogues.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const templateHref = pathToFileURL(path.join(here, '..', 'template', path.sep)).href;
const adapterHref = pathToFileURL(
  path.join(here, '..', 'template', 'platform', 'purchases', 'cdv-purchase.js'),
).href;

const fixture = (name) => pathToFileURL(path.join(here, '..', 'fixtures', 'purchase-adapter', name)).href;

// Probed through the namespace, never as a named import: before Node 22.15 a static
// named import of an export a builtin does not have is a link-time error, and
// the reader gets a SyntaxError instead of the sentence in the skip.
const runnable = typeof nodeModule.registerHooks === 'function';
const needsHooks = { skip: runnable ? false : `needs Node >= ${REQUIRED_NODE}` };

const STORE_KEYS = SELLING_STORE_KEYS;

// What the adapter's seams resolve to here. Matched on the specifier with the
// importer checked, not on the resolved URL: the modules these stand in for are
// the consuming game's and do not exist in this repository, so there is nothing
// to resolve first.
const SEAM_FIXTURES = new Map([
  ['config.js', 'config.js'],
  ['env.js', 'env.js'],
  ['@barsuk/game-runtime/purchase-delivery', 'purchase-delivery.js'],
  ['@barsuk/game-runtime/purchase-finish', 'purchase-finish.js'],
  ['capacitor-plugin-cdv-purchase', 'cdv-purchase-sdk.js'],
]);

let scenario = { id: 0, key: 'ios' };
let hooksInstalled = false;

function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const parent = context.parentURL ?? '';
      if (parent.startsWith(templateHref)) {
        const key = specifier.startsWith('.') ? specifier.split('/').pop() : specifier;
        const target = SEAM_FIXTURES.get(key);
        if (target) {
          // The scenario travels in the query string: a resolve hook is called by
          // the loader, not by this file, and the fixtures have no other way to
          // learn which store key is under test. It also defeats the ESM cache,
          // which the adapter's remembered namespace depends on.
          return {
            url: `${fixture(target)}?scenario=${scenario.id}&key=${scenario.key}`,
            shortCircuit: true,
          };
        }
      }
      return next(specifier, context);
    },
  });
}

// The finish coordinator takes its timers from the adapter, which wraps
// `window`'s. Nothing here waits on one, but the adapter reads them while it
// builds the coordinator.
globalThis.window = {
  setTimeout: () => 0,
  clearTimeout: () => {},
};

function freshProbe() {
  globalThis.__storeProbe = {
    registered: [],
    subscriptions: {},
    initializedWith: [],
    prices: {},
    owned: {},
    ownedAsked: [],
    settledAsked: [],
    finished: [],
    // What `store.initialize()` resolves. Empty is the clean startup, which is
    // the default because it is what the plugin answers when nothing went wrong.
    initializeResult: [],
    phases: {},
    ordered: [],
    orderResult: undefined,
  };
  return globalThis.__storeProbe;
}

// A fresh adapter per case. The adapter remembers its namespace for the lifetime
// of the module, which is deliberate, so a case reusing one would inherit the
// previous case's store.
async function loadAdapter(storeKey) {
  installHooks();
  scenario = { id: scenario.id + 1, key: storeKey };
  const probe = freshProbe();
  const adapter = await import(`${adapterHref}?i=${scenario.id}`);
  return { adapter, probe };
}

async function startedStore(storeKey, callbacks = {}) {
  const { adapter, probe } = await loadAdapter(storeKey);
  await adapter.initializeStore(callbacks);
  return { adapter, probe };
}

test('the conformance floor is stated whether or not the cases run', () => {
  // Asserted unskipped on purpose: a suite that skipped everything below its
  // floor, including the reason, would report a green run on a Node that cannot
  // execute a single one of its cases.
  assert.match(REQUIRED_NODE, /^\d+\.\d+/, 'the runner must name the Node it needs');
  assert.equal(
    runnable,
    typeof nodeModule.registerHooks === 'function',
    'the skip gate must follow the API it gates on',
  );
});

for (const storeKey of STORE_KEYS) {
  const keys = keysOf(storeKey);
  const entries = entriesOf(storeKey);
  const nonConsumables = nonConsumableKeysOf(storeKey);

  test(`[${storeKey}] the price map carries every key the catalogue sells, and nothing else`, needsHooks, async () => {
    const { adapter } = await loadAdapter(storeKey);
    const prices = adapter.getPrices();
    assert.deepEqual(Object.keys(prices).sort(), [...keys].sort());
    assert.deepEqual(
      Object.values(prices),
      keys.map(() => null),
      'nothing is priced before the store has answered',
    );
  });

  test(`[${storeKey}] a confirmed price reaches the game under the game's own key`, needsHooks, async () => {
    const { adapter, probe } = await loadAdapter(storeKey);
    // Exactly one product priced, so a map that answered the same value for
    // every key would fail rather than pass by coincidence.
    const [pricedKey, pricedProduct] = entries[0];
    probe.prices[pricedProduct.id] = '$1.99';
    await adapter.initializeStore({});

    const prices = adapter.getPrices();
    assert.equal(prices[pricedKey], '$1.99');
    for (const key of keys) {
      if (key !== pricedKey) assert.equal(prices[key], null, `${key} was never priced`);
    }
  });

  test(`[${storeKey}] the ids handed to the game are the catalogue's, by key`, needsHooks, async () => {
    const { adapter } = await loadAdapter(storeKey);
    assert.deepEqual(adapter.getProductIds(), Object.fromEntries(
      entries.map(([key, product]) => [key, product.id]),
    ));
  });

  test(`[${storeKey}] registration takes its ids and its types from the catalogue`, needsHooks, async () => {
    const { probe } = await startedStore(storeKey);
    assert.deepEqual(
      probe.registered.map(({ id, type }) => ({ id, type })).sort((a, b) => a.id.localeCompare(b.id)),
      entries
        .map(([, product]) => ({
          id: product.id,
          type: product.consumable ? 'consumable' : 'non-consumable',
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  test(`[${storeKey}] the ownership snapshot carries the non-consumables and only those`, needsHooks, async () => {
    const { adapter, probe } = await startedStore(storeKey);
    for (const key of nonConsumables) probe.owned[CATALOGUES[storeKey][key].id] = true;

    const owned = adapter.getDebugSnapshot().ownedNonConsumablesByKey;
    assert.deepEqual(Object.keys(owned).sort(), [...nonConsumables].sort());
    assert.deepEqual(Object.values(owned), nonConsumables.map(() => true));

    // A consumable is bought to be spent, so the store is never asked about one.
    const consumableIds = entries.filter(([, p]) => p.consumable).map(([, p]) => p.id);
    for (const id of consumableIds) {
      assert.ok(!probe.ownedAsked.includes(id), `${id} is a consumable and must not be asked about`);
    }
  });

  test(`[${storeKey}] a store that never loaded answers null, not a map of false`, needsHooks, async () => {
    const { adapter } = await loadAdapter(storeKey);
    assert.equal(
      adapter.getDebugSnapshot().ownedNonConsumablesByKey,
      null,
      '"the store says no" and "there was no store" must not read alike',
    );
  });

  // The catalogue is read three times over, by three different decisions, and
  // each reading has to be proven on its own. Registration is the visible one;
  // the two below are not, and an adapter that got either of them from a
  // remembered key rather than from config passes every other case here.
  test(`[${storeKey}] finishing classifies a transaction by its catalogue type`, needsHooks, async () => {
    const { adapter, probe } = await startedStore(storeKey);
    for (const [, product] of entries) {
      await adapter.finishTransaction({
        products: [{ id: product.id }],
        transactionId: `t-${product.id}`,
        state: 'approved',
      });
    }
    assert.deepEqual(
      probe.settledAsked,
      entries.map(([, product]) => ({ productId: product.id, consumable: product.consumable })),
      'the finish path must take each product\'s type from the catalogue',
    );

    // Non-consumable is the classification with the shortcut — an acknowledged
    // one is settled and never reaches a real finish — so anything the catalogue
    // does not name must take the consumable path, where acknowledgement proves
    // nothing.
    probe.settledAsked.length = 0;
    await adapter.finishTransaction({
      products: [{ id: 'fixture.absent.product' }],
      transactionId: 't-absent',
      state: 'approved',
    });
    assert.deepEqual(probe.settledAsked, [{ productId: 'fixture.absent.product', consumable: true }]);
  });

  test(`[${storeKey}] only a product this catalogue sells is tracked for delivery`, needsHooks, async () => {
    const approvals = [];
    const { adapter, probe } = await startedStore(storeKey, {
      onTransactionApproved: (transaction, { tracked }) => {
        approvals.push({ id: transaction.products[0].id, tracked });
      },
    });

    const approve = (id) => probe.subscriptions.approved({
      products: [{ id }],
      transactionId: `a-${id}`,
      isPending: false,
    });
    for (const [, product] of entries) approve(product.id);
    // A product of the *other* catalogue, not merely an invented id: an adapter
    // that registered whatever config held rather than this store's half would
    // track it, and no assertion above would notice.
    const foreign = Object.values(CATALOGUES[STORE_KEYS.find((k) => k !== storeKey)])[0];
    approve(foreign.id);
    approve('fixture.absent.product');

    assert.deepEqual(
      approvals,
      [
        ...entries.map(([, product]) => ({ id: product.id, tracked: true })),
        { id: foreign.id, tracked: false },
        { id: 'fixture.absent.product', tracked: false },
      ],
      'membership in this store\'s catalogue is what decides tracking',
    );
    // Refused on purpose, not dropped: an untracked transaction is left
    // unfinished so the store replays it.
    assert.deepEqual(
      adapter.getDebugSnapshot().pendingTransactionIds,
      entries.map(([, product]) => `a-${product.id}`),
      'only the tracked transactions may be held',
    );
  });

  test(`[${storeKey}] only a non-consumable price update is an entitlement change`, needsHooks, async () => {
    const reasons = [];
    const { probe } = await startedStore(storeKey, {
      onEntitlementMaybeChanged: (reason) => reasons.push(reason),
    });

    for (const [, product] of entries) {
      reasons.length = 0;
      probe.subscriptions.productUpdated({ id: product.id });
      assert.equal(
        reasons.includes('product-updated'),
        !product.consumable,
        `${product.id} is ${product.consumable ? 'a consumable and owns nothing' : 'ownable'}`,
      );
    }
  });
}

// A game that ships with purchases switched off. The contract calls an empty
// catalogue the honest answer for it, and the schema now accepts one — so the
// adapter has to survive it without inventing a product, and without claiming a
// capability it cannot honour.
test('[empty] a catalogue that sells nothing answers an empty map, not a missing one', needsHooks, async () => {
  const { adapter } = await loadAdapter(EMPTY_STORE_KEY);
  assert.deepEqual(adapter.getPrices(), {}, 'a price map with no products is still a map');
  assert.deepEqual(adapter.getProductIds(), {});
});

test('[empty] nothing is registered with the store when there is nothing to sell', needsHooks, async () => {
  const { adapter, probe } = await startedStore(EMPTY_STORE_KEY);
  assert.deepEqual(probe.registered, []);
  assert.deepEqual(
    adapter.getDebugSnapshot().ownedNonConsumablesByKey,
    {},
    'a store with nothing to own answers an empty map, not null — null means there was no store',
  );
});

// The two directions of `store.initialize()`, which is the one plugin answer
// whose *shape* the adapter has to read rather than pass on.
//
// The pair exists because the failing half passes on its own. `Promise<IError[]>`
// resolves an empty array on a clean startup, and an empty array is truthy — so
// an adapter testing the result for existence reports a problem on every single
// successful launch, and only a case that asserts silence catches it. Both games
// carried the fix before this suite could see it: the fake resolved `undefined`,
// where the difference does not exist.
test('a clean startup reports nothing, however truthy its empty result', needsHooks, async () => {
  const { adapter } = await loadAdapter(SELLING_STORE_KEYS[0]);
  const reported = [];
  await adapter.initializeStore({ onWarn: (...args) => reported.push(args) });
  assert.deepEqual(reported, [], 'an empty error list is a clean startup, not a problem');
});

test('a startup problem reaches the game through the shared warning channel', needsHooks, async () => {
  const { adapter, probe } = await loadAdapter(SELLING_STORE_KEYS[0]);
  const storeError = { code: 6777003, message: 'setup failed' };
  probe.initializeResult = [storeError];
  const reported = [];
  await adapter.initializeStore({ onWarn: (message, detail) => reported.push([message, detail]) });

  assert.deepEqual(reported, [['Purchase store initialization reported an error.', [storeError]]]);
  // The store still came up, so the catalogue opens anyway: a non-fatal problem
  // is reported, never acted on.
  assert.deepEqual(
    Object.keys(adapter.getPrices()).sort(),
    Object.keys(CATALOGUES[SELLING_STORE_KEYS[0]]).sort(),
    'a reported problem does not close the catalogue',
  );
});

test('a build only claims it can sell when its catalogue says what', needsHooks, async () => {
  // The capability the facade reports is built on this. A platform answering
  // `supportsNativePurchases()` true owes the game a list of what it sells, so
  // the answer has to follow the catalogue rather than the operating system.
  for (const storeKey of STORE_KEYS) {
    const { adapter } = await loadAdapter(storeKey);
    assert.equal(adapter.hasProducts(), true, `${storeKey} sells something`);
  }
  const { adapter } = await loadAdapter(EMPTY_STORE_KEY);
  assert.equal(adapter.hasProducts(), false, 'a game with purchases switched off sells nothing');
});


test('transaction descriptions preserve identity and pending state without store effects', needsHooks, async () => {
  for (const storeKey of STORE_KEYS) {
    const { adapter, probe } = await loadAdapter(storeKey);
    const productId = entriesOf(storeKey)[0][1].id;
    const transaction = {
      products: [{ id: ` ${productId} ` }], transactionId: ' delivery-1 ', isPending: true,
      verify() { throw new Error('description must not verify'); },
      finish() { throw new Error('description must not finish'); },
    };
    const before = structuredClone(probe);
    const description = adapter.describeTransaction(transaction);
    assert.deepEqual(description, { productId, transactionId: 'delivery-1', pending: true });
    assert.deepEqual(probe, before, 'reading identity does not initialize or call the store');
    assert.deepEqual(adapter.describeTransaction(transaction), description);
    description.productId = 'changed';
    assert.equal(adapter.describeTransaction(transaction).productId, productId, 'returns a detached record');
    transaction.isPending = false;
    assert.equal(adapter.describeTransaction(transaction).pending, false);
  }
});

test('missing transaction identity stays missing without invented delivery IDs', needsHooks, async () => {
  const { adapter } = await loadAdapter(EMPTY_STORE_KEY);
  for (const transaction of [undefined, null, {}, { products: [], transactionId: ' ', isPending: 'true' }]) {
    assert.deepEqual(adapter.describeTransaction(transaction), { productId: '', transactionId: '', pending: false });
  }
});

// The purchase signal (`nativeAdHooks.onPurchase`): once per purchase ordered in
// this launch, after the store confirmed the finish, at the price of the order.
const hooksHref = pathToFileURL(path.join(here, '..', 'template', 'platform', 'native-ad-hooks.js')).href;
const flushHooks = () => new Promise((resolve) => setImmediate(resolve));
const jws = (environment) => `h.${Buffer.from(JSON.stringify({ environment })).toString('base64url')}.s`;

async function orderingStore(storeKey) {
  const { nativeAdHooks } = await import(hooksHref);
  const purchases = [];
  nativeAdHooks.onPurchase = (purchase) => { purchases.push(purchase); };
  const { adapter, probe } = await startedStore(storeKey);
  probe.subscriptions.receiptsReady();
  const [, product] = entriesOf(storeKey)[0];
  probe.prices[product.id] = '1,99 €';
  probe.phases[product.id] = { priceMicros: 1990000, currency: 'EUR' };
  const transaction = (id, extra = {}) => ({
    products: [{ id: product.id }],
    transactionId: id,
    state: 'approved',
    purchaseDate: new Date(),
    jwsRepresentation: storeKey === 'ios' ? jws('Production') : undefined,
    ...extra,
  });
  const approveAndFinish = async (tx) => {
    probe.subscriptions.approved(tx);
    await adapter.finishTransaction(tx);
    await flushHooks();
  };
  return { adapter, probe, product, purchases, transaction, approveAndFinish, nativeAdHooks };
}

test.afterEach(async () => {
  if (!runnable) return;
  const { nativeAdHooks } = await import(hooksHref);
  nativeAdHooks.onPurchase = null;
});

for (const storeKey of STORE_KEYS) {
  test(`[${storeKey}] an ordered purchase is reported once, at the price it was ordered at`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    // The catalogue refreshing before the finish does not change what was paid.
    probe.phases[product.id] = { priceMicros: 2990000, currency: 'EUR' };
    const tx = transaction('order-1');
    probe.subscriptions.approved(tx);
    assert.deepEqual(purchases, [], 'nothing before the store confirmed the finish');
    await adapter.finishTransaction(tx);
    await flushHooks();
    await approveAndFinish(tx);
    assert.deepEqual(purchases, [{ productId: product.id, amount: 1.99, currency: 'EUR' }]);
  });

  test(`[${storeKey}] a transaction nobody ordered in this launch is never reported`, needsHooks, async () => {
    const { purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    await approveAndFinish(transaction('restored-1'));
    assert.deepEqual(purchases, []);
  });

  test(`[${storeKey}] a cancelled order does not claim the next transaction of its product`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    probe.orderResult = { code: 6777006 };
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('replayed-1'));
    assert.deepEqual(purchases, []);
  });

  test(`[${storeKey}] an earlier purchase replayed during an order is not the order`, needsHooks, async () => {
    const { adapter, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('old-1', { purchaseDate: new Date(Date.now() - 60 * 60 * 1000) }));
    await approveAndFinish(transaction('undated-1', { purchaseDate: undefined }));
    assert.deepEqual(purchases, []);
    await approveAndFinish(transaction('new-1'));
    assert.deepEqual(purchases, [{ productId: product.id, amount: 1.99, currency: 'EUR' }]);
  });

  test(`[${storeKey}] a restore during an open order is not the order`, needsHooks, async () => {
    const { adapter, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    // Two minutes old, inside the clock margin, but already settled.
    await approveAndFinish(transaction('restored-2', {
      purchaseDate: new Date(Date.now() - 2 * 60 * 1000),
      isAcknowledged: true,
    }));
    assert.deepEqual(purchases, []);
    await approveAndFinish(transaction('new-2'));
    assert.deepEqual(purchases, [{ productId: product.id, amount: 1.99, currency: 'EUR' }]);
  });

  test(`[${storeKey}] a replay of a reported purchase cannot take the next order`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('order-3'));
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('order-3'));
    assert.equal(purchases.length, 1, 'the replay reports nothing');
    await approveAndFinish(transaction('order-4'));
    assert.equal(purchases.length, 2, 'the next order is still open for its own approval');
  });

  test(`[${storeKey}] a failed second attempt keeps the open order it did not place`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    probe.orderResult = { code: 1 };
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('waited-1'));
    assert.deepEqual(purchases, [{ productId: product.id, amount: 1.99, currency: 'EUR' }]);
  });

  test(`[${storeKey}] an order the store dropped does not lend its price to the next one`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    // The first order resolved, but its payment never came and the store
    // dropped it; the next order is at a new price.
    probe.phases[product.id] = { priceMicros: 2990000, currency: 'EUR' };
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('next-1'));
    assert.deepEqual(purchases, [], 'two open orders: which one this pays for is unknown');
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('next-2'));
    assert.deepEqual(purchases, [{ productId: product.id, amount: 2.99, currency: 'EUR' }], 'the stale order is gone');
  });

  test(`[${storeKey}] an approval during a second attempt reports neither price`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    probe.phases[product.id] = { priceMicros: 2990000, currency: 'EUR' };
    let fail;
    probe.orderResult = new Promise((resolve) => { fail = resolve; });
    adapter.order(product.id);
    // The first order's payment arrives before the second attempt has answered.
    await approveAndFinish(transaction('waited-2'));
    fail({ code: 1 });
    await flushHooks();
    assert.deepEqual(purchases, []);
  });

  test(`[${storeKey}] an unpriced order takes its approval without reporting an older price`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    adapter.order(product.id);
    await flushHooks();
    probe.phases[product.id] = {};
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('unpriced-2'));
    assert.deepEqual(purchases, []);
  });

  test(`[${storeKey}] a held purchase that was waiting for payment stays known under its new id`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    // Google Play names a purchase by its token until the payment arrives.
    probe.localTransactions = [transaction('token-1', { purchaseId: 'token-1', isPending: true, state: 'initiated' })];
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('GPA.order-1', { purchaseId: 'token-1', isAcknowledged: false }));
    assert.deepEqual(purchases, []);
  });

  test(`[${storeKey}] an order placed before the store read the purchases is never reported`, needsHooks, async () => {
    const { nativeAdHooks } = await import(hooksHref);
    const purchases = [];
    nativeAdHooks.onPurchase = (purchase) => { purchases.push(purchase); };
    const { adapter, probe } = await startedStore(storeKey);
    const [, product] = entriesOf(storeKey)[0];
    probe.prices[product.id] = '1,99 €';
    probe.phases[product.id] = { priceMicros: 1990000, currency: 'EUR' };
    adapter.order(product.id);
    await flushHooks();
    probe.subscriptions.receiptsReady();
    const tx = {
      products: [{ id: product.id }], transactionId: 'early-1', state: 'approved', purchaseDate: new Date(),
      jwsRepresentation: storeKey === 'ios' ? jws('Production') : undefined,
    };
    probe.subscriptions.approved(tx);
    await adapter.finishTransaction(tx);
    await flushHooks();
    assert.equal(probe.ordered.length, 1, 'the order itself still goes to the store');
    assert.deepEqual(purchases, []);
  });

  // The plugin holds an earlier launch's unfinished purchase in its receipts
  // before it reports them ready, and announces it as approved only later.
  test(`[${storeKey}] a purchase the store already held at the order is not the order`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    const held = transaction('held-1', { isAcknowledged: storeKey === 'ios' ? undefined : false });
    probe.localTransactions = [held];
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(held);
    assert.deepEqual(purchases, []);
    await approveAndFinish(transaction('bought-2', { isAcknowledged: storeKey === 'ios' ? undefined : false }));
    assert.deepEqual(purchases, [{ productId: product.id, amount: 1.99, currency: 'EUR' }]);
  });

  test(`[${storeKey}] an order without a readable price is never reported`, needsHooks, async () => {
    const { adapter, probe, product, purchases, transaction, approveAndFinish } = await orderingStore(storeKey);
    probe.phases[product.id] = { priceMicros: 1990000 };
    adapter.order(product.id);
    await flushHooks();
    await approveAndFinish(transaction('unpriced-1'));
    assert.deepEqual(purchases, []);
    assert.equal(probe.ordered.length, 1, 'the order itself still goes to the store');
  });

  test(`[${storeKey}] a failing purchase hook is contained`, needsHooks, async () => {
    const { adapter, probe, product, transaction, nativeAdHooks } = await orderingStore(storeKey);
    nativeAdHooks.onPurchase = () => { throw new Error('hook'); };
    const warn = console.warn;
    const warnings = [];
    console.warn = (...args) => warnings.push(args);
    try {
      adapter.order(product.id);
      await flushHooks();
      const tx = transaction('order-2');
      probe.subscriptions.approved(tx);
      assert.equal(await adapter.finishTransaction(tx), tx, 'the finish still resolves');
      await flushHooks();
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(warnings.map(([message]) => message), ['Purchase hook failed']);
  });
}

// The plugin's StoreKit 2 path hands over what it restores, unfinished
// purchases of an earlier launch included, with a boolean `isAcknowledged`, and
// such a delivery can come after the store answered `initialize()`.
test('[ios] an unfinished purchase of an earlier launch is not the open order', needsHooks, async () => {
  const { adapter, product, purchases, transaction, approveAndFinish } = await orderingStore('ios');
  adapter.order(product.id);
  await flushHooks();
  await approveAndFinish(transaction('unfinished-2', { isAcknowledged: false }));
  assert.deepEqual(purchases, []);
  await approveAndFinish(transaction('bought-1'));
  assert.equal(purchases.length, 1);
});

test('[android] a fresh Play purchase reports with isAcknowledged false', needsHooks, async () => {
  const { adapter, product, purchases, transaction, approveAndFinish } = await orderingStore('android');
  adapter.order(product.id);
  await flushHooks();
  await approveAndFinish(transaction('play-1', { isAcknowledged: false }));
  assert.equal(purchases.length, 1);
});

for (const [name, payload, reported] of [
  ['Sandbox', jws('Sandbox'), false],
  ['Xcode', jws('Xcode'), false],
  ['an unreadable payload', 'not-a-jws', false],
  ['no payload', undefined, false],
  ['Production', jws('Production'), true],
]) test(`[ios] an App Store purchase from ${name} is ${reported ? '' : 'not '}reported`, needsHooks, async () => {
  const { adapter, product, purchases, transaction, approveAndFinish } = await orderingStore('ios');
  adapter.order(product.id);
  await flushHooks();
  await approveAndFinish(transaction('env-1', { jwsRepresentation: payload }));
  assert.equal(purchases.length, reported ? 1 : 0);
});
