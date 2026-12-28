// Execute the reviewed Android purchase bridge's queryPurchases() path, sliced
// out of the starter's archive, against fake Google Play Billing and Capacitor
// types. Each scenario answers the INAPP and SUBS queries in a chosen order,
// on the calling thread or on threads of its own as Billing 9.0.0 does, and
// records what JS would receive. This pins the bridge's own decisions; it says
// nothing about real Billing timing, which native builds and device QA cover.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url), 'utf8'));
const archive = fileURLToPath(new URL(`../template/${manifest.platform.dependencies['capacitor-plugin-cdv-purchase'].slice(5)}`, import.meta.url));
const javaPath = 'package/android/src/main/java/cc/fovea/iap/PurchasePlugin.java';
const rule = '    // -------------------------------------------------------------------------\n';

// The source between two markers, which must both exist.
function slice(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from.trim()} … ${to.trim()} not found in PurchasePlugin.java`);
  return source.slice(start, end);
}

// The per-request state, queryPurchases(), and the two methods that finish a request.
function queryMethods(source) {
  const methods = slice(source, '    /**\n     * Barsuk: the state of one queryPurchases() request', `${rule}    // Product details queries`);
  for (const name of ['private void queryPurchases()', 'private void onQueryPurchasesResponse(', 'private void onQueryPurchasesFinished(']) {
    assert.equal(methods.split(name).length, 2, `${name} appears once in the slice`);
  }
  return methods;
}

