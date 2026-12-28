#!/usr/bin/env node
// Export a selected native stack into an empty directory; never overwrite a game.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const template = fileURLToPath(new URL('../template/', import.meta.url));
export const CAS_EXCLUDED_FILES = Object.freeze([
  'platform/ads/native-admob.js', 'platform/ads/native-yandex.js',
  'platform/ads/native-ad-events.js', 'platform/consent-signals.js',
  // Meta App Events reads UMP choices; CAS owns consent in its variant.
  'platform/meta-app-events.js',
  'scripts/admob-files.json', 'scripts/verify-admob.mjs',
  'scripts/patch-native-ad-events.mjs', 'vendor/capacitor-plugin-yandex-ads-1.2.2.tgz',
  'scripts/ad-revenue-test.mjs', 'scripts/ad-revenue-wiring-check.mjs',
  'native/android/ConsentSignalsPlugin.java', 'native/ios/ConsentSignalsPlugin.swift',
]);
const casExcluded = new Set(CAS_EXCLUDED_FILES);

/** Copy shared modules plus the selected advertising overlay to a new project seed. */
export function exportTemplate({ nativeStack, out, casArchive }) {
  if (!['admob', 'cas'].includes(nativeStack)) throw new Error('Choose --native-stack admob or cas explicitly.');
  if (!out) throw new Error('Specify --out <empty-directory>.');
  const destination = path.resolve(out);
  if (fs.existsSync(destination) && fs.readdirSync(destination).length) {
    throw new Error('Template output must be empty; review existing consumer changes separately.');
  }
  // The private plugin is supplied by the caller, never published with this
  // public template. Validate before creating output and copy the same bytes.
  let casBytes;
  let casPath;
  if (casArchive) {
    if (nativeStack !== 'cas') throw new Error('--cas-archive requires --native-stack cas.');
    const manifest = JSON.parse(fs.readFileSync(path.join(template, 'plugins-manifest.json')));
    const name = '@barsuk/capacitor-cas';
    casPath = manifest.advertising.cas.dependencies[name].slice(5);
    casBytes = fs.readFileSync(casArchive);
    if ('sha512-' + createHash('sha512').update(casBytes).digest('base64') !== manifest.localArchives[name].integrity) {
      throw new Error('CAS archive does not match the reviewed integrity.');
    }
  }
  function copy(source, prefix = '') {
    if (!fs.existsSync(source)) return;
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      const relative = `${prefix}${entry.name}`;
      if (nativeStack === 'cas' && casExcluded.has(relative)) continue;
      if (entry.isDirectory()) copy(path.join(source, entry.name), `${relative}/`);
      else {
        const target = path.join(destination, relative.startsWith('platform/') ? `src/js/${relative}` : relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(source, entry.name), target);
      }
    }
  }
  // vendor/ carries the reviewed local archives the manifest pins with file:.
  for (const tree of ['platform', 'scripts', 'native', 'vendor']) copy(path.join(template, tree), `${tree}/`);
  if (nativeStack === 'cas') {
    for (const tree of ['platform', 'scripts', 'native']) copy(path.join(template, 'variants/cas', tree), `${tree}/`);
  }
  if (nativeStack === 'cas') fs.copyFileSync(path.join(template, 'variants/cas/vite.config.ts'), path.join(destination, 'vite.config.ts'));
  if (casBytes) fs.writeFileSync(path.join(destination, casPath), casBytes);
  return destination;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { 'native-stack': { type: 'string' }, out: { type: 'string' }, 'cas-archive': { type: 'string' } } });
  if (values['native-stack'] === 'cas' && !values['cas-archive']) {
    throw new Error('Supply the reviewed local plugin with --cas-archive <file.tgz>.');
  }
  console.log(exportTemplate({ nativeStack: values['native-stack'], out: values.out, casArchive: values['cas-archive'] }));
}
