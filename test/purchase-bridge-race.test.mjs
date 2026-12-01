// Execute the reviewed iOS purchase bridge's purchase() and Transaction.updates
// paths, sliced out of the starter's archive, against fake StoreKit and
// Capacitor types. This pins the ordering between the two paths; it says
// nothing about real StoreKit timing, which native builds and device QA cover.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url), 'utf8'));
const archive = fileURLToPath(new URL(`../template/${manifest.platform.dependencies['capacitor-plugin-cdv-purchase'].slice(5)}`, import.meta.url));

function findSwiftCompiler() {
  for (const command of [['xcrun', 'swiftc'], ['swiftc']]) {
    if (spawnSync(command[0], [...command.slice(1), '--version'], { stdio: 'ignore' }).status === 0) return command;
  }
  return null;
}

// The source between two markers, which must both exist.
function slice(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from.trim()} … ${to.trim()} not found in PurchasePlugin.swift`);
  return source.slice(start, end);
}

function bridgeMethods(source) {
  const purchaseTask = '        Task {\n            await attempt()';
  const purchase = slice(source, '    @objc func purchase(', '    @objc func finish(');
  assert.equal(purchase.split(purchaseTask).length, 2, 'purchase() runs its attempt in one Task');
  return [
    slice(source, '@available(iOS 15.0, *)\nprivate class SK2State', '@objc(PurchasePlugin)'),
    'final class Plugin: FixturePlugin {',
    slice(source, '    private var _sk2State', '    // MARK: - Lifecycle'),
    slice(source, '    @available(iOS 15.0, *)\n    private func handleTransactionUpdate(', '    // MARK: - Plugin Methods'),
    // The fixture keeps a handle on the purchase task so it can await its end.
    purchase.replace(purchaseTask, '        lastPurchaseTask = Task {\n            await attempt()'),
    slice(source, '    /// Barsuk: ends one purchase() hold', '    /// Atomically check-and-mark'),
    slice(source, '    @available(iOS 15.0, *)\n    private func markEmittedToJs(', '    @available(iOS 15.0, *)\n    private func productToDict('),
  ].join('\n').replaceAll('@objc func', 'func').replace(/\bprivate (func|var|class)\b/g, '$1');
}

const fixture = (methods) => `
import Foundation

struct VerificationError: Error, CustomStringConvertible { var description: String { "invalid signature" } }
enum VerificationResult<T> {
    case verified(T)
    case unverified(T, VerificationError)
    var jwsRepresentation: String { "jws" }
    var unsafePayloadValue: T {
        switch self {
        case .verified(let value): return value
        case .unverified(let value, _): return value
        }
    }
}
struct Transaction {
    let id: UInt64
    let productID: String
    var purchasedQuantity = 1
    var originalID: UInt64 { id }
    var purchaseDate = Date(timeIntervalSince1970: 0)
    var expirationDate: Date? = nil
    func finish() async {}
}
struct NetworkFailure: LocalizedError { var errorDescription: String? { "network down" } }
struct Product {
    let id: String
    enum PurchaseOption: Hashable { case appAccountToken(UUID); case quantity(Int) }
    enum PurchaseResult { case success(VerificationResult<Transaction>); case userCancelled; case pending }
    func purchase(options: Set<PurchaseOption>) async throws -> PurchaseResult {
        try await Store.shared.purchase(id)
    }
}

// The App Store sheet: each product.purchase() waits here until the scenario
// decides its result.
@MainActor final class Store {
    static let shared = Store()
    var waiting: [CheckedContinuation<Product.PurchaseResult, Error>] = []
    func purchase(_ product: String) async throws -> Product.PurchaseResult {
        try await withCheckedThrowingContinuation { waiting.append($0) }
    }
    func complete(_ index: Int, _ result: Result<Product.PurchaseResult, Error>) { waiting[index].resume(with: result) }
}

// What JS would see, in order: listener events and call settlements.
final class Timeline: @unchecked Sendable {
    private let lock = NSLock()
    private var _events: [String] = []
    private var _logs: [String] = []
    var events: [String] { lock.lock(); defer { lock.unlock() }; return _events }
    var logs: [String] { lock.lock(); defer { lock.unlock() }; return _logs }
    func event(_ value: String) { lock.lock(); _events.append(value); lock.unlock() }
    func log(_ value: String) { lock.lock(); _logs.append(value); lock.unlock() }
    func reset() { lock.lock(); _events = []; _logs = []; lock.unlock() }
}
let timeline = Timeline()

final class CAPPluginCall {
    let options: [String: Any]
    init(_ options: [String: Any]) { self.options = options }
    func getString(_ key: String) -> String? { options[key] as? String }
    func getInt(_ key: String) -> Int? { options[key] as? Int }
    func resolve(_ data: [String: Any] = [:]) { timeline.event("resolve \\(options["productId"]!)") }
    func reject(_ message: String) { timeline.event("reject \\(options["productId"]!): \\(message)") }
}

