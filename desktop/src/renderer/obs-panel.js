'use strict';
/* global sb, el, toast, $, openSettings, state */
// OBS control panel on the right side of the main window.

const obsUi = {
  snap: null,
  shape: '',
  open: localStorage.getItem('obsPanel') === '1',
};

function obsDur(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// OBS faders are cubic: slider position p ∈ [0,1] ↔ multiplier p³.
const volToPos = (mul) => Math.cbrt(Math.max(0, Math.min(1, mul)));
const posToVol = (p) => p * p * p;
const volDb = (mul) => (mul <= 0.00001 ? '-∞ dB' : (20 * Math.log10(mul)).toFixed(1) + ' dB');

async function obsCmd(cmd) {
  const err = await sb.obsCmd(cmd);
  if (err) toast('OBS: ' + err, true);
}

function obsOutputs(o) {
  const st = o.stream;
  const rec = o.record;
  const streamBtn = el('button', {
    class: 'obs-out' + (st.active ? ' live' : ''),
    onclick: () => {
      const q = st.active ? 'Hentikan STREAMING sekarang?' : 'Mulai STREAMING sekarang?';
      if (confirm(q)) obsCmd({ a: 'stream' });
    },
  },
  el('b', {}, st.active ? (st.reconnecting ? '⟳ RECONNECT' : '● LIVE') : '◉ Mulai Stream'),
  el('span', { 'data-k': 'stream' }, st.active ? `${obsDur(st.time)} · ${(st.kbps / 1000).toFixed(1)} Mb/s` : 'offline'));

  const recBtn = el('button', {
    class: 'obs-out' + (rec.active ? (rec.paused ? ' paused' : ' rec') : ''),
    onclick: () => {
      if (rec.active && !confirm('Hentikan REKAMAN?')) return;
      obsCmd({ a: 'record' });
    },
  },
  el('b', {}, rec.active ? (rec.paused ? '⏸ JEDA' : '⏺ REC') : '⏺ Mulai Rekam'),
  el('span', { 'data-k': 'record' }, rec.active ? obsDur(rec.time) : 'tidak merekam'));

  const pauseBtn = el('button', { class: 'obs-out', disabled: !rec.active, onclick: () => obsCmd({ a: 'recordPause' }) },
    el('b', {}, rec.paused ? '▶ Lanjut rekam' : '⏸ Jeda rekam'), el('span', {}, 'rekaman'));

  const replayBtn = el('button', {
    class: 'obs-out' + (o.replay.active ? ' act' : ''),
    disabled: !o.replay.available,
    onclick: () => obsCmd({ a: 'replay' }),
  }, el('b', {}, o.replay.active ? '⟲ Replay: ON' : '⟲ Replay: OFF'), el('span', {}, o.replay.available ? 'replay buffer' : 'tidak diaktifkan di OBS'));

  const saveBtn = el('button', { class: 'obs-out', disabled: !o.replay.active, onclick: () => obsCmd({ a: 'replaySave' }) },
    el('b', {}, '💾 Simpan replay'), el('span', {}, 'klip terakhir'));

  const vcamBtn = el('button', {
    class: 'obs-out' + (o.vcam.active ? ' act' : ''),
    disabled: !o.vcam.available,
    onclick: () => obsCmd({ a: 'vcam' }),
  }, el('b', {}, o.vcam.active ? '📷 VCam: ON' : '📷 VCam: OFF'), el('span', {}, 'virtual camera'));

  return el('div', { class: 'obs-outs' }, streamBtn, recBtn, pauseBtn, vcamBtn, replayBtn, saveBtn);
}

function obsScenes(o) {
  const wrap = el('div', { class: 'obs-scenes' });
  for (const name of o.scenes) {
    const cls = ['obs-scene'];
    if (name === o.program) cls.push('program');
    else if (o.studio && name === o.preview) cls.push('preview');
    const snd = soundName(o.sceneSounds[name]);
    wrap.append(el('button', {
      class: cls.join(' '),
      title: o.studio ? 'Klik = kirim ke Preview' : 'Klik = langsung tampil (Program)',
      onclick: () => obsCmd({ a: 'scene', name, preview: o.studio }),
    }, name, snd ? el('small', {}, '🔊 ' + snd) : null));
  }
  return wrap;
}

function soundName(id) {
  const s = id && state.lib && state.lib.sounds.find((x) => x.id === id);
  return s ? `${s.emoji ? s.emoji + ' ' : ''}${s.name}` : '';
}

// Optional sound per scene, played whenever OBS switches to that scene.
function obsSceneSounds(o) {
  const wrap = el('div', { class: 'obs-ss' + (obsUi.ssOpen ? '' : ' hidden') });
  const rows = [...o.scenes.map((n) => [n, n]), ['*', 'Scene lain (default)']];
  for (const [key, label] of rows) {
    const sel = el('select', { onchange: (e) => sb.obsSceneSound(key, e.target.value) });
    sel.append(el('option', { value: '' }, '— tanpa sound —'));
    for (const b of state.lib.banks) {
      const g = el('optgroup', { label: b.name });
      for (const s of state.lib.sounds.filter((x) => x.bankId === b.id)) {
        g.append(el('option', { value: s.id, selected: o.sceneSounds[key] === s.id }, `${s.emoji ? s.emoji + ' ' : ''}${s.name}`));
      }
      if (g.children.length) sel.append(g);
    }
    wrap.append(el('div', { class: 'obs-row' }, el('span', { class: 'n', title: label }, label), sel));
  }
  wrap.append(el('div', { class: 'muted tiny' }, 'Sound diputar otomatis setiap OBS pindah ke scene tersebut, baik dari OBS, hotkey, HP, maupun pad. "Scene lain" dipakai untuk scene yang tidak punya sound sendiri. Bisa juga diatur dari web remote (tab OBS → Atur).'));
  return wrap;
}

function obsMixer(o) {
  const wrap = el('div', {});
  for (const i of o.inputs) {
    const db = el('span', { class: 'db' }, volDb(i.vol));
    const slider = el('input', { type: 'range', min: 0, max: 1, step: 0.01, value: volToPos(i.vol), 'data-vol': i.name });
    let t;
    slider.addEventListener('input', () => {
      const mul = posToVol(+slider.value);
      db.textContent = volDb(mul);
      clearTimeout(t);
      t = setTimeout(() => obsCmd({ a: 'volume', name: i.name, v: mul }), 60);
    });
    wrap.append(el('div', { class: 'obs-row' },
      el('button', { class: 'obs-ico' + (i.muted ? ' off' : ''), title: i.muted ? 'Unmute' : 'Mute', onclick: () => obsCmd({ a: 'mute', name: i.name }) }, i.muted ? '🔇' : '🔊'),
      el('span', { class: 'n', title: i.name }, i.name),
      slider, db));
  }
  if (!o.inputs.length) wrap.append(el('div', { class: 'muted tiny' }, 'Tidak ada sumber audio.'));
  return wrap;
}

function obsSources(o) {
  const wrap = el('div', {});
  for (const it of o.items) {
    wrap.append(el('div', { class: 'obs-row' + (it.enabled ? '' : ' hidden-src') },
      el('button', { class: 'obs-ico' + (it.enabled ? '' : ' off'), title: it.enabled ? 'Sembunyikan' : 'Tampilkan', onclick: () => obsCmd({ a: 'item', id: it.id }) }, it.enabled ? '👁' : '🚫'),
      el('span', { class: 'n', title: it.name }, (it.group ? '📁 ' : '') + it.name)));
  }
  if (!o.items.length) wrap.append(el('div', { class: 'muted tiny' }, 'Scene ini kosong.'));
  return wrap;
}

function renderObsPanel() {
  const panel = $('#obsPanel');
  panel.classList.toggle('hidden', !obsUi.open);
  $('#chipObs').classList.toggle('on', obsUi.open);
  const o = obsUi.snap;
  if (!obsUi.open || !o) return;

  // Fast path: only timers changed → patch text, keep sliders under the mouse intact.
  const shape = JSON.stringify({ lib: state.lib && state.lib.sounds.map((x) => x.id + x.name + x.emoji + x.bankId).join(), ss: obsUi.ssOpen, ...o, stream: { ...o.stream, time: 0, kbps: 0, dropped: 0 }, record: { ...o.record, time: 0 }, stats: 0, inputs: o.inputs.map((i) => [i.name, i.muted]) });
  if (shape === obsUi.shape) {
    const s = panel.querySelector('[data-k="stream"]');
    if (s && o.stream.active) s.textContent = `${obsDur(o.stream.time)} · ${(o.stream.kbps / 1000).toFixed(1)} Mb/s`;
    const r = panel.querySelector('[data-k="record"]');
    if (r && o.record.active) r.textContent = obsDur(o.record.time);
    const st = panel.querySelector('.obs-stats');
    if (st) st.textContent = obsStatsText(o);
    for (const i of o.inputs) {
      const sl = panel.querySelector(`input[data-vol="${CSS.escape(i.name)}"]`);
      if (sl && document.activeElement !== sl) {
        sl.value = volToPos(i.vol);
        sl.nextElementSibling.textContent = volDb(i.vol);
      }
    }
    return;
  }
  obsUi.shape = shape;
  panel.innerHTML = '';

  const head = el('div', { class: 'obs-head' },
    el('span', { class: 't' }, '🎬 Kontrol OBS'),
    o.state === 'connected' ? el('button', { class: 'btn small', title: 'Muat ulang daftar scene/source', onclick: () => obsCmd({ a: 'refresh' }) }, '⟳') : null,
    el('button', { class: 'btn small', onclick: () => openSettings('obs') }, '⚙'));
  panel.append(head);

  if (o.state !== 'connected') {
    let msg;
    if (!o.enabled) msg = 'Koneksi OBS belum diaktifkan.';
    else if (o.state === 'connecting') msg = 'Menghubungkan ke OBS…';
    else msg = 'Tidak terhubung: ' + (o.error || 'OBS tidak berjalan');
    panel.append(el('div', { class: 'obs-off' },
      el('div', {}, msg),
      el('div', { class: 'tiny' }, 'Di OBS: Tools → WebSocket Server Settings → centang "Enable WebSocket server". Lalu isi password-nya di Pengaturan → OBS.'),
      el('button', { class: 'btn primary', onclick: () => openSettings('obs') }, 'Buka pengaturan OBS')));
    return;
  }

  panel.append(obsOutputs(o));
  panel.append(el('div', { class: 'obs-h' }, el('span', {}, 'Scene'),
    el('label', { class: 'row tiny', style: 'gap:6px;align-items:center;text-transform:none;letter-spacing:0' },
      el('input', { type: 'checkbox', checked: o.studio, onchange: (e) => obsCmd({ a: 'studio', on: e.target.checked }) }), 'Studio mode')));
  panel.append(obsScenes(o));
  if (o.studio) {
    panel.append(el('button', { class: 'btn primary', onclick: () => obsCmd({ a: 'transition' }) }, `Transisi ➜  ${o.preview || ''}`));
  }
  const nSS = Object.keys(o.sceneSounds).length;
  panel.append(el('div', { class: 'obs-h' }, el('span', {}, `Sound saat pindah scene${nSS ? ` (${nSS})` : ''}`),
    el('button', { class: 'btn small', onclick: () => { obsUi.ssOpen = !obsUi.ssOpen; renderObsPanel(); } }, obsUi.ssOpen ? 'Tutup' : 'Atur')));
  panel.append(obsSceneSounds(o));
  panel.append(el('div', { class: 'obs-h' }, el('span', {}, 'Audio mixer')));
  panel.append(obsMixer(o));
  panel.append(el('div', { class: 'obs-h' }, el('span', {}, `Source di "${o.program}"`)));
  panel.append(obsSources(o));
  panel.append(el('div', { class: 'obs-stats' }, obsStatsText(o)));
}

function obsStatsText(o) {
  const s = o.stats;
  let t = `CPU ${s.cpu}% · ${s.fps} fps · render lag ${s.renderMissed}`;
  if (o.stream.active) t += ` · drop ${(o.stream.dropped * 100).toFixed(1)}%`;
  return t;
}

(async function setupObsPanel() {
  const init = await sb.init();
  obsUi.snap = init.obs;
  if (window.deckOnPlaying) window.deckOnPlaying();
  sb.onObs((snap) => {
    obsUi.snap = snap;
    renderObsPanel();
  });
  sb.onLibrary(() => setTimeout(renderObsPanel, 0)); // sound names in the scene-sound pickers
  // OBS chip: open the panel when OBS is connected, otherwise go to its settings.
  $('#chipObs').addEventListener('click', () => {
    if (!obsUi.open && (!obsUi.snap || obsUi.snap.state !== 'connected')) return openSettings('obs');
    obsUi.open = !obsUi.open;
    obsUi.shape = '';
    localStorage.setItem('obsPanel', obsUi.open ? '1' : '0');
    renderObsPanel();
  });
  renderObsPanel();
})();
