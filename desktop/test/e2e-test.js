'use strict';
// End-to-end test of the Tauri app: starts the real EXE (hidden, isolated data
// folder, port 4490) against the mock OBS server and drives it through the
// remote protocol, the same way the phone and the web remote do. Covers the
// OBS client, scene sounds, the deck runner and the audio engine in the window.
// Then runs test/protocol-test.js against the same instance.
//
// Usage: npm run test:e2e   (after `cargo build` in src-tauri)
// Env: SBS_EXE = app to test (default: src-tauri/target/debug/soundboard-streaming.exe)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');
const { createMockObs } = require('./mock-obs');

const ROOT = path.join(__dirname, '..');
const EXE = process.env.SBS_EXE || path.join(ROOT, 'src-tauri', 'target', 'debug', 'soundboard-streaming.exe');
const PORT = 4490;
const OBS_PORT = 4476;
const PIN = '246810';
const results = [];

function ok(cond, name) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function writeLibrary(dir, password) {
  const data = path.join(dir, 'data');
  fs.mkdirSync(path.join(data, 'sounds'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '..', 'samples', 'ding.wav'), path.join(data, 'sounds', 'ding1.wav'));
  const lib = {
    version: 1,
    settings: {
      pin: PIN, port: PORT, discoveryPort: PORT + 1, stopAllHotkey: '',
      monitor: { enabled: true, deviceId: 'default', volume: 0.05 },
      obs: { enabled: true, url: `ws://127.0.0.1:${OBS_PORT}`, password, nowPlayingSource: 'Now Playing', sceneSounds: {} },
    },
    banks: [{ id: 'bank1', name: 'Tes', color: '#3b82f6' }],
    sounds: [{ id: 'ding1', file: 'ding1.wav', bankId: 'bank1', name: 'Ding', mode: 'overlap', volume: 1 }],
    deck: {
      pages: [{
        id: 'page1', name: 'Live', cols: 4, buttons: [
          { id: 'multi', label: 'Multi', actions: [
            { type: 'sound', id: 'ding1' }, { type: 'delay', ms: 300 },
            { type: 'scene', name: 'BRB' }, { type: 'source', scene: 'BRB', source: 'Webcam', mode: 'off' },
          ] },
          { id: 'stream', label: 'Stream', actions: [{ type: 'stream', mode: 'toggle' }] },
          { id: 'recOn', label: 'Rec', actions: [{ type: 'record', mode: 'on' }] },
          { id: 'mic', label: 'Mic', actions: [{ type: 'mute', input: 'Mic/Aux', mode: 'toggle' }] },
          { id: 'broken', label: 'Rusak', actions: [{ type: 'scene', name: 'Tidak Ada' }, { type: 'sound', id: 'hilang' }] },
          { id: 'page', label: 'Hal', actions: [{ type: 'page', page: 'x' }, { type: 'stopAll' }] },
          // Windows: every press below is undone by a second press
          { id: 'winMute', actions: [{ type: 'sysMute', mode: 'toggle' }] },
          { id: 'winMic', actions: [{ type: 'micMute', mode: 'toggle' }] },
          { id: 'volUp', actions: [{ type: 'sysVolume', op: 'up', value: 2 }] },
          { id: 'volDown', actions: [{ type: 'sysVolume', op: 'down', value: 2 }] },
          { id: 'appX', actions: [{ type: 'appMute', app: 'aplikasi-yang-tidak-ada', mode: 'on' }] },
          { id: 'dcMute', actions: [{ type: 'discordMute', mode: 'toggle' }] },
          { id: 'dcMsg', actions: [{ type: 'discordMsg', text: 'halo' }] },
        ],
      }],
    },
  };
  fs.writeFileSync(path.join(data, 'library.json'), JSON.stringify(lib, null, 2));
}

function startApp(dir) {
  const child = spawn(EXE, ['--hidden'], { env: { ...process.env, SBS_USERDATA: dir }, stdio: 'ignore' });
  return child;
}

function stopApp(child) {
  if (child.exitCode != null) return;
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
}

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      return await session();
    } catch {
      await sleep(250);
    }
  }
  throw new Error('app tidak bisa dihubungi di port ' + PORT);
}

