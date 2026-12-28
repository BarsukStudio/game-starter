import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyPluginSetup } from '../tools/verify-plugin-setup.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url), 'utf8'));

// The reviewed purchase bridges, as the starter's archive ships them.
const purchaseArchive = new URL(`../template/${manifest.platform.dependencies['capacitor-plugin-cdv-purchase'].slice(5)}`, import.meta.url);
const fromPurchaseArchive = (file) => spawnSync('tar', ['-xzOf', fileURLToPath(purchaseArchive), `package/${file}`], { encoding: 'utf8' }).stdout;
const purchaseSourcePath = 'node_modules/capacitor-plugin-cdv-purchase/ios/Sources/PurchasePlugin/PurchasePlugin.swift';
const purchaseSource = fromPurchaseArchive('ios/Sources/PurchasePlugin/PurchasePlugin.swift');
const purchaseJavaPath = 'node_modules/capacitor-plugin-cdv-purchase/android/src/main/java/cc/fovea/iap/PurchasePlugin.java';
const purchaseEntry = fromPurchaseArchive('dist/index.js');
const purchasePackage = fromPurchaseArchive('package.json');
const purchaseJava = fromPurchaseArchive('android/src/main/java/cc/fovea/iap/PurchasePlugin.java');

const externalLinksPlugin = fs.readFileSync(new URL('../template/native/android/ExternalLinksPlugin.java', import.meta.url), 'utf8')
  .replace('YOUR_APPLICATION_PACKAGE', 'test.example');

