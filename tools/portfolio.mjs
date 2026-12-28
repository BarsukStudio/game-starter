#!/usr/bin/env node
// Run from the starter checkout. The caller supplies the games directory so
// local prototypes and other projects without a platform pin stay out of scope.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const [directory, flag] = process.argv.slice(2);
if (!directory || (flag && flag !== '--contracts')) throw Error('Usage: node tools/portfolio.mjs <games-directory> [--contracts]');
const manifest = JSON.parse(fs.readFileSync(new URL('../template/plugins-manifest.json', import.meta.url)));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = [];
for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const cwd = path.resolve(directory, entry.name);
  const pkg = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkg)) continue;
  const { dependencies, devDependencies, scripts } = read(pkg);
  if (!dependencies?.['@barsuk/game-runtime'] && !devDependencies?.['@barsuk/game-starter']) continue;
  const row = { game: entry.name };
  rows.push(row);
  try {
    const lock = read(path.join(cwd, 'package-lock.json')).packages;
    const pin = name => {
      const expected = dependencies?.[name] ?? devDependencies?.[name];
      const installed = read(path.join(cwd, 'node_modules', name, 'package.json'));
      const resolved = lock['node_modules/' + name];
      if (!expected || installed.version !== resolved.version || resolved.resolved !== expected) throw Error(name + ' pin mismatch');
      if (expected.startsWith('file:')) {
        const bytes = fs.readFileSync(path.join(cwd, expected.slice(5)));
        if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== resolved.integrity) throw Error(name + ' archive mismatch');
      }
      return installed.version;
    };
    row.runtime = pin('@barsuk/game-runtime');
    row.starter = pin('@barsuk/game-starter');
    const purchase = 'capacitor-plugin-cdv-purchase';
    row.purchases = pin(purchase);
    row.yandex = dependencies['capacitor-plugin-yandex-ads'] ? pin('capacitor-plugin-yandex-ads') : '-';
    row.admob = dependencies['@capacitor-community/admob'] ?? '-';
    row.exceptions = Object.keys(read(path.join(cwd, 'template-divergence.json'))).length;
    const run = (command, args) => {
      const check = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
      if (check.status !== 0) throw Error((check.stderr || check.stdout || String(check.error)).trim().slice(-500));
    };
    const tools = 'node_modules/@barsuk/game-starter/tools/';
    run(process.execPath, [tools + 'verify-template.mjs', '--root', '.']);
    run(process.execPath, [tools + 'verify-plugin-setup.mjs', '--targets', 'android,ios', '--diagnostics']);
    if (lock['node_modules/' + purchase].integrity !== manifest.localArchives[purchase].integrity) throw Error('Purchase bridge update required');
    if (flag) {
      if (scripts?.['test:platform-contract']) run('npm', ['run', 'test:platform-contract']);
      else run(process.execPath, ['scripts/platform-contract-test.mjs']);
    }
    row.checks = flag ? 'pins+native+contract' : 'pins+native';
  } catch (error) {
    row.checks = 'failed';
    console.error(entry.name, error.message);
    process.exitCode = 1;
  }
}
if (!rows.length) throw Error('No platform consumers found');
console.table(rows);