function session() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const inbox = [];
    const waiters = [];
    const last = {};
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      last[m.t] = m;
      inbox.push(m);
      if (inbox.length > 500) inbox.shift();
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on('error', reject);
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'hello', client: 'test', name: 'e2e' }));
      resolve({
        ws,
        obs: () => last.obs,
        last: (t) => last[t],
        send: (o) => ws.send(JSON.stringify(o)),
        // resolves with the first message (already received or upcoming) matching pred
        wait(pred, ms = 4000) {
          const hit = inbox.find(pred);
          if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
          return new Promise((res) => {
            const w = { pred, resolve: (m) => { clearTimeout(timer); inbox.splice(inbox.indexOf(m), 1); res(m); } };
            const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); res(null); }, ms);
            waiters.push(w);
          });
        },
        clear: () => inbox.splice(0, inbox.length),
      });
    });
  });
}

async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(50);
  }
  return !!fn();
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error('EXE tidak ada: ' + EXE + ' (jalankan cargo build dulu)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbs-e2e-'));
  const mock = createMockObs({ port: OBS_PORT, password: 'test123' });
  let app;
  try {
    // 1. wrong OBS password
    writeLibrary(dir, 'salah');
    app = startApp(dir);
    let s = await connect();
    ok(await until(() => s.obs() && s.obs().state === 'error', 6000), 'password OBS salah → status error');
    ok(/Password/.test((s.obs() || {}).error || ''), 'pesan error password: ' + (s.obs() || {}).error);
    s.ws.close();
    stopApp(app);
    await sleep(800);

    // 2. correct password: live OBS state
    writeLibrary(dir, 'test123');
    app = startApp(dir);
    s = await connect();
    const L = () => s.obs() || {};
    ok(await until(() => L().state === 'connected', 6000), 'terhubung ke OBS dengan password benar');
    ok(await until(() => (L().scenes || []).length === 5 && (L().items || []).length === 3 && (L().inputs || []).length === 2),
      'scene, source & input audio terbaca');
    ok(L().scenes[0] === 'Starting Soon' && L().scenes[4] === 'Ending', 'urutan scene sama seperti di OBS');
    ok(L().inputs.map((i) => i.name).join() === 'Mic/Aux,Desktop Audio', 'hanya input audio yang masuk mixer');
    ok(L().replay.available && L().vcam.available, 'replay buffer & virtual cam tersedia');

    s.send({ t: 'obs', a: 'scene', name: 'Gameplay' });
    ok(await until(() => L().program === 'Gameplay' && L().items[2].enabled), 'ganti scene → Gameplay (source ikut ter-refresh)');
    s.clear();
    s.send({ t: 'obs', a: 'scene', name: 'Tidak Ada' });
    const te = await s.wait((m) => m.t === 'toast' && m.err);
    ok(te && /OBS/.test(te.msg), 'scene tidak ada → error ke remote: ' + (te && te.msg));
    s.send({ t: 'obs', a: 'mute', name: 'Mic/Aux' });
    ok(await until(() => mock.state.inputs['Mic/Aux'].muted && L().inputs[0].muted), 'mute mic');
    s.send({ t: 'obs', a: 'mute', name: 'Mic/Aux' });
    ok(await until(() => !mock.state.inputs['Mic/Aux'].muted && !L().inputs[0].muted), 'unmute mic');
    s.send({ t: 'obs', a: 'volume', name: 'Desktop Audio', v: 0.25 });
    ok(await until(() => mock.state.inputs['Desktop Audio'].vol === 0.25), 'volume desktop audio');
    const webcam = L().items.find((i) => i.name === 'Webcam');
    s.send({ t: 'obs', a: 'item', id: webcam.id });
    ok(await until(() => !mock.state.items.Gameplay[1].enabled && !L().items[1].enabled), 'sembunyikan Webcam');
    s.send({ t: 'obs', a: 'item', id: webcam.id });
    ok(await until(() => mock.state.items.Gameplay[1].enabled && L().items[1].enabled), 'tampilkan Webcam');
    s.send({ t: 'obs', a: 'stream' });
    ok(await until(() => mock.state.stream && L().stream.active), 'mulai streaming');
    ok(await until(() => L().stream.time >= 1 && L().stream.kbps > 1000, 4000), `durasi & bitrate stream (${L().stream.time}s, ${L().stream.kbps} kbps)`);
    ok(await until(() => L().stats.fps === 60 && L().stats.cpu > 0), 'statistik OBS (fps/cpu)');
    s.send({ t: 'obs', a: 'stream' });
    ok(await until(() => !mock.state.stream && !L().stream.active && L().stream.time === 0), 'stop streaming');
    s.send({ t: 'obs', a: 'record' });
    ok(await until(() => L().record.active), 'mulai rekam');
    s.send({ t: 'obs', a: 'recordPause' });
    ok(await until(() => L().record.paused && mock.state.recordPaused), 'pause rekam');
    s.send({ t: 'obs', a: 'record' });
    ok(await until(() => !L().record.active), 'stop rekam');
    s.send({ t: 'obs', a: 'replay' });
    ok(await until(() => L().replay.active), 'replay buffer nyala');
    s.clear();
    s.send({ t: 'obs', a: 'replaySave' });
    const notice = await s.wait((m) => m.t === 'toast' && /Replay disimpan/.test(m.msg));
    ok(!!notice, 'simpan replay → notifikasi');
    s.send({ t: 'obs', a: 'vcam' });
    ok(await until(() => L().vcam.active), 'virtual camera nyala');
    s.send({ t: 'obs', a: 'studio' });
    ok(await until(() => L().studio && L().preview), 'studio mode nyala, preview: ' + L().preview);
    s.send({ t: 'obs', a: 'scene', name: 'BRB', preview: true });
    ok(await until(() => L().preview === 'BRB' && L().program === 'Gameplay'), 'scene ke preview (program tetap)');
    s.send({ t: 'obs', a: 'transition' });
    ok(await until(() => L().program === 'BRB'), 'transisi preview → program');
    s.send({ t: 'obs', a: 'studio', on: false });
    ok(await until(() => !L().studio), 'studio mode mati');

    // 3. audio engine in the (hidden) window: duration + play
    const decoded = () => (s.last('library') || { sounds: [] }).sounds.some((x) => x.id === 'ding1' && x.duration > 0);
    ok(await until(decoded, 8000), 'engine audio di jendela tersembunyi mendekode sound (durasi terdeteksi)');
    s.send({ t: 'play', id: 'ding1' });
    const pl = await s.wait((m) => m.t === 'playing' && m.items.some((i) => i.id === 'ding1'));
    ok(!!pl, 'play dari remote → status playing');
    ok(await until(() => mock.state.inputs['Now Playing'].settings && /Ding/.test(mock.state.inputs['Now Playing'].settings.text || '')),
      'teks "now playing" dikirim ke OBS');
    s.send({ t: 'stopAll' });
    ok(!!(await s.wait((m) => m.t === 'playing' && !m.items.length)), 'stop all');

    // 4. scene sound
    s.send({ t: 'obs', a: 'sceneSound', scene: 'Ending', id: 'ding1' });
    ok(!!(await s.wait((m) => m.t === 'obs' && m.sceneSounds && m.sceneSounds.Ending === 'ding1')), 'atur sound untuk scene');
    s.clear();
    s.send({ t: 'obs', a: 'scene', name: 'Ending' });
    ok(!!(await s.wait((m) => m.t === 'playing' && m.items.some((i) => i.id === 'ding1'))), 'pindah scene → sound transisi diputar');
    s.send({ t: 'stopAll' });
    s.send({ t: 'obs', a: 'sceneSound', scene: 'Ending', id: '' });
    ok(!!(await s.wait((m) => m.t === 'obs' && m.sceneSounds && !('Ending' in m.sceneSounds))), 'hapus sound scene');

    // 5. deck
    const dk = s.last('deck');
    ok(dk && dk.pages[0].buttons.length === 13, 'deck dikirim ke remote');
    s.send({ t: 'obs', a: 'scene', name: 'Gameplay' });
    await until(() => L().program === 'Gameplay');
    s.clear();
    const t0 = Date.now();
    s.send({ t: 'deckDown', id: 'multi' });
    ok(!!(await s.wait((m) => m.t === 'playing' && m.items.some((i) => i.id === 'ding1'))), 'deck aksi 1: sound diputar');
    ok(await until(() => mock.state.program === 'BRB'), 'deck aksi 3: scene → BRB');
    ok(Date.now() - t0 >= 290, `deck aksi 2: jeda 300 ms (${Date.now() - t0} ms)`);
    ok(await until(() => mock.state.items.BRB[1].enabled === false), 'deck aksi 4: Webcam di BRB disembunyikan');
    s.send({ t: 'deckUp', id: 'multi' });
    s.send({ t: 'deckDown', id: 'stream' });
    ok(await until(() => mock.state.stream), 'deck stream toggle → mulai');
    s.send({ t: 'deckDown', id: 'stream' });
    ok(await until(() => !mock.state.stream), 'deck stream toggle → stop');
    s.send({ t: 'deckDown', id: 'recOn' });
    await until(() => mock.state.record);
    s.send({ t: 'deckDown', id: 'recOn' });
    await sleep(300);
    ok(mock.state.record, 'deck rekam mode "on" tetap menyala walau ditekan 2x');
    s.send({ t: 'deckDown', id: 'mic' });
    ok(await until(() => mock.state.inputs['Mic/Aux'].muted), 'deck mute mic (toggle)');
    s.send({ t: 'deckDown', id: 'mic' });
    ok(await until(() => !mock.state.inputs['Mic/Aux'].muted), 'deck unmute mic (toggle)');
    s.clear();
    s.send({ t: 'deckDown', id: 'broken' });
    const e1 = await s.wait((m) => m.t === 'toast' && m.err);
    const e2 = await s.wait((m) => m.t === 'toast' && m.err);
    ok(e1 && e2 && /OBS/.test(e1.msg) && /dihapus/.test(e2.msg), `error deck dilaporkan: ${e1 && e1.msg} | ${e2 && e2.msg}`);
    s.send({ t: 'deckDown', id: 'tidak-ada' });
    const e3 = await s.wait((m) => m.t === 'toast' && m.err);
    ok(e3 && /Tombol tidak ada/.test(e3.msg), 'tombol tidak dikenal → error');

    // 6. Windows audio (real default devices; each change is reverted)
    const sys0 = s.last('sys');
    ok(sys0 && 'volume' in sys0 && 'micMuted' in sys0, `status Windows dikirim (${JSON.stringify(sys0)})`);
    const sysNow = () => s.last('sys') || {};
    if (sys0 && sys0.volume != null) {
      s.send({ t: 'deckDown', id: 'winMute' });
      ok(await until(() => sysNow().muted === !sys0.muted), 'deck: speaker Windows mute toggle');
      s.send({ t: 'deckDown', id: 'winMute' });
      ok(await until(() => sysNow().muted === sys0.muted), 'deck: speaker Windows kembali seperti semula');
      const [first, second, dir] = sys0.volume >= 2 ? ['volDown', 'volUp', -2] : ['volUp', 'volDown', 2];
      s.send({ t: 'deckDown', id: first });
      ok(await until(() => sysNow().volume === sys0.volume + dir), `deck: volume Windows ${sys0.volume} → ${sys0.volume + dir}`);
      s.send({ t: 'deckDown', id: second });
      ok(await until(() => sysNow().volume === sys0.volume), 'deck: volume Windows kembali');
    }
    if (sys0 && sys0.micVolume != null) {
      s.send({ t: 'deckDown', id: 'winMic' });
      ok(await until(() => sysNow().micMuted === !sys0.micMuted), 'deck: mic Windows mute toggle');
      s.send({ t: 'deckDown', id: 'winMic' });
      ok(await until(() => sysNow().micMuted === sys0.micMuted), 'deck: mic Windows kembali seperti semula');
    }
    s.clear();
    s.send({ t: 'deckDown', id: 'appX' });
    const e4 = await s.wait((m) => m.t === 'toast' && m.err);
    ok(e4 && /tidak memutar audio/.test(e4.msg), `app tidak ada → error (${e4 && e4.msg})`);

    // 7. Discord off: the buttons explain instead of failing silently
    const dc = s.last('discord');
    ok(dc && dc.state === 'off' && dc.enabled === false, 'status Discord dikirim (mati)');
    s.send({ t: 'deckDown', id: 'dcMute' });
    const e5 = await s.wait((m) => m.t === 'toast' && m.err);
    ok(e5 && /Discord/.test(e5.msg), `Discord mati → error (${e5 && e5.msg})`);
    s.send({ t: 'deckDown', id: 'dcMsg' });
    const e6 = await s.wait((m) => m.t === 'toast' && m.err);
    ok(e6 && /Webhook/.test(e6.msg), `webhook kosong → error (${e6 && e6.msg})`);
    s.ws.close();

    // 8. the generic protocol test against the same instance
    // Async on purpose: the mock OBS lives in this process and must keep answering.
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'protocol-test.js')], {
        env: { ...process.env, SBS_PORT: String(PORT), SBS_PIN: PIN },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      const timer = setTimeout(() => child.kill(), 120000);
      child.on('close', (status) => { clearTimeout(timer); resolve({ status, out }); });
    });
    process.stdout.write('\n--- protocol-test ---\n' + r.out);
    ok(r.status === 0, 'protocol-test lulus');
  } finally {
    if (app) stopApp(app);
    await mock.close();
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const failed = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} lulus`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('ERROR', e);
  process.exit(1);
});
