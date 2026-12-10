'use strict';
// ObsClient against the mock obs-websocket server: auth, live state, every action.
// Usage: node test/obs-test.js

const { ObsClient } = require('../src/main/obs');
const { createMockObs } = require('./mock-obs');

const PORT = +(process.env.MOCK_PORT || 4475);
let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass++; console.log('  ✔ ' + name); } else { fail++; console.log('  ✖ ' + name); }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(20); }
  return false;
}

(async () => {
  const mock = createMockObs({ port: PORT, password: 'test123' });

  // wrong password
  const bad = new ObsClient(() => ({ enabled: true, url: `ws://127.0.0.1:${PORT}`, password: 'nope' }));
  bad.connect();
  ok(await until(() => bad.state === 'error'), 'password salah ditolak');
  ok(/Password/.test(bad.error), 'pesan error password: ' + bad.error);
  bad.getConfig = () => ({ enabled: false });
  bad.disconnect();

  const cfg = { enabled: true, url: `ws://127.0.0.1:${PORT}`, password: 'test123', nowPlayingSource: 'Now Playing' };
  const obs = new ObsClient(() => cfg);
  let lives = 0;
  obs.on('live', () => lives++);
  obs.connect();
  ok(await until(() => obs.state === 'connected'), 'terhubung dengan password benar');
  const L = obs.live;
  ok(await until(() => L.scenes.length === 5 && L.items.length === 3 && L.inputs.length === 2), 'scene, source & input audio terbaca');
  ok(L.scenes[0] === 'Starting Soon' && L.scenes[4] === 'Ending', 'urutan scene sama seperti di OBS');
  ok(L.program === 'Starting Soon', 'scene aktif terbaca');
  ok(L.inputs.map((i) => i.name).join() === 'Mic/Aux,Desktop Audio', 'hanya input audio yang masuk mixer');
  ok(L.items[0].name === 'Now Playing' && L.items[2].name === 'Game Capture' && !L.items[2].enabled, 'source scene + status visible');
  ok(obs.textSources.includes('Now Playing'), 'source Text terdeteksi');
  ok(L.replay.available && L.vcam.available, 'replay buffer & virtual cam tersedia');

  let err = await obs.command({ a: 'scene', name: 'Gameplay' });
  ok(!err && await until(() => L.program === 'Gameplay' && L.items[2].enabled), 'ganti scene → Gameplay (source ikut ter-refresh)');
  err = await obs.command({ a: 'scene', name: 'Tidak Ada' });
  ok(!!err, 'scene tidak ada → error: ' + err);

  await obs.command({ a: 'mute', name: 'Mic/Aux' });
  ok(await until(() => mock.state.inputs['Mic/Aux'].muted && L.inputs[0].muted), 'mute mic');
  await obs.command({ a: 'mute', name: 'Mic/Aux' });
  ok(await until(() => !mock.state.inputs['Mic/Aux'].muted && !L.inputs[0].muted), 'unmute mic');
  await obs.command({ a: 'volume', name: 'Desktop Audio', v: 0.25 });
  ok(await until(() => mock.state.inputs['Desktop Audio'].vol === 0.25 && L.inputs[1].vol === 0.25), 'volume desktop audio');

  const camId = L.items[1].id;
  await obs.command({ a: 'item', id: camId });
  ok(await until(() => !mock.state.items.Gameplay[1].enabled && !L.items[1].enabled), 'sembunyikan Webcam');
  await obs.command({ a: 'item', id: camId, on: true });
  ok(await until(() => mock.state.items.Gameplay[1].enabled && L.items[1].enabled), 'tampilkan Webcam');

  await obs.command({ a: 'stream' });
  ok(await until(() => mock.state.stream && L.stream.active), 'mulai streaming');
  await wait(2300);
  ok(L.stream.time >= 1, `durasi stream berjalan (${L.stream.time}s)`);
  ok(L.stream.kbps > 1000, `bitrate terhitung (${L.stream.kbps} kbps)`);
  ok(L.stats.fps === 60 && L.stats.cpu > 0, 'statistik OBS (fps/cpu)');
  await obs.command({ a: 'stream' });
  ok(await until(() => !mock.state.stream && !L.stream.active && L.stream.time === 0), 'stop streaming');

  await obs.command({ a: 'record' });
  ok(await until(() => L.record.active), 'mulai rekam');
  await obs.command({ a: 'recordPause' });
  ok(await until(() => L.record.paused && mock.state.recordPaused), 'pause rekam');
  await obs.command({ a: 'recordPause' });
  ok(await until(() => !L.record.paused), 'lanjut rekam');
  await obs.command({ a: 'record' });
  ok(await until(() => !L.record.active), 'stop rekam');

  let notice = '';
  obs.once('notice', (m) => { notice = m; });
  err = await obs.command({ a: 'replaySave' });
  ok(!!err, 'simpan replay saat buffer mati → error');
  await obs.command({ a: 'replay' });
  ok(await until(() => L.replay.active), 'replay buffer nyala');
  err = await obs.command({ a: 'replaySave' });
  ok(!err && await until(() => notice === 'Replay disimpan'), 'simpan replay → notifikasi');

  await obs.command({ a: 'vcam' });
  ok(await until(() => L.vcam.active), 'virtual camera nyala');

  await obs.command({ a: 'studio' });
  ok(await until(() => L.studio && L.preview), 'studio mode nyala, preview: ' + L.preview);
  await obs.command({ a: 'scene', name: 'BRB', preview: true });
  ok(await until(() => L.preview === 'BRB' && L.program === 'Gameplay'), 'scene ke preview (program tetap)');
  await obs.command({ a: 'transition' });
  ok(await until(() => L.program === 'BRB'), 'transisi preview → program');

  ok(lives > 5, `event live terkirim (${lives}x)`);
  const snap = obs.snapshot();
  ok(snap.enabled && snap.state === 'connected' && Array.isArray(snap.scenes), 'snapshot lengkap');

  // OBS quits → client reports it and recovers when it comes back
  await mock.close();
  ok(await until(() => obs.state === 'error' && obs.live.scenes.length === 0), 'OBS ditutup → status error, data dikosongkan');
  const mock2 = createMockObs({ port: PORT, password: 'test123' });
  ok(await until(() => obs.state === 'connected', 8000), 'OBS dibuka lagi → tersambung otomatis');

  cfg.enabled = false;
  obs.disconnect();
  await mock2.close();
  console.log(`\n${pass} lulus, ${fail} gagal`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
