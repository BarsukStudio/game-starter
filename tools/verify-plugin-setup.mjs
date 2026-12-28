#!/usr/bin/env node
// Read-only preflight for the documented Groovy / CocoaPods App layout.
// It checks declared source settings and installed metadata, never native behavior.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url), 'utf8'));
const nativePlugins = {
  '@capacitor/app': ['CapacitorApp', 'AppPlugin'],
  '@capacitor/splash-screen': ['CapacitorSplashScreen', 'SplashScreenPlugin'],
  '@capacitor-community/admob': ['CapacitorCommunityAdmob', 'AdMobPlugin'],
  'capacitor-plugin-yandex-ads': ['CapacitorPluginYandexAds', 'YandexAdsPlugin'],
  'capacitor-plugin-cdv-purchase': ['CapacitorPluginCdvPurchase', 'PurchasePlugin'],
};
const firebasePlugins = {
  '@capacitor-firebase/app': ['CapacitorFirebaseApp', 'FirebaseAppPlugin'],
  '@capacitor-firebase/analytics': ['CapacitorFirebaseAnalytics', 'FirebaseAnalyticsPlugin'],
  '@capacitor-firebase/crashlytics': ['CapacitorFirebaseCrashlytics', 'FirebaseCrashlyticsPlugin'],
};
const metaPackage = '@capgo/capacitor-facebook-analytics';
const metaPlugin = ['CapgoCapacitorFacebookAnalytics', 'FacebookAnalyticsPlugin'];
// A game that routes its native ad network through Remote Config adds this
// plugin. The route falls back to the locale rule, so an unregistered plugin
// shows no error of its own.
const remoteConfigPackage = '@capacitor-firebase/remote-config';
const remoteConfigPlugin = ['CapacitorFirebaseRemoteConfig', 'FirebaseRemoteConfigPlugin'];
// Firebase Performance left the platform in alpha.30: its data went unread, and
// removing an optional SDK lets its effect on ANRs be measured. Each setting is
// checked in the file that owns it, with comments stripped, so a note about the
// removal is not a leftover. This is source evidence: a built artifact can still
// carry the SDK through a path no listed file declares.
const performancePackage = '@capacitor-firebase/performance';
// Where Xcode keeps the SwiftPM lock of App.xcodeproj; it is committed with the project.
const spmResolvedFile = 'ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';
const dsymInputs = [
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}',
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${PRODUCT_NAME}',
  '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Info.plist',
  '${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/GoogleService-Info.plist',
  '${TARGET_BUILD_DIR}/${EXECUTABLE_PATH}',
];
const escape = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|#).*$/gm, '');

/** The body of the first block opened by `header`, by brace balance: a nested block must not end it early. */
function blockBody(source, header) {
  const start = source.search(header);
  if (start < 0) return '';
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    if (source[index] === '{') depth++;
    else if (source[index] === '}' && --depth === 0) return source.slice(open + 1, index);
  }
  return '';
}
const normalizePath = (value) => value.replace(/\$\((\w+)\)/g, '${$1}');

