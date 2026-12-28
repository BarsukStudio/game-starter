// Rebuild the reviewed archive in isolation and compare it with the shipped bytes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purchase-pack-'));
try {
  const base = execFileSync('git', ['show', 'b0d4dd04f1f2434c6741f77f222a12f67056a744:template/vendor/capacitor-plugin-cdv-purchase-13.20.0-barsuk.4.tgz'], { cwd: root });
  execFileSync('tar', ['-xzf', '-', '--strip-components=1'], { input: base, cwd: dir });
  execFileSync('git', ['apply', '--whitespace=nowarn', path.join(root, 'patches/purchase.patch')], { cwd: dir });
  const archive = execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], { cwd: dir, encoding: 'utf8' }).trim();
  assert.ok(fs.readFileSync(path.join(dir, archive)).equals(fs.readFileSync(path.join(root, 'template/vendor', archive))), 'Archive differs');
  console.log(archive + ' reproduced');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
