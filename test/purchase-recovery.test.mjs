import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url)));
const archive = fileURLToPath(new URL('../template/' + manifest.platform.dependencies['capacitor-plugin-cdv-purchase'].slice(5), import.meta.url));
const read = file => execFileSync('tar', ['-xzOf', archive, 'package/' + file], { encoding: 'utf8', maxBuffer: 2000000 });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purchase-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Android catalogue failures complete once and concurrent consume calls retain their owners', t => {
  const dir = fixture(t);
  const source = read('android/src/main/java/cc/fovea/iap/PurchasePlugin.java');
  const section = (start, end) => {
    const i = source.indexOf(start);
    const j = source.indexOf(end, i);
    assert.ok(i >= 0 && j > i);
    return source.slice(i, j);
  };
  const consume = section('public void consumePurchase(', '    @PluginMethod');
  const details = section('private void queryAllProductDetails(', 'private void queryProductDetailsAsync(');
  const tokens = section('private final ConcurrentHashMap<String, PluginCall> consuming', '\n');
  const reset = section('consuming.clear();', 'mBillingClient = BillingClient');
  const file = path.join(dir, 'Probe.java');
  fs.writeFileSync(file, `
import java.util.concurrent.ConcurrentHashMap;
import java.util.*;
import java.util.function.*;
class Probe {
 static final String TAG="";
 static class Log {static void d(String a,String b){} static void w(String a,String b){} static void i(String a,String b){}}
 static class BillingResponseCode {static final int OK=0;}
 record BillingResult(int getResponseCode){String getDebugMessage(){return "error";}}
 static class Product { static Product newBuilder(){return new Product();} Product setProductId(String v){return this;} Product setProductType(String v){return this;} Product build(){return this;}}
 static class ProductType{static String INAPP="inapp",SUBS="subs";}
 static class ProductDetails{String getTitle(){return "";}String getProductId(){return "";}}
 interface InternalProductDetailsResponseListener{void onProductDetailsResponse(BillingResult result,List<ProductDetails> details);}
 BillingResult mBillingClientResult;
 BillingResult getLastResult(){return mBillingClientResult;}
 Map<String,ProductDetails> mProductDetails=new HashMap<>();
 String format(BillingResult result){return "";}
 List<InternalProductDetailsResponseListener> requests=new ArrayList<>();
 void queryProductDetailsAsync(List<Product> products,InternalProductDetailsResponseListener listener){requests.add(listener);}
 static class PluginCall { String id,answer="pending"; PluginCall(String id){this.id=id;} String getString(String key){return id;} void reject(String msg){answer=msg;}void resolve(){answer="resolved";}}
 static class ConsumeParams{String token; static ConsumeParams newBuilder(){return new ConsumeParams();} ConsumeParams setPurchaseToken(String t){token=t;return this;}ConsumeParams build(){return this;}}
 static class Purchase{}
 Purchase findPurchaseByToken(String token){return new Purchase();}
 Object purchaseToJson(Purchase p){return p;}
 void notifyListeners(String x,JSObject y){}
 static class JSObject {void put(String key,Object value){}}
 static class JSONException extends RuntimeException{}
 boolean offline; void executeServiceRequest(Runnable r, Runnable fail){if (offline) fail.run(); else r.run();}
 static class Client {Map<String,BiConsumer<BillingResult,String>> pending=new HashMap<>();void consumeAsync(ConsumeParams p,BiConsumer<BillingResult,String> cb){pending.put(p.token,cb);}void reply(String id,int status){pending.remove(id).accept(new BillingResult(status),id);}}
 Client mBillingClient=new Client();
 ${tokens}
 void reload() { ${reset} }
 ${consume}
 ${details}
 public static void main(String[] args) {
    Probe p = new Probe();
    List<Integer> replies = new ArrayList<>();
    p.queryAllProductDetails(List.of("p"), List.of("s"), (r,l) -> replies.add(r.getResponseCode()));
    p.queryAllProductDetails(List.of("q"), List.of(), (r,l) -> replies.add(r.getResponseCode()));
    p.requests.get(1).onProductDetailsResponse(new BillingResult(2), List.of());
    p.requests.get(2).onProductDetailsResponse(new BillingResult(0), List.of());
    p.requests.get(0).onProductDetailsResponse(new BillingResult(0), List.of());
    if (!replies.equals(List.of(2, 0))) throw new AssertionError(replies);
    PluginCall a = new PluginCall("A"), b = new PluginCall("B");
    p.consumePurchase(a);
    p.consumePurchase(b);
    p.mBillingClient.reply("A", 0);
    if (!a.answer.equals("resolved") || !b.answer.equals("pending")) throw new AssertionError();
    p.mBillingClient.reply("B", 2);
    if (!b.answer.equals("error")) throw new AssertionError();
    p.offline = true;
    PluginCall retry = new PluginCall("B");
    p.consumePurchase(retry);
    if (!retry.answer.equals("Unable to consume purchase")) throw new AssertionError();
    p.offline = false;
    p.consumePurchase(new PluginCall("B"));
    if (!p.mBillingClient.pending.containsKey("B")) throw new AssertionError();
    var stale = p.mBillingClient.pending.get("B");
    p.reload();
    PluginCall fresh = new PluginCall("B");
    p.consumePurchase(fresh);
    stale.accept(new BillingResult(0), "B");
    p.mBillingClient.reply("B", 0);
    if (!fresh.answer.equals("resolved")) throw new AssertionError();
 }
}`);
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java') : 'java';
  execFileSync(java, [file], { cwd: dir });
});

