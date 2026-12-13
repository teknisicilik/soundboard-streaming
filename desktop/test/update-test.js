'use strict';
// OTA update, end to end: an "old" portable app (debug build pretending to be
// 2.0.1) finds the update on a local server, downloads the signed portable exe,
// swaps its own exe and restarts as the new release.
//   node scripts/release.js --skip-build --base-url http://127.0.0.1:8123
//   node test/update-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const version = require(path.join(ROOT, 'package.json')).version;
const DIST = path.join(ROOT, 'dist', 'v' + version);
const OLD = process.env.SBS_OLD_EXE || path.join(ROOT, 'src-tauri', 'target', 'debug', 'soundboard-streaming.exe');
const PORT = 4499;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (c, n) => { results.push(c); console.log((c ? 'PASS  ' : 'FAIL  ') + n); };

function ps(cmd) {
  return execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();
}

async function info() {
  return new Promise((resolve) => {
    http.get(`http://127.0.0.1:${PORT}/info`, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } });
    }).on('error', () => resolve(null));
  });
}

async function until(fn, ms) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(300); }
  return null;
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'latest.json'), 'utf8'));
  if (!manifest.platforms['windows-x86_64-portable'].url.startsWith('http://127.0.0.1:8123')) {
    throw new Error('jalankan dulu: node scripts/release.js --skip-build --base-url http://127.0.0.1:8123');
  }
  const served = [];
  const server = http.createServer((req, res) => {
    const f = path.join(DIST, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, ''));
    served.push(req.url);
    if (!f.startsWith(DIST) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Length': fs.statSync(f).size });
    fs.createReadStream(f).pipe(res);
  }).listen(8123, '127.0.0.1');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbs-update-'));
  const exe = path.join(dir, 'app', 'SoundboardStreaming.exe');
  fs.mkdirSync(path.dirname(exe));
  fs.copyFileSync(OLD, exe);
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'library.json'), JSON.stringify({ version: 1, settings: { pin: '135790', port: PORT, discoveryPort: PORT + 1 }, banks: [], sounds: [], deck: { pages: [] } }));
  const child = spawn(exe, ['--hidden'], {
    env: {
      ...process.env, SBS_USERDATA: dir, SBS_UPDATE_URL: 'http://127.0.0.1:8123/latest.json', SBS_UPDATE_CURRENT: '2.0.1',
      SBS_EVAL: 'sb.updateCheck().then((s) => s.state === "available" ? sb.updateInstall() : null)',
    },
  });
  const oldPid = child.pid;
  try {
    const hash0 = require('crypto').createHash('sha256').update(fs.readFileSync(exe)).digest('hex').slice(0, 12);
    const before = await until(info, 15000);
    ok(!!before, `versi lama berjalan (debug, berpura-pura 2.0.1, sha ${hash0})`);
    const exited = await until(async () => {
      try { process.kill(oldPid, 0); return false; } catch { return true; }
    }, 60000);
    ok(served.includes('/latest.json'), 'latest.json dibaca dari server update');
    ok(served.some((u) => u.includes('portable.exe')), 'exe portable diunduh');
    ok(!!exited, 'proses lama keluar setelah update');
    const after = await until(info, 20000);
    ok(after && after.app === version, `aplikasi jalan lagi sebagai v${after && after.app}`);
    const hash = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    ok(hash(exe) === hash(path.join(DIST, `SoundboardStreaming-${version}-portable.exe`)), 'exe di folder aplikasi diganti dengan exe rilis');
    const running = ps(`(Get-Process | Where-Object { $_.Path -eq '${exe}' } | Measure-Object).Count`);
    ok(running === '1', 'tepat satu instance berjalan dari path yang sama');
    await sleep(2000);
    ok(!fs.existsSync(exe.replace(/\.exe$/, '.old.exe')), 'exe lama (.old.exe) dibersihkan');
    ok(fs.existsSync(path.join(dir, 'data', 'library.json')), 'data tetap ada');
  } finally {
    try { ps(`Get-Process | Where-Object { $_.Path -eq '${exe}' } | Stop-Process -Force`); } catch {}
    try { child.kill(); } catch {}
    server.close();
    await sleep(800);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} lulus`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