// The fake types carry only what the sliced methods touch. The fixture reads a
// script from stdin and prints one JSON object per `mark`.
const fixture = (methods) => `
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

final class BillingResponseCode {
    static final int OK = 0;
    static final int SERVICE_UNAVAILABLE = 2;
}

final class ProductType {
    static final String INAPP = "inapp";
    static final String SUBS = "subs";
}

final class BillingResult {
    private final int code;
    private final String message;
    BillingResult(int code, String message) { this.code = code; this.message = message; }
    int getResponseCode() { return code; }
    String getDebugMessage() { return message; }
}

final class Purchase {
    final String token;
    Purchase(String token) { this.token = token; }
    @Override public String toString() { return token; }
}

// A purchase list whose copy (ArrayList.addAll calls toArray) stops until the
// script releases it, so a callback can be held in the middle of recording.
final class HeldList extends ArrayList<Purchase> {
    final CountDownLatch entered = new CountDownLatch(1);
    final CountDownLatch release = new CountDownLatch(1);
    @Override public Object[] toArray() {
        entered.countDown();
        try {
            if (!release.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("never released");
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
        return super.toArray();
    }
}

final class QueryPurchasesParams {
    final String productType;
    private QueryPurchasesParams(String productType) { this.productType = productType; }
    static Builder newBuilder() { return new Builder(); }
    static final class Builder {
        private String productType;
        Builder setProductType(String value) { productType = value; return this; }
        QueryPurchasesParams build() { return new QueryPurchasesParams(productType); }
    }
}

interface PurchasesResponseListener {
    void onQueryPurchasesResponse(BillingResult result, List<Purchase> purchases);
}

// Google Play: every queryPurchasesAsync() waits until the script answers it.
final class BillingClient {
    final List<String> issued = new ArrayList<>();
    final List<PurchasesResponseListener> listeners = new ArrayList<>();
    final List<Boolean> answered = new ArrayList<>();
    String request;
    void queryPurchasesAsync(QueryPurchasesParams params, PurchasesResponseListener listener) {
        issued.add(request + " " + params.productType);
        listeners.add(listener);
        answered.add(false);
    }
    // The listener of a query; an open one unless the script repeats an answer.
    PurchasesResponseListener listener(String request, String type, boolean repeat) {
        int index = issued.indexOf(request + " " + type);
        if (index < 0 || answered.get(index) != repeat) {
            throw new IllegalStateException((repeat ? "no answered " : "no open ") + type + " query for request " + request);
        }
        answered.set(index, true);
        return listeners.get(index);
    }
}

final class JSObject {
    Object purchases;
    void put(String key, Object value) {
        if (!key.equals("purchases")) throw new IllegalArgumentException(key);
        purchases = value;
    }
}

final class Log {
    static final List<String> lines = Collections.synchronizedList(new ArrayList<>());
    static void d(String tag, String message) { lines.add(message); }
    static void i(String tag, String message) {}
    static void w(String tag, String message) { lines.add(message); }
    static void e(String tag, String message) { lines.add(message); }
}

class Plugin {
    private static final String TAG = "CdvPurchase";
    BillingClient mBillingClient = new BillingClient();
    boolean subscriptionsSupported = true;
    final List<String> events = Collections.synchronizedList(new ArrayList<>());

    private void executeServiceRequest(final Runnable runnable, Runnable failed) { runnable.run(); }
    public boolean areSubscriptionsSupported() { return subscriptionsSupported; }
    private void storePurchase(Purchase p) {}
    private List<Purchase> purchasesToJson(final List<Purchase> purchases) { return new ArrayList<>(purchases); }
    void notifyListeners(String name, JSObject data) { events.add(name + " " + data.purchases); }

    void query(String request) {
        mBillingClient.request = request;
        queryPurchases();
        mBillingClient.request = null;
    }

${methods}
}

public class Main {
    static String quote(String value) { return '"' + value.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"") + '"'; }
    static String array(List<String> values) {
        List<String> quoted = new ArrayList<>();
        synchronized (values) {
            for (String value : values) quoted.add(quote(value));
        }
        return "[" + String.join(",", quoted) + "]";
    }

    // Waits, bounded, until a callback thread is parked on a lock or done.
    static void settle(Thread thread) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (thread.getState() != Thread.State.BLOCKED && thread.getState() != Thread.State.TERMINATED) {
            if (System.nanoTime() > deadline) throw new IllegalStateException("callback thread never settled: " + thread.getState());
            Thread.sleep(1);
        }
    }

    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in));
        Plugin plugin = null;
        String scenario = null;
        HeldList held = null;
        List<Thread> threads = new ArrayList<>();
        for (String line; (line = input.readLine()) != null; ) {
            String[] word = line.trim().split(" ");
            switch (word[0]) {
                case "scenario":
                    scenario = word[1];
                    plugin = new Plugin();
                    Log.lines.clear();
                    break;
                case "subscriptions":
                    plugin.subscriptionsSupported = word[1].equals("supported");
                    break;
                case "query":
                    plugin.query(word[1]);
                    break;
                // <answer|repeat|hold|thread> <request> <inapp|subs> <ok|fail> [token,token]
                // answer: on this thread; repeat: call an answered listener again;
                // hold: on a new thread whose list copy stops until "release";
                // thread: on a new thread, waiting until it is parked or done.
                case "answer":
                case "repeat":
                case "hold":
                case "thread": {
                    boolean ok = word[3].equals("ok");
                    BillingResult result = new BillingResult(ok ? BillingResponseCode.OK : BillingResponseCode.SERVICE_UNAVAILABLE,
                            word[1] + " " + word[2] + " " + word[3]);
                    List<Purchase> purchases = word[0].equals("hold") ? (held = new HeldList()) : new ArrayList<>();
                    if (word.length > 4) for (String token : word[4].split(",")) purchases.add(new Purchase(token));
                    PurchasesResponseListener listener = plugin.mBillingClient.listener(word[1], word[2], word[0].equals("repeat"));
                    Runnable call = () -> listener.onQueryPurchasesResponse(result, purchases);
                    if (word[0].equals("answer") || word[0].equals("repeat")) {
                        call.run();
                        break;
                    }
                    Thread thread = new Thread(call);
                    threads.add(thread);
                    thread.start();
                    if (word[0].equals("hold")) {
                        if (!held.entered.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("held callback never started");
                    } else {
                        settle(thread);
                    }
                    break;
                }
                case "release":
                    held.release.countDown();
                    for (Thread thread : threads) {
                        thread.join(10_000);
                        if (thread.isAlive()) throw new IllegalStateException("callback thread did not finish");
                    }
                    threads.clear();
                    break;
                case "mark": {
                    System.out.println("{\\"scenario\\":" + quote(scenario) + ",\\"mark\\":" + quote(word[1])
                            + ",\\"events\\":" + array(plugin.events) + ",\\"issued\\":" + array(plugin.mBillingClient.issued)
                            + ",\\"logs\\":" + array(Log.lines) + "}");
                    break;
                }
                default:
                    throw new IllegalArgumentException(line);
            }
        }
    }
}
`;

