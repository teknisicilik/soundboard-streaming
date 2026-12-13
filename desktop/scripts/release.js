#!/usr/bin/env node
'use strict';
// Builds a release: portable exe + NSIS installer, each signed for the in-app
// updater, plus latest.json (the update manifest the app reads) and SHA256SUMS.
//
//   node scripts/release.js --notes notes.md [--title "..."] [--publish [--draft]]
//   node scripts/release.js --skip-build --base-url http://127.0.0.1:8123   (local update test)
//
// Needs keystore/updater.key + keystore/updater.password (not in git). Output: dist/v<version>/

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const REPO = 'teknisicilik/soundboard-streaming';
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

const version = require(path.join(ROOT, 'package.json')).version;
const tag = 'v' + version;
const keyFile = path.join(ROOT, 'keystore', 'updater.key');
const pwFile = path.join(ROOT, 'keystore', 'updater.password');
if (!fs.existsSync(keyFile) || !fs.existsSync(pwFile)) {
  console.error('keystore/updater.key / updater.password tidak ada. Tanpa kunci ini update OTA tidak bisa ditandatangani.');
  process.exit(1);
}
const run = (cmd, a, o = {}) => execFileSync(cmd, a, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', ...o });

if (!flag('--skip-build')) run('npm', ['run', 'build']);

const rel = path.join(ROOT, 'src-tauri', 'target', 'release');
const out = path.join(ROOT, 'dist', tag);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const files = {
  portable: `SoundboardStreaming-${version}-portable.exe`,
  setup: `SoundboardStreaming-${version}-setup.exe`,
};
fs.copyFileSync(path.join(rel, 'SoundboardStreaming.exe'), path.join(out, files.portable));
fs.copyFileSync(path.join(rel, 'bundle', 'nsis', `Soundboard Streaming_${version}_x64-setup.exe`), path.join(out, files.setup));

// Sign (bound to the version, see requireSignedVersion in tauri.conf.json).
const password = fs.readFileSync(pwFile, 'utf8').trim();
const sig = {};
for (const [k, f] of Object.entries(files)) {
  execFileSync('npx', ['tauri', 'signer', 'sign', '-f', keyFile, '--app-version', version, path.join(out, f)], {
    cwd: ROOT, shell: process.platform === 'win32', stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password },
  });
  sig[k] = fs.readFileSync(path.join(out, f + '.sig'), 'utf8').trim();
  fs.rmSync(path.join(out, f + '.sig'));
}

const notesFile = opt('--notes');
const notesMd = notesFile ? fs.readFileSync(notesFile, 'utf8') : `Soundboard Streaming ${tag}`;
const plain = notesMd.replace(/^#+\s*/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
const base = (opt('--base-url') || `https://github.com/${REPO}/releases/download/${tag}`).replace(/\/$/, '');
const manifest = {
  version,
  notes: plain,
  pub_date: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  platforms: {
    'windows-x86_64-portable': { signature: sig.portable, url: `${base}/${files.portable}` },
    'windows-x86_64-nsis': { signature: sig.setup, url: `${base}/${files.setup}` },
    'windows-x86_64': { signature: sig.setup, url: `${base}/${files.setup}` },
  },
};
fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
const sums = Object.values(files).map((f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex') + '  ' + f);
fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
console.log(`\n${tag} siap di ${out}`);
for (const f of fs.readdirSync(out)) console.log('  ' + f);

if (flag('--publish')) {
  const a = ['release', 'create', tag, '--repo', REPO, '--title', opt('--title') || tag, '--notes-file', notesFile || '-'];
  if (flag('--draft')) a.push('--draft');
  else a.push('--latest');
  a.push(...[files.portable, files.setup, 'latest.json', 'SHA256SUMS.txt'].map((f) => path.join(out, f)));
  run('gh', a, { shell: false }); // no shell: the title has spaces
}
