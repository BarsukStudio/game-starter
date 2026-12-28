// A Capacitor proxy can expose a callable "then". Only await the module
// containing it or a native call result, never the proxy itself.
export function readAdConfig(request, timeoutMs = 1500) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Ad config read timed out')), timeoutMs);
  });
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}

export function adSessionStorage() {
  try { return globalThis.sessionStorage; } catch { return null; }
}

export function remoteAdProvider(result) {
  if (result?.source !== 2) return null;
  const value = String(result.value ?? '').trim().toLowerCase();
  return ['admob', 'yandex', 'off'].includes(value) ? value : null;
}