function fixture(t, { diagnostics = true, purchasePin } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-plugin-setup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const write = (name, contents) => {
    const file = path.join(directory, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  const read = (name) => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
  const groups = [manifest.platform, manifest.android, manifest.ios, ...(diagnostics ? [manifest.diagnostics] : [])];
  const pkg = {
    dependencies: Object.assign({}, ...groups.map((group) => group.dependencies)),
    devDependencies: Object.assign({}, ...groups.map((group) => group.devDependencies)),
  };
  const entries = { '': pkg };
  if (purchasePin) pkg.dependencies['capacitor-plugin-cdv-purchase'] = purchasePin;
  for (const [name, pin] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    const archive = pin.startsWith('file:') ? manifest.localArchives?.[name] : undefined;
    const version = archive?.version ?? (pin.startsWith('https:') ? '1.0.2' : pin);
    entries[`node_modules/${name}`] = { version, resolved: pin, integrity: archive?.integrity ?? `fixture-${name}` };
    write(`node_modules/${name}/package.json`, { name, version });
  }
  write(purchaseSourcePath, purchaseSource);
  write(purchaseJavaPath, purchaseJava);
  write('node_modules/capacitor-plugin-cdv-purchase/package.json', purchasePackage);
  write('node_modules/capacitor-plugin-cdv-purchase/dist/index.js', purchaseEntry);
  write('package.json', pkg);
  write('package-lock.json', { packages: entries });
  write('node_modules/.package-lock.json', { packages: entries });
  const plugins = {
    '@capacitor/app': ['CapacitorApp', 'AppPlugin'],
    '@capacitor/splash-screen': ['CapacitorSplashScreen', 'SplashScreenPlugin'],
    '@capacitor-community/admob': ['CapacitorCommunityAdmob', 'AdMobPlugin'],
    'capacitor-plugin-yandex-ads': ['CapacitorPluginYandexAds', 'YandexAdsPlugin'],
    'capacitor-plugin-cdv-purchase': ['CapacitorPluginCdvPurchase', 'PurchasePlugin'],
    '@capacitor-firebase/analytics': ['CapacitorFirebaseAnalytics', 'FirebaseAnalyticsPlugin'],
    ...(diagnostics ? {
      '@capacitor-firebase/app': ['CapacitorFirebaseApp', 'FirebaseAppPlugin'],
      '@capacitor-firebase/crashlytics': ['CapacitorFirebaseCrashlytics', 'FirebaseCrashlyticsPlugin'],
    } : {}),
  };
  write('android/build.gradle', Object.entries({ ...manifest.android.classpaths, ...(diagnostics ? manifest.diagnostics.androidClasspaths : {}) })
    .map(([name, version]) => `classpath '${name}:${version}'`).join('\n')
    + `\nallprojects { repositories {\nmaven { url "${manifest.android.yandexAdsRepository}" }\n} }`);
  write('android/variables.gradle', Object.entries({ ...manifest.android.variables, playServicesAdsVersion: manifest.advertising.admob.androidSdkVersion, ...(diagnostics ? manifest.diagnostics.androidVariables : {}) })
    .map(([name, version]) => `${name} = '${version}'`).join('\n'));
  write('android/app/build.gradle', `applicationId 'test.example'
apply plugin: 'com.google.gms.google-services'
apply plugin: 'com.google.firebase.crashlytics'
implementation "com.google.firebase:firebase-crashlytics-ndk:$firebaseCrashlyticsVersion"
`);
  write('android/app/capacitor.build.gradle', Object.keys(plugins).map((name) => `implementation project(':${name.replace(/^@/, '').replace('/', '-')}')`).join('\n'));
  write('android/capacitor.settings.gradle', Object.keys(plugins).map((name) => `include ':${name.replace(/^@/, '').replace('/', '-')}'`).join('\n'));
  write('android/app/src/main/assets/capacitor.plugins.json', Object.keys(plugins).map((pkg) => ({ pkg, classpath: `fixture.${pkg}` })));
  write('android/app/src/main/AndroidManifest.xml', '<manifest><application/></manifest>');
  write('android/app/src/main/java/test/example/ExternalLinksPlugin.java', externalLinksPlugin);
  write('android/app/src/main/java/test/example/MainActivity.java',
    'class MainActivity { public void onCreate(Bundle state) { registerPlugin(ExternalLinksPlugin.class); super.onCreate(state); } }');
  write('android/app/google-services.json', { project_info: { project_id: 'test' }, client: [{ client_info: { mobilesdk_app_id: '1:1:android:test', android_client_info: { package_name: 'test.example' } } }] });
  write('ios/App/Podfile', `platform :ios, '${manifest.ios.deploymentTarget}'\n${Object.values(plugins).map(([pod]) => `pod '${pod}'`).join('\n')}\npod 'WebViewNativeUIEngine', :path => '../../node_modules/@webview-native-ui/engine'`);
  const lock = Object.entries(plugins).map(([name, [pod]]) => `  - ${pod} (${entries[`node_modules/${name}`].version}):`).join('\n')
    + `\n  - FirebaseCore (${manifest.diagnostics.iosCoreVersion}):\n  - FirebaseCrashlytics (${manifest.diagnostics.iosSdkVersion}):\n`
    + `  - WebViewNativeUIEngine (${manifest.ios.dependencies['@webview-native-ui/engine']})\n`
    + `  - Google-Mobile-Ads-SDK (${manifest.advertising.admob.iosSdkVersion})\n`;
  write('ios/App/Podfile.lock', lock);
  write('ios/App/Pods/Manifest.lock', lock);
  write('ios/App/App/capacitor.config.json', { packageClassList: Object.values(plugins).map(([, name]) => name) });
  write('ios/App/App/AppDelegate.swift', 'import FirebaseCore\nFirebaseApp.configure()');
  write('ios/App/App/GoogleService-Info.plist', { BUNDLE_ID: 'test.example', GOOGLE_APP_ID: '1:1:ios:test', PROJECT_ID: 'test' });
  write('ios/App/App/Info.plist', {});
  const project = {
    rootObject: 'project',
    objects: {
      project: { isa: 'PBXProject', buildConfigurationList: 'projectConfigs' },
      projectConfigs: { buildConfigurations: ['debug'] },
      debug: { name: 'Debug', buildSettings: { DEBUG_INFORMATION_FORMAT: 'dwarf-with-dsym' } },
      app: { isa: 'PBXNativeTarget', name: 'App', buildConfigurationList: 'configs', buildPhases: ['resources', 'crashlytics'] },
      configs: { buildConfigurations: ['appDebug'] },
      appDebug: { name: 'Debug', buildSettings: { PRODUCT_BUNDLE_IDENTIFIER: 'test.example', OTHER_LDFLAGS: ['-ObjC', '$(inherited)', '-weak_framework', 'SwiftUICore'] } },
      resources: { isa: 'PBXResourcesBuildPhase', files: ['firebaseBuildFile'] },
      firebaseBuildFile: { fileRef: 'firebaseRef' },
      firebaseRef: { path: 'GoogleService-Info.plist' },
      crashlytics: {
        isa: 'PBXShellScriptBuildPhase', runOnlyForDeploymentPostprocessing: 0,
        shellScript: '"${PODS_ROOT}/FirebaseCrashlytics/run"',
        inputPaths: [
          '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}',
          '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${PRODUCT_NAME}',
          '${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Info.plist',
          '$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/GoogleService-Info.plist',
          '$(TARGET_BUILD_DIR)/$(EXECUTABLE_PATH)',
        ],
      },
    },
  };
  write('ios/App/App.xcodeproj/project.pbxproj', project);
  write('scripts/patch-native-ad-events.mjs', 'process.exit(0);');
  write('src/js/platform/diagnostics.js', '// fixture transport');
  write('src/js/platform/index.js', "import { initializeDiagnostics } from './diagnostics.js';\ninitializeDiagnostics();");
  write('src/js/platform/native-shell.js', "import { markSplashHidden } from './diagnostics.js';\nawait SplashScreen.hide();\nmarkSplashHidden();");
  const run = (command, args, options) => command === 'plutil'
    ? { status: 0, stdout: fs.readFileSync(args.at(-1), 'utf8') }
    : spawnSync(command, args, options);
  return {
    directory, write, read, project,
    append: (name, contents) => write(name, fs.readFileSync(path.join(directory, name), 'utf8') + contents),
    verify: (options = {}) => verifyPluginSetup({ root: directory, targets: ['android', 'ios'], diagnostics, run, ...options }),
    remove: (file) => fs.rmSync(path.join(directory, file), { recursive: true }),
  };
}

function casFixture(t) {
  const app = fixture(t);
  const pkg = app.read('package.json');
  const lock = app.read('package-lock.json');
  for (const name of manifest.advertising.cas.replaces) {
    delete pkg.dependencies[name];
    delete lock.packages[`node_modules/${name}`];
  }
  Object.assign(pkg.dependencies, manifest.advertising.cas.dependencies);
  const name = '@barsuk/capacitor-cas';
  const archive = manifest.localArchives[name];
  lock.packages[''] = pkg;
  lock.packages[`node_modules/${name}`] = { ...archive, resolved: pkg.dependencies[name] };
  app.write('package.json', pkg);
  app.write('package-lock.json', lock);
  app.write('node_modules/.package-lock.json', lock);
  app.write(`node_modules/${name}/package.json`, { name, version: archive.version });
  // A synthetic archive must fail the real byte hash; all other CAS checks can
  // still be exercised without embedding the production plugin in this repo.
  app.write(pkg.dependencies[name].slice(5), 'synthetic archive');
  const plugins = {
    '@barsuk/capacitor-cas': ['BarsukCapacitorCas', 'CASAdsPlugin'],
    '@capacitor/app': ['CapacitorApp', 'AppPlugin'],
    '@capacitor/splash-screen': ['CapacitorSplashScreen', 'SplashScreenPlugin'],
    'capacitor-plugin-cdv-purchase': ['CapacitorPluginCdvPurchase', 'PurchasePlugin'],
    ...Object.fromEntries(['app', 'analytics', 'crashlytics'].map(key => {
      const names = { app: ['CapacitorFirebaseApp', 'FirebaseAppPlugin'], analytics: ['CapacitorFirebaseAnalytics', 'FirebaseAnalyticsPlugin'],
        crashlytics: ['CapacitorFirebaseCrashlytics', 'FirebaseCrashlyticsPlugin'] };
      return [`@capacitor-firebase/${key}`, names[key]];
    })),
  };
  app.write('android/app/capacitor.build.gradle', Object.keys(plugins).map(name => `implementation project(':${name.replace(/^@/, '').replace('/', '-')}')`).join('\n'));
  app.write('android/app/src/main/assets/capacitor.plugins.json', Object.keys(plugins).map(pkg => ({ pkg, classpath: `fixture.${pkg}` })));
  app.write('android/build.gradle', Object.entries({ ...manifest.android.classpaths, ...manifest.diagnostics.androidClasspaths,
    'com.cleveradssolutions:gradle-plugin': manifest.advertising.cas.sdkVersion }).map(([name, version]) => `classpath '${name}:${version}'`).join('\n'));
  app.write('android/app/build.gradle', `applicationId 'test.example'
apply plugin: 'com.google.gms.google-services'
apply plugin: 'com.google.firebase.crashlytics'
apply plugin: 'com.cleveradssolutions.gradle-plugin'
includeOptimalAds = true
implementation "com.google.firebase:firebase-analytics:$firebaseAnalyticsVersion"
implementation "com.google.firebase:firebase-crashlytics-ndk:$firebaseCrashlyticsVersion"`);
  app.write('src/js/platform/config.js', "export const config = { ads: { cas: { audience: 'notChildren' } } };");
  app.write('android/app/src/main/AndroidManifest.xml', `<manifest><application android:name=".GameApplication">
${Object.entries({ firebase_analytics_collection_enabled: true, google_analytics_tcf_data_enabled: true,
    google_analytics_default_allow_ad_storage: true, google_analytics_default_allow_ad_user_data: 'eu_consent_policy',
    google_analytics_default_allow_ad_personalization_signals: 'eu_consent_policy' }).map(([key, value]) => `<meta-data android:name="${key}" android:value="${value}"/>`).join('\n')}
</application></manifest>`);
  app.write('android/app/src/main/java/test/example/GameApplication.java', 'class GameApplication extends Application { public void onCreate() { super.onCreate(); FirebaseAnalytics.getInstance(this).setAnalyticsCollectionEnabled(true); } }');
  app.write('ios/App/App/Info.plist', { FIREBASE_ANALYTICS_COLLECTION_ENABLED: true, GOOGLE_ANALYTICS_TCF_DATA_ENABLED: true,
    GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_STORAGE: true, GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_USER_DATA: 'eu_consent_policy',
    GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_PERSONALIZATION_SIGNALS: 'eu_consent_policy' });
  app.write('ios/App/App/AppDelegate.swift', 'import FirebaseCore\nimport FirebaseAnalytics\nFirebaseApp.configure()\nAnalytics.setAnalyticsCollectionEnabled(true)');
  app.write('ios/App/Podfile', `source 'https://github.com/cleveradssolutions/CAS-Specs.git'
platform :ios, '${manifest.ios.deploymentTarget}'
${Object.values(plugins).map(([pod]) => `pod '${pod}'`).join('\n')}
pod 'CleverAdsSolutions-SDK/Optimal', '${manifest.advertising.cas.sdkVersion}'`);
  const podLock = `  - CleverAdsSolutions-Base (${manifest.advertising.cas.sdkVersion}):\n` + Object.entries(plugins).map(([name, [pod]]) => `  - ${pod} (${lock.packages[`node_modules/${name}`].version}):`).join('\n')
    + `\n  - FirebaseCore (${manifest.diagnostics.iosCoreVersion}):\n  - FirebaseCrashlytics (${manifest.diagnostics.iosSdkVersion}):\n`;
  app.write('ios/App/Podfile.lock', podLock); app.write('ios/App/Pods/Manifest.lock', podLock);
  app.write('ios/App/App/capacitor.config.json', { packageClassList: Object.values(plugins).map(([, name]) => name) });
  app.write('src/js/platform/bridge.js', "import './ads/native-cas.js';");
  app.write('src/js/platform/ads/native-cas.js', fs.readFileSync(new URL('../template/variants/cas/platform/ads/native-cas.js', import.meta.url), 'utf8'));
  app.write('src/js/platform/ads/ad-revenue.js', fs.readFileSync(new URL('../template/variants/cas/platform/ads/ad-revenue.js', import.meta.url), 'utf8'));
  app.write('src/js/platform/native-analytics.js', fs.readFileSync(new URL('../template/platform/native-analytics.js', import.meta.url), 'utf8'));
  app.remove('scripts/patch-native-ad-events.mjs');
  return app;
}

test('CAS source baseline passes every check except synthetic archive bytes', (t) => {
  assert.deepEqual(casFixture(t).verify().errors, ['CAS: archive bytes must match the reviewed plugin integrity.']);
});

test('CAS non-child profile rejects global advertising denials and unconditional advertising grants', t => {
  for (const value of [false, true]) {
    const app = casFixture(t);
    const androidPath = 'android/app/src/main/AndroidManifest.xml';
    app.write(androidPath, fs.readFileSync(path.join(app.directory, androidPath), 'utf8')
      .replaceAll('eu_consent_policy', String(value)));
    const info = app.read('ios/App/App/Info.plist');
    info.GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_USER_DATA = value;
    info.GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_PERSONALIZATION_SIGNALS = value;
    app.write('ios/App/App/Info.plist', info);
    const errors = app.verify().errors.join('\n');
    assert.match(errors, /google_analytics_default_allow_ad_user_data must be eu_consent_policy/);
    assert.match(errors, /GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_USER_DATA must be eu_consent_policy/);
  }
});

test('CAS child and unspecified audiences retain restrictive defaults', t => {
  for (const audience of ['children', 'undefined']) {
    const app = casFixture(t);
    app.write('src/js/platform/config.js', `export const config = { ads: { cas: { audience: '${audience}' } } };`);
    assert.match(app.verify().errors.join('\n'), /default_allow_ad_storage must be false/);
    const androidPath = 'android/app/src/main/AndroidManifest.xml';
    app.write(androidPath, fs.readFileSync(path.join(app.directory, androidPath), 'utf8')
      .replace('google_analytics_default_allow_ad_storage" android:value="true"', 'google_analytics_default_allow_ad_storage" android:value="false"')
      .replaceAll('eu_consent_policy', 'false'));
    const info = app.read('ios/App/App/Info.plist');
    for (const key of ['GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_STORAGE', 'GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_USER_DATA',
      'GOOGLE_ANALYTICS_DEFAULT_ALLOW_AD_PERSONALIZATION_SIGNALS']) info[key] = false;
    app.write('ios/App/App/Info.plist', info);
    assert.deepEqual(app.verify().errors, ['CAS: archive bytes must match the reviewed plugin integrity.']);
  }
});

test('CAS preflight rejects missing independent collection startup and unsafe defaults', t => {
  const app = casFixture(t);
  app.write('android/app/src/main/java/test/example/GameApplication.java', 'class GameApplication extends Application {}');
  app.write('android/app/src/main/AndroidManifest.xml', '<manifest><application android:name=".GameApplication"/></manifest>');
  app.write('ios/App/App/Info.plist', { FIREBASE_ANALYTICS_COLLECTION_ENABLED: true });
  app.write('ios/App/App/AppDelegate.swift', 'import FirebaseCore\nFirebaseApp.configure()');
  app.write('src/js/platform/native-analytics.js', '// no collection gate');
  const errors = app.verify().errors.join('\n');
  for (const expected of ['event transport differs', 'CAS Android Analytics:', 'registered Application', 'CAS iOS Analytics:', 'enable collection independently of CAS']) {
    assert.ok(errors.includes(expected), errors);
  }
});

test('CAS rejects mixed stacks, SDK drift and collector drift', (t) => {
  const app = casFixture(t);
  const pkg = app.read('package.json'); pkg.dependencies['@capacitor-community/admob'] = '8.1.0'; app.write('package.json', pkg);
  app.write('android/build.gradle', "classpath 'com.cleveradssolutions:gradle-plugin:0.0.0'");
  app.write('ios/App/Podfile', "pod 'CleverAdsSolutions-SDK/Optimal', '0.0.0'");
  app.write('src/js/platform/ads/ad-revenue.js', '// lost collector');
  const errors = app.verify().errors.join('\n');
  for (const expected of ['legacy plugin', `gradle-plugin:${manifest.advertising.cas.sdkVersion}`, 'CAS iOS', 'collector differs']) assert.ok(errors.includes(expected), errors);
});

for (const pin of manifest.acceptedPins['@barsuk/game-runtime']) {
  test(`reviewed runtime source pin ${pin} is accepted, unrelated commits remain rejected`, (t) => {
    const app = fixture(t);
    const name = '@barsuk/game-runtime';
    const pkg = app.read('package.json'); const lock = app.read('package-lock.json');
    pkg.dependencies[name] = pin;
    lock.packages[''] = pkg; lock.packages[`node_modules/${name}`].resolved = pkg.dependencies[name];
    app.write('package.json', pkg); app.write('package-lock.json', lock); app.write('node_modules/.package-lock.json', lock);
    assert.deepEqual(app.verify().errors, []);
    pkg.dependencies[name] = pin.replace(/archive\/[a-f0-9]{40}/, `archive/${'0'.repeat(40)}`); app.write('package.json', pkg);
    assert.ok(app.verify().errors.some(error => error.includes('dependencies must pin')));
  });
}

test('complete baseline passes with installed metadata and both native targets', (t) => {
  assert.deepEqual(fixture(t).verify().errors, []);
});

test('AdMob SDK pins reject stale or floating Android versions and stale iOS pods', (t) => {
  for (const version of ['25.4.0', '25.4.+']) {
    const app = fixture(t);
    const file = 'android/variables.gradle';
    const source = fs.readFileSync(path.join(app.directory, file), 'utf8');
    app.write(file, source.replace(manifest.advertising.admob.androidSdkVersion, version));
    assert.ok(app.verify().errors.some(error => error.includes('playServicesAdsVersion must pin')));
  }
  const app = fixture(t);
  for (const file of ['ios/App/Podfile.lock', 'ios/App/Pods/Manifest.lock']) {
    const source = fs.readFileSync(path.join(app.directory, file), 'utf8');
    app.write(file, source.replace(`Google-Mobile-Ads-SDK (${manifest.advertising.admob.iosSdkVersion})`, 'Google-Mobile-Ads-SDK (13.6.0)'));
  }
  assert.ok(app.verify().errors.some(error => error.includes('Google-Mobile-Ads-SDK must resolve')));
});

// The same game after `cap spm-migration-assistant`: no Podfile, the generated
// CapApp-SPM package linked to App, remote packages pinned in App.xcodeproj and
// resolved into the committed Package.resolved, Crashlytics run from SourcePackages.
const spmResolved = 'ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';
function spmFixture(t, { pins = {}, metaAdapter, app = fixture(t), extraPods = [] } = {}) {
  for (const file of ['ios/App/Podfile', 'ios/App/Podfile.lock', 'ios/App/Pods']) app.remove(file);
  const pods = ['CapacitorApp', 'CapacitorSplashScreen', 'CapacitorCommunityAdmob', 'CapacitorPluginYandexAds', 'CapacitorPluginCdvPurchase',
    'CapacitorFirebaseAnalytics', 'CapacitorFirebaseApp', 'CapacitorFirebaseCrashlytics', ...extraPods];
  app.write('ios/App/CapApp-SPM/Package.swift', `let package = Package(\n    name: "CapApp-SPM",\n    platforms: [.iOS(.v${manifest.ios.deploymentTarget.split('.')[0]})],\n`
    + `    dependencies: [.package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "${manifest.ios.dependencies['@capacitor/ios']}")],\n`
    + `    targets: [.target(name: "CapApp-SPM", dependencies: [\n${pods.map((pod) => `        .product(name: "${pod}", package: "${pod}")`).join(',\n')}\n    ])]\n)\n`);
  const resolved = {
    'capacitor-swift-pm': manifest.ios.dependencies['@capacitor/ios'],
    'swift-package-manager-google-mobile-ads': manifest.advertising.admob.iosSdkVersion,
    engine: manifest.ios.dependencies['@webview-native-ui/engine'],
    'firebase-ios-sdk': manifest.diagnostics.iosSpmVersion,
    ...(metaAdapter ? { 'googleads-mobile-ios-mediation-meta': metaAdapter } : {}),
    ...pins,
  };
  app.write(spmResolved, { version: 3, pins: Object.entries(resolved).map(([identity, version]) => ({ identity, state: { version } })) });
  const { objects } = app.project;
  objects.capApp = { isa: 'XCLocalSwiftPackageReference', relativePath: 'CapApp-SPM' };
  objects.capAppProduct = { isa: 'XCSwiftPackageProductDependency', package: 'capApp', productName: 'CapApp-SPM' };
  objects.capAppFile = { isa: 'PBXBuildFile', productRef: 'capAppProduct' };
  objects.frameworks = { isa: 'PBXFrameworksBuildPhase', files: ['capAppFile'] };
  objects.app.packageProductDependencies = ['capAppProduct'];
  objects.app.buildPhases = ['frameworks', ...objects.app.buildPhases];
  // A version pin only: the AdMob plugin links the Engine's product itself.
  objects.enginePackage = { isa: 'XCRemoteSwiftPackageReference', repositoryURL: 'https://github.com/webview-native-ui/engine',
    requirement: { kind: 'exactVersion', version: manifest.ios.dependencies['@webview-native-ui/engine'] } };
  objects.project.packageReferences = ['capApp', 'enginePackage'];
  if (metaAdapter) {
    objects.metaPackage = { isa: 'XCRemoteSwiftPackageReference', repositoryURL: 'https://github.com/googleads/googleads-mobile-ios-mediation-meta',
      requirement: { kind: 'exactVersion', version: metaAdapter } };
    objects.metaProduct = { isa: 'XCSwiftPackageProductDependency', package: 'metaPackage', productName: 'MetaAdapterTarget' };
    objects.metaFile = { isa: 'PBXBuildFile', productRef: 'metaProduct' };
    objects.frameworks.files.push('metaFile');
    objects.app.packageProductDependencies.push('metaProduct');
    app.write('ios/App/App/Info.plist', { SKAdNetworkItems: manifest.advertising.admob.mediation.meta.skAdNetworkIds.map((id) => ({ SKAdNetworkIdentifier: id })) });
  }
  objects.crashlytics.shellScript = '"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run"';
  const write = () => app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
  write();
  return { ...app, objects, save: write };
}

test('a Swift Package Manager project passes without a Podfile', (t) => {
  assert.deepEqual(spmFixture(t).verify().errors, []);
});

test('a Swift Package Manager project needs CapApp-SPM linked to App', (t) => {
  const app = spmFixture(t);
  app.objects.frameworks.files = [];
  app.save();
  assert.ok(app.verify().errors.some((error) => error.includes('link the CapApp-SPM package product')));
});

test('a Swift Package Manager project needs every plugin in the generated package', (t) => {
  const app = spmFixture(t);
  const file = path.join(app.directory, 'ios/App/CapApp-SPM/Package.swift');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\s*\.product\(name: "CapacitorPluginYandexAds"[^)]*\),?/, ''));
  assert.ok(app.verify().errors.some((error) => error.includes('CapacitorPluginYandexAds missing from CapApp-SPM/Package.swift')));
});

