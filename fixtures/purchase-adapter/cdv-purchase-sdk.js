// A stand-in for `capacitor-plugin-cdv-purchase`.
//
// The real plugin reaches for `window` while it evaluates and cannot be imported
// under Node at all, and the starter has no dependencies to install it from. What
// the adapter needs from it is small and entirely observable: a namespace of
// enums, and a store that records what it was registered with and answers what
// the fixture told it to.
//
// Records into `globalThis.__storeProbe` rather than exporting state. The adapter
// is loaded once per scenario through a fresh module URL, so a module-level
// recorder here would be a fresh one each time and the test could never read it.
function probe() {
  return globalThis.__storeProbe;
}

const subscriptions = {};

function when() {
  const chain = {};
  for (const event of [
    'productUpdated',
    'receiptUpdated',
    'receiptsReady',
    'approved',
    'verified',
    'unverified',
  ]) {
    chain[event] = (callback) => {
      subscriptions[event] = callback;
      probe().subscriptions[event] = callback;
      return chain;
    };
  }
  return chain;
}

const store = {
  verbosity: null,
  // What the store's receipts already hold; a case states it in the probe.
  get localTransactions() {
    return probe().localTransactions ?? [];
  },
  register(products) {
    probe().registered.push(...products);
  },
  get(id) {
    const price = probe().prices[id];
    // `priceMicros` and `currency` sit beside the display price in the plugin's
    // pricing phase; a case that needs them states them per product.
    return price === undefined ? null : { id, offers: [{ pricingPhases: [{ price, ...probe().phases?.[id] }] }] };
  },
  owned(id) {
    probe().ownedAsked.push(id);
    return probe().owned[id] === true;
  },
  when,
  // `Promise<IError[]>`, as the plugin declares it (`www/store.d.ts`): a clean
  // startup resolves an *empty array*, not nothing. The distinction is the whole
  // reason this fake states the shape — an empty array is truthy, so an adapter
  // testing the result for existence rather than emptiness warns on every
  // successful launch, and a fake resolving `undefined` never shows it.
  initialize(platforms) {
    probe().initializedWith.push(...platforms);
    return Promise.resolve(probe().initializeResult);
  },
  // Resolves with nothing on success and with an error object on failure, the
  // way the plugin does; a case sets `orderResult` to the error it needs.
  order(offer) {
    probe().ordered?.push(offer);
    return Promise.resolve(probe().orderResult);
  },
  restorePurchases() {
    return Promise.resolve(undefined);
  },
};

export const CdvPurchase = {
  store,
  Platform: { GOOGLE_PLAY: 'google-play', APPLE_APPSTORE: 'apple-appstore' },
  ProductType: { CONSUMABLE: 'consumable', NON_CONSUMABLE: 'non-consumable' },
  LogLevel: { DEBUG: 4, ERROR: 1, QUIET: 0 },
  TransactionState: { FINISHED: 'finished' },
  ErrorCode: { PAYMENT_CANCELLED: 6777006 },
};
