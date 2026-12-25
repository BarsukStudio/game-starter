import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url), 'utf8'));
const archive = manifest.platform.dependencies['capacitor-plugin-yandex-ads'].slice('file:'.length);
const source = spawnSync('tar', ['-xzOf', fileURLToPath(new URL(`../template/${archive}`, import.meta.url)),
  'package/ios/Sources/YandexAdsPlugin/YandexAdsPlugin.swift'], { encoding: 'utf8' }).stdout;

test('Yandex iOS plugin forwards raw impression data through existing guarded events', () => {
  for (const format of ['banner', 'interstitial', 'rewarded']) {
    assert.match(source, new RegExp(`(?:notifyListeners|notifyRequest)\\("${format}Impression",[^\\n]*impressionEvent\\(${format}AdUnitID, impressionData\\)`));
  }
  // Each impression handler itself must drop an event of a replaced ad.
  const handler = (format) => source.match(new RegExp(`didTrackImpression[^\\n]*\\n([^\\n]*)\\n[^\\n]*"${format}Impression"`))?.[1].trim();
  assert.equal(handler('banner'), 'guard self.bannerAdView === bannerAdView else { return }');
  for (const format of ['interstitial', 'rewarded']) {
    assert.equal(handler(format), `guard self.${format}Ad === ${format}Ad, let call = ${format}ShowCall else { return }`);
  }
  assert.match(source, /payload\["impressionData"\] = impressionData\.rawData/);
  assert.match(source, /payload\["impressionData"\] = NSNull\(\)/);
});

test('the Swift payload serializes a raw JSON string and explicit null', t => {
  const compiler = spawnSync('xcrun', ['--find', 'swift'], { encoding: 'utf8' });
  if (compiler.status !== 0) return t.skip('Swift compiler is unavailable');
  // Only the pure payload helper is isolated here. The full native bridge is
  // checked by the consumer's iOS build, not this serialization test.
  const helper = source.match(/    @MainActor private func impressionEvent[\s\S]*?\n    }/);
  assert.ok(helper, 'the archive must include the real helper');
  const raw = '{"revenue":"0.01","currency":"USD","precision":"estimated"}';
  const swift = `import Foundation
struct ImpressionData { let rawData: String }
func adEvent(_ adUnitID: String) -> [String: Any] { ["adUnitId": adUnitID] }
${helper[0].replace('@MainActor private ', '')}
let raw = ${JSON.stringify(raw)}
let values = [impressionEvent("unit", ImpressionData(rawData: raw)), impressionEvent("unit", nil)]
print(String(data: try JSONSerialization.data(withJSONObject: values), encoding: .utf8)!)
`;
  const result = spawnSync(compiler.stdout.trim(), ['-'], { input: swift, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    { adUnitId: 'unit', impressionData: raw },
    { adUnitId: 'unit', impressionData: null },
  ]);
});