// Blanks comments and the bodies of strings, template literals and regex
// literals, keeping every offset, so a pattern on `code` can only match code and
// a quote's offset finds the string's value. Not a parser: a template literal's
// `${}` is blanked with it, and a regex right after a keyword such as `return`
// reads as division. Neither occurs in the modules checked with it.
export function scanModule(source) {
  let code = '';
  let previous = '';
  const strings = new Map();
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  for (let i = 0; i < source.length;) {
    const char = source[i];
    if (char === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      const close = source[i + 1] === '/' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2) + 2;
      const end = close < (source[i + 1] === '/' ? 0 : 2) ? source.length : close;
      code += blank(source.slice(i, end));
      i = end;
      continue;
    }
    const regex = char === '/' && !/[\w$)\]}]/.test(previous);
    if (char === '"' || char === "'" || char === '`' || regex) {
      let end = i + 1;
      for (let inClass = false; end < source.length; end++) {
        const next = source[end];
        if (next === '\\') { end++; continue; }
        if (next === '\n' && char !== '`') break;
        if (!regex && next === char) break;
        if (regex && next === '[') inClass = true;
        else if (regex && next === ']') inClass = false;
        else if (regex && next === '/' && !inClass) break;
      }
      end = Math.min(end, source.length - 1);
      if (!regex) strings.set(i, source.slice(i + 1, end));
      code += char + blank(source.slice(i + 1, end)) + source[end];
      i = end + 1;
      previous = 'a';
      continue;
    }
    code += char;
    if (!/\s/.test(char)) previous = char;
    i++;
  }
  // `import x from '…'`, `import '…'`, `export … from '…'`; never `import(`.
  const quoted = (match) => strings.get(match.index + match[0].length - 1);
  const staticImports = [...code.matchAll(/(?:^|[;}\s])(?:import|export)\s*(?:[\w$*{},\s]*?\s*from\s*)?['"]/g)]
    .map((match) => ({ specifier: quoted(match), names: (match[0].match(/\{([^}]*)\}/)?.[1] ?? '').split(',').map((name) => name.trim()) }));
  // Only a lone string literal names the module: in `import('../' + name)` the
  // first string is a fragment, not the path.
  const dynamicImports = [...code.matchAll(/\bimport\s*\(\s*(['"]?)/g)].map((match) => {
    const value = match[1] ? quoted(match) : undefined;
    const after = match.index + match[0].length + (value ?? '').length + 1;
    return { index: match.index, specifier: value !== undefined && /^\s*\)/.test(code.slice(after)) ? value : undefined };
  });
  return { code, staticImports, dynamicImports };
}

export function verifyPluginSetup({ root, targets, diagnostics = false, consent = false, meta = false, run = spawnSync }) {
  const errors = [];
  let checks = 0;
  function check(ok, message) {
    checks++;
    if (!ok) errors.push(message);
  }
  if (!Array.isArray(targets) || !targets.length || targets.some((target) => !['web', 'android', 'ios'].includes(target))) {
    return { errors: ['Specify --targets web, android, ios, or a comma-separated combination.'], checks };
  }
  function read(file) {
    try { return fs.readFileSync(path.join(root, file), 'utf8'); }
    catch { check(false, `Missing or unreadable file: ${file}`); return ''; }
  }
  function json(file) {
    try { return JSON.parse(read(file)); }
    catch { check(false, `Invalid JSON: ${file}`); return {}; }
  }
  function plist(file) {
    if (!read(file)) return {};
    const result = run('plutil', ['-convert', 'json', '-o', '-', '--', path.join(root, file)], { encoding: 'utf8' });
    if (result.status !== 0) {
      check(false, `Cannot parse ${file} with plutil (iOS checks require macOS).`);
      return {};
    }
    try { return JSON.parse(result.stdout); }
    catch { check(false, `Invalid plutil output for ${file}`); return {}; }
  }

  const consentAdapters = ['native-admob.js', 'native-yandex.js'].map(file => path.join(root, 'src/js/platform/ads', file));
  consent ||= consentAdapters.some(file => fs.existsSync(file) && /from\s*['"]\.\.\/consent-signals\.js['"]/.test(code(fs.readFileSync(file, 'utf8'))));
  const pkg = json('package.json');
  const cas = Boolean(pkg.dependencies?.['@barsuk/capacitor-cas']);
  // Keep unknown/child audiences restrictive. For an explicitly non-child
  // audience, global denials strand non-TCF users after a notRequired flow.
  const regionalCasConsent = cas && /\baudience\s*:\s*['"]notChildren['"]/.test(code(read('src/js/platform/config.js')));
  check(!cas || !consent, 'CAS owns consent; remove the legacy ConsentSignals integration.');
  const lock = json('package-lock.json');
  const installedLock = json('node_modules/.package-lock.json');
  const declared = { ...pkg.dependencies, ...pkg.devDependencies };
  diagnostics ||= Boolean(declared['@capacitor-firebase/crashlytics']);
  // Meta App Events reads the stored UMP choices, so it brings the ConsentSignals checks.
  meta ||= Boolean(declared[metaPackage]);
  check(!cas || !meta, 'Meta App Events: the opt-in module reads UMP choices; CAS owns consent in its variant.');
  consent ||= meta;
  const remoteConfig = Boolean(declared[remoteConfigPackage]);
  function performanceLeftovers(entries) {
    for (const [file, source, pattern] of entries) {
      const found = String(source).match(pattern)?.[0]?.trim();
      check(!found, `${file}: Firebase Performance leftover \`${found}\`; it is no longer part of the platform.`);
    }
  }
  performanceLeftovers([
    ['package.json', Object.keys(declared).join('\n'), /^@capacitor-firebase\/performance$/m],
    ['package-lock.json', Object.keys(lock.packages ?? {}).join('\n'), /^node_modules\/@capacitor-firebase\/performance$/m],
  ]);
  const groups = [manifest.platform, ...targets.filter((target) => target !== 'web').map((target) => manifest[target])];
  if (diagnostics) groups.push(manifest.diagnostics);
  if (meta) groups.push(manifest.metaAppEvents);
  if (remoteConfig) groups.push(manifest.remoteConfig);
  for (const section of ['dependencies', 'devDependencies']) {
    const expected = Object.assign({}, ...groups.map((group) => group[section]));
    if (cas && section === 'dependencies') {
      for (const name of manifest.advertising.cas.replaces) delete expected[name];
      Object.assign(expected, manifest.advertising.cas.dependencies);
    }
    for (const [name, baseline] of Object.entries(expected)) {
      const pin = pkg[section]?.[name];
      const version = manifest.acceptedPins?.[name]?.includes(pin) ? pin : baseline;
      const key = `node_modules/${name}`;
      const entry = lock.packages?.[key];
      const installed = installedLock.packages?.[key];
      const actual = json(`${key}/package.json`);
      check(pkg[section]?.[name] === version, `${name}: ${section} must pin ${version}; found ${pkg[section]?.[name] ?? 'missing'}.`);
      check(lock.packages?.['']?.[section]?.[name] === version, `${name}: root lockfile pin differs from the baseline.`);
      check(/^(https:|file:)/.test(version) ? entry?.resolved === version : entry?.version === version, `${name}: resolved lockfile entry differs from the baseline.`);
      if (version.startsWith('file:')) {
        const archive = manifest.localArchives?.[name];
        if (name === 'capacitor-plugin-cdv-purchase') {
          const entryPath = path.join(root, key, 'dist/index.js');
          check(actual.main === 'dist/index.js' && actual.module === 'dist/index.js'
            && actual.exports?.['.']?.import === './dist/index.js'
            && fs.existsSync(entryPath) && createHash('sha256').update(fs.readFileSync(entryPath)).digest('hex') === archive.entrySha256,
          'Purchase plugin: expected the reviewed dist/index.js entry point.');
        }
        check(Boolean(archive) && entry?.integrity === archive.integrity && actual.version === archive.version,
          `${name}: local candidate archive must match the reviewed integrity and version.`);
      }
      check(Boolean(entry?.integrity) && installed?.integrity === entry.integrity && installed?.resolved === entry.resolved
        && installed?.version === entry.version && actual.version === entry.version, `${name}: installed metadata differs from package-lock.json; reinstall the declared dependencies.`);
    }
  }
  const plugins = { ...nativePlugins, '@capacitor-firebase/analytics': firebasePlugins['@capacitor-firebase/analytics'], ...(diagnostics ? firebasePlugins : {}), ...(meta ? { [metaPackage]: metaPlugin } : {}), ...(remoteConfig ? { [remoteConfigPackage]: remoteConfigPlugin } : {}) };
  if (cas) {
    for (const name of manifest.advertising.cas.replaces) {
      delete plugins[name];
      check(!declared[name] && !lock.packages?.[`node_modules/${name}`], `CAS: legacy plugin ${name} must be absent.`);
    }
    plugins['@barsuk/capacitor-cas'] = ['BarsukCapacitorCas', 'CASAdsPlugin'];
    plugins['@capacitor-firebase/analytics'] = firebasePlugins['@capacitor-firebase/analytics'];
    read('src/js/platform/ads/ad-revenue.js');
    const pin = pkg.dependencies['@barsuk/capacitor-cas'];
    const archive = pin?.startsWith('file:') ? path.join(root, pin.slice(5)) : '';
    check(Boolean(archive) && fs.existsSync(archive) && 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64') === manifest.localArchives['@barsuk/capacitor-cas'].integrity,
      'CAS: archive bytes must match the reviewed plugin integrity.');
    const adapter = code(read('src/js/platform/ads/native-cas.js'));
    check(adapter.includes('@barsuk/capacitor-cas') && adapter.includes("'adEvent'") && adapter.includes('recordCasImpression(event)'), 'CAS: adapter must bind native events and custom revenue.');
    check(!/native-admob|native-yandex/.test(code(read('src/js/platform/bridge.js'))), 'CAS: bridge must not import legacy native adapters.');
    check(adapter.includes('applyConsentStatus(result.consentStatus)') && adapter.includes('applyConsentStatus(result.status)'),
      'CAS: automatic and manual CMP completion must update privacy availability.');
    check(!adapter.includes('activateNativeAnalytics'), 'CAS Analytics: collection must not depend on CMP completion.');
  }
  // Game events: the game declares names, fields and emit points in
  // src/js/game-events.js; the channel and the native transport are the
  // template's, byte for byte. Wiring is checked here; whether an event fires at
  // the right moment is the game's own tests, and delivery is a device check.
  const gameEvents = ['src/js/game-events.js', 'src/js/platform/game-event-channel.js'].some((file) => fs.existsSync(path.join(root, file)));
  const sameAsTemplate = (file) => read(`src/js/platform/${file}`) === fs.readFileSync(new URL(`../template/platform/${file}`, import.meta.url), 'utf8');
  if (cas || gameEvents) {
    check(sameAsTemplate('native-analytics.js'), 'Native Analytics: event transport differs from the reviewed template.');
  }
  if (gameEvents) {
    check(sameAsTemplate('game-event-channel.js'), 'Game events: channel differs from the reviewed template.');
    const imports = (scanned, name, specifier) => scanned.staticImports.some((entry) => entry.specifier === specifier && entry.names.includes(name));
    const registry = scanModule(read('src/js/game-events.js'));
    check(imports(registry, 'createGameEventChannel', './platform/game-event-channel.js') && /\bcreateGameEventChannel\s*\(/.test(registry.code),
      'Game events: src/js/game-events.js must declare its events through createGameEventChannel.');
    // Node tests import the registry, and the web build must not reach an SDK through it.
    check([...registry.staticImports, ...registry.dynamicImports].every(({ specifier }) => specifier?.startsWith('.')),
      'Game events: src/js/game-events.js must not import a package.');
    const entryFile = 'src/js/platform/bootstrap.js';
    const entry = scanModule(read(entryFile));
    // A top-level statement of its own: not inside a function, a condition or an expression.
    const subscription = [...entry.code.matchAll(/\bsubscribeGameEvents\s*\(\s*logNativeAnalytics\s*\)/g)].find(({ index }) => {
      const before = entry.code.slice(0, index);
      const depth = (open, close) => before.split(open).length - before.split(close).length;
      return depth('{', '}') === 0 && depth('(', ')') === 0 && /(?:^|[;}])\s*$/.test(before);
    })?.index ?? -1;
    // The bundler resolves `../main` to `../main.js`; this check does not, so a
    // local module counts only when its specifier names an existing file.
    const isFile = (file) => Boolean(fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile());
    const local = (from, specifier) => path.posix.join(path.posix.dirname(from), specifier);
    const gameLoads = entry.dynamicImports.map(({ specifier }) => specifier?.startsWith('.') && local(entryFile, specifier));
    // Static imports run before any statement of the entry module, so a game
    // module reachable through them emits before the subscription exists.
    const reachable = new Set();
    const unresolved = [];
    (function walk(file) {
      if (reachable.has(file)) return;
      if (!isFile(file)) { unresolved.push(file); return; }
      reachable.add(file);
      for (const { specifier } of scanModule(fs.readFileSync(path.join(root, file), 'utf8')).staticImports) {
        if (specifier?.startsWith('.')) walk(local(file, specifier));
      }
    })(entryFile);
    check(imports(entry, 'logNativeAnalytics', './native-analytics.js') && imports(entry, 'subscribeGameEvents', '../game-events.js')
      && subscription >= 0 && entry.dynamicImports.length > 0 && entry.dynamicImports[0].index > subscription
      && gameLoads.every((file) => file && isFile(file) && !reachable.has(file)),
    'Game events: src/js/platform/bootstrap.js must subscribe logNativeAnalytics in a top-level statement before it dynamically imports the game module by a literal path, and import that module nowhere statically.');
    check(!unresolved.length, `Game events: name local modules by their file; cannot follow the static imports of bootstrap.js to ${unresolved.join(', ')}.`);
  }
  const revenueFile = 'src/js/platform/ads/ad-revenue.js';
  if (fs.existsSync(path.join(root, revenueFile))) {
    check(read(revenueFile) === fs.readFileSync(new URL(cas ? '../template/variants/cas/platform/ads/ad-revenue.js' : '../template/platform/ads/ad-revenue.js', import.meta.url), 'utf8'),
      'Revenue: collector differs from the shared starter template; review the schema before updating consumers.');
    check(Boolean(declared['@capacitor-firebase/analytics']), 'Revenue: Firebase Analytics dependency is required.');
    for (const provider of cas ? [] : ['admob', 'yandex']) {
      const adapter = code(read(`src/js/platform/ads/native-${provider}.js`));
      check(/import\s*\{\s*bindAdRevenueEvents\s*\}\s*from\s*['"]\.\/ad-revenue\.js['"]/.test(adapter)
        && new RegExp(`await\\s+bindAdRevenueEvents\\(\\s*\\w+,\\s*['"]${provider}['"],`).test(adapter),
      `Revenue: ${provider} adapter must await collector binding.`);
      const mappings = provider === 'admob'
        ? { banner: 'BannerAdPluginEvents.AdPaid', interstitial: 'InterstitialAdPluginEvents.AdImpression', rewarded: 'RewardAdPluginEvents.AdImpression' }
        : { banner: "'bannerImpression'", interstitial: "'interstitialImpression'", rewarded: "'rewardedImpression'" };
      for (const [format, event] of Object.entries(mappings)) {
        check(adapter.includes(`${format}: ${event}`), `Revenue: ${provider} ${format} event binding is missing.`);
      }
    }

    if (!cas && targets.includes('android')) {
      const yandex = code(read('node_modules/capacitor-plugin-yandex-ads/android/src/main/kotlin/com/barsukstudio/plugins/yandexads/YandexAdsPlugin.kt'));
      for (const format of ['banner', 'interstitial', 'rewarded']) {
        check(new RegExp(`(?:notifyListeners|notifyRequest)\\("${format}Impression",\\s*adEvent\\(${format}AdUnitId\\)\\.put\\("impressionData",\\s*impressionData\\?\\.rawData\\)\\)`).test(yandex),
          `Revenue: Android Yandex ${format} must forward impressionData.rawData.`);
      }
    }
    if (!cas && targets.includes('ios')) {
      const yandex = code(read('node_modules/capacitor-plugin-yandex-ads/ios/Sources/YandexAdsPlugin/YandexAdsPlugin.swift'));
      check(/payload\["impressionData"\]\s*=\s*impressionData\.rawData/.test(yandex)
        && /payload\["impressionData"\]\s*=\s*NSNull\(\)/.test(yandex),
      'Revenue: iOS Yandex must forward nullable impressionData.rawData.');
      for (const format of ['banner', 'interstitial', 'rewarded']) {
        check(new RegExp(`(?:notifyListeners|notifyRequest)\\("${format}Impression",[^\\n]*impressionEvent\\(${format}AdUnitID, impressionData\\)`).test(yandex),
          `Revenue: iOS Yandex ${format} must forward impressionData.rawData.`);
      }
    }
  }

  if (meta) {
    check(sameAsTemplate('meta-app-events.js'), 'Meta App Events: module differs from the reviewed template.');
    check(sameAsTemplate('consent-signals.js'), 'Meta App Events: consent signals differ from the reviewed template.');
    // The template bridge starts Meta through `nativeAdHooks.onAdMobReady`, and
    // the template revenue collector and purchase adapter report value through
    // `onAdRevenue` and `onPurchase`; the game's platform entry sets all three
    // (native-ad-hooks.js).
    const sources = [];
    (function collect(dir) {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const file = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) collect(file);
        else if (file.endsWith('.js')) sources.push(scanModule(fs.readFileSync(path.join(root, file), 'utf8')));
      }
    })('src/js');
    const importsName = (module, name, suffix) => module.staticImports.some((entry) => entry.specifier?.endsWith(suffix) && entry.names.includes(name));
    for (const [hook, name] of [
      ['onAdMobReady', 'startMetaAppEvents'],
      ['onAdRevenue', 'logMetaAdRevenue'],
      ['onPurchase', 'logMetaPurchase'],
    ]) {
      check(sources.some((module) => importsName(module, name, '/meta-app-events.js')
        && importsName(module, 'nativeAdHooks', '/native-ad-hooks.js')
        // The function itself, not its result: `startMetaAppEvents()` would start
        // Meta before consent and leave the bridge a promise.
        // A semicolon or the end of the file: a line end alone would let `()` on
        // the next line call it.
        && new RegExp(`\\bnativeAdHooks\\.${hook}\\s*=\\s*${name}\\s*(?:;|$)`).test(module.code)),
      `Meta App Events: set nativeAdHooks.${hook} = ${name} in the platform entry.`);
    }
  }

  if (diagnostics) {
    read('src/js/platform/diagnostics.js');
    const controller = code(read('src/js/platform/index.js'));
    const shell = code(read('src/js/platform/native-shell.js'));
    check(/import\s*\{\s*initializeDiagnostics\s*\}\s*from\s*['"]\.\/diagnostics\.js['"]/.test(controller)
      && /initializeDiagnostics\(\)/.test(controller), 'Diagnostics: initializeDiagnostics must be imported and called by the controller.');
    check(/import\s*\{\s*markSplashHidden\s*\}\s*from\s*['"]\.\/diagnostics\.js['"]/.test(shell)
      && /await SplashScreen\.hide\(\);\s*markSplashHidden\(\)/.test(shell), 'Diagnostics: markSplashHidden must run after SplashScreen.hide succeeds.');
  }

  if (targets.includes('android')) {
    // The purchase plugin's Android bridge must be the reviewed source: it emits a
    // purchase snapshot only when the one-time purchase query succeeded, and an
    // overlapping query cannot finish with another query's list. Hashed like the
    // iOS bridge below, for the same reason.
    if (declared['capacitor-plugin-cdv-purchase']) {
      const source = path.join(root, 'node_modules/capacitor-plugin-cdv-purchase/android/src/main/java/cc/fovea/iap/PurchasePlugin.java');
      check(fs.existsSync(source) && createHash('sha256').update(fs.readFileSync(source)).digest('hex') === manifest.android.purchasePluginSourceSha256,
        'Android: capacitor-plugin-cdv-purchase PurchasePlugin.java must be the reviewed source (purchase snapshot only from a successful one-time purchase query, per-query results); install the starter archive.');
    }
    const rootGradle = code(read('android/build.gradle'));
    const appGradle = code(read('android/app/build.gradle'));
    const variables = code(read('android/variables.gradle'));
    if (!cas) {
      const version = manifest.advertising.admob.androidSdkVersion;
      check(new RegExp(`^\\s*playServicesAdsVersion\\s*=\\s*['"]${escape(version)}['"]\\s*;?\\s*$`, 'm').test(variables),
        `Android: playServicesAdsVersion must pin ${version} in variables.gradle.`);
      // The Yandex SDK left Maven Central after 8.6.0. A warm Gradle cache hides the missing repository.
      const repository = manifest.android.yandexAdsRepository;
      check(new RegExp(`\\burl\\b[\\s=(]*(?:uri\\()?['"]${escape(repository)}['"]`).test(rootGradle.match(/\ballprojects\b[\s\S]*/)?.[0] ?? ''),
        `Android: allprojects.repositories must include ${repository}; the Yandex Ads SDK is published only there.`);
    }
    const generated = code(read('android/app/capacitor.build.gradle'));
    const registry = json('android/app/src/main/assets/capacitor.plugins.json');
    const xml = (file) => read(file).replace(/<!--[\s\S]*?-->/g, '');
    const debugManifest = 'android/app/src/debug/AndroidManifest.xml';
    performanceLeftovers([
      ['android/build.gradle', rootGradle, /com\.google\.firebase:perf-plugin[\w.:-]*/],
      // The Gradle plugin id and the SDK artifact, including -ktx and BoM-less pins.
      ['android/app/build.gradle', appGradle, /com\.google\.firebase[.:]firebase-perf[\w.:$-]*/],
      ['android/variables.gradle', variables, /\bfirebasePerfVersion\b.*/],
      ['android/app/capacitor.build.gradle', generated, /.*capacitor-firebase-performance.*/],
      ['android/capacitor.settings.gradle', code(read('android/capacitor.settings.gradle')), /.*capacitor-firebase-performance.*/],
      ['android/app/src/main/assets/capacitor.plugins.json', Array.isArray(registry) ? registry.map((plugin) => plugin.pkg).join('\n') : '', /^@capacitor-firebase\/performance$/m],
      ['android/app/src/main/AndroidManifest.xml', xml('android/app/src/main/AndroidManifest.xml'), /firebase_performance_\w+/],
      ...(fs.existsSync(path.join(root, debugManifest)) ? [[debugManifest, xml(debugManifest), /firebase_performance_\w+/]] : []),
    ]);
    const classpaths = { ...manifest.android.classpaths, ...(cas ? { 'com.cleveradssolutions:gradle-plugin': manifest.advertising.cas.sdkVersion } : {}), ...(diagnostics ? manifest.diagnostics.androidClasspaths : {}) };
    for (const [coordinate, version] of Object.entries(classpaths)) {
      check(new RegExp(`\\bclasspath\\s+['"]${escape(coordinate)}:${escape(version)}['"]`).test(rootGradle), `Android: missing active classpath ${coordinate}:${version}.`);
    }
    for (const [key, value] of Object.entries({ ...manifest.android.variables, ...(diagnostics ? manifest.diagnostics.androidVariables : {}) })) {
      check(new RegExp(`^\\s*${key}\\s*=\\s*['"]?${escape(value)}['"]?\\s*;?\\s*$`, 'm').test(variables), `Android: ${key} must be ${value} in variables.gradle.`);
    }
    for (const name of Object.keys(plugins)) {
      const project = name.replace(/^@/, '').replace('/', '-');
      check(new RegExp(`implementation\\s+project\\(['"]:${escape(project)}['"]\\)`).test(generated), `Android: ${name} missing from generated dependencies; run cap:sync:android.`);
      // Capacitor loads the plugin by its class; an entry without one throws at startup.
      check(Array.isArray(registry) && registry.some((plugin) => plugin.pkg === name && plugin.classpath), `Android: ${name} missing from the generated plugin registry.`);
    }
    if (cas) {
      check(Array.isArray(registry) && !registry.some(plugin => manifest.advertising.cas.replaces.includes(plugin.pkg)), 'CAS Android: legacy native bridges remain registered; sync the selected stack.');
      check(/apply plugin:\s*['"]com\.cleveradssolutions\.gradle-plugin['"]/.test(appGradle) && /includeOptimalAds\s*=\s*true/.test(appGradle), 'CAS Android: apply the CAS plugin and select Optimal mediation.');
      const source = read('android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
      for (const [key, value] of Object.entries({ firebase_analytics_collection_enabled: true,
        google_analytics_tcf_data_enabled: true, google_analytics_default_allow_ad_storage: regionalCasConsent,
        google_analytics_default_allow_ad_user_data: regionalCasConsent ? 'eu_consent_policy' : false,
        google_analytics_default_allow_ad_personalization_signals: regionalCasConsent ? 'eu_consent_policy' : false })) {
        const tag = [...source.matchAll(/<meta-data\b[^>]*>/g)].map(([tag]) => tag).find(tag => tag.includes(`android:name="${key}"`));
        check(tag?.includes(`android:value="${value}"`), `CAS Android Analytics: ${key} must be ${value}.`);
      }
      const namespace = appGradle.match(/\bnamespace\s*=?\s*['"]([^'"]+)['"]/)?.[1]
        ?? appGradle.match(/\bapplicationId\s*=?\s*['"]([^'"]+)['"]/)?.[1];
      const application = source.match(/<application\b[^>]*android:name="([^"]+)"/)?.[1];
      const className = application?.startsWith('.') ? namespace + application : application;
      const startup = className ? code(read(`android/app/src/main/java/${className.replaceAll('.', '/')}.java`)) : '';
      check(/\bonCreate\s*\(\)\s*\{[\s\S]*setAnalyticsCollectionEnabled\(true\)/.test(startup),
        'CAS Android Analytics: registered Application must enable collection independently of CAS before WebView startup.');
      check(appGradle.includes('com.google.firebase:firebase-analytics:$firebaseAnalyticsVersion'),
        'CAS Android Analytics: Application needs the pinned Firebase Analytics dependency.');
    }
    const namespace = appGradle.match(/\bnamespace\s*=?\s*['"]([^'"]+)['"]/)?.[1]
      ?? appGradle.match(/\bapplicationId\s*=?\s*['"]([^'"]+)['"]/)?.[1];
    check(Boolean(namespace), 'Android: application namespace is missing.');
    if (namespace) {
      const folder = `android/app/src/main/java/${namespace.replaceAll('.', '/')}`;
      // String literals are emptied first, so their braces and "//" are not code; then a
      // trailing // comment goes, so a commented-out registration does not count.
      const activity = code(read(`${folder}/MainActivity.java`))
        .replace(/"(?:\\.|[^"\\\n])*"/g, '""').replace(/\/\/.*$/gm, '');
      const onCreate = blockBody(activity, /\bonCreate\s*\([^)]*\)\s*\{/);
      const appPlugin = (className, jsName, label) => {
        const plugin = code(read(`${folder}/${className}.java`));
        const registration = onCreate.search(new RegExp(`\\bregisterPlugin\\s*\\(${className}\\.class\\)\\s*;`));
        check(registration >= 0 && onCreate.search(/\bsuper\.onCreate\s*\(/) > registration,
          `${label}: register ${className} inside onCreate before super.onCreate.`);
        check(new RegExp(`\\bpackage\\s+${escape(namespace)}\\s*;`).test(plugin)
          && new RegExp(`@CapacitorPlugin\\(name\\s*=\\s*"${jsName}"\\)`).test(plugin)
          && new RegExp(`class ${className} extends Plugin`).test(plugin),
          `${label}: ${className} must declare the application package and Capacitor name.`);
      };
      // Capacitor's Bridge.launchIntent catches only ActivityNotFoundException: a
      // default https handler whose activity is not exported threw SecurityException
      // from a privacy or store link and crashed the app.
      appPlugin('ExternalLinksPlugin', 'ExternalLinks', 'Android external links');
      if (consent) appPlugin('ConsentSignalsPlugin', 'ConsentSignals', 'Android consent');
    }
    if (meta) {
      const source = xml('android/app/src/main/AndroidManifest.xml');
      const metaData = (key) => [...source.matchAll(/<meta-data\b[^>]*>/g)].map(([tag]) => tag).find((tag) => tag.includes(`android:name="${key}"`));
      check(/xmlns:tools="http:\/\/schemas\.android\.com\/tools"/.test(source)
        && [...source.matchAll(/<provider\b[^>]*>/g)].some(([tag]) => tag.includes('android:name="com.facebook.internal.FacebookInitProvider"')
          && tag.includes('tools:node="remove"')), 'Meta Android: remove com.facebook.internal.FacebookInitProvider with tools:node="remove".');
      for (const key of ['com.facebook.sdk.AutoInitEnabled', 'com.facebook.sdk.AutoLogAppEventsEnabled']) {
        check(metaData(key)?.includes('android:value="false"') === true, `Meta Android: ${key} must be false.`);
      }
      for (const key of ['com.facebook.sdk.ApplicationId', 'com.facebook.sdk.ClientToken']) {
        const value = metaData(key)?.match(/android:value="([^"]+)"/)?.[1] ?? '';
        // An empty string resource builds and ships, and the SDK then fails at its start.
        const resource = value.match(/^@string\/(\w+)$/)?.[1];
        check(resource ? new RegExp(`<string name="${resource}"[^>]*>\\s*[^<\\s]`).test(xml('android/app/src/main/res/values/strings.xml')) : Boolean(value),
          `Meta Android: ${key} is missing.`);
      }
      check(!/\bfacebookSdkVersion\b/.test(variables) || new RegExp(`^\\s*facebookSdkVersion\\s*=\\s*['"]${escape(manifest.metaAppEvents.androidSdkVersion)}['"]`, 'm').test(variables),
        `Meta Android: facebookSdkVersion must stay ${manifest.metaAppEvents.androidSdkVersion}.`);
    }
    if (diagnostics) {
      for (const plugin of ['com.google.gms.google-services', 'com.google.firebase.crashlytics']) {
        check(new RegExp(`^\\s*apply plugin:\\s*['"]${escape(plugin)}['"]`, 'm').test(appGradle), `Android: ${plugin} is not applied.`);
      }
      check(/implementation\s+["']com\.google\.firebase:firebase-crashlytics-ndk:\$firebaseCrashlyticsVersion["']/.test(appGradle), 'Android: NDK capture must use the same firebaseCrashlyticsVersion as Crashlytics.');
      const appId = appGradle.match(/\bapplicationId\s*=?\s*['"]([^'"]+)['"]/)?.[1];
      const firebase = json('android/app/google-services.json');
      check(Boolean(appId) && Boolean(firebase.project_info?.project_id)
        && Array.isArray(firebase.client) && firebase.client.some((client) => client.client_info?.android_client_info?.package_name === appId
          && client.client_info?.mobilesdk_app_id?.includes(':android:')), 'Android: google-services.json must contain a Firebase client matching applicationId.');
      const androidManifest = read('android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
      const tag = [...androidManifest.matchAll(/<meta-data\b[^>]*>/g)].map(([value]) => value)
        .find((value) => value.includes('"firebase_crashlytics_collection_enabled"'));
      check(!tag || !tag.includes('android:value="false"'), 'Android: firebase_crashlytics_collection_enabled disables diagnostics.');
    }
    // Mediation stays game-owned, so these checks wake only when the game declares
    // the Meta adapter. The declaration is read from every file that may own it: a
    // line kept in build.config.mjs but lost from the generated Gradle file after a
    // plain `cap sync` would otherwise drop the adapter without a word.
    const buildConfig = fs.existsSync(path.join(root, 'scripts/build.config.mjs')) ? code(read('scripts/build.config.mjs')) : '';
    // The coordinate alone counts as a declaration, so a Gradle variable or a
    // concatenated version still wakes the checks and then fails the literal pin.
    const metaAdapter = /com\.google\.ads\.mediation:facebook(?![\w.-])(?::([^"'\s)]+))?/g;
    const metaDeclarations = [
      ['scripts/build.config.mjs', buildConfig],
      ['android/app/capacitor.build.gradle', generated],
      ['android/app/build.gradle', appGradle],
    ].flatMap(([file, source]) => [...source.matchAll(metaAdapter)].map((match) => [file, match[1]]));
    if (metaDeclarations.length) {
      const pin = manifest.advertising.admob.mediation.meta.androidAdapter;
      for (const [file, version] of metaDeclarations) {
        check(version === pin, `Meta mediation Android: ${file} must pin com.google.ads.mediation:facebook:${pin}, found ${version ?? 'no literal version'}.`);
      }
      check(!buildConfig.match(metaAdapter) || Boolean(generated.match(metaAdapter)),
        'Meta mediation Android: the adapter declared in scripts/build.config.mjs is missing from capacitor.build.gradle; run cap:sync:android.');
      // Audience Network caches video through a local proxy on 127.0.0.1, which
      // Android 9+ blocks as cleartext unless the app allows that one host.
      const application = xml('android/app/src/main/AndroidManifest.xml').match(/<application\b[^>]*>/)?.[0] ?? '';
      const configName = application.match(/android:networkSecurityConfig\s*=\s*"@xml\/([\w.]+)"/)?.[1];
      const securityConfig = configName ? xml(`android/app/src/main/res/xml/${configName}.xml`) : '';
      // The file exists for that exception alone, so it is read as a whole rather
      // than block by block: every domain-config permits cleartext and names only
      // 127.0.0.1. Nested or extra blocks would need a parser to judge safely.
      const domainConfigs = [...securityConfig.matchAll(/<domain-config\b[^>]*>/g)].map(([tag]) => tag);
      const domains = [...securityConfig.matchAll(/<domain\b[^>]*>\s*([^<\s]+)\s*<\/domain>/g)].map((match) => match[1]);
      check(Boolean(configName) && domainConfigs.length > 0 && domains.includes('127.0.0.1')
        && domainConfigs.every((tag) => /cleartextTrafficPermitted\s*=\s*["']true["']/.test(tag)),
        'Meta mediation Android: <application> needs android:networkSecurityConfig allowing cleartext to 127.0.0.1 for the Audience Network media cache.');
      check(domains.every((domain) => domain === '127.0.0.1') && !/<base-config\b[^>]*cleartextTrafficPermitted\s*=\s*["']true["']/.test(securityConfig),
        'Meta mediation Android: the network security config may allow cleartext only to 127.0.0.1, not to other domains or in base-config.');
    }
  }

  if (targets.includes('ios')) {
    // The purchase plugin's iOS bridge must be the reviewed source: iOS 15 Restore
    // needs its receipt metadata path, and it never delivers a StoreKit transaction
    // that failed verification (the JS layer has no receipt validator). The pin and
    // the lockfile name the starter's archive; the hash covers what is compiled,
    // because an installed source can still be edited or patched after install.
    if (declared['capacitor-plugin-cdv-purchase']) {
      const source = path.join(root, 'node_modules/capacitor-plugin-cdv-purchase/ios/Sources/PurchasePlugin/PurchasePlugin.swift');
      check(fs.existsSync(source) && createHash('sha256').update(fs.readFileSync(source)).digest('hex') === manifest.ios.purchasePluginSourceSha256,
        'iOS: capacitor-plugin-cdv-purchase PurchasePlugin.swift must be the reviewed source (iOS 15 receipt metadata, no unverified delivery); install the starter archive.');
    }
    // Capacitor picks the iOS package manager the same way: a CapApp-SPM folder
    // means Swift Package Manager, otherwise CocoaPods.
    const spm = fs.existsSync(path.join(root, 'ios/App/CapApp-SPM'));
    check(!(spm && cas), 'CAS iOS: the CAS SDK ships through its CocoaPods spec repository; keep CAS games on CocoaPods.');
    const podfile = spm ? '' : code(read('ios/App/Podfile'));
    // `cap sync ios` rewrites the body of capacitor_pods, so a pod placed there
    // vanishes on the next sync, and with it every check that found it. The block
    // is cut exactly as Capacitor cuts it: up to the first unindented `end`.
    const ownPods = podfile.replace(/def capacitor_pods[\s\S]+?\nend/, '');
    const podLock = spm ? '' : read('ios/App/Podfile.lock');
    // `cap sync ios` regenerates CapApp-SPM/Package.swift from the npm plugins;
    // packages beyond them live in App.xcodeproj and resolve into Package.resolved.
    const spmManifest = spm ? code(read('ios/App/CapApp-SPM/Package.swift')) : '';
    const spmPins = spm ? Object.fromEntries((json(spmResolvedFile).pins ?? []).map((pin) => [pin.identity, pin.state?.version])) : {};
    // One question for both managers: did this native dependency resolve to the pin?
    // Each manager has its own pin; a missing SwiftPM pin fails rather than borrowing the pod's.
    const resolves = (pod, identity, version, spmVersion) => (spm
      ? Boolean(spmVersion) && spmPins[identity] === spmVersion
      : new RegExp(`^  - ${escape(pod)} \\(${escape(version)}\\)`, 'm').test(podLock));
    if (!cas) {
      const version = manifest.advertising.admob.iosSdkVersion;
      check(resolves('Google-Mobile-Ads-SDK', 'swift-package-manager-google-mobile-ads', version, version),
        `iOS: Google-Mobile-Ads-SDK must resolve to ${version}.`);
      const engineVersion = manifest.ios.dependencies['@webview-native-ui/engine'];
      // SwiftPM takes the Engine from the AdMob package manifest; CocoaPods needs the local pod.
      const enginePod = /^\s*pod\s+['"]WebViewNativeUIEngine['"],\s*:path\s*=>\s*['"][^'"]*node_modules\/@webview-native-ui\/engine['"]/m;
      check((spm || enginePod.test(ownPods)) && resolves('WebViewNativeUIEngine', 'engine', engineVersion, engineVersion),
        `iOS: WebViewNativeUIEngine must resolve to ${engineVersion}${spm ? '' : ' from the local npm package, declared outside def capacitor_pods'}.`);
    }
    if (spm) {
      check(new RegExp(`platforms:\\s*\\[\\.iOS\\(\\.v${escape(manifest.ios.deploymentTarget.split('.')[0])}\\)\\]`).test(spmManifest),
        `iOS: CapApp-SPM deployment target must be ${manifest.ios.deploymentTarget}; sync iOS.`);
      // SwiftPM takes the bridge from this package, not from the npm @capacitor/ios sources.
      const capacitor = manifest.ios.dependencies['@capacitor/ios'];
      check(new RegExp(`capacitor-swift-pm\\.git",\\s*exact:\\s*"${escape(capacitor)}"`).test(read('ios/App/CapApp-SPM/Package.swift')) && spmPins['capacitor-swift-pm'] === capacitor,
        `iOS: capacitor-swift-pm must be pinned and resolve to ${capacitor}; sync iOS and resolve packages.`);
    } else {
      check(podLock === read('ios/App/Pods/Manifest.lock'), 'iOS: Pods are out of sync with Podfile.lock.');
      check(new RegExp(`platform\\s*:ios,\\s*['"]${escape(manifest.ios.deploymentTarget)}['"]`).test(podfile), `iOS: Podfile deployment target must be ${manifest.ios.deploymentTarget}.`);
    }
    const registry = json('ios/App/App/capacitor.config.json');
    performanceLeftovers([
      ...(spm ? [
        ['ios/App/CapApp-SPM/Package.swift', spmManifest, /CapacitorFirebasePerformance\b/],
        ['ios/App/App.xcodeproj/project.pbxproj', read('ios/App/App.xcodeproj/project.pbxproj'), /productName = "?FirebasePerformance"?;/],
      ] : [
        ['ios/App/Podfile', podfile, /pod\s+['"](?:Capacitor)?FirebasePerformance\b[^'"]*/],
        ['ios/App/Podfile.lock', podLock, /^ {2}- (?:Capacitor)?FirebasePerformance\b.*/m],
      ]),
      ['ios/App/App/capacitor.config.json', (registry.packageClassList ?? []).join('\n'), /^FirebasePerformancePlugin$/m],
      ['ios/App/App/Info.plist', Object.keys(plist('ios/App/App/Info.plist')).join('\n'), /^firebase_performance_\w+$/m],
    ]);
    for (const [name, [pod, className]] of Object.entries(plugins)) {
      if (spm) {
        // The generated package points at node_modules, whose version the npm checks above pin.
        check(new RegExp(`\\.product\\(name:\\s*"${escape(pod)}"`).test(spmManifest), `iOS: ${pod} missing from CapApp-SPM/Package.swift; sync iOS.`);
      } else {
        check(new RegExp(`^\\s*pod\\s+['"]${pod}['"]`, 'm').test(podfile), `iOS: ${pod} missing from Podfile.`);
        const expectedVersion = json(`node_modules/${name}/package.json`).version;
        check(new RegExp(`^  - ${pod} \\(${escape(expectedVersion)}\\)`, 'm').test(podLock), `iOS: ${pod} missing or stale in Podfile.lock.`);
      }
      check(registry.packageClassList?.includes(className), `iOS: ${className} missing from generated Capacitor registration; sync iOS.`);
    }
    if (cas) {
      check(!/CapacitorCommunityAdmob|CapacitorPluginYandexAds/.test(podfile + podLock), 'CAS iOS: legacy native bridge pods must be absent.');
      check(new RegExp(`^  - CleverAdsSolutions-Base \\(${escape(manifest.advertising.cas.sdkVersion)}\\)`, 'm').test(podLock), 'CAS iOS: resolved SDK must match the pinned CAS version.');
      check(podfile.includes('github.com/cleveradssolutions/CAS-Specs') && new RegExp(`pod ['"]CleverAdsSolutions-SDK/Optimal['"], ['"]${escape(manifest.advertising.cas.sdkVersion)}['"]`).test(podfile), 'CAS iOS: pin Optimal SDK with the CAS Specs source.');
      const info = plist('ios/App/App/Info.plist');
      for (const [key, value] of Object.entries({ FIREBASE_ANALYTICS_COLLECTION_ENABLED: true,
        GOOGLE_ANALYTICS_TCF_DATA_ENABLED: true, GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_STORAGE: regionalCasConsent,
        GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_USER_DATA: regionalCasConsent ? 'eu_consent_policy' : false,
        GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_PERSONALIZATION_SIGNALS: regionalCasConsent ? 'eu_consent_policy' : false })) {
        check(info[key] === value, `CAS iOS Analytics: ${key} must be ${value}.`);
      }
      const delegate = code(read('ios/App/App/AppDelegate.swift'));
      check(/FirebaseApp\.configure\(\)\s*Analytics\.setAnalyticsCollectionEnabled\(true\)/.test(delegate),
        'CAS iOS Analytics: enable collection independently of CAS after Firebase configuration and before WebView startup.');
    }
    const project = plist('ios/App/App.xcodeproj/project.pbxproj');
    const objects = project.objects ?? {};
    const app = Object.values(objects).find((object) => object.isa === 'PBXNativeTarget' && object.name === 'App');
    const projectObject = objects[project.rootObject];
    check(Boolean(app), 'iOS: expected the App target in project.pbxproj.');
    // A package product links only when App lists it and its Frameworks phase carries it.
    const frameworkFiles = (app?.buildPhases ?? []).map((id) => objects[id]).filter((phase) => phase?.isa === 'PBXFrameworksBuildPhase')
      .flatMap((phase) => phase.files ?? []).map((id) => objects[id]);
    const linksProduct = (productName, packageMatches) => (app?.packageProductDependencies ?? []).some((id) => {
      const dependency = objects[id];
      return dependency?.productName === productName && packageMatches(objects[dependency.package])
        && frameworkFiles.some((file) => file?.productRef === id);
    });
    // Some plugins require an SDK with an open `from:` range. A committed
    // Package.resolved keeps the pin only until the next clean resolve; an exact
    // reference in App.xcodeproj is what holds it.
    const pinsExactly = (url, version) => Boolean(version) && (projectObject?.packageReferences ?? []).map((id) => objects[id]).some((object) => object?.isa === 'XCRemoteSwiftPackageReference'
      && String(object.repositoryURL ?? '').toLowerCase().replace(/\.git$/, '') === url
      && object.requirement?.kind === 'exactVersion' && object.requirement.version === version);
    const remotePackage = (repository) => Object.values(objects).find((object) => object.isa === 'XCRemoteSwiftPackageReference'
      && String(object.repositoryURL ?? '').replace(/\.git$/, '').endsWith(`/${repository}`));
    if (spm) {
      check(linksProduct('CapApp-SPM', (pkg) => pkg?.isa === 'XCLocalSwiftPackageReference' && pkg.relativePath === 'CapApp-SPM'),
        "iOS: link the CapApp-SPM package product to target 'App' (Frameworks).");
      if (!cas) {
        const engineVersion = manifest.ios.dependencies['@webview-native-ui/engine'];
        check(pinsExactly('https://github.com/webview-native-ui/engine', engineVersion),
          `iOS: WebViewNativeUIEngine must be pinned exactly (${engineVersion}) as a package reference in App.xcodeproj under Swift Package Manager; the AdMob plugin's open range resolves to the newest tag otherwise.`);
      }
    }
    const projectConfigs = objects[projectObject?.buildConfigurationList]?.buildConfigurations ?? [];
    const appConfigs = objects[app?.buildConfigurationList]?.buildConfigurations ?? [];
    check(appConfigs.length > 0, 'iOS: App build configurations are missing.');
    const settings = appConfigs.map((id) => {
      const config = objects[id];
      const parent = projectConfigs.map((key) => objects[key]).find((entry) => entry.name === config?.name);
      return { ...parent?.buildSettings, ...config?.buildSettings };
    });
    // A conditional setting replaces the plain one wherever its condition holds.
    // The setting every device build falls back to — `[arch=*]`, written by
    // Xcode's per-arch editor, else the plain key — must exist and carry the
    // flag, and so must every other variant (a simulator-only one only when
    // `simulator` is set).
    const linksWith = (config, carries, { simulator }) => {
      const fallback = 'OTHER_LDFLAGS[arch=*]' in config ? 'OTHER_LDFLAGS[arch=*]' : 'OTHER_LDFLAGS';
      return fallback in config && Object.keys(config)
        .filter((key) => /^OTHER_LDFLAGS(\[.*\])?$/.test(key) && (simulator || !key.includes('sdk=iphonesimulator')))
        .every((key) => carries(Array.isArray(config[key]) ? config[key] : String(config[key]).split(/\s+/)));
    };
    // Xcode autolinks SwiftUICore, which exists only on iOS 18+. Supported older
    // systems abort at launch unless the App weak-links it; migrations drop it.
    const weakSwiftUICore = (flags) => flags.some((flag, index) => flag === '-weak_framework' && flags[index + 1] === 'SwiftUICore');
    check(settings.length > 0 && settings.every((config) => linksWith(config, weakSwiftUICore, { simulator: false })),
      `iOS: every App configuration must weak-link SwiftUICore (OTHER_LDFLAGS -weak_framework SwiftUICore) for iOS ${manifest.ios.deploymentTarget}-17.`);
    // The mediation adapters are static archives of Objective-C classes that
    // nothing references by name, and neither they nor the Google Mobile Ads and
    // AppLovin packages pass -ObjC. CocoaPods injected it through its xcconfig;
    // under SwiftPM the App must, or the linker drops the classes and the networks
    // silently stop serving. Simulator builds run mediation too.
    if (spm) {
      check(settings.length > 0 && settings.every((config) => linksWith(config, (flags) => flags.includes('-ObjC'), { simulator: true })),
        'iOS: every App configuration must pass -ObjC (OTHER_LDFLAGS) under Swift Package Manager; the mediation adapters are static Objective-C archives.');
    }
    const phases = (app?.buildPhases ?? []).map((id) => objects[id]);
    if (consent) {
      const included = (kind, name) => phases.some((phase) => phase?.isa === kind && phase.files?.some((id) => {
        const ref = objects[objects[id]?.fileRef];
        return ref?.path === name || ref?.name === name;
      }));
      const source = code(read('ios/App/App/ConsentSignalsPlugin.swift'));
      check(included('PBXSourcesBuildPhase', 'ConsentSignalsPlugin.swift'),
        'iOS consent: ConsentSignalsPlugin.swift must be in App Sources.');
      check(/class ConsentSignalsPlugin\s*:\s*CAPPlugin,\s*CAPBridgedPlugin/.test(source)
        && /jsName\s*=\s*"ConsentSignals"/.test(source), 'iOS consent: missing ConsentSignals Capacitor bridge declaration.');
      for (const method of ['read', 'showConsentForm', 'showPrivacyOptionsForm']) {
        check(source.includes(`CAPPluginMethod(name: "${method}"`) && new RegExp(`\\bfunc ${method}\\(`).test(source),
          `iOS consent: missing registered method ${method}.`);
      }
      const info = plist('ios/App/App/Info.plist');
      check(info.UIMainStoryboardFile === 'Main', 'iOS consent: expected Main launch storyboard in Info.plist.');
      const storyboard = read('ios/App/App/Base.lproj/Main.storyboard').replace(/<!--[\s\S]*?-->/g, '');
      const initial = storyboard.match(/initialViewController="([^"]+)"/)?.[1];
      const controller = [...storyboard.matchAll(/<viewController\b[^>]*>/g)].map(([tag]) => tag)
        .find((tag) => initial && tag.includes(`id="${initial}"`));
      const controllerClass = controller?.match(/customClass="([^"]+)"/)?.[1];
      check(Boolean(controllerClass) && /customModule="App"/.test(controller ?? '')
        && new RegExp(`class ${escape(controllerClass ?? '')}\\s*:\\s*CAPBridgeViewController\\s*\\{\\s*override func capacitorDidLoad\\(\\)\\s*\\{\\s*bridge\\?\\.registerPluginInstance\\(ConsentSignalsPlugin\\(\\)\\)`).test(source),
        'iOS consent: initial storyboard controller must register ConsentSignalsPlugin in capacitorDidLoad.');
      check(included('PBXResourcesBuildPhase', 'Main.storyboard'), 'iOS consent: Main.storyboard must be in App Resources.');
      // A scene delegate that builds its own controller replaces the storyboard's,
      // so the plugin registers only when it builds the registering subclass.
      if (included('PBXSourcesBuildPhase', 'SceneDelegate.swift')) {
        check(!/\bCAPBridgeViewController\s*(?:\.\s*init\s*)?\(/.test(code(read('ios/App/App/SceneDelegate.swift'))),
          'iOS consent: SceneDelegate must create the storyboard controller class that registers ConsentSignalsPlugin, not CAPBridgeViewController.');
      }
      const privacy = plist('ios/App/App/PrivacyInfo.xcprivacy');
      check(privacy.NSPrivacyAccessedAPITypes?.some((entry) => entry.NSPrivacyAccessedAPIType === 'NSPrivacyAccessedAPICategoryUserDefaults'
        && entry.NSPrivacyAccessedAPITypeReasons?.includes('CA92.1')) === true,
        'iOS consent: merge the UserDefaults CA92.1 reason into PrivacyInfo.xcprivacy.');
      check(included('PBXResourcesBuildPhase', 'PrivacyInfo.xcprivacy'), 'iOS consent: PrivacyInfo.xcprivacy must be in App Resources.');
    }

    if (meta) {
      const info = plist('ios/App/App/Info.plist');
      for (const key of ['FacebookAppID', 'FacebookClientToken']) {
        check(typeof info[key] === 'string' && info[key].length > 0, `Meta iOS: ${key} is missing from Info.plist.`);
      }
      for (const key of ['FacebookAutoInitEnabled', 'FacebookAutoLogAppEventsEnabled']) {
        check(info[key] === false, `Meta iOS: ${key} must be false in Info.plist.`);
      }
      // The template starts the SDK itself after consent; an AppDelegate start would bypass that.
      check(!/\bApplicationDelegate\.shared\b/.test(code(read('ios/App/App/AppDelegate.swift'))),
        'Meta iOS: AppDelegate must not initialize the Meta SDK.');
      check(resolves('FBSDKCoreKit', 'facebook-ios-sdk', manifest.metaAppEvents.iosSdkVersion, manifest.metaAppEvents.iosSpmVersion),
        `Meta iOS: FBSDKCoreKit must resolve to ${spm ? manifest.metaAppEvents.iosSpmVersion : manifest.metaAppEvents.iosSdkVersion}.`);
      if (spm) {
        check(pinsExactly('https://github.com/facebook/facebook-ios-sdk', manifest.metaAppEvents.iosSpmVersion),
          `Meta iOS: facebook-ios-sdk must be pinned exactly (${manifest.metaAppEvents.iosSpmVersion}) as a package reference in App.xcodeproj under Swift Package Manager; the plugin's open range resolves to the newest tag otherwise.`);
      }
    }

    if (diagnostics) {
      const delegate = code(read('ios/App/App/AppDelegate.swift'));
      check(/\bimport FirebaseCore\b/.test(delegate) && /\bFirebaseApp\.configure\(\)/.test(delegate), 'iOS: AppDelegate must initialize FirebaseCore.');
      const firebase = plist('ios/App/App/GoogleService-Info.plist');
      check(Boolean(firebase.PROJECT_ID) && firebase.GOOGLE_APP_ID?.includes(':ios:')
        && settings.length > 0 && settings.every((config) => config.PRODUCT_BUNDLE_IDENTIFIER === firebase.BUNDLE_ID), 'iOS: Firebase plist must match the App bundle identifier in every configuration.');
      check(phases.some((phase) => phase?.isa === 'PBXResourcesBuildPhase' && phase.files?.some((id) => {
        const ref = objects[objects[id]?.fileRef];
        return ref?.path === 'GoogleService-Info.plist';
      })), 'iOS: GoogleService-Info.plist must be in App Copy Bundle Resources.');
      if (spm) {
        // SwiftPM takes Core and Crashlytics from one firebase-ios-sdk release.
        check(Boolean(manifest.diagnostics.iosSpmVersion) && spmPins['firebase-ios-sdk'] === manifest.diagnostics.iosSpmVersion, `iOS: firebase-ios-sdk must resolve to ${manifest.diagnostics.iosSpmVersion}.`);
      } else {
        check(resolves('FirebaseCrashlytics', '', manifest.diagnostics.iosSdkVersion), `iOS: FirebaseCrashlytics must resolve to ${manifest.diagnostics.iosSdkVersion}.`);
        check(resolves('FirebaseCore', '', manifest.diagnostics.iosCoreVersion), `iOS: FirebaseCore must resolve to ${manifest.diagnostics.iosCoreVersion}.`);
      }
      const info = plist('ios/App/App/Info.plist');
      check(info.FirebaseCrashlyticsCollectionEnabled !== false, 'iOS: Info.plist disables diagnostic collection.');
      check(settings.length > 0 && settings.every((config) => config.DEBUG_INFORMATION_FORMAT === 'dwarf-with-dsym'), 'iOS: every App configuration must generate DWARF with dSYM.');
      const phase = phases.at(-1);
      const crashlyticsRun = spm ? '"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run"' : '"${PODS_ROOT}/FirebaseCrashlytics/run"';
      check(phase?.isa === 'PBXShellScriptBuildPhase' && code(phase.shellScript ?? '').includes(crashlyticsRun)
        && Number(phase.runOnlyForDeploymentPostprocessing ?? 0) === 0, 'iOS: the final App build phase must run FirebaseCrashlytics/run for normal builds.');
      const inputs = (phase?.inputPaths ?? []).map(normalizePath);
      for (const input of dsymInputs) check(inputs.includes(input), `iOS: Crashlytics input missing: ${input}`);
      if (settings.some((config) => config.ENABLE_USER_SCRIPT_SANDBOXING === 'YES' && config.ENABLE_DEBUG_DYLIB === 'YES')) {
        check(inputs.includes('${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${PRODUCT_NAME}.debug.dylib'), 'iOS: sandboxed debug dylib builds require the debug dylib dSYM input.');
      }
    }
    const metaMediationPackage = spm && remotePackage('googleads-mobile-ios-mediation-meta');
    if (metaMediationPackage) {
      const meta = manifest.advertising.admob.mediation.meta;
      check(Boolean(meta.iosSpmAdapter) && metaMediationPackage.requirement?.kind === 'exactVersion' && metaMediationPackage.requirement?.version === meta.iosSpmAdapter
        && spmPins['googleads-mobile-ios-mediation-meta'] === meta.iosSpmAdapter,
        `Meta mediation iOS: pin googleads-mobile-ios-mediation-meta to exactly ${meta.iosSpmAdapter} in App.xcodeproj.`);
      check(linksProduct('MetaAdapterTarget', (pkg) => pkg === metaMediationPackage), "Meta mediation iOS: link MetaAdapterTarget to target 'App'.");
    }
    if (metaMediationPackage || /^\s*pod\s+['"]GoogleMobileAdsMediationFacebook['"]/m.test(podfile)) {
      const meta = manifest.advertising.admob.mediation.meta;
      if (!spm) {
        check(/^\s*pod\s+['"]GoogleMobileAdsMediationFacebook['"]/m.test(ownPods),
          "Meta mediation iOS: declare GoogleMobileAdsMediationFacebook in target 'App', outside def capacitor_pods.");
        check(new RegExp(`^\\s*pod\\s+['"]GoogleMobileAdsMediationFacebook['"]\\s*,\\s*['"]${escape(meta.iosAdapter)}['"]`, 'm').test(podfile),
          `Meta mediation iOS: pin GoogleMobileAdsMediationFacebook ${meta.iosAdapter} in the Podfile.`);
        check(resolves('GoogleMobileAdsMediationFacebook', '', meta.iosAdapter),
          `Meta mediation iOS: GoogleMobileAdsMediationFacebook must resolve to ${meta.iosAdapter}.`);
      }
      const items = plist('ios/App/App/Info.plist').SKAdNetworkItems;
      const declared = new Set((Array.isArray(items) ? items : []).map((item) => String(item?.SKAdNetworkIdentifier ?? '').toLowerCase()));
      for (const id of meta.skAdNetworkIds) {
        check(declared.has(id), `Meta mediation iOS: SKAdNetworkItems in Info.plist must include ${id}.`);
      }
    }
  }

  if (!cas && targets.some((target) => target !== 'web')) {
    const runner = 'scripts/patch-native-ad-events.mjs';
    if (read(runner)) {
      const result = run(process.execPath, [runner, '--check'], { cwd: root, encoding: 'utf8' });
      check(result.status === 0 && !result.error && !result.signal, 'Native ad patches are missing, drifted, or could not be checked; run the project patch workflow.');
    }
  }
  return { errors, checks };
}

function main() {
  const { values } = parseArgs({ options: { targets: { type: 'string' }, diagnostics: { type: 'boolean' }, consent: { type: 'boolean' }, meta: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('Usage: barsuk-verify-plugins --targets android,ios [--diagnostics] [--consent] [--meta]\nRun from the game root after install and sync. Supports web, Android Groovy and iOS CocoaPods App on macOS. Read-only; no build/device/console proof.');
    return;
  }
  const result = verifyPluginSetup({ root: process.cwd(), targets: values.targets?.split(','), diagnostics: values.diagnostics, consent: values.consent, meta: values.meta });
  for (const error of result.errors) console.error(`FAIL: ${error}`);
  console.log(`${result.errors.length ? 'FAILED' : 'PASSED'}: ${result.checks} source/dependency checks, ${result.errors.length} errors. No native build, device or Firebase delivery was verified.`);
  process.exitCode = result.errors.length ? 1 : 0;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