for (const mode of ['ios', 'android', 'silent']) {
  test(mode + ': catalogue failure leaves receipts usable, retries without duplicate listeners', t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, 'store.mjs'), read('dist/index.js'));
    fs.writeFileSync(path.join(dir, 'run.mjs'), `
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mock } from 'node:test';
registerHooks({resolve(id, ctx, next) {
  return id === '@capacitor/core' ? {shortCircuit:true, url:'data:text/javascript,export function registerPlugin(){return window.Capacitor.Plugins.PurchasePlugin}'} : next(id,ctx);
}});
const ios = process.argv[2] === 'ios';
const silent = process.argv[2] === 'silent';
const handlers = {};
let attempts = 0, loads = 0, receipts = 0;
const purchases = ['a','b'].map(id => ({
  productIds: [id], purchaseToken: id, orderId: 'tx'+id, acknowledged:false,
  autoRenewing:false, getPurchaseState:1, purchaseTime:Date.now(),
}));
const native = {
  addListener(name,fn) { assert.ok(!handlers[name], name); handlers[name] = fn; },
  async init() { if (++attempts === 1 && !ios) throw Error('setup'); },
  async load() { if (++loads === 1) throw Error('offline'); return {validProducts:[], invalidProductIds:['a','b']}; },
  async getAvailableProducts() {
    if (++loads === 1) { if (silent) return new Promise(() => {}); throw Error('offline'); }
    return {products:[]};
  },
  async consumePurchase({purchaseToken}) { assert.equal(purchaseToken, 'a'); },
  async getPurchases() { receipts++; handlers.setPurchases({purchases}); },
  async getStorefront() { return {countryCode:'US'}; },
  async canMakePayments() { return {canMakePayments:true}; },
  async loadReceipts() { receipts++; return {receipt:{}}; },
};
globalThis.document = new EventTarget();
globalThis.window = { setInterval(){}, setTimeout, clearTimeout,
  Capacitor:{ getPlatform:() => ios ? 'ios' : 'android', Plugins:{PurchasePlugin:native} } };
const {CdvPurchase:cdv} = await import('./store.mjs');
const platform = ios ? cdv.Platform.APPLE_APPSTORE : cdv.Platform.GOOGLE_PLAY;
const store = cdv.store;
store.register(['a','b'].map(id => ({id, type:cdv.ProductType.CONSUMABLE, platform})));
mock.timers.enable({apis:['setTimeout']});
const flush = () => new Promise(resolve => setImmediate(resolve));
let result;
store.initialize([platform]).then(errors => result=errors);
await flush();
if (!ios) { document.dispatchEvent(new Event('online')); await flush(); }
if (silent) { mock.timers.tick(12000); await flush(); }
for (let i=0; i<10; i++) { mock.timers.tick(100); await flush(); }
assert.equal(result?.[0]?.code, cdv.ErrorCode.LOAD);
assert.equal(receipts, 1);
assert.equal(attempts, ios ? 1 : 2);
document.dispatchEvent(new Event('online'));
await flush();
assert.equal(loads, 2);
if (!ios) {
  const other = store.localTransactions.find(tx => tx.transactionId === 'txb');
  assert.ok(other);
  const first = store.localTransactions.find(tx => tx.transactionId === 'txa');
  const outcome = await store.getAdapter(platform).finish(first);
  assert.equal(outcome, undefined);
  assert.equal(first.state, cdv.TransactionState.FINISHED);
  handlers.purchaseConsumed({purchase:{...purchases[0]}});
  assert.notEqual(other.state, cdv.TransactionState.CANCELLED);
  handlers.setPurchases({purchases:[]});
  assert.equal(other.state, cdv.TransactionState.CANCELLED);
}
process.exit(0);
`);
    execFileSync(process.execPath, ['run.mjs', mode], { cwd: dir, timeout: 10000 });
  });
}
