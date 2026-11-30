#!/usr/bin/env node
// Postinstall helper for a game on Swift Package Manager, taken from Gym2. Run it
// from the game root, first in `postinstall`: `barsuk-link-spm-plugins`.
//
// SwiftPM names a local package by its folder, so @capacitor/app and
// @capacitor-firebase/app would both be "app". capacitor.config.json links the
// second through CapApp-SPM/symlinks; `cap sync ios` creates that link, but a
// fresh clone opened in Xcode before a sync would not resolve. Recreate it here.
//
// Nothing happens without CapApp-SPM/Package.swift: Capacitor treats the mere
// CapApp-SPM folder as SwiftPM, and `cap spm-migration-assistant` refuses to run
// once it exists, so a CocoaPods game must not get one from an install.
//
// A game may keep its config in capacitor.config.ts, which Capacitor prefers over
// the JSON file. Node imports it directly (type stripping, Node 22.18 or newer),
// so the option keeps one owner instead of being repeated in `postinstall`.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

if (fs.existsSync('ios/App/CapApp-SPM/Package.swift')) {
  const config = fs.existsSync('capacitor.config.ts')
    ? (await import(pathToFileURL(path.resolve('capacitor.config.ts')).href)).default
    : JSON.parse(fs.readFileSync('capacitor.config.json', 'utf8'));
  const options = config.experimental?.ios?.spm?.packageOptions ?? {};
  // Capacitor's own folder name for a plugin: @scope/name-part -> ScopeNamePart.
  const folderName = (id) => {
    const name = id.replace(/\//g, '_').replace(/-/g, '_').replace(/@/g, '').replace(/_\w/g, (m) => m[1].toUpperCase());
    return name.charAt(0).toUpperCase() + name.slice(1);
  };
  for (const [id, { symlink }] of Object.entries(options)) {
    if (!symlink) continue;
    const link = path.join('ios/App/CapApp-SPM/symlinks', folderName(id));
    // Always relink: a link cap sync wrote with an absolute path dangles after a
    // move, or keeps pointing at the original after a copy.
    fs.rmSync(link, { force: true });
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(link), path.join('node_modules', id)), link);
  }
}