test('a Swift Package Manager project cannot keep an older Capacitor bridge', (t) => {
  const expected = 'capacitor-swift-pm must be pinned and resolve to';
  assert.ok(spmFixture(t, { pins: { 'capacitor-swift-pm': '8.6.3' } }).verify().errors.some((error) => error.includes(expected)));
  const app = spmFixture(t);
  const file = path.join(app.directory, 'ios/App/CapApp-SPM/Package.swift');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/exact: "[^"]+"/, 'exact: "8.6.3"'));
  assert.ok(app.verify().errors.some((error) => error.includes(expected)));
});

test('an Android registry entry without its plugin class is rejected', (t) => {
  const app = fixture(t);
  const file = 'android/app/src/main/assets/capacitor.plugins.json';
  const [first, ...rest] = app.read(file);
  app.write(file, [{ pkg: first.pkg }, ...rest]);
  assert.ok(app.verify().errors.some((error) => error.includes(`${first.pkg} missing from the generated plugin registry`)));
});

test('a Swift Package Manager project rejects drifted SDK resolutions', (t) => {
  const errors = spmFixture(t, { pins: { 'swift-package-manager-google-mobile-ads': '13.6.0', 'firebase-ios-sdk': '12.20.0', engine: '1.0.10' } }).verify().errors;
  for (const expected of ['Google-Mobile-Ads-SDK must resolve', 'firebase-ios-sdk must resolve', 'WebViewNativeUIEngine must resolve']) {
    assert.ok(errors.some((error) => error.includes(expected)), expected);
  }
});

test('a Swift Package Manager project rejects the CocoaPods Crashlytics path', (t) => {
  const app = spmFixture(t);
  app.objects.crashlytics.shellScript = '"${PODS_ROOT}/FirebaseCrashlytics/run"';
  app.save();
  assert.ok(app.verify().errors.some((error) => error.includes('must run FirebaseCrashlytics/run')));
});

// The committed Package.resolved alone would pass until a clean resolve took the
// newest Engine the AdMob plugin's open range allows.
const engineError = 'WebViewNativeUIEngine must be pinned exactly';
test('a Swift Package Manager project pins the Engine exactly in App.xcodeproj', (t) => {
  const engineVersion = manifest.ios.dependencies['@webview-native-ui/engine'];
  const accepted = spmFixture(t);
  accepted.objects.enginePackage.repositoryURL = 'https://github.com/WebView-Native-UI/engine.git';
  accepted.save();
  assert.deepEqual(accepted.verify().errors, []);
  for (const mutate of [
    (objects) => { delete objects.enginePackage; },
    (objects) => { objects.project.packageReferences = ['capApp']; },
    (objects) => { objects.enginePackage.requirement = { kind: 'upToNextMajorVersion', minimumVersion: engineVersion }; },
    (objects) => { objects.enginePackage.requirement = { kind: 'exactVersion', version: '1.1.0' }; },
    (objects) => { objects.enginePackage.repositoryURL = 'https://github.com/someone-else/engine'; },
  ]) {
    const app = spmFixture(t);
    mutate(app.objects);
    app.save();
    const errors = app.verify().errors;
    assert.ok(errors.some((error) => error.includes(engineError)), errors.join('\n'));
  }
});

test('a CocoaPods project needs no Engine package reference', (t) => {
  const app = fixture(t);
  assert.ok(!Object.values(app.project.objects).some((object) => object.isa === 'XCRemoteSwiftPackageReference'));
  assert.deepEqual(app.verify().errors, []);
});

// CocoaPods injected -ObjC through its xcconfig; under SwiftPM the static
// mediation adapters keep their classes only when App passes it itself.
const objcError = 'every App configuration must pass -ObjC';
test('a Swift Package Manager project needs -ObjC in every App configuration, conditional variants included', (t) => {
  const app = spmFixture(t);
  app.objects.appDebug.buildSettings.OTHER_LDFLAGS = '$(inherited) -ObjC -weak_framework SwiftUICore';
  app.save();
  assert.deepEqual(app.verify().errors, []);
  for (const mutate of [
    (objects) => {
      objects.configs.buildConfigurations.push('appRelease');
      objects.appRelease = { name: 'Release', buildSettings: { PRODUCT_BUNDLE_IDENTIFIER: 'test.example', DEBUG_INFORMATION_FORMAT: 'dwarf-with-dsym',
        OTHER_LDFLAGS: ['$(inherited)', '-weak_framework', 'SwiftUICore'] } };
    },
    (objects) => { objects.appDebug.buildSettings['OTHER_LDFLAGS[sdk=iphoneos*]'] = ['$(inherited)', '-weak_framework', 'SwiftUICore']; },
    (objects) => { objects.appDebug.buildSettings['OTHER_LDFLAGS[sdk=iphonesimulator*]'] = ['$(inherited)', '-weak_framework', 'SwiftUICore']; },
  ]) {
    const broken = spmFixture(t);
    mutate(broken.objects);
    broken.save();
    const errors = broken.verify().errors;
    assert.ok(errors.some((error) => error.includes(objcError)), errors.join('\n'));
  }
});

test('a CocoaPods project does not need -ObjC in App, its xcconfig passes it', (t) => {
  const app = fixture(t);
  app.project.objects.appDebug.buildSettings.OTHER_LDFLAGS = ['$(inherited)', '-weak_framework', 'SwiftUICore'];
  app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
  assert.deepEqual(app.verify().errors, []);
});

test('the Meta mediation package must be pinned exactly and linked to App', (t) => {
  const meta = manifest.advertising.admob.mediation.meta;
  assert.deepEqual(spmFixture(t, { metaAdapter: meta.iosSpmAdapter }).verify().errors, []);
  const drifted = spmFixture(t, { metaAdapter: '6.22.000' }).verify().errors;
  assert.ok(drifted.some((error) => error.includes(`exactly ${meta.iosSpmAdapter}`)));
  const unlinked = spmFixture(t, { metaAdapter: meta.iosSpmAdapter });
  unlinked.objects.frameworks.files = ['capAppFile'];
  unlinked.save();
  assert.ok(unlinked.verify().errors.some((error) => error.includes('link MetaAdapterTarget')));
});

test('the WebView Native UI Engine pod inside the regenerated capacitor_pods block fails', (t) => {
  const app = fixture(t);
  const enginePod = "pod 'WebViewNativeUIEngine', :path => '../../node_modules/@webview-native-ui/engine'";
  const podfile = fs.readFileSync(path.join(app.directory, 'ios/App/Podfile'), 'utf8').replace(`\n${enginePod}`, '');
  app.write('ios/App/Podfile', podfile.replace(`platform :ios, '${manifest.ios.deploymentTarget}'\n`,
    `platform :ios, '${manifest.ios.deploymentTarget}'\ndef capacitor_pods\n  ${enginePod}\nend\n`));
  assert.ok(app.verify().errors.some((error) => error.includes('WebViewNativeUIEngine must resolve')));
});

// A game declares the Meta Audience Network adapter the way gym and gym2 do:
// the Gradle line owned by build.config.mjs and copied into the generated file,
// the pod in target 'App', and the localhost cleartext exception for its cache.
function metaMediationFixture(t, { androidVersion, iosVersion, securityConfig } = {}) {
  const meta = manifest.advertising.admob.mediation.meta;
  const app = fixture(t);
  const line = `implementation "com.google.ads.mediation:facebook:${androidVersion ?? meta.androidAdapter}"`;
  app.write('scripts/build.config.mjs', `export const BUILD_CONFIG = { android: { moduleGradleDependencies: { lines: ['${line}'] } } };\n`);
  app.append('android/app/capacitor.build.gradle', `\n${line}\n`);
  app.write('android/app/src/main/AndroidManifest.xml',
    '<manifest><application android:networkSecurityConfig="@xml/network_security_config"/></manifest>');
  app.write('android/app/src/main/res/xml/network_security_config.xml', securityConfig
    ?? '<network-security-config><domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="true">127.0.0.1</domain></domain-config></network-security-config>');
  app.append('ios/App/Podfile', `\npod 'GoogleMobileAdsMediationFacebook', '${meta.iosAdapter}'\n`);
  for (const file of ['ios/App/Podfile.lock', 'ios/App/Pods/Manifest.lock']) {
    app.append(file, `  - GoogleMobileAdsMediationFacebook (${iosVersion ?? meta.iosAdapter}):\n`);
  }
  app.write('ios/App/App/Info.plist', { SKAdNetworkItems: meta.skAdNetworkIds.map((id) => ({ SKAdNetworkIdentifier: id.toUpperCase() })) });
  return app;
}

test('Meta mediation adapter passes when pinned, synced, cached and listed for SKAdNetwork', (t) => {
  assert.deepEqual(metaMediationFixture(t).verify().errors, []);
});

