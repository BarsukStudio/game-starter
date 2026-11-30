import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/link-spm-plugins.mjs', import.meta.url));
const link = 'ios/App/CapApp-SPM/symlinks/CapacitorFirebaseApp';

function game(t, { spm = true, typescript = false, packageOptions = { '@capacitor-firebase/app': { symlink: true } } } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-link-spm-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const write = (name, contents) => {
    fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    fs.writeFileSync(path.join(directory, name), contents);
  };
  const config = JSON.stringify({ appId: 'test.example', experimental: { ios: { spm: { packageOptions } } } });
  if (typescript) {
    // A stale JSON beside it must lose, as it does in Capacitor.
    write('capacitor.config.json', JSON.stringify({ appId: 'test.example' }));
    write('src/identity.ts', "export const APP_ID: string = 'test.example';\n");
    write('capacitor.config.ts', `import type { CapacitorConfig } from '@capacitor/cli';\nimport { APP_ID } from './src/identity.ts';\nconst config: CapacitorConfig = { ...${config}, appId: APP_ID };\nexport default config;\n`);
  } else {
    write('capacitor.config.json', config);
  }
  write('node_modules/@capacitor-firebase/app/package.json', '{}');
  write('ios/App/App.xcodeproj/project.pbxproj', '');
  if (spm) write('ios/App/CapApp-SPM/Package.swift', 'let package = Package(name: "CapApp-SPM")\n');
  return {
    directory,
    run: () => {
      const result = spawnSync(process.execPath, [tool], { cwd: directory, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    },
  };
}

test('a game without CapApp-SPM/Package.swift gets nothing, so the migration assistant can still run', (t) => {
  const app = game(t, { spm: false });
  app.run();
  assert.equal(fs.existsSync(path.join(app.directory, 'ios/App/CapApp-SPM')), false);
});

test('a symlinked package option becomes a relative link into node_modules', (t) => {
  const app = game(t);
  app.run();
  const file = path.join(app.directory, link);
  assert.equal(fs.readlinkSync(file), path.join('..', '..', '..', '..', 'node_modules', '@capacitor-firebase', 'app'));
  assert.equal(fs.realpathSync(file), fs.realpathSync(path.join(app.directory, 'node_modules/@capacitor-firebase/app')));
});

test('an absolute or dangling link is replaced', (t) => {
  // `cap sync ios` writes the absolute form; a moved checkout leaves it dangling.
  for (const absolute of [true, false]) {
    const app = game(t);
    const target = absolute ? path.join(app.directory, 'node_modules/@capacitor-firebase/app') : 'missing';
    fs.mkdirSync(path.dirname(path.join(app.directory, link)), { recursive: true });
    fs.symlinkSync(target, path.join(app.directory, link));
    app.run();
    assert.equal(fs.readlinkSync(path.join(app.directory, link)), path.join('..', '..', '..', '..', 'node_modules', '@capacitor-firebase', 'app'), target);
  }
});

test('a package option without symlink is skipped', (t) => {
  const app = game(t, { packageOptions: { '@capacitor-firebase/app': {} } });
  app.run();
  assert.equal(fs.existsSync(path.join(app.directory, 'ios/App/CapApp-SPM/symlinks')), false);
});

test('capacitor.config.ts is read in place of the JSON file', { skip: !process.features.typescript && 'this Node does not strip types' }, (t) => {
  const app = game(t, { typescript: true });
  app.run();
  assert.equal(fs.readlinkSync(path.join(app.directory, link)), path.join('..', '..', '..', '..', 'node_modules', '@capacitor-firebase', 'app'));
});