class FixturePlugin {
    var purchaseTasks: [Task<Void, Never>] = []
    var lastPurchaseTask: Task<Void, Never>? { didSet { purchaseTasks.append(lastPurchaseTask!) } }
    func notifyListeners(_ name: String, data: [String: Any]) {
        let state = (data["state"] as! String).replacingOccurrences(of: "PaymentTransactionState", with: "")
        timeline.event("\\(state) id=\\(data["transactionIdentifier"]!) product=\\(data["productId"]!)")
    }
    func debugLog(_ message: String) { timeline.log(message) }
    func clearExpiredUnfinishedTransactions() async {}
}
${methods}
}

func verified(_ id: UInt64, _ product: String) -> VerificationResult<Transaction> {
    .verified(Transaction(id: id, productID: product))
}
func unverified(_ id: UInt64, _ product: String) -> VerificationResult<Transaction> {
    .unverified(Transaction(id: id, productID: product), VerificationError())
}

@MainActor func waitUntil(_ what: String, _ condition: () -> Bool) async {
    for _ in 0..<5000 {
        if condition() { return }
        try? await Task.sleep(nanoseconds: 1_000_000)
    }
    fatalError("timed out waiting for \\(what)")
}

@MainActor final class Scenario {
    let name: String
    let plugin = Plugin()
    var checkpoints: [String: [String]] = [:]
    init(_ name: String) {
        self.name = name
        timeline.reset()
        for id in ["coins", "gems"] { plugin.sk2.products[id] = Product(id: id) }
    }
    // Starts purchase() and returns once it awaits the store, i.e. is in flight.
    func purchase(_ product: String) async -> Int {
        let index = Store.shared.waiting.count
        plugin.purchase(CAPPluginCall(["productId": product]))
        await waitUntil("purchase \\(index) of \\(product)") { Store.shared.waiting.count > index }
        return index
    }
    // Completes the store sheet and waits for purchase() to finish entirely.
    func complete(_ index: Int, _ result: Result<Product.PurchaseResult, Error>, task: Int) async {
        Store.shared.complete(index, result)
        await plugin.purchaseTasks[task].value
    }
    func update(_ result: VerificationResult<Transaction>) async { await plugin.handleTransactionUpdate(result) }
    func mark(_ checkpoint: String) { checkpoints[checkpoint] = timeline.events }
    var row: [String: Any] {
        ["name": name, "checkpoints": checkpoints, "logs": timeline.logs,
         "inFlight": plugin.sk2.purchasesInFlight, "deferred": plugin.sk2.deferredUpdates.count]
    }
}

