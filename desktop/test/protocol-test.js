'use strict';
// End-to-end check of the remote protocol against a running desktop app.
// Usage: start the app (npm start), then: npm run test:protocol
// Optional env: SBS_PIN (else read from the app's library.json), SBS_PORT (default 4460).

const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const WebSocket = require('ws');

const PORT = +(process.env.SBS_PORT || 4460);
const results = [];

function readPin() {
  if (process.env.SBS_PIN) return process.env.SBS_PIN;
  const file = path.join(process.env.APPDATA || '', 'Soundboard Streaming', 'data', 'library.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).settings.pin;
}

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
  }
  return null;
}

function check(name, ok, extra = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}

function session(host, pin) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}:${PORT}/ws`);
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      inbox.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'hello', pin, client: 'test', name: 'protocol-test' }));
      resolve({
        ws,
        send: (o) => ws.send(JSON.stringify(o)),
        wait: (pred, ms = 3000) => {
          const hit = inbox.find(pred);
          if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
          return new Promise((res, rej) => {
            const w = { pred, resolve: (m) => { clearTimeout(timer); inbox.splice(inbox.indexOf(m), 1); res(m); } };
            const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('timeout')); }, ms);
            waiters.push(w);
          });
        },
        closed: () => new Promise((res) => ws.once('close', (code) => res(code))),
      });
    });
    ws.on('error', reject);
  });
}

function discover() {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const timer = setTimeout(() => { sock.close(); resolve(null); }, 2000);
    sock.on('message', (msg) => {
      clearTimeout(timer);
      sock.close();
      resolve(JSON.parse(msg.toString()));
    });
    sock.bind(() => {
      sock.setBroadcast(true);
      sock.send('SBS_DISCOVER', PORT + 1, '127.0.0.1');
    });
  });
}

async function main() {
  const pin = readPin();
  const ip = lanIp();

  // 1. discovery
  const d = await discover();
  check('UDP discovery menjawab', !!d && d.t === 'sbs' && d.port === PORT, d ? JSON.stringify(d) : 'tidak ada jawaban');

  // 2. info endpoint + web remote page
  const info = await fetch(`http://127.0.0.1:${PORT}/info`).then((r) => r.json());
  check('GET /info', info.t === 'sbs');
  const page = await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.text());
  check('Web remote tersaji', page.includes('Soundboard Remote'));

  // 3. PIN required from LAN address
  if (ip) {
    const bad = await session(ip, '000000x');
    const err = await bad.wait((m) => m.t === 'error');
    check('PIN salah ditolak (LAN)', err.code === 'bad_pin');
    const good = await session(ip, pin);
    const w = await good.wait((m) => m.t === 'welcome');
    check('PIN benar diterima (LAN)', !!w && w.usb === false);
    good.ws.close();
  } else {
    console.log('SKIP  tidak ada IP LAN');
  }

  // 4. upload without and with PIN from LAN
  const sample = path.join(__dirname, '..', '..', 'samples', 'ding.wav');
  const body = fs.readFileSync(sample);
  if (ip) {
    const r401 = await fetch(`http://${ip}:${PORT}/upload?name=ding.wav`, { method: 'POST', body });
    check('Upload tanpa PIN ditolak', r401.status === 401);
  }
  const up = await fetch(`http://${ip || '127.0.0.1'}:${PORT}/upload?name=test-ding.wav`, { method: 'POST', headers: { 'X-Pin': pin }, body }).then((r) => r.json());
  check('Upload sound', up.ok === true, up.name || up.error);

  // 5. loopback (USB path) needs no PIN; library + play + stop
  const s = await session('127.0.0.1', '');
  const welcome = await s.wait((m) => m.t === 'welcome');
  check('Loopback/USB tanpa PIN', welcome.usb === true);
  let lib = await s.wait((m) => m.t === 'library');
  const target = lib.sounds.find((x) => x.id === up.id);
  check('Library berisi sound hasil upload', !!target);

  // wait for the engine to decode and report a duration
  for (let i = 0; i < 20 && !(target && lib.sounds.find((x) => x.id === up.id).duration); i++) {
    lib = await s.wait((m) => m.t === 'library', 1000).catch(() => lib);
  }
  check('Durasi terdeteksi', lib.sounds.find((x) => x.id === up.id).duration > 0);

  const t0 = Date.now();
  s.send({ t: 'play', id: up.id });
  const pl = await s.wait((m) => m.t === 'playing' && m.items.some((i) => i.id === up.id));
  check('Play → status playing', !!pl, `${Date.now() - t0} ms round-trip`);
  s.send({ t: 'stopAll' });
  await s.wait((m) => m.t === 'playing' && !m.items.some((i) => i.id === up.id));
  check('Stop all → berhenti', true);

  // 6. ping
  const ts = Date.now();
  s.send({ t: 'ping', ts });
  const pong = await s.wait((m) => m.t === 'pong');
  check('Ping/pong', pong.ts === ts, `${Date.now() - ts} ms`);

  // 7. master volume round-trip
  s.send({ t: 'master', v: 0.8 });
  const mv = await s.wait((m) => m.t === 'master');
  check('Master volume', Math.abs(mv.v - 0.8) < 1e-6);
  s.send({ t: 'master', v: 1 });

  // 8. OBS remote
  check('Server mengumumkan fitur OBS', (welcome.features || []).includes('obs'));
  const o = await s.wait((m) => m.t === 'obs');
  check('Status OBS dikirim saat connect', typeof o.state === 'string', `state=${o.state}`);
  if (o.state === 'connected') {
    const sceneTarget = o.scenes.find((n) => n !== o.program);
    const t1 = Date.now();
    s.send({ t: 'obs', a: 'scene', name: sceneTarget });
    const sw = await s.wait((m) => m.t === 'obs' && m.program === sceneTarget);
    check('HP ganti scene OBS', !!sw, `${sceneTarget}, ${Date.now() - t1} ms`);
    s.send({ t: 'obs', a: 'scene', name: o.program });
    await s.wait((m) => m.t === 'obs' && m.program === o.program);
    if (o.inputs.length) {
      const inp = o.inputs[0];
      s.send({ t: 'obs', a: 'mute', name: inp.name });
      const mu = await s.wait((m) => m.t === 'obs' && m.inputs.some((i) => i.name === inp.name && i.muted !== inp.muted));
      check('HP mute/unmute audio OBS', !!mu, inp.name);
      s.send({ t: 'obs', a: 'mute', name: inp.name, on: inp.muted });
    }
    // scene sound: switching to the scene plays the attached sound
    s.send({ t: 'obs', a: 'sceneSound', scene: sceneTarget, id: up.id });
    const ss = await s.wait((m) => m.t === 'obs' && m.sceneSounds && m.sceneSounds[sceneTarget] === up.id);
    check('Atur sound untuk scene dari HP', !!ss, sceneTarget);
    s.send({ t: 'obs', a: 'scene', name: sceneTarget });
    const sp = await s.wait((m) => m.t === 'playing' && m.items.some((i) => i.id === up.id));
    check('Pindah scene → sound transisi diputar', !!sp);
    s.send({ t: 'stopAll' });
    s.send({ t: 'obs', a: 'scene', name: o.program });
    await s.wait((m) => m.t === 'obs' && m.program === o.program);
    s.send({ t: 'obs', a: 'sceneSound', scene: sceneTarget, id: '' });
    const cl = await s.wait((m) => m.t === 'obs' && m.sceneSounds && !(sceneTarget in m.sceneSounds));
    check('Hapus sound scene', !!cl);

    s.send({ t: 'obs', a: 'scene', name: '__tidak_ada__' });
    const te = await s.wait((m) => m.t === 'toast' && m.err);
    check('Error OBS diteruskan ke HP', !!te, te.msg);
  } else {
    console.log('SKIP  OBS tidak terhubung — tes kontrol OBS dilewati');
  }

  // 9. Deck
  check('Server mengumumkan fitur deck', (welcome.features || []).includes('deck'));
  const dk = await s.wait((m) => m.t === 'deck');
  check('Deck dikirim saat connect', Array.isArray(dk.pages) && dk.pages.length > 0, `${dk.pages.length} halaman, ${dk.pages.reduce((n, p) => n + p.buttons.length, 0)} tombol`);
  s.send({ t: 'deckDown', id: 'tidak-ada' });
  const de = await s.wait((m) => m.t === 'toast' && m.err);
  check('Tombol deck tidak dikenal → error', !!de, de.msg);
  const sceneBtn = o.state === 'connected' && dk.pages.flatMap((p) => p.buttons).find((b) => b.actions.length === 1 && b.actions[0].type === 'scene' && b.actions[0].name !== o.program && o.scenes.includes(b.actions[0].name));
  if (sceneBtn) {
    const t2 = Date.now();
    s.send({ t: 'deckDown', id: sceneBtn.id });
    s.send({ t: 'deckUp', id: sceneBtn.id });
    const ds = await s.wait((m) => m.t === 'obs' && m.program === sceneBtn.actions[0].name);
    check('Tombol deck ganti scene', !!ds, `${sceneBtn.actions[0].name}, ${Date.now() - t2} ms`);
    s.send({ t: 'obs', a: 'scene', name: o.program });
  } else {
    console.log('SKIP  tidak ada tombol deck berisi scene');
  }
  s.ws.close();

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} lulus`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('ERROR', e);
  process.exit(1);
});