test('Meta mediation adapter rejects stale pins on either platform', (t) => {
  const android = metaMediationFixture(t, { androidVersion: '6.22.0.1' }).verify().errors;
  assert.ok(android.some((error) => error.includes('scripts/build.config.mjs must pin')));
  assert.ok(android.some((error) => error.includes('capacitor.build.gradle must pin')));
  const ios = metaMediationFixture(t, { iosVersion: '6.21.1.1' }).verify().errors;
  assert.ok(ios.some((error) => error.includes('GoogleMobileAdsMediationFacebook must resolve')));
  const app = metaMediationFixture(t);
  const podfile = fs.readFileSync(path.join(app.directory, 'ios/App/Podfile'), 'utf8');
  app.write('ios/App/Podfile', podfile.replace(/(GoogleMobileAdsMediationFacebook')[^\n]*/, '$1'));
  assert.ok(app.verify().errors.some((error) => error.includes('pin GoogleMobileAdsMediationFacebook')));
});

test('Meta mediation adapter declared in build config but lost from the generated Gradle file fails', (t) => {
  const app = metaMediationFixture(t);
  const generated = fs.readFileSync(path.join(app.directory, 'android/app/capacitor.build.gradle'), 'utf8');
  app.write('android/app/capacitor.build.gradle', generated.replace(/.*mediation:facebook.*\n/, ''));
  assert.ok(app.verify().errors.some((error) => error.includes('run cap:sync:android')));
});

test('Meta mediation adapter needs the localhost cleartext exception and nothing wider', (t) => {
  const missing = metaMediationFixture(t);
  missing.write('android/app/src/main/AndroidManifest.xml', '<manifest><application/></manifest>');
  assert.ok(missing.verify().errors.some((error) => error.includes('cleartext to 127.0.0.1')));
  const wrongHost = metaMediationFixture(t, {
    securityConfig: '<network-security-config><domain-config cleartextTrafficPermitted="true"><domain>example.com</domain></domain-config></network-security-config>',
  });
  assert.ok(wrongHost.verify().errors.some((error) => error.includes('cleartext to 127.0.0.1')));
  const wide = metaMediationFixture(t, {
    securityConfig: '<network-security-config><base-config cleartextTrafficPermitted="true"/><domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain></domain-config></network-security-config>',
  });
  assert.ok(wide.verify().errors.some((error) => error.includes('or in base-config')));
});

test('Meta mediation cleartext stays limited to 127.0.0.1 across every domain-config', (t) => {
  for (const securityConfig of [
    // An extra permitting block for another host.
    '<network-security-config><domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain></domain-config><domain-config cleartextTrafficPermitted="true"><domain>example.org</domain></domain-config></network-security-config>',
    // Another host inside the loopback block.
    '<network-security-config><domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain><domain>example.org</domain></domain-config></network-security-config>',
  ]) {
    const errors = metaMediationFixture(t, { securityConfig }).verify().errors;
    assert.ok(errors.some((error) => error.includes('not to other domains')), securityConfig);
  }
  // A nested block that denies loopback cleartext again.
  const nested = metaMediationFixture(t, {
    securityConfig: '<network-security-config><domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain><domain-config cleartextTrafficPermitted="false"><domain>127.0.0.1</domain></domain-config></domain-config></network-security-config>',
  });
  assert.ok(nested.verify().errors.some((error) => error.includes('cleartext to 127.0.0.1')));
});

test('a Gradle variable as the Meta adapter version still wakes the checks and fails the pin', (t) => {
  const app = metaMediationFixture(t);
  for (const file of ['scripts/build.config.mjs', 'android/app/capacitor.build.gradle']) {
    const source = fs.readFileSync(path.join(app.directory, file), 'utf8');
    app.write(file, source.replace(/facebook:[\d.]+/, 'facebook:$metaAdapterVersion'));
  }
  app.write('android/app/src/main/AndroidManifest.xml', '<manifest><application/></manifest>');
  const errors = app.verify().errors;
  assert.ok(errors.some((error) => error.includes('found $metaAdapterVersion')));
  assert.ok(errors.some((error) => error.includes('cleartext to 127.0.0.1')));
});

test('single-quoted base-config cleartext is still rejected', (t) => {
  const app = metaMediationFixture(t, {
    securityConfig: "<network-security-config><base-config cleartextTrafficPermitted='true'/><domain-config cleartextTrafficPermitted='true'><domain>127.0.0.1</domain></domain-config></network-security-config>",
  });
  assert.ok(app.verify().errors.some((error) => error.includes('or in base-config')));
});

test('a concatenated Meta adapter version still wakes the checks and fails the pin', (t) => {
  const app = metaMediationFixture(t);
  const file = 'android/app/capacitor.build.gradle';
  const source = fs.readFileSync(path.join(app.directory, file), 'utf8');
  app.write(file, source.replace(/implementation "com\.google\.ads\.mediation:facebook:[\d.]+"/,
    'implementation("com.google.ads.mediation:facebook:" + metaAdapterVersion)'));
  assert.ok(app.verify().errors.some((error) => error.includes('found no literal version')));
});

test('a Meta pod after a nested end inside capacitor_pods still fails', (t) => {
  const app = metaMediationFixture(t);
  const pin = manifest.advertising.admob.mediation.meta.iosAdapter;
  const podfile = fs.readFileSync(path.join(app.directory, 'ios/App/Podfile'), 'utf8')
    .replace(`pod 'GoogleMobileAdsMediationFacebook', '${pin}'`, '');
  app.write('ios/App/Podfile', podfile.replace(`platform :ios, '${manifest.ios.deploymentTarget}'\n`,
    `platform :ios, '${manifest.ios.deploymentTarget}'\ndef capacitor_pods\n  if true\n    pod 'Capacitor'\n  end\n  pod 'GoogleMobileAdsMediationFacebook', '${pin}'\nend\n`));
  assert.ok(app.verify().errors.some((error) => error.includes('outside def capacitor_pods')));
});

test('a Meta pod inside the regenerated capacitor_pods block fails', (t) => {
  const app = metaMediationFixture(t);
  const pin = manifest.advertising.admob.mediation.meta.iosAdapter;
  const podfile = fs.readFileSync(path.join(app.directory, 'ios/App/Podfile'), 'utf8')
    .replace(`pod 'GoogleMobileAdsMediationFacebook', '${pin}'`, '');
  app.write('ios/App/Podfile', podfile.replace(`platform :ios, '${manifest.ios.deploymentTarget}'\n`,
    `platform :ios, '${manifest.ios.deploymentTarget}'\ndef capacitor_pods\n  pod 'GoogleMobileAdsMediationFacebook', '${pin}'\nend\n`));
  assert.ok(app.verify().errors.some((error) => error.includes('outside def capacitor_pods')));
});

test('Meta mediation adapter requires both Meta SKAdNetwork identifiers', (t) => {
  const app = metaMediationFixture(t);
  app.write('ios/App/App/Info.plist', { SKAdNetworkItems: [{ SKAdNetworkIdentifier: manifest.advertising.admob.mediation.meta.skAdNetworkIds[0] }] });
  const errors = app.verify().errors;
  assert.ok(errors.some((error) => error.includes(manifest.advertising.admob.mediation.meta.skAdNetworkIds[1])));
});

test('a commented-out Meta adapter wakes no Meta mediation checks', (t) => {
  const app = fixture(t);
  app.append('android/app/capacitor.build.gradle', '\n// implementation "com.google.ads.mediation:facebook:6.0.0.0"\n');
  app.append('ios/App/Podfile', "\n# pod 'GoogleMobileAdsMediationFacebook'\n");
  assert.deepEqual(app.verify().errors, []);
});

test('weak SwiftUICore linking may be a string, the all-architecture setting, or both', (t) => {
  for (const settings of [
    { OTHER_LDFLAGS: '-ObjC -weak_framework SwiftUICore' },
    { 'OTHER_LDFLAGS[arch=*]': ['$(inherited)', '-weak_framework', 'SwiftUICore'] },
    {
      OTHER_LDFLAGS: '-weak_framework SwiftUICore',
      'OTHER_LDFLAGS[arch=*]': ['-weak_framework', 'SwiftUICore'],
      'OTHER_LDFLAGS[sdk=iphonesimulator*]': ['-ObjC'],
    },
  ]) {
    const app = fixture(t);
    delete app.project.objects.appDebug.buildSettings.OTHER_LDFLAGS;
    Object.assign(app.project.objects.appDebug.buildSettings, settings);
    app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
    assert.deepEqual(app.verify().errors, [], JSON.stringify(settings));
  }
});

// Only the starter's archive is accepted: the stock npm package carries neither
// reviewed bridge, and a game patching node_modules itself is no longer a path.
for (const purchasePin of ['13.20.0', manifest.platform.dependencies['capacitor-plugin-cdv-purchase'].replace('barsuk.5', 'barsuk.4')]) {
  test(`the purchase pin ${purchasePin} is rejected`, (t) => {
    const errors = fixture(t, { purchasePin }).verify().errors;
    assert.ok(errors.some(error => error.includes('capacitor-plugin-cdv-purchase: dependencies must pin')));
  });
}

for (const mismatch of ['integrity', 'version']) {
  test(`the reviewed purchase archive rejects changed ${mismatch}`, (t) => {
    const name = 'capacitor-plugin-cdv-purchase';
    const app = fixture(t);
    const lock = app.read('package-lock.json');
    lock.packages[`node_modules/${name}`][mismatch] = mismatch === 'integrity' ? 'sha512-unreviewed' : '13.20.0';
    app.write('package-lock.json', lock);
    app.write('node_modules/.package-lock.json', lock);
    if (mismatch === 'version') app.write(`node_modules/${name}/package.json`, { name, version: '13.20.0' });
    assert.ok(app.verify().errors.some(error => error.includes(`${name}: local candidate archive must match the reviewed integrity and version.`)));
  });
}

const purchaseSourceError = 'iOS: capacitor-plugin-cdv-purchase PurchasePlugin.swift must be the reviewed source';
for (const [label, change] of [['an unpatched npm source', (app) => app.write(purchaseSourcePath, purchaseSource.replace('call.reject("Transaction verification failed")\n                        return', ''))],
  ['a missing source', (app) => app.remove(purchaseSourcePath)]]) {
  test(`iOS rejects ${label} of the purchase bridge under the reviewed pin`, (t) => {
    const app = fixture(t); change(app);
    assert.ok(app.verify().errors.some((error) => error.startsWith(purchaseSourceError)));
    assert.ok(!app.verify({ targets: ['android'] }).errors.some((error) => error.startsWith(purchaseSourceError)));
  });
}

// The installed Java is compared too, so a source edited after install fails
// even though the pin, the lockfile and the version still name the archive.
test('an installed JS entry edited under a reviewed purchase pin fails', t => {
  const app = fixture(t);
  app.write('node_modules/capacitor-plugin-cdv-purchase/dist/index.js', 'export {};');
  assert.ok(app.verify().errors.some(error => error.includes('reviewed dist/index.js')));
});

const purchaseJavaError = 'Android: capacitor-plugin-cdv-purchase PurchasePlugin.java must be the reviewed source';
for (const [label, change] of [
  ['the stock snapshot rule', (app) => app.write(purchaseJavaPath, purchaseJava.replace('onQueryPurchasesFinished(query.inAppResult, query.purchases);',
    'onQueryPurchasesFinished(query.inAppResult.getResponseCode() == BillingResponseCode.OK ? query.inAppResult : query.subsResult, query.purchases);'))],
  ['a missing source', (app) => app.remove(purchaseJavaPath)]]) {
  test(`Android rejects ${label} of the purchase bridge under the reviewed pin`, (t) => {
    const app = fixture(t); change(app);
    assert.ok(app.verify().errors.some((error) => error.startsWith(purchaseJavaError)));
    assert.ok(!app.verify({ targets: ['ios'] }).errors.some((error) => error.startsWith(purchaseJavaError)));
  });
}

test('the reviewed purchase bridge never delivers an unverified transaction and keeps iOS 15 Restore', () => {
  // A branch is every line indented deeper than its `case`, nested blocks included.
  const lines = purchaseSource.split('\n');
  const indent = (line) => line.match(/^ */)[0].length;
  const unverified = lines.flatMap((line, index) => {
    if (!/^\s*case \.unverified\(/.test(line)) return [];
    const body = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() && indent(next) <= indent(line)) break;
      body.push(next);
    }
    return [body.join('\n')];
  });
  assert.ok(unverified.length >= 4);
  for (const body of unverified) assert.doesNotMatch(body, /emitTransactionUpdate|markEmittedToJs|\.finish\(\)|PaymentTransactionStatePurchased/);
  assert.match(purchaseSource, /case \.unverified\(let transaction, let error\):[\s\S]{0,400}call\.reject\("Transaction verification failed"\)\s*return/);
  assert.doesNotMatch(purchaseSource, /call\.reject\("refreshReceipts requires iOS 16\.0 or later"\)/);
});

for (const file of ['package-lock.json', 'node_modules/.package-lock.json', 'android/build.gradle', 'android/variables.gradle',
  'android/capacitor.settings.gradle',
  'android/app/build.gradle', 'android/app/google-services.json', 'ios/App/Podfile', 'ios/App/Pods/Manifest.lock',
  'ios/App/App/AppDelegate.swift', 'ios/App/App.xcodeproj/project.pbxproj', 'ios/App/App/GoogleService-Info.plist',
  'scripts/patch-native-ad-events.mjs', 'src/js/platform/diagnostics.js']) {
  test(`missing required file fails: ${file}`, (t) => {
    const app = fixture(t); app.remove(file);
    assert.ok(app.verify().errors.some((error) => error.includes(file)));
  });
}

test('Android must declare the Yandex Ads repository', (t) => {
  const app = fixture(t);
  assert.deepEqual(app.verify().errors, []);
  const file = 'android/build.gradle';
  const gradle = fs.readFileSync(path.join(app.directory, file), 'utf8');
  app.write(file, gradle.replace('maven { url', '// maven { url'));
  assert.ok(app.verify().errors.some((error) => error.includes(manifest.android.yandexAdsRepository)));
  // A buildscript repository does not serve the app's own dependencies.
  app.write(file, gradle.replace('allprojects', 'buildscript'));
  assert.ok(app.verify().errors.some((error) => error.includes(manifest.android.yandexAdsRepository)));
  app.write(file, gradle.replace('maven { url', 'maven { url ='));
  assert.deepEqual(app.verify().errors, []);
});

test('declared, locked and installed versions are all checked', (t) => {
  const app = fixture(t);
  const pkg = app.read('package.json'); pkg.dependencies['@capacitor/core'] = '0.0.0'; app.write('package.json', pkg);
  const lock = app.read('package-lock.json'); lock.packages['node_modules/@capacitor/core'].version = '0.0.0'; app.write('package-lock.json', lock);
  app.write('node_modules/@capacitor/core/package.json', { version: '0.0.0' });
  const errors = app.verify().errors;
  assert.ok(errors.some((error) => error.includes('dependencies must pin')));
  assert.ok(errors.some((error) => error.includes('resolved lockfile entry')));
  assert.ok(errors.some((error) => error.includes('installed metadata')));
});

test('an npm declaration without an installed plugin fails', (t) => {
  const app = fixture(t); app.remove('node_modules/@capacitor-firebase/crashlytics/package.json');
  assert.ok(app.verify().errors.some((error) => error.includes('@capacitor-firebase/crashlytics')));
});

// Every place a Performance setting can live, with the residue the error names.
const performanceLeftovers = {
  'package.json': [(app) => {
    const pkg = app.read('package.json'); pkg.dependencies['@capacitor-firebase/performance'] = '8.5.2'; app.write('package.json', pkg);
  }, '@capacitor-firebase/performance'],
  'package-lock.json': [(app) => {
    const lock = app.read('package-lock.json'); lock.packages['node_modules/@capacitor-firebase/performance'] = { version: '8.5.2' };
    app.write('package-lock.json', lock);
  }, 'node_modules/@capacitor-firebase/performance'],
  'android/build.gradle': [(app) => app.append('android/build.gradle', "\nclasspath 'com.google.firebase:perf-plugin:2.0.2'"),
    'com.google.firebase:perf-plugin:2.0.2'],
  'android/app/build.gradle': [(app) => app.append('android/app/build.gradle', "\napply plugin: 'com.google.firebase.firebase-perf'"),
    'com.google.firebase.firebase-perf'],
  'android/app/build.gradle (SDK)': [(app) => app.append('android/app/build.gradle', '\nimplementation "com.google.firebase:firebase-perf:22.0.6"'),
    'com.google.firebase:firebase-perf:22.0.6'],
  'android/variables.gradle': [(app) => app.append('android/variables.gradle', "\nfirebasePerfVersion = '22.0.6'"),
    "firebasePerfVersion = '22.0.6'"],
  'android/app/capacitor.build.gradle': [(app) => app.append('android/app/capacitor.build.gradle', "\nimplementation project(':capacitor-firebase-performance')"),
    "implementation project(':capacitor-firebase-performance')"],
  'android/capacitor.settings.gradle': [(app) => app.append('android/capacitor.settings.gradle', "\ninclude ':capacitor-firebase-performance'"),
    "include ':capacitor-firebase-performance'"],
  'android/app/src/main/assets/capacitor.plugins.json': [(app) => {
    const registry = app.read('android/app/src/main/assets/capacitor.plugins.json'); registry.push({ pkg: '@capacitor-firebase/performance' });
    app.write('android/app/src/main/assets/capacitor.plugins.json', registry);
  }, '@capacitor-firebase/performance'],
  'android/app/src/main/AndroidManifest.xml': [(app) => app.write('android/app/src/main/AndroidManifest.xml',
    '<manifest><application><meta-data android:name="firebase_performance_collection_enabled" android:value="true"/></application></manifest>'),
  'firebase_performance_collection_enabled'],
  'android/app/src/debug/AndroidManifest.xml': [(app) => app.write('android/app/src/debug/AndroidManifest.xml',
    '<manifest><application><meta-data android:name="firebase_performance_logcat_enabled" android:value="true"/></application></manifest>'),
  'firebase_performance_logcat_enabled'],
  'ios/App/Podfile': [(app) => app.append('ios/App/Podfile', "\n  pod 'CapacitorFirebasePerformance', :path => '../../node_modules/@capacitor-firebase/performance'"),
    "pod 'CapacitorFirebasePerformance"],
  'ios/App/Podfile (SDK)': [(app) => app.append('ios/App/Podfile', "\n  pod 'FirebasePerformance', '12.19.0'"),
    "pod 'FirebasePerformance"],
  'ios/App/Podfile.lock': [(app) => {
    for (const file of ['ios/App/Podfile.lock', 'ios/App/Pods/Manifest.lock']) app.append(file, '  - FirebasePerformance (12.19.0):\n');
  }, '- FirebasePerformance (12.19.0):'],
  'ios/App/App/capacitor.config.json': [(app) => {
    const registry = app.read('ios/App/App/capacitor.config.json'); registry.packageClassList.push('FirebasePerformancePlugin');
    app.write('ios/App/App/capacitor.config.json', registry);
  }, 'FirebasePerformancePlugin'],
  'ios/App/App/Info.plist': [(app) => app.write('ios/App/App/Info.plist', { firebase_performance_collection_enabled: true }),
    'firebase_performance_collection_enabled'],
};

for (const [name, [add, residue]] of Object.entries(performanceLeftovers)) {
  test(`a Firebase Performance leftover is named with its file: ${name}`, (t) => {
    const app = fixture(t); add(app);
    const file = name.replace(/ \(SDK\)$/, '');
    const errors = app.verify().errors;
    assert.ok(errors.some((error) => error.startsWith(`${file}: Firebase Performance leftover`) && error.includes(residue)), errors.join('\n'));
  });
}

test('comments about Performance are not leftovers, and Crashlytics setup stays required', (t) => {
  const app = fixture(t);
  app.append('android/build.gradle', "\n// classpath 'com.google.firebase:perf-plugin:2.0.2' was removed");
  app.append('android/app/build.gradle', "\n/* apply plugin: 'com.google.firebase.firebase-perf' */\n// firebase-perf: removed");
  app.append('android/variables.gradle', '\n// firebasePerfVersion is gone');
  app.write('android/app/src/main/AndroidManifest.xml',
    '<manifest><application><!-- firebase_performance_collection_enabled removed --></application></manifest>');
  app.append('ios/App/Podfile', "\n  # pod 'FirebasePerformance', '12.19.0'");
  assert.deepEqual(app.verify().errors, []);
  const gradle = fs.readFileSync(path.join(app.directory, 'android/app/build.gradle'), 'utf8');
  app.write('android/app/build.gradle', gradle.replace("apply plugin: 'com.google.firebase.crashlytics'\n", ''));
  app.write('ios/App/Podfile.lock', fs.readFileSync(path.join(app.directory, 'ios/App/Podfile.lock'), 'utf8').replace(/^ {2}- FirebaseCrashlytics .*\n/m, ''));
  const errors = app.verify().errors;
  assert.ok(errors.some((error) => error.includes('com.google.firebase.crashlytics is not applied')), errors.join('\n'));
  assert.ok(errors.some((error) => error.includes('FirebaseCrashlytics must resolve')), errors.join('\n'));
});

test('a failed patch check is fatal, including at the CLI exit boundary', (t) => {
  const app = fixture(t); app.write('scripts/patch-native-ad-events.mjs', 'process.exit(1);');
  assert.ok(app.verify().errors.some((error) => error.includes('Native ad patches')));
  const result = spawnSync(process.execPath, [path.join(root, 'tools/verify-plugin-setup.mjs'), '--targets', 'android', '--diagnostics'], { cwd: app.directory, encoding: 'utf8' });
  assert.equal(result.status, 1); assert.match(result.stderr, /Native ad patches/);
});

test('Firebase files must match native app identity', (t) => {
  const app = fixture(t);
  app.write('android/app/google-services.json', { client: [] });
  app.write('ios/App/App/GoogleService-Info.plist', { BUNDLE_ID: 'wrong', GOOGLE_APP_ID: '1:1:ios:test', PROJECT_ID: 'test' });
  const errors = app.verify().errors;
  assert.ok(errors.some((error) => error.includes('matching applicationId')));
  assert.ok(errors.some((error) => error.includes('App bundle identifier')));
});

for (const [name, mutate, expected] of [
  ['unbundled Firebase plist', (p) => { p.objects.resources.files = []; }, /Copy Bundle Resources/],
  ['detached dSYM phase', (p) => { p.objects.app.buildPhases = ['resources']; }, /final App build phase/],
  ['dSYM phase before resources', (p) => { p.objects.app.buildPhases.reverse(); }, /final App build phase/],
  ['commented upload command', (p) => { p.objects.crashlytics.shellScript = '# "${PODS_ROOT}/FirebaseCrashlytics/run"'; }, /final App build phase/],
  ['no dSYM generation', (p) => { p.objects.appDebug.buildSettings.DEBUG_INFORMATION_FORMAT = 'dwarf'; }, /generate DWARF with dSYM/],
  ['missing dSYM inputs', (p) => { p.objects.crashlytics.inputPaths = []; }, /Crashlytics input missing/],
  ['strong SwiftUICore linking', (p) => { p.objects.appDebug.buildSettings.OTHER_LDFLAGS = ['-ObjC', '$(inherited)']; }, /weak-link SwiftUICore/],
  ['simulator-only weak SwiftUICore', (p) => {
    delete p.objects.appDebug.buildSettings.OTHER_LDFLAGS;
    p.objects.appDebug.buildSettings['OTHER_LDFLAGS[sdk=iphonesimulator*]'] = ['-weak_framework', 'SwiftUICore'];
  }, /weak-link SwiftUICore/],
  ['an all-architecture setting without weak SwiftUICore overriding the plain one', (p) => {
    p.objects.appDebug.buildSettings['OTHER_LDFLAGS[arch=*]'] = ['-ObjC', '$(inherited)'];
  }, /weak-link SwiftUICore/],
  ['weak SwiftUICore only in a single-architecture setting', (p) => {
    delete p.objects.appDebug.buildSettings.OTHER_LDFLAGS;
    p.objects.appDebug.buildSettings['OTHER_LDFLAGS[arch=x86_64]'] = ['-weak_framework', 'SwiftUICore'];
  }, /weak-link SwiftUICore/],
  ['a device-only setting without weak SwiftUICore', (p) => {
    p.objects.appDebug.buildSettings['OTHER_LDFLAGS[sdk=iphoneos*]'] = ['-ObjC'];
  }, /weak-link SwiftUICore/],
  ['a weak framework other than SwiftUICore', (p) => { p.objects.appDebug.buildSettings.OTHER_LDFLAGS = ['-weak_framework', 'SwiftUI']; }, /weak-link SwiftUICore/],
  ['one configuration without weak SwiftUICore', (p) => {
    p.objects.configs.buildConfigurations.push('appRelease');
    p.objects.appRelease = { name: 'Release', buildSettings: { PRODUCT_BUNDLE_IDENTIFIER: 'test.example', DEBUG_INFORMATION_FORMAT: 'dwarf-with-dsym', OTHER_LDFLAGS: '-ObjC' } };
  }, /weak-link SwiftUICore/],
]) {
  test(`iOS rejects ${name}`, (t) => {
    const app = fixture(t); mutate(app.project); app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
    assert.ok(app.verify().errors.some((error) => expected.test(error)));
  });
}

test('skipped native sync is detected through generated registrations', (t) => {
  const app = fixture(t);
  app.write('android/app/src/main/assets/capacitor.plugins.json', []);
  app.write('ios/App/App/capacitor.config.json', {});
  assert.ok(app.verify().errors.filter((error) => error.includes('registration') || error.includes('registry')).length >= 2);
});

test('missing JS lifecycle wiring does not report a ready diagnostics installation', (t) => {
  const app = fixture(t); app.write('src/js/platform/index.js', '// initializeDiagnostics()');
  app.write('src/js/platform/native-shell.js', '// markSplashHidden()');
  assert.equal(app.verify().errors.filter((error) => error.startsWith('Diagnostics:')).length, 2);
});

test('web validation without Firebase does not require native targets or diagnostic packages', (t) => {
  const app = fixture(t, { diagnostics: false });
  app.remove('android'); app.remove('ios'); app.remove('src'); app.remove('scripts');
  assert.deepEqual(app.verify({ targets: ['web'] }).errors, []);
  assert.ok(app.verify({ targets: ['web'], diagnostics: true }).errors.length > 0);
});

test('targets must be explicit so an absent native folder cannot silently skip its checks', (t) => {
  const app = fixture(t);
  assert.ok(app.verify({ targets: [] }).errors.length > 0);
  assert.ok(app.verify({ targets: ['typo'] }).errors.length > 0);
});

test('base template entrypoints do not import optional diagnostics', () => {
  for (const name of ['index.js', 'native-shell.js', 'bridge.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'template/platform', name), 'utf8'), /from ['"].*diagnostics/);
  }
});

test('the npm bin symlink executes the verifier and preserves failures', (t) => {
  const app = fixture(t);
  const bin = path.join(app.directory, 'verify-plugins');
  fs.symlinkSync(path.join(root, 'tools/verify-plugin-setup.mjs'), bin);
  const help = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage: barsuk-verify-plugins/);
  const invalid = spawnSync(process.execPath, [bin], { encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Specify --targets/);
});

test('the distributable carries the guide, reference versions and executable verifier', () => {
  const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const files = JSON.parse(result.stdout)[0].files.map((file) => file.path);
  for (const file of ['PLUGINS.md', 'tools/verify-plugin-setup.mjs', 'template/plugins-manifest.json', 'template/platform/diagnostics.js']) assert.ok(files.includes(file), file);
});

function consentFixture(t) {
  const app = fixture(t);
  app.write('src/js/platform/ads/native-admob.js', "import { showIosConsentForm } from '../consent-signals.js';");
  app.write('src/js/platform/consent-signals.js', '// opt in to native consent checks');
  app.write('android/app/src/main/java/test/example/ConsentSignalsPlugin.java',
    fs.readFileSync(new URL('../template/native/android/ConsentSignalsPlugin.java', import.meta.url), 'utf8').replace('YOUR_APPLICATION_PACKAGE', 'test.example'));
  app.write('android/app/src/main/java/test/example/MainActivity.java',
    'class MainActivity { public void onCreate(Bundle state) { registerPlugin(ConsentSignalsPlugin.class); registerPlugin(ExternalLinksPlugin.class); super.onCreate(state); } }');
  app.write('ios/App/App/ConsentSignalsPlugin.swift', fs.readFileSync(new URL('../template/native/ios/ConsentSignalsPlugin.swift', import.meta.url), 'utf8'));
  app.write('ios/App/App/Info.plist', { UIMainStoryboardFile: 'Main' });
  app.write('ios/App/App/Base.lproj/Main.storyboard', '<document initialViewController="main"><viewController id="main" customClass="GameBridgeViewController" customModule="App"/></document>');
  app.write('ios/App/App/PrivacyInfo.xcprivacy', { NSPrivacyAccessedAPITypes: [
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
  ] });
  app.project.objects.app.buildPhases.unshift('sources');
  app.project.objects.sources = { isa: 'PBXSourcesBuildPhase', files: ['consentBuild'] };
  for (const [id, name] of [['consent', 'ConsentSignalsPlugin.swift'], ['storyboard', 'Main.storyboard'], ['privacy', 'PrivacyInfo.xcprivacy']]) {
    app.project.objects[`${id}Build`] = { fileRef: `${id}Ref` };
    app.project.objects[`${id}Ref`] = { path: name };
    if (id !== 'consent') app.project.objects.resources.files.push(`${id}Build`);
  }
  app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
  return app;
}

test('native consent preflight accepts template wiring and preserves optional web consumers', (t) => {
  assert.deepEqual(consentFixture(t).verify().errors, []);
  assert.deepEqual(fixture(t).verify({ targets: ['web'], consent: true }).errors, []);
});

for (const activity of [
  'void onCreate(Bundle state) { /* registerPlugin(ConsentSignalsPlugin.class); */ super.onCreate(state); }',
  'void onCreate(Bundle state) { super.onCreate(state); registerPlugin(ConsentSignalsPlugin.class); }',
  'void other() { registerPlugin(ConsentSignalsPlugin.class); super.onCreate(state); }',
]) test(`native consent rejects invalid Android registration: ${activity}`, (t) => {
  const app = consentFixture(t);
  app.write('android/app/src/main/java/test/example/MainActivity.java', activity);
  assert.ok(app.verify().errors.some(error => error.includes('before super.onCreate')));
});

for (const [phase, id, message] of [
  ['sources', 'consentBuild', 'App Sources'],
  ['resources', 'privacyBuild', 'PrivacyInfo.xcprivacy must be in'],
  ['resources', 'storyboardBuild', 'Main.storyboard must be in'],
]) test(`native consent requires target membership: ${id}`, (t) => {
  const app = consentFixture(t);
  app.project.objects[phase].files = app.project.objects[phase].files.filter(value => value !== id);
  app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
  assert.ok(app.verify().errors.some(error => error.includes(message)));
});

// A scene delegate that builds the window itself bypasses the storyboard's controller.
test('native consent rejects a scene delegate that builds the plain Capacitor controller', (t) => {
  for (const [controller, rejected] of [['CAPBridgeViewController', true], ['CAPBridgeViewController.init', true], ['GameBridgeViewController', false]]) {
    const app = consentFixture(t);
    app.project.objects.sources.files.push('sceneBuild');
    app.project.objects.sceneBuild = { fileRef: 'sceneRef' };
    app.project.objects.sceneRef = { path: 'SceneDelegate.swift' };
    app.write('ios/App/App.xcodeproj/project.pbxproj', app.project);
    app.write('ios/App/App/SceneDelegate.swift', `// CAPBridgeViewController()\nwindow?.rootViewController = ${controller}()`);
    assert.equal(app.verify().errors.some(error => error.includes('SceneDelegate must create')), rejected, controller);
  }
});

test('a declared Remote Config plugin must be pinned and registered on both platforms', (t) => {
  const name = '@capacitor-firebase/remote-config';
  const version = manifest.remoteConfig.dependencies[name];
  const install = (app, pin = version) => {
    const pkg = app.read('package.json');
    pkg.dependencies[name] = pin;
    app.write('package.json', pkg);
    const lock = app.read('package-lock.json');
    lock.packages[''] = pkg;
    lock.packages[`node_modules/${name}`] = { version: pin, resolved: pin, integrity: 'fixture-remote-config' };
    app.write('package-lock.json', lock);
    app.write('node_modules/.package-lock.json', lock);
    app.write(`node_modules/${name}/package.json`, { name, version: pin });
  };
  const register = (app) => {
    app.append('android/app/capacitor.build.gradle', "\nimplementation project(':capacitor-firebase-remote-config')");
    app.write('android/app/src/main/assets/capacitor.plugins.json', [...app.read('android/app/src/main/assets/capacitor.plugins.json'), { pkg: name, classpath: 'fixture.RemoteConfig' }]);
    const config = app.read('ios/App/App/capacitor.config.json');
    config.packageClassList.push('FirebaseRemoteConfigPlugin');
    app.write('ios/App/App/capacitor.config.json', config);
  };
  const ready = fixture(t);
  install(ready); register(ready);
  assert.deepEqual(spmFixture(t, { app: ready, extraPods: ['CapacitorFirebaseRemoteConfig'] }).verify().errors, []);

  const unsynced = fixture(t);
  install(unsynced);
  const errors = spmFixture(t, { app: unsynced }).verify().errors;
  for (const expected of ['CapacitorFirebaseRemoteConfig missing from CapApp-SPM/Package.swift', 'FirebaseRemoteConfigPlugin missing from generated']) {
    assert.ok(errors.some((error) => error.includes(expected)), errors.join('\n'));
  }
  assert.ok(errors.some((error) => error.startsWith('Android') && error.includes('remote-config')), errors.join('\n'));

  const drifted = fixture(t);
  install(drifted, '8.0.0'); register(drifted);
  assert.ok(drifted.verify().errors.some((error) => error.includes(`${name}: dependencies must pin ${version}`)));
});

test('native consent rejects missing privacy reason and wrong initial controller', (t) => {
  const app = consentFixture(t);
  app.write('ios/App/App/PrivacyInfo.xcprivacy', { NSPrivacyAccessedAPITypes: [] });
  app.write('ios/App/App/Base.lproj/Main.storyboard', '<document initialViewController="other"><viewController id="main" customClass="GameBridgeViewController" customModule="App"/></document>');
  const errors = app.verify().errors;
  assert.ok(errors.some(error => error.includes('CA92.1')));
  assert.ok(errors.some(error => error.includes('initial storyboard controller')));
});

test('explicit consent flag detects absent integration even without JS opt-in', (t) => {
  const app = fixture(t);
  const errors = app.verify({ consent: true }).errors;
  assert.ok(errors.some(error => error.includes('register ConsentSignalsPlugin')));
  assert.ok(errors.some(error => error.includes('ConsentSignalsPlugin.java')));
  assert.ok(errors.some(error => error.includes('ConsentSignalsPlugin.swift')));
});

for (const activity of [
  'void onCreate(Bundle state) { /* registerPlugin(ExternalLinksPlugin.class); */ super.onCreate(state); }',
  'void onCreate(Bundle state) { super.onCreate(state); registerPlugin(ExternalLinksPlugin.class); }',
  'void other() { registerPlugin(ExternalLinksPlugin.class); super.onCreate(state); }',
  'void onCreate(Bundle state) { getWindow(); // registerPlugin(ExternalLinksPlugin.class);\n super.onCreate(state); }',
]) test(`Android external links rejects invalid registration: ${activity}`, (t) => {
  const app = fixture(t);
  app.write('android/app/src/main/java/test/example/MainActivity.java', activity);
  assert.ok(app.verify().errors.some(error => error.includes('register ExternalLinksPlugin inside onCreate before super.onCreate')));
});

test('Android external links accepts nested blocks and string literals in onCreate', (t) => {
  const app = fixture(t);
  app.write('android/app/src/main/java/test/example/MainActivity.java', `class MainActivity {
    public void onCreate(Bundle state) {
      try {
        registerPlugin(ExternalLinksPlugin.class);
        Log.d("Startup", "Starting {");
        if (state == null) { getWindow().setFlags(0, 0); }
        Log.d("Startup", "https://example.com/\\"x"); super.onCreate(state);
      } finally { Log.d("Startup", "}"); }
      if (BuildConfig.DEBUG) { WebView.setWebContentsDebuggingEnabled(true); }
    }
  }`);
  assert.deepEqual(app.verify().errors, []);
});

test('Android external links requires the plugin source in the application package', (t) => {
  const app = fixture(t);
  app.write('android/app/src/main/java/test/example/ExternalLinksPlugin.java', externalLinksPlugin.replace('package test.example;', 'package other.example;'));
  assert.ok(app.verify().errors.some(error => error.includes('ExternalLinksPlugin must declare the application package')));
  app.remove('android/app/src/main/java/test/example/ExternalLinksPlugin.java');
  assert.ok(app.verify().errors.some(error => error.includes('ExternalLinksPlugin.java')));
  assert.deepEqual(app.verify({ targets: ['web', 'ios'] }).errors, []);
});

const metaPackage = '@capgo/capacitor-facebook-analytics';
const metaAndroidManifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools"><application>
<meta-data android:name="com.facebook.sdk.ApplicationId" android:value="@string/facebook_app_id" />
<meta-data android:name="com.facebook.sdk.ClientToken" android:value="@string/facebook_client_token" />
<meta-data android:name="com.facebook.sdk.AutoInitEnabled" android:value="false" />
<meta-data android:name="com.facebook.sdk.AutoLogAppEventsEnabled" android:value="false" />
<provider android:name="com.facebook.internal.FacebookInitProvider" android:authorities="\${applicationId}.FacebookInitProvider" tools:node="remove" />
</application></manifest>`;
const metaStrings = (token) => `<resources>\n<string name="facebook_app_id">1</string>\n<string name="facebook_client_token">${token}</string>\n</resources>`;
const metaInfo = { UIMainStoryboardFile: 'Main', FacebookAppID: '1', FacebookClientToken: 'token',
  FacebookAutoInitEnabled: false, FacebookAutoLogAppEventsEnabled: false };

function metaFixture(t) {
  const app = consentFixture(t);
  const version = manifest.metaAppEvents.dependencies[metaPackage];
  const pkg = app.read('package.json');
  pkg.dependencies[metaPackage] = version;
  app.write('package.json', pkg);
  const lock = app.read('package-lock.json');
  lock.packages[''] = pkg;
  lock.packages[`node_modules/${metaPackage}`] = { version, resolved: version, integrity: 'fixture-meta' };
  app.write('package-lock.json', lock);
  app.write('node_modules/.package-lock.json', lock);
  app.write(`node_modules/${metaPackage}/package.json`, { name: metaPackage, version });
  app.append('android/app/capacitor.build.gradle', "\nimplementation project(':capgo-capacitor-facebook-analytics')");
  const registry = app.read('android/app/src/main/assets/capacitor.plugins.json');
  app.write('android/app/src/main/assets/capacitor.plugins.json', [...registry, { pkg: metaPackage, classpath: 'fixture.Meta' }]);
  app.write('android/app/src/main/AndroidManifest.xml', metaAndroidManifest);
  app.write('android/app/src/main/res/values/strings.xml', metaStrings('token'));
  app.append('ios/App/Podfile', "\npod 'CapgoCapacitorFacebookAnalytics'");
  const podLock = fs.readFileSync(path.join(app.directory, 'ios/App/Podfile.lock'), 'utf8')
    + `  - CapgoCapacitorFacebookAnalytics (${version}):\n  - FBSDKCoreKit (${manifest.metaAppEvents.iosSdkVersion}):\n`;
  app.write('ios/App/Podfile.lock', podLock);
  app.write('ios/App/Pods/Manifest.lock', podLock);
  const config = app.read('ios/App/App/capacitor.config.json');
  config.packageClassList.push('FacebookAnalyticsPlugin');
  app.write('ios/App/App/capacitor.config.json', config);
  app.write('ios/App/App/Info.plist', metaInfo);
  for (const file of ['meta-app-events.js', 'consent-signals.js']) {
    app.write(`src/js/platform/${file}`, fs.readFileSync(new URL(`../template/platform/${file}`, import.meta.url), 'utf8'));
  }
  app.write('src/js/platform/bootstrap.js', metaEntry);
  return app;
}

function metaSpmFixture(t, { resolved = manifest.metaAppEvents.iosSpmVersion, requirement } = {}) {
  const app = spmFixture(t, { app: metaFixture(t), extraPods: ['CapgoCapacitorFacebookAnalytics'], pins: resolved ? { 'facebook-ios-sdk': resolved } : {} });
  app.objects.facebookPackage = { isa: 'XCRemoteSwiftPackageReference', repositoryURL: 'https://github.com/facebook/facebook-ios-sdk',
    requirement: requirement ?? { kind: 'exactVersion', version: manifest.metaAppEvents.iosSpmVersion } };
  app.objects.project.packageReferences.push('facebookPackage');
  app.save();
  return app;
}

test('Meta App Events passes on Swift Package Manager with its reviewed pin', (t) => {
  assert.deepEqual(metaSpmFixture(t).verify().errors, []);
});

test('Meta App Events on Swift Package Manager rejects a drifted, missing or floating SDK pin', (t) => {
  for (const resolved of [manifest.metaAppEvents.iosSdkVersion, '19.1.0', null]) {
    const errors = metaSpmFixture(t, { resolved }).verify().errors;
    assert.ok(errors.some((error) => error.includes('FBSDKCoreKit must resolve to')), errors.join('\n'));
  }
  const floating = metaSpmFixture(t, { requirement: { kind: 'upToNextMajorVersion', minimumVersion: manifest.metaAppEvents.iosSpmVersion } }).verify().errors;
  assert.ok(floating.some((error) => error.includes('facebook-ios-sdk must be pinned exactly')), floating.join('\n'));
});

const metaEntry = "import { nativeAdHooks } from './native-ad-hooks.js';\n"
  + "import { startMetaAppEvents, logMetaAdRevenue, logMetaPurchase } from './meta-app-events.js';\n"
  + 'nativeAdHooks.onAdMobReady = startMetaAppEvents;\n'
  + 'nativeAdHooks.onAdRevenue = logMetaAdRevenue;\n'
  + 'nativeAdHooks.onPurchase = logMetaPurchase;';

test('Meta App Events passes with the template module, consent wiring and gated native setup', (t) => {
  assert.deepEqual(metaFixture(t).verify().errors, []);
});

test('Meta App Events is detected from the dependency and brings the consent checks', (t) => {
  const app = metaFixture(t);
  app.remove('ios/App/App/ConsentSignalsPlugin.swift');
  app.write('src/js/platform/ads/native-admob.js', '// no consent import');
  assert.ok(app.verify().errors.some(error => error.includes('ConsentSignalsPlugin.swift')));
});

test('Meta App Events rejects a drifted module or consent policy and a missing start', (t) => {
  const app = metaFixture(t);
  app.append('src/js/platform/meta-app-events.js', '\n// local change');
  app.write('src/js/platform/consent-signals.js', "export function hasMetaConsent() { return true; }");
  app.write('src/js/platform/bootstrap.js', "import { nativeAdHooks } from './native-ad-hooks.js';\n// import { startMetaAppEvents } from './meta-app-events.js';\nnativeAdHooks.onAdMobReady = startMetaAppEvents;");
  const errors = app.verify().errors;
  assert.ok(errors.includes('Meta App Events: module differs from the reviewed template.'));
  assert.ok(errors.includes('Meta App Events: consent signals differ from the reviewed template.'));
  assert.ok(errors.includes('Meta App Events: set nativeAdHooks.onAdMobReady = startMetaAppEvents in the platform entry.'));
});

test('Meta App Events rejects an entry that leaves the value hooks unset', (t) => {
  const app = metaFixture(t);
  app.write('src/js/platform/bootstrap.js', "import { nativeAdHooks } from './native-ad-hooks.js';\nimport { startMetaAppEvents, logMetaAdRevenue } from './meta-app-events.js';\nnativeAdHooks.onAdMobReady = startMetaAppEvents;\nnativeAdHooks.onAdRevenue = logMetaAdRevenue();");
  const errors = app.verify().errors;
  assert.ok(errors.includes('Meta App Events: set nativeAdHooks.onAdRevenue = logMetaAdRevenue in the platform entry.'));
  assert.ok(errors.includes('Meta App Events: set nativeAdHooks.onPurchase = logMetaPurchase in the platform entry.'));
  assert.ok(!errors.includes('Meta App Events: set nativeAdHooks.onAdMobReady = startMetaAppEvents in the platform entry.'));
});

test('Meta App Events rejects a hook set to a call instead of the function', (t) => {
  const app = metaFixture(t);
  app.write('src/js/platform/bootstrap.js', "import { nativeAdHooks } from './native-ad-hooks.js';\nimport { startMetaAppEvents } from './meta-app-events.js';\nnativeAdHooks.onAdMobReady = startMetaAppEvents();");
  assert.ok(app.verify().errors.includes('Meta App Events: set nativeAdHooks.onAdMobReady = startMetaAppEvents in the platform entry.'));
});

test('Meta App Events rejects a call split onto the next line', (t) => {
  const app = metaFixture(t);
  app.write('src/js/platform/bootstrap.js', "import { nativeAdHooks } from './native-ad-hooks.js';\nimport { startMetaAppEvents } from './meta-app-events.js';\nnativeAdHooks.onAdMobReady = startMetaAppEvents\n();\nexport {};");
  assert.ok(app.verify().errors.includes('Meta App Events: set nativeAdHooks.onAdMobReady = startMetaAppEvents in the platform entry.'));
});

test('Meta App Events rejects a hook that is never set', (t) => {
  const app = metaFixture(t);
  app.write('src/js/platform/bootstrap.js', "import { nativeAdHooks } from './native-ad-hooks.js';\nimport { startMetaAppEvents } from './meta-app-events.js';\nconst unused = { onAdMobReady: startMetaAppEvents };");
  assert.ok(app.verify().errors.includes('Meta App Events: set nativeAdHooks.onAdMobReady = startMetaAppEvents in the platform entry.'));
});

for (const [name, edit, message] of [
  ['the startup provider kept', (xml) => xml.replace(' tools:node="remove"', ''), 'FacebookInitProvider'],
  ['automatic initialization on', (xml) => xml.replace('AutoInitEnabled" android:value="false"', 'AutoInitEnabled" android:value="true"'), 'AutoInitEnabled must be false'],
  ['automatic logging unset', (xml) => xml.replace(/<meta-data android:name="com\.facebook\.sdk\.AutoLogAppEventsEnabled"[^>]*>/, ''), 'AutoLogAppEventsEnabled must be false'],
  ['no client token', (xml) => xml.replace(/<meta-data android:name="com\.facebook\.sdk\.ClientToken"[^>]*>/, ''), 'ClientToken is missing'],
  ['the gate only in a comment', (xml) => xml.replace(/(<provider[^>]*>)/, '<!-- $1 -->'), 'FacebookInitProvider'],
]) test(`Meta Android rejects ${name}`, (t) => {
  const app = metaFixture(t);
  app.write('android/app/src/main/AndroidManifest.xml', edit(metaAndroidManifest));
  assert.ok(app.verify().errors.some(error => error.startsWith('Meta Android') && error.includes(message)));
});

test('Meta Android rejects an empty or absent client token resource', (t) => {
  for (const strings of [metaStrings(''), metaStrings(' '), '<resources><string name="facebook_app_id">1</string></resources>']) {
    const app = metaFixture(t);
    app.write('android/app/src/main/res/values/strings.xml', strings);
    assert.deepEqual(app.verify().errors, ['Meta Android: com.facebook.sdk.ClientToken is missing.']);
  }
});

test('Meta Android rejects an overridden SDK version', (t) => {
  const app = metaFixture(t);
  app.append('android/variables.gradle', "\nfacebookSdkVersion = '17.0.0'");
  assert.ok(app.verify().errors.some(error => error.includes('facebookSdkVersion must stay')));
});

test('Meta iOS rejects missing identity, automatic start, an AppDelegate start and SDK drift', (t) => {
  const app = metaFixture(t);
  app.write('ios/App/App/Info.plist', { ...metaInfo, FacebookClientToken: '', FacebookAutoLogAppEventsEnabled: true });
  app.append('ios/App/App/AppDelegate.swift', '\nApplicationDelegate.shared.initializeSDK()');
  const podLock = fs.readFileSync(path.join(app.directory, 'ios/App/Podfile.lock'), 'utf8').replace(/FBSDKCoreKit \([^)]+\)/, 'FBSDKCoreKit (17.0.0)');
  app.write('ios/App/Podfile.lock', podLock);
  app.write('ios/App/Pods/Manifest.lock', podLock);
  const errors = app.verify().errors;
  assert.ok(errors.includes('Meta iOS: FacebookClientToken is missing from Info.plist.'));
  assert.ok(errors.includes('Meta iOS: FacebookAutoLogAppEventsEnabled must be false in Info.plist.'));
  assert.ok(errors.includes('Meta iOS: AppDelegate must not initialize the Meta SDK.'));
  assert.ok(errors.some(error => error.startsWith('Meta iOS: FBSDKCoreKit must resolve')));
});

test('Meta App Events is refused in the CAS variant', (t) => {
  const app = casFixture(t);
  const pkg = app.read('package.json');
  pkg.dependencies[metaPackage] = manifest.metaAppEvents.dependencies[metaPackage];
  app.write('package.json', pkg);
  assert.ok(app.verify().errors.some(error => error.includes('CAS owns consent in its variant')));
});

test('revenue preflight rejects collector drift and missing native ILRD transport', (t) => {
  const app = fixture(t);
  const collector = fs.readFileSync(new URL('../template/platform/ads/ad-revenue.js', import.meta.url), 'utf8');
  const nativeFile = 'node_modules/capacitor-plugin-yandex-ads/android/src/main/kotlin/com/barsukstudio/plugins/yandexads/YandexAdsPlugin.kt';
  app.write('src/js/platform/ads/ad-revenue.js', collector);
  for (const provider of ['admob', 'yandex']) {
    const mappings = provider === 'admob'
      ? 'banner: BannerAdPluginEvents.AdPaid, interstitial: InterstitialAdPluginEvents.AdImpression, rewarded: RewardAdPluginEvents.AdImpression'
      : "banner: 'bannerImpression', interstitial: 'interstitialImpression', rewarded: 'rewardedImpression'";
    app.write(`src/js/platform/ads/native-${provider}.js`, `import { bindAdRevenueEvents } from './ad-revenue.js';\nawait bindAdRevenueEvents(plugin, '${provider}', { ${mappings} }, false);`);
  }

  app.write(nativeFile, ['banner', 'interstitial', 'rewarded'].map(format =>
    `notifyRequest("${format}Impression", adEvent(${format}AdUnitId).put("impressionData", impressionData?.rawData))`).join('\n'));
  const iosFile = 'node_modules/capacitor-plugin-yandex-ads/ios/Sources/YandexAdsPlugin/YandexAdsPlugin.swift';
  const iosSource = 'payload["impressionData"] = impressionData.rawData\npayload["impressionData"] = NSNull()\n'
    + ['banner', 'interstitial', 'rewarded'].map(format =>
      `notifyRequest("${format}Impression", call: call, data: impressionEvent(${format}AdUnitID, impressionData))`).join('\n');
  app.write(iosFile, iosSource);
  assert.deepEqual(app.verify().errors, []);
  for (const format of ['banner', 'interstitial', 'rewarded']) {
    app.write(iosFile, iosSource.replace(`impressionEvent(${format}AdUnitID, impressionData)`, `adEvent(${format}AdUnitID)`));
    assert.ok(app.verify().errors.some(error => error.includes(`iOS Yandex ${format} must forward`)));
  }
  app.write(iosFile, iosSource.replace('impressionData.rawData', '""'));
  assert.ok(app.verify().errors.some(error => error.includes('iOS Yandex must forward nullable')));
  app.write(iosFile, iosSource.replace('NSNull()', '0'));
  assert.ok(app.verify().errors.some(error => error.includes('iOS Yandex must forward nullable')));
  app.write(iosFile, iosSource);
  app.write('src/js/platform/ads/native-admob.js', '// collector was copied but not wired');
  assert.ok(app.verify().errors.some(error => error.includes('admob adapter must await')));
  app.write('src/js/platform/ads/ad-revenue.js', collector.replace('schema_revision: 1', 'schema_revision: 2'));
  app.write(nativeFile, '// notifyRequest("bannerImpression", adEvent(bannerAdUnitId).put("impressionData", impressionData?.rawData))');
  const errors = app.verify().errors;
  assert.ok(errors.some(error => error.includes('differs from the shared')));
  for (const format of ['banner', 'interstitial', 'rewarded']) {
    assert.ok(errors.some(error => error.includes(`Yandex ${format} must forward`)));
  }
});

// The entry shape Gym2 and Miner ship: the subscription precedes the dynamic
// import of the game module, so no event emitted while it loads is lost.
const gameEventsEntry = `import { startGame } from './startup.js';
import { logNativeAnalytics } from './native-analytics.js';
import { subscribeGameEvents } from '../game-events.js';
// Subscribed before the game module loads, so no early event is missed.
subscribeGameEvents(logNativeAnalytics);
void startGame(() => import('../main.js'), () => {}, () => {});`;
const gameEventsRegistry = `import { createGameEventChannel } from './platform/game-event-channel.js';
export const { emitGameEvent, subscribeGameEvents } = createGameEventChannel({ schemaRevision: 1, events: { game_ready: [] } });`;

function gameEventsFixture(t) {
  const app = fixture(t);
  for (const file of ['native-analytics.js', 'game-event-channel.js']) {
    app.write(`src/js/platform/${file}`, fs.readFileSync(new URL(`../template/platform/${file}`, import.meta.url), 'utf8'));
  }
  app.write('src/js/game-events.js', gameEventsRegistry);
  app.write('src/js/platform/bootstrap.js', gameEventsEntry);
  app.write('src/js/platform/startup.js', 'export function startGame() {}');
  app.write('src/js/platform/env.js', 'export const isNative = true;');
  app.write('src/js/main.js', "import { emitGameEvent } from './game-events.js';\nemitGameEvent('game_ready');");
  return app;
}

test('game events pass with the template channel, transport and early subscription', (t) => {
  assert.deepEqual(gameEventsFixture(t).verify().errors, []);
  // Web-only verification checks the same JS wiring.
  assert.deepEqual(gameEventsFixture(t).verify({ targets: ['web'], diagnostics: false }).errors, []);
});

test('game events reject a drifted channel or transport', (t) => {
  const app = gameEventsFixture(t);
  const channel = app.directory + '/src/js/platform/game-event-channel.js';
  fs.writeFileSync(channel, fs.readFileSync(channel, 'utf8').replace("const PREFIX = 'bs_';", "const PREFIX = 'game_';"));
  app.write('src/js/platform/native-analytics.js', "export function logNativeAnalytics(event) { FirebaseAnalytics.logEvent(event); }");
  const errors = app.verify().errors.join('\n');
  assert.match(errors, /Game events: channel differs/);
  assert.match(errors, /Native Analytics: event transport differs/);
});

test('game events reject a registry with its own delivery or an SDK import', (t) => {
  const app = gameEventsFixture(t);
  // The shape every game carried before the channel moved into the starter.
  app.write('src/js/game-events.js', `const listeners = new Set();
// createGameEventChannel(...) is not called; this comment does not count.
export function subscribeGameEvents(listener) { listeners.add(listener); }`);
  assert.match(app.verify().errors.join('\n'), /must declare its events through createGameEventChannel/);
  for (const registry of [`import { FirebaseAnalytics } from '@capacitor-firebase/analytics';\n${gameEventsRegistry}`,
    `${gameEventsRegistry}\nimport('@capacitor/core');`]) {
    app.write('src/js/game-events.js', registry);
    assert.deepEqual(app.verify().errors, ['Game events: src/js/game-events.js must not import a package.']);
  }
});

const entryError = 'Game events: src/js/platform/bootstrap.js must subscribe logNativeAnalytics in a top-level statement before it dynamically imports the game module by a literal path, and import that module nowhere statically.';

test('game events accept equivalent wiring that a text search would misread', (t) => {
  const app = gameEventsFixture(t);
  // An async loader assigning the module, as Gym2 ships it, and a comment inside the factory call.
  app.write('src/js/platform/bootstrap.js', gameEventsEntry.replace("() => import('../main.js')", "async () => { game = await import('../main.js'); }")
    .replace('subscribeGameEvents(logNativeAnalytics);', 'subscribeGameEvents( logNativeAnalytics ); // before the game loads'));
  app.write('src/js/game-events.js', gameEventsRegistry.replace('createGameEventChannel({', "createGameEventChannel /* schema */ ({\n  // product ids carry dots: /^[a-z.]+$/\n  valuePatterns: { product: /^[a-z0-9_.\\/-]+$/ },"));
  assert.deepEqual(app.verify().errors, []);
});

test('game events reject a missing, hidden, conditional or late subscription', (t) => {
  const app = gameEventsFixture(t);
  const line = 'subscribeGameEvents(logNativeAnalytics);';
  const entries = [
    // An initializer inside the game's own module instead of the shared transport.
    gameEventsEntry.replace(line, 'initializeGameAnalytics();'),
    gameEventsEntry.replace(line, `// ${line}`),
    gameEventsEntry.replace(line, `initializeGameAnalytics(); // ${line}`),
    gameEventsEntry.replace(line, `initializeGameAnalytics(); /* ${line} */`),
    gameEventsEntry.replace(line, `const note = '${line}';`),
    gameEventsEntry.replace(line, `const note = \`${line}\`;`),
    // Inside the string the call follows a semicolon, so only blanking the string rejects it.
    gameEventsEntry.replace(line, `const note = ';${line}';`),
    gameEventsEntry.replace(line, `const note = /;${line}/;`),
    gameEventsEntry.replace(line, `function later() { ${line} }`),
    gameEventsEntry.replace(line, `const later = () => ${line}`),
    gameEventsEntry.replace(line, `if (globalThis.analytics) ${line}`),
    gameEventsEntry.replace(`${line}\n`, '') + `\n${line}`,
    gameEventsEntry.replace("import { logNativeAnalytics } from './native-analytics.js';\n", ''),
    gameEventsEntry.replace("import('../main.js')", "import(gameModule)"),
    gameEventsEntry.replace("import('../main.js')", "import(`../main.js`)"),
    gameEventsEntry.replace("import('../main.js')", "import('../missing.js')"),
  ];
  for (const entry of entries) {
    app.write('src/js/platform/bootstrap.js', entry);
    assert.deepEqual(app.verify().errors, [entryError], entry);
  }
  app.remove('src/js/platform/bootstrap.js');
  assert.ok(app.verify().errors.includes('Missing or unreadable file: src/js/platform/bootstrap.js'));
});