// Each scenario is a script for the fixture. Request A stands for the query
// handleOnStart() sends, B for the one getPurchases() sends after it.
const scenarios = {
  'both-ok-inapp-first': [
    'query A', 'answer A inapp ok p1', 'mark inapp', 'answer A subs ok s1', 'mark final'],
  'both-ok-subs-first': [
    'query A', 'answer A subs ok s1', 'mark subs', 'answer A inapp ok p1', 'mark final'],
  'inapp-failed-inapp-first': [
    'query A', 'answer A inapp fail', 'mark inapp', 'answer A subs ok s1', 'mark final'],
  'inapp-failed-subs-first': [
    'query A', 'answer A subs ok s1', 'mark subs', 'answer A inapp fail', 'mark final'],
  'subs-failed-inapp-first': [
    'query A', 'answer A inapp ok p1', 'mark inapp', 'answer A subs fail', 'mark final'],
  'subs-failed-subs-first': [
    'query A', 'answer A subs fail', 'mark subs', 'answer A inapp ok p1', 'mark final'],
  'both-failed': [
    'query A', 'answer A inapp fail', 'answer A subs fail', 'mark final'],
  'subscriptions-unsupported': [
    'subscriptions unsupported', 'query A', 'mark issued', 'answer A inapp ok p1', 'mark final'],
  'subscriptions-unsupported-inapp-failed': [
    'subscriptions unsupported', 'query A', 'answer A inapp fail', 'mark final'],
  // Support is decided once, when the request starts: the request waits for
  // the SUBS query it sent even if support reads differently afterwards.
  'subscriptions-support-changes': [
    'query A', 'subscriptions unsupported', 'answer A inapp ok p1', 'mark inapp', 'answer A subs ok s1', 'mark final'],
  // Billing calls the two listeners on pool threads. The INAPP callback is held
  // while it copies its list; the SUBS callback, on another thread, must not
  // publish a snapshot without the one-time purchase meanwhile.
  'callbacks-on-two-threads': [
    'query A', 'hold A inapp ok p1', 'thread A subs ok s1', 'mark held', 'release', 'mark final'],
  // A listener called again (the library's timeout racing its worker) publishes nothing more.
  'listener-called-twice': [
    'query A', 'answer A inapp ok p1', 'answer A subs ok s1', 'repeat A subs ok s1', 'repeat A inapp ok p1', 'mark final'],
  // The first answer of a query stands: a late success after a timeout's failure changes nothing.
  'listener-called-twice-before-complete': [
    'query A', 'answer A inapp fail', 'repeat A inapp ok p1', 'answer A subs ok s1', 'mark final'],
  // Defect (b): the INAPP answer of A and the SUBS answer of B used to complete B
  // with B's list, which then held only subscriptions. Each request publishes
  // its own complete list, in completion order.
  'overlapping': [
    'query A', 'query B', 'answer A inapp ok p1', 'answer B subs ok s2', 'mark crossed',
    'answer B inapp ok p1,p2', 'mark second', 'answer A subs ok s1', 'mark final'],
  'overlapping-in-order': [
    'query A', 'query B', 'answer A inapp ok p1', 'answer B subs ok s2', 'answer A subs ok s1', 'mark first',
    'answer B inapp ok p1,p2', 'mark final'],
  'overlapping-first-inapp-failed': [
    'query A', 'query B', 'answer A inapp fail', 'answer B inapp ok p1', 'mark crossed',
    'answer A subs ok s1', 'mark first', 'answer B subs ok s1', 'mark final'],
};

function findJavaCompiler() {
  // macOS ships /usr/bin/javac as a stub that fails without a JDK, so probe it.
  const ok = (command) => spawnSync(command, ['-version'], { stdio: 'ignore' }).status === 0;
  return ok('javac') && ok('java') ? true : null;
}

