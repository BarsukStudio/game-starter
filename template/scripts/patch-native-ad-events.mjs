#!/usr/bin/env node
// Apply only the approved consent-error metadata patch before verifying AdMob.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const consentPatch = fileURLToPath(new URL('./patches/native-ad-consent-errors.patch', import.meta.url));
const consentApplied = spawnSync('git', ['apply', '--reverse', '--check', consentPatch], { encoding: 'utf8' });
if (consentApplied.status !== 0) {
  if (process.argv.includes('--check')) throw new Error('AdMob consent-error patch missing or drifted. Run postinstall.');
  const check = spawnSync('git', ['apply', '--check', consentPatch], { encoding: 'utf8' });
  if (check.status !== 0) throw new Error(`AdMob consent patch baseline changed: ${check.stderr}`);
  const result = spawnSync('git', ['apply', consentPatch], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`AdMob consent patch failed: ${result.stderr}`);
}
await import('./verify-admob.mjs');
