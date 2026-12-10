'use strict';
// Deck: storage + DeckRunner against the mock OBS and a fake audio engine.
// Usage: node test/deck-test.js   (MOCK_PORT to change the mock's port)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/store');
const { ObsClient } = require('../src/main/obs');
const { DeckRunner } = require('../src/main/deck-runner');
const { createMockObs } = require('./mock-obs');

const PORT = +(process.env.MOCK_PORT || 4477);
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbs-deck-'));
  const store = new Store(dir);
  const ding = store.importFile(path.join(__dirname, '..', '..', 'samples', 'ding.wav'), store.data.banks[0].id);

  // ---- storage
  const page = store.data.deck.pages[0];
  ok(page && page.cols === 4 && page.buttons.length === 0, 'halaman default dibuat');
  const b = store.addButton(page.id, { actions: [{ type: 'scene', name: 'Gameplay' }, { type: 'hack' }, { type: 'delay', ms: 999999 }] });
  ok(b.actions.length === 2 && b.actions[1].ms === 10000, 'aksi dibersihkan (tipe asing dibuang, jeda maks 10 dtk)');
  const page2 = store.addPage('Musik');
  store.updateButton(b.id, { pageId: page2.id, label: 'Main' });
  ok(page.buttons.length === 0 && page2.buttons[0].label === 'Main', 'pindah tombol ke halaman lain');
  const copy = store.duplicateButton(b.id);
  store.moveButton(copy.id, b.id);
  ok(page2.buttons[0].id === copy.id, 'duplikat + ubah urutan');
  store.flush();
  const reread = new Store(dir);
  ok(reread.data.deck.pages.length === 2 && reread.data.deck.pages[1].buttons.length === 2, 'deck tersimpan ke disk');
  ok(!store.deletePage(page.id) || store.data.deck.pages.length === 1, 'hapus halaman');
  ok(store.deletePage(store.data.deck.pages[0].id) === false, 'halaman terakhir tidak bisa dihapus');

  // ---- runner
  const mock = createMockObs({ port: PORT, password: '' });
  const obs = new ObsClient(() => ({ enabled: true, url: `ws://127.0.0.1:${PORT}`, password: '' }));
  obs.connect();
  ok(await until(() => obs.state === 'connected' && obs.live.items.length), 'OBS tiruan terhubung');
  const sent = [];
  const deck = new DeckRunner({ store, obs, engine: (c) => sent.push({ ...c, at: Date.now() }) });
  const pid = store.data.deck.pages[0].id;
  const add = (actions) => store.addButton(pid, { actions });

  const combo = add([{ type: 'sound', id: ding.id }, { type: 'delay', ms: 300 }, { type: 'scene', name: 'BRB' }, { type: 'source', scene: 'BRB', source: 'Webcam', mode: 'off' }]);
  const t0 = Date.now();
  let errs = await deck.down(combo.id);
  const took = Date.now() - t0;
  ok(errs.length === 0, 'multi-aksi tanpa error');
  ok(sent[0] && sent[0].t === 'play' && sent[0].id === ding.id, 'aksi 1: sound diputar');
  ok(took >= 290, `aksi 2: menunggu 300 ms (${took} ms)`);
  ok(mock.state.program === 'BRB', 'aksi 3: scene → BRB');
  ok(mock.state.items.BRB[1].enabled === false, 'aksi 4: Webcam di BRB disembunyikan');
  deck.up(combo.id);
  ok(sent.some((c) => c.t === 'release' && c.id === ding.id), 'lepas tombol → release (untuk mode hold)');

  const stream = add([{ type: 'stream', mode: 'toggle' }]);
  await deck.down(stream.id);
  ok(mock.state.stream, 'stream toggle → mulai');
  await deck.down(stream.id);
  ok(!mock.state.stream, 'stream toggle → stop');
  const recOn = add([{ type: 'record', mode: 'on' }]);
  await deck.down(recOn.id);
  await deck.down(recOn.id);
  ok(mock.state.record, 'rekam mode "on" tetap menyala walau ditekan 2x');
  await deck.down(add([{ type: 'recordPause' }]).id);
  ok(mock.state.recordPaused, 'jeda rekam');

  const mic = add([{ type: 'mute', input: 'Mic/Aux', mode: 'toggle' }]);
  await deck.down(mic.id);
  ok(mock.state.inputs['Mic/Aux'].muted, 'mute mic (toggle)');
  await deck.down(mic.id);
  ok(!mock.state.inputs['Mic/Aux'].muted, 'unmute mic (toggle)');
  await deck.down(add([{ type: 'mute', input: 'Desktop Audio', mode: 'on' }]).id);
  ok(mock.state.inputs['Desktop Audio'].muted, 'mute desktop audio (mode on)');

  const showCam = add([{ type: 'source', source: 'Webcam', mode: 'toggle' }]);
  await deck.down(showCam.id); // program is BRB, webcam hidden → show
  ok(mock.state.items.BRB[1].enabled === true, 'source tanpa scene = scene yang tayang (toggle)');

  await deck.down(add([{ type: 'replay', mode: 'on' }, { type: 'replaySave' }]).id);
  ok(mock.state.replay, 'replay buffer nyala + simpan');
  await deck.down(add([{ type: 'vcam' }]).id);
  ok(mock.state.vcam, 'virtual camera');
  await deck.down(add([{ type: 'studio', mode: 'on' }]).id);
  ok(mock.state.studio, 'studio mode nyala');
  mock.state.preview = 'Ending';
  await deck.down(add([{ type: 'transition' }]).id);
  ok(mock.state.program === 'Ending', 'transisi preview → program');

  sent.length = 0;
  await deck.down(add([{ type: 'stopAll' }, { type: 'page', page: 'x' }]).id);
  ok(sent.length === 1 && sent[0].t === 'stopAll', 'stop all (aksi halaman diabaikan di PC)');

  errs = await deck.down(add([{ type: 'scene', name: 'Tidak Ada' }, { type: 'sound', id: 'hilang' }]).id);
  ok(errs.length === 2 && /OBS/.test(errs[0]) && /dihapus/.test(errs[1]), 'error dilaporkan: ' + errs.join(' | '));
  errs = await deck.down('bukan-id');
  ok(errs.length === 1, 'tombol tidak dikenal → error');

  obs.getConfig = () => ({ enabled: false });
  obs.disconnect();
  await mock.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass} lulus, ${fail} gagal`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