const compiler = findJavaCompiler();
const skip = compiler ? false : 'the Java toolchain (javac and java) is not available';
const marks = {};
if (compiler) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-purchase-query-race-'));
  try {
    const extracted = spawnSync('tar', ['-xzf', archive, '-C', temporary, javaPath]);
    assert.equal(extracted.status, 0, String(extracted.stderr));
    const source = fs.readFileSync(path.join(temporary, javaPath), 'utf8');
    const build = path.join(temporary, 'fixture');
    fs.mkdirSync(build);
    fs.writeFileSync(path.join(build, 'Main.java'), fixture(queryMethods(source)));
    const compiled = spawnSync('javac', ['-d', build, path.join(build, 'Main.java')], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(compiled.status, 0, `fixture did not compile:\n${compiled.stderr}`);
    const script = Object.entries(scenarios).flatMap(([name, steps]) => [`scenario ${name}`, ...steps]).join('\n') + '\n';
    const ran = spawnSync('java', ['-cp', build, 'Main'], { input: script, encoding: 'utf8', timeout: 60_000 });
    assert.equal(ran.status, 0, `fixture failed:\n${ran.stderr}`);
    for (const row of ran.stdout.trim().split('\n').map((line) => JSON.parse(line))) {
      (marks[row.scenario] ??= {})[row.mark] = row;
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

const snapshot = (...tokens) => `setPurchases [${tokens.join(', ')}]`;

test('both queries succeeding emit one snapshot with both lists, in either callback order', { skip }, () => {
  assert.deepEqual(marks['both-ok-inapp-first'].inapp.events, []);
  assert.deepEqual(marks['both-ok-inapp-first'].final.events, [snapshot('p1', 's1')]);
  assert.deepEqual(marks['both-ok-subs-first'].subs.events, []);
  assert.deepEqual(marks['both-ok-subs-first'].final.events, [snapshot('s1', 'p1')]);
});

test('a failed INAPP query emits no snapshot even when SUBS succeeds, and its result is logged', { skip }, () => {
  for (const [name, early] of [['inapp-failed-inapp-first', 'inapp'], ['inapp-failed-subs-first', 'subs']]) {
    assert.deepEqual(marks[name][early].events, [], name);
    assert.deepEqual(marks[name].final.events, [], name);
    assert.ok(marks[name].final.logs.includes('A inapp fail'), name);
  }
  assert.deepEqual(marks['both-failed'].final.events, []);
  assert.ok(marks['both-failed'].final.logs.includes('A inapp fail'));
});

test('a failed SUBS query still lets the INAPP list through, in either callback order', { skip }, () => {
  assert.deepEqual(marks['subs-failed-inapp-first'].inapp.events, []);
  assert.deepEqual(marks['subs-failed-inapp-first'].final.events, [snapshot('p1')]);
  assert.deepEqual(marks['subs-failed-subs-first'].subs.events, []);
  assert.deepEqual(marks['subs-failed-subs-first'].final.events, [snapshot('p1')]);
});

test('without subscription support only INAPP is queried, and its answer alone decides', { skip }, () => {
  assert.deepEqual(marks['subscriptions-unsupported'].issued.issued, ['A inapp']);
  assert.deepEqual(marks['subscriptions-unsupported'].final.events, [snapshot('p1')]);
  assert.deepEqual(marks['subscriptions-unsupported-inapp-failed'].final.events, []);
  // Decided once per request: a later change does not finish it before its SUBS answer.
  assert.deepEqual(marks['subscriptions-support-changes'].inapp.events, []);
  assert.deepEqual(marks['subscriptions-support-changes'].final.events, [snapshot('p1', 's1')]);
});

test('callbacks of one request on two threads cannot publish a snapshot missing the other list', { skip }, () => {
  const row = marks['callbacks-on-two-threads'];
  assert.deepEqual(row.held.events, []);
  assert.deepEqual(row.final.events, [snapshot('p1', 's1')]);
});

test('a listener called twice publishes nothing more, and the first answer of a query stands', { skip }, () => {
  assert.deepEqual(marks['listener-called-twice'].final.events, [snapshot('p1', 's1')]);
  assert.deepEqual(marks['listener-called-twice-before-complete'].final.events, []);
  assert.ok(marks['listener-called-twice-before-complete'].final.logs.includes('A inapp fail'));
});

test('overlapping requests finish only from their own callbacks', { skip }, () => {
  const row = marks.overlapping;
  assert.deepEqual(row.crossed.issued, ['A inapp', 'A subs', 'B inapp', 'B subs']);
  assert.deepEqual(row.crossed.events, []);
  assert.deepEqual(row.second.events, [snapshot('s2', 'p1', 'p2')]);
  assert.deepEqual(row.final.events, [snapshot('s2', 'p1', 'p2'), snapshot('p1', 's1')]);
  const ordered = marks['overlapping-in-order'];
  assert.deepEqual(ordered.first.events, [snapshot('p1', 's1')]);
  assert.deepEqual(ordered.final.events, [snapshot('p1', 's1'), snapshot('s2', 'p1', 'p2')]);
  const failed = marks['overlapping-first-inapp-failed'];
  assert.deepEqual(failed.crossed.events, []);
  assert.deepEqual(failed.first.events, []);
  assert.deepEqual(failed.final.events, [snapshot('p1', 's1')]);
});