@main struct Run {
    @MainActor static func main() async {
        var rows: [[String: Any]] = []
        var s: Scenario

        s = Scenario("observer-first")
        var first = await s.purchase("coins")
        await s.update(verified(101, "coins"))
        s.mark("during")
        await s.complete(first, .success(.success(verified(101, "coins"))), task: 0)
        s.mark("final")
        rows.append(s.row)

        s = Scenario("purchase-first")
        first = await s.purchase("coins")
        await s.complete(first, .success(.success(verified(201, "coins"))), task: 0)
        s.mark("returned")
        await s.update(verified(201, "coins"))
        s.mark("final")
        rows.append(s.row)

        for (name, id, result) in [
            ("cancelled", UInt64(301), Result<Product.PurchaseResult, Error>.success(.userCancelled)),
            ("thrown", 311, .failure(NetworkFailure())),
            ("unverified-result", 321, .success(.success(unverified(322, "coins")))),
            ("pending", 331, .success(.pending)),
        ] {
            s = Scenario(name)
            first = await s.purchase("coins")
            await s.update(verified(id, "coins"))
            s.mark("during")
            await s.complete(first, result, task: 0)
            s.mark("final")
            rows.append(s.row)
        }

        s = Scenario("other-product")
        first = await s.purchase("coins")
        await s.update(verified(401, "gems"))
        s.mark("during")
        await s.complete(first, .success(.userCancelled), task: 0)
        s.mark("final")
        rows.append(s.row)

        s = Scenario("overlapping")
        first = await s.purchase("coins")
        let second = await s.purchase("coins")
        await s.update(verified(501, "coins"))
        s.mark("during")
        await s.complete(first, .success(.success(verified(502, "coins"))), task: 0)
        s.mark("firstReturned")
        await s.complete(second, .success(.userCancelled), task: 1)
        s.mark("final")
        rows.append(s.row)

        s = Scenario("unverified-update")
        first = await s.purchase("coins")
        await s.update(unverified(601, "coins"))
        s.mark("during")
        await s.complete(first, .success(.userCancelled), task: 0)
        s.mark("final")
        rows.append(s.row)

        let data = try! JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys])
        print(String(data: data, encoding: .utf8)!)
    }
}
`;

const compiler = findSwiftCompiler();
const skip = compiler ? false : 'the Swift toolchain (swiftc) is not available';
let rows = {};
if (compiler) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-purchase-bridge-race-'));
  try {
    const extracted = spawnSync('tar', ['-xzf', archive, '-C', temporary, 'package/ios/Sources/PurchasePlugin/PurchasePlugin.swift']);
    assert.equal(extracted.status, 0, String(extracted.stderr));
    const source = fs.readFileSync(path.join(temporary, 'package/ios/Sources/PurchasePlugin/PurchasePlugin.swift'), 'utf8');
    const sourcePath = path.join(temporary, 'fixture.swift'), executable = path.join(temporary, 'fixture');
    fs.writeFileSync(sourcePath, fixture(bridgeMethods(source)));
    const compiled = spawnSync(compiler[0], [...compiler.slice(1), '-swift-version', '5', '-parse-as-library', sourcePath, '-o', executable],
      { encoding: 'utf8', timeout: 180_000 });
    assert.equal(compiled.status, 0, `fixture did not compile:\n${compiled.stderr}`);
    const ran = spawnSync(executable, { encoding: 'utf8', timeout: 30_000 });
    assert.equal(ran.status, 0, `fixture failed:\n${ran.stderr}`);
    rows = Object.fromEntries(JSON.parse(ran.stdout).map((row) => [row.name, row]));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

const purchased = (id, product = 'coins') => `Purchased id=${id} product=${product}`;
const failed = 'Failed id= product=coins';

// Every scenario ends with no hold and nothing left deferred.
function released(row) {
  assert.deepEqual(row.inFlight, {});
  assert.equal(row.deferred, 0);
}

test('an update that arrives while purchase() is in flight is held, and the purchase path emits Purchased once', { skip }, () => {
  const row = rows['observer-first'];
  assert.deepEqual(row.checkpoints.during, []);
  // Purchased precedes the call's settlement, so the purchase path emitted it; the replay emitted nothing.
  assert.deepEqual(row.checkpoints.final, [purchased(101), 'resolve coins']);
  assert.ok(row.logs.some((line) => line.includes('deferring id=101 product=coins')));
  assert.ok(row.logs.includes('Transaction.updates: skipping duplicate id=101'));
  assert.ok(row.logs.includes('purchase: hold released for product=coins, replayed 1 held update(s)'));
  released(row);
});

test('a purchase without an observer update emits Purchased once, and a late update stays a duplicate', { skip }, () => {
  const row = rows['purchase-first'];
  assert.deepEqual(row.checkpoints.returned, [purchased(201), 'resolve coins']);
  assert.deepEqual(row.checkpoints.final, row.checkpoints.returned);
  released(row);
});

test('every other exit from purchase() releases the hold and delivers the held transaction afterwards', { skip }, () => {
  for (const [name, id, own] of [
    ['cancelled', 301, [failed, 'resolve coins']],
    ['thrown', 311, ['reject coins: Purchase failed: network down']],
    ['unverified-result', 321, ['reject coins: Transaction verification failed']],
    ['pending', 331, ['Deferred id= product=coins', 'resolve coins']],
  ]) {
    const row = rows[name];
    assert.deepEqual(row.checkpoints.during, [], name);
    assert.deepEqual(row.checkpoints.final, [...own, purchased(id)], name);
    released(row);
  }
});

test('an update for another product is emitted while a purchase is in flight', { skip }, () => {
  const row = rows['other-product'];
  assert.deepEqual(row.checkpoints.during, [purchased(401, 'gems')]);
  assert.deepEqual(row.checkpoints.final, [purchased(401, 'gems'), failed, 'resolve coins']);
  released(row);
});

test('overlapping purchases of one product release the hold only after the last one returns', { skip }, () => {
  const row = rows.overlapping;
  assert.deepEqual(row.checkpoints.during, []);
  assert.deepEqual(row.checkpoints.firstReturned, [purchased(502), 'resolve coins']);
  assert.deepEqual(row.checkpoints.final, [purchased(502), 'resolve coins', failed, 'resolve coins', purchased(501)]);
  released(row);
});

test('a held unverified update is still never delivered after the release', { skip }, () => {
  const row = rows['unverified-update'];
  assert.deepEqual(row.checkpoints.during, []);
  assert.deepEqual(row.checkpoints.final, [failed, 'resolve coins']);
  const deferred = row.logs.findIndex((line) => line.includes('deferring id=601'));
  const logged = row.logs.findIndex((line) => line.startsWith('Transaction.updates: unverified id=601'));
  assert.ok(deferred >= 0 && logged > deferred);
  released(row);
});