// ES imports run before the module body, so a statically reachable game module
// emits before the subscription line has run, wherever the import is written.
test('game events reject a game module imported statically, directly or through another module', (t) => {
  const app = gameEventsFixture(t);
  app.write('src/js/loader.js', 'export {};');
  for (const entry of [`${gameEventsEntry}\nimport '../main.js';`,
    // The first string is only a fragment of the dynamically imported path.
    `import '../main.js';\n${gameEventsEntry.replace("import('../main.js')", "import('../' + 'main.js')")}`,
    // Here the first string is a real, unrelated module, so only the lone-literal rule rejects it.
    `import '../main.js';\n${gameEventsEntry.replace("import('../main.js')", "import('../loader.js'.replace('loader', 'main'))")}`, `import * as game from '../main.js';\n${gameEventsEntry}`,
    `export { startAdvertising } from '../main.js';\n${gameEventsEntry}`]) {
    app.write('src/js/platform/bootstrap.js', entry);
    assert.deepEqual(app.verify().errors, [entryError], entry);
  }
  app.write('src/js/platform/startup.js', "import '../ui.js';\nexport function startGame() {}");
  app.write('src/js/ui.js', "import { start } from './main.js';");
  app.write('src/js/platform/bootstrap.js', gameEventsEntry);
  assert.deepEqual(app.verify().errors, [entryError]);
  app.write('src/js/ui.js', "// import { start } from './main.js';\nexport const ui = '../main.js';");
  assert.deepEqual(app.verify().errors, []);
  // The bundler would resolve './main' to the game module; the check refuses to guess.
  app.write('src/js/ui.js', "import { start } from './main';");
  assert.deepEqual(app.verify().errors, ['Game events: name local modules by their file; cannot follow the static imports of bootstrap.js to src/js/main.']);
  app.write('src/js/platform/bootstrap.js', gameEventsEntry.replace("import('../main.js')", "import('../main')"));
  app.write('src/js/ui.js', 'export const ui = 1;');
  assert.deepEqual(app.verify().errors, [entryError]);
});

test('a copied channel without the game registry is an incomplete installation', (t) => {
  const app = gameEventsFixture(t);
  app.remove('src/js/game-events.js');
  assert.ok(app.verify().errors.includes('Missing or unreadable file: src/js/game-events.js'));
});

test('unused consent helper does not select the consumer consent policy', t => {
  const app = fixture(t);
  app.write('src/js/platform/consent-signals.js', '// legacy unused helper');
  assert.deepEqual(app.verify().errors, []);
});

for (const call of ['applyConsentStatus(result.consentStatus)', 'applyConsentStatus(result.status)']) {
  test(`CAS preflight rejects disconnected CMP completion: ${call}`, t => {
    const app=casFixture(t);
    const source=fs.readFileSync(new URL('../template/variants/cas/platform/ads/native-cas.js',import.meta.url),'utf8');
    app.write('src/js/platform/ads/native-cas.js',source.replace(call,'false'));
    assert.ok(app.verify().errors.some(error=>error.includes('automatic and manual CMP completion')));
  });
}
