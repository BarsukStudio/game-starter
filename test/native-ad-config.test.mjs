import assert from 'node:assert/strict';
import test from 'node:test';
import { adSessionStorage, readAdConfig, remoteAdProvider } from '../template/platform/native-ad-config.js';

test('a silent read expires, a denied storage getter does not abort routing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const read = readAdConfig(new Promise(() => {}));
  t.mock.timers.tick(1500);
  await assert.rejects(read, /timed out/);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw Error('denied'); } });
    assert.equal(adSessionStorage(), null);
  } finally {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  }
  assert.equal(remoteAdProvider({ source: 2, value: ' OFF ' }), 'off');
  assert.equal(remoteAdProvider({ source: 1, value: 'off' }), null);
});
