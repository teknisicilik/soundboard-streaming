'use strict';
/* global sb, SBSort */

const $ = (sel) => document.querySelector(sel);
const PALETTE = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#64748b'];
const MODE_ICON = { overlap: '⧉', restart: '↺', toggle: '⏯', loop: '🔁', hold: '✋' };

const state = {
  lib: null,
  status: null,
  bankId: localStorage.getItem('bankId') || '',
  search: '',
  editingId: null,
  devices: { out: [], in: [] },
  lastQr: '',
  lastSettingsKey: '',
  playing: new Set(),
  playingItems: new Map(), // id -> {pos, dur, loop, at}
};

// The audio engine runs natively in the Rust process (src-tauri/src/audio.rs).
const engine = {
  press: (id) => sb.engineCmd({ t: 'play', id }),
  release: (id) => sb.engineCmd({ t: 'release', id }),
  stop: (id, quick) => sb.engineCmd({ t: 'stop', id, quick: !!quick }),
  stopAll: () => sb.engineCmd({ t: 'stopAll' }),
  /** Position extrapolated from the last report, for smooth progress bars. */
  progress(id) {
    const it = state.playingItems.get(id);
    if (!it) return null;
    let pos = it.pos + (performance.now() - it.at) / 1000;
    pos = it.loop ? pos % it.dur : Math.min(pos, it.dur);
    return { pos, dur: it.dur, loop: it.loop };
  },
};

/** Sounds the native decoder can't read (e.g. Opus): decode here, hand back PCM. */
async function decodeInWebview(id) {
  try {
    const bytes = await sb.readSound(id);
    const ctx = new OfflineAudioContext(2, 1, 48000);
    const buf = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const l = buf.getChannelData(0);
    const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
    const out = new Float32Array(buf.length * 2);
    for (let i = 0; i < buf.length; i++) {
      out[i * 2] = l[i];
      out[i * 2 + 1] = r[i];
    }
    await sb.enginePcm(id, out);
  } catch (e) {
    console.warn('decode', id, e);
  }
}

// ---------------------------------------------------------------------------
// helpers
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

function toast(msg, err) {
  const t = el('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 6000 : 3500);
}

// ---------------------------------------------------------------------------
// right-click menu, confirm dialog, rename-in-place (used by banks and deck pages)
let ctxClose = null;
function closeCtxMenu() {
  if (!ctxClose) return;
  const f = ctxClose;
  ctxClose = null;
  f();
}

/** items: [{ icon, label, hint, danger, disabled, run }] or '-' for a divider. */
function ctxMenu(x, y, items) {
  closeCtxMenu();
  const m = el('div', { class: 'ctx-menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') { m.append(el('div', { class: 'ctx-sep' })); continue; }
    m.append(el('button', {
      class: 'ctx-item' + (it.danger ? ' danger' : ''), type: 'button', role: 'menuitem', disabled: !!it.disabled,
      onclick: () => { closeCtxMenu(); it.run(); },
    }, el('span', { class: 'ci' }, it.icon || ''), el('span', { class: 'cl' }, it.label), it.hint ? el('span', { class: 'ch' }, it.hint) : null));
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  m.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
  const btns = [...m.querySelectorAll('.ctx-item:not([disabled])')];
  const outside = (e) => { if (!m.contains(e.target)) closeCtxMenu(); };
  const key = (e) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      closeCtxMenu();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = btns.indexOf(document.activeElement);
      const n = btns.length;
      if (n) btns[(i + (e.key === 'ArrowDown' ? 1 : n - 1 + (i < 0 ? 1 : 0))) % n].focus();
    }
  };
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', key, true);
  window.addEventListener('wheel', closeCtxMenu, true);
  window.addEventListener('blur', closeCtxMenu);
  window.addEventListener('resize', closeCtxMenu);
  ctxClose = () => {
    m.remove();
    window.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('wheel', closeCtxMenu, true);
    window.removeEventListener('blur', closeCtxMenu);
    window.removeEventListener('resize', closeCtxMenu);
  };
}

/** Small yes/no dialog. Resolves true only when the confirm button is used. */
function askConfirm({ title, text, ok = 'Hapus' }) {
  return new Promise((resolve) => {
    const no = el('button', { class: 'btn', type: 'button' }, 'Batal');
    const yes = el('button', { class: 'btn danger solid', type: 'button' }, ok);
    const m = el('div', { class: 'modal ask' },
      el('div', { class: 'dialog narrow', role: 'alertdialog', 'aria-label': title },
        el('div', { class: 'dialog-body' }, el('h3', {}, title), el('p', {}, text)),
        el('div', { class: 'dialog-foot' }, el('div', { class: 'spacer' }), no, yes)));
    const done = (v) => {
      window.removeEventListener('keydown', key, true);
      m.remove();
      resolve(v);
    };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
    };
    no.addEventListener('click', () => done(false));
    yes.addEventListener('click', () => done(true));
    m.addEventListener('pointerdown', (e) => { if (e.target === m) done(false); });
    window.addEventListener('keydown', key, true);
    document.body.append(m);
    no.focus();
  });
}

/** Swaps a tab's name for a text field. Enter/blur saves, Esc cancels. */
function inlineRename(li, value, save, cancel) {
  const name = li.querySelector('.bname');
  if (!name) return;
  const input = el('input', { value, maxlength: 40, 'aria-label': 'Nama baru' });
  name.replaceWith(input);
  input.focus();
  input.select();
  let finished = false;
  const done = (ok) => {
    if (finished) return;
    finished = true;
    const v = input.value.trim();
    if (ok && v && v !== value) save(v);
    else cancel();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') done(true);
    if (e.key === 'Escape') done(false);
  });
  input.addEventListener('blur', () => done(true));
  for (const t of ['click', 'dblclick', 'contextmenu']) input.addEventListener(t, (e) => e.stopPropagation());
}

function fmtTime(sec) {
  sec = Math.max(0, sec || 0);
  if (sec < 10) return sec.toFixed(1) + 's';
  if (sec < 60) return Math.floor(sec) + 's';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function pct(v) {
  return Math.round(v * 100) + '%';
}

function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

function settings() {
  return state.lib.settings;
}

function currentBank() {
  const banks = state.lib.banks;
  return banks.find((b) => b.id === state.bankId) || banks[0];
}

// Electron accelerator from a keydown event. Returns null for modifier-only presses.
function accelFromEvent(e) {
  const map = {
    Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down',
    ArrowLeft: 'Left', ArrowRight: 'Right', NumpadAdd: 'numadd', NumpadSubtract: 'numsub',
    NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec', NumpadEnter: 'Enter',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',',
    Period: '.', Slash: '/', Backslash: '\\', Backquote: '`', PrintScreen: 'PrintScreen', Pause: 'Pause',
    ScrollLock: 'Scrolllock',
  };
  const code = e.code;
  let key = null;
  let standalone = false;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^Numpad\d$/.test(code)) { key = 'num' + code.slice(6); standalone = true; }
  else if (/^F\d{1,2}$/.test(code)) { key = code; standalone = true; }
  else if (map[code]) { key = map[code]; standalone = /^(num|Pause|Scrolllock|PrintScreen|Insert|Home|End|PageUp|PageDown)/.test(key); }
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  if (!mods.length && !standalone) return { error: 'Tambahkan Ctrl/Alt/Shift, atau pakai F1–F24 / Numpad' };
  return { accel: [...mods, key].join('+') };
}

function attachHotkeyCapture(input, onSet) {
  input.addEventListener('focus', () => {
    input.classList.add('capturing');
    input.dataset.prev = input.value;
    input.value = 'Tekan kombinasi tombol…';
    sb.suspendHotkeys(true);
  });
  input.addEventListener('blur', () => {
    input.classList.remove('capturing');
    if (input.value === 'Tekan kombinasi tombol…') input.value = input.dataset.prev || '';
    sb.suspendHotkeys(false);
  });
  input.addEventListener('keydown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') return input.blur();
    const r = accelFromEvent(e);
    if (!r) return;
    if (r.error) {
      input.value = r.error;
      return;
    }
    input.value = r.accel;
    input.dataset.prev = r.accel;
    onSet(r.accel);
    input.blur();
  });
}

// ---------------------------------------------------------------------------
// banks
function renderBanks() {
  const ul = $('#banks');
  ul.innerHTML = '';
  const bank = currentBank();
  for (const b of state.lib.banks) {
    const count = state.lib.sounds.filter((s) => s.bankId === b.id).length;
    const li = el('li', { class: b.id === bank.id && !state.search ? 'active' : '', 'data-id': b.id },
      el('span', { class: 'bdot', style: `background:${b.color}` }),
      el('span', { class: 'bname' }, b.name),
      el('button', { class: 'bedit', title: 'Ganti nama / hapus bank', onclick: (e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        bankMenu(b, li, r.left, r.bottom + 4);
      } }, '⋯'),
    );
    li.title = `${count} sound · klik kanan untuk ganti nama / hapus`;
    li.addEventListener('click', () => selectBank(b.id));
    li.addEventListener('dblclick', () => renameBank(b, li));
    li.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      bankMenu(b, li, e.clientX, e.clientY);
    });
    // drop pads onto banks to move them
    li.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        li.classList.add('drop');
      }
    });
    li.addEventListener('dragleave', () => li.classList.remove('drop'));
    li.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      li.classList.remove('drop');
      await importFiles(e.dataTransfer, b.id);
    });
    ul.append(li);
  }
}

function selectBank(id) {
  state.bankId = id;
  localStorage.setItem('bankId', id);
  if (state.search) {
    state.search = '';
    $('#search').value = '';
  }
  renderBanks();
  renderGrid();
}

function renameBank(b, li) {
  inlineRename(li, b.name, (name) => sb.mutate('updateBank', b.id, { name }), renderBanks);
}

function bankMenu(b, li, x, y) {
  const only = state.lib.banks.length <= 1;
  ctxMenu(x, y, [
    { icon: '✎', label: 'Ganti nama', run: () => renameBank(b, li) },
    '-',
    { icon: '🗑', label: 'Hapus bank', danger: true, disabled: only, hint: only ? 'satu-satunya bank' : '', run: () => deleteBank(b) },
  ]);
}

async function deleteBank(b) {
  const n = state.lib.sounds.filter((s) => s.bankId === b.id).length;
  const ok = await askConfirm({
    title: `Hapus bank "${b.name}"?`,
    text: n ? `${n} sound di bank ini ikut terhapus dari soundboard. Ini tidak bisa dibatalkan.` : 'Bank ini kosong.',
    ok: 'Hapus bank',
  });
  if (ok && await sb.mutate('deleteBank', b.id)) toast(`Bank "${b.name}" dihapus`);
}

// ---------------------------------------------------------------------------
// pads
function visibleSounds() {
  if (state.search) {
    const q = state.search.toLowerCase();
    return state.lib.sounds.filter((s) => s.name.toLowerCase().includes(q));
  }
  const bank = currentBank();
  return state.lib.sounds.filter((s) => s.bankId === bank.id);
}

function renderGrid() {
  // Don't rebuild the grid under a pad that is being dragged.
  if (SBSort.busy()) { state.deferGrid = true; return; }
  const grid = $('#grid');
  grid.innerHTML = '';
  const list = visibleSounds();
  $('#empty').classList.toggle('hidden', list.length > 0 || !!state.search);
  for (const s of list) grid.append(padEl(s));
}

function padTime(s) {
  if (!s.duration) return '';
  const end = s.trimEnd > 0 ? Math.min(s.trimEnd, s.duration) : s.duration;
  return fmtTime(Math.max(0, end - s.trimStart));
}

function padEl(s) {
  const pad = el('div', {
    class: 'pad' + (state.playing.has(s.id) ? ' playing' : ''),
    'data-id': s.id,
    title: `${s.name}\nKlik kanan = edit · seret = pindah urutan / bank`,
    style: `--c:${s.color}`,
  },
  el('div', { class: 'meta' },
    el('span', { title: 'Mode: ' + s.mode }, s.mode === 'restart' ? '' : MODE_ICON[s.mode] || ''),
    s.hotkey ? el('span', { class: 'hk' }, s.hotkey) : null),
  s.emoji ? el('div', { class: 'emoji' }, s.emoji) : null,
  el('div', { class: 'name' + (s.volume === 0 ? ' vol0' : '') }, s.name),
  el('div', { class: 'time', 'data-idle': padTime(s) }, padTime(s)),
  el('button', { class: 'edit', title: 'Edit', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); openEditor(s.id); } }, '⋯'),
  el('div', { class: 'prog' }));

  // press / drag: see SBSort.attach in main()
  pad.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openEditor(s.id);
  });
  return pad;
}

function onPlayingChange(items) {
  const now = new Set(items.map((i) => i.id));
  for (const pad of document.querySelectorAll('.pad')) {
    const on = now.has(pad.dataset.id);
    pad.classList.toggle('playing', on);
    if (!on) {
      pad.querySelector('.prog').style.width = '0';
      const time = pad.querySelector('.time');
      time.textContent = time.dataset.idle || '';
    }
  }
  state.playing = now;
  if (window.deckOnPlaying) window.deckOnPlaying();
}

function animate() {
  for (const id of state.playing) {
    const pad = document.querySelector(`.pad[data-id="${id}"]`);
    if (!pad) continue;
    const p = engine.progress(id);
    if (!p) continue;
    pad.querySelector('.prog').style.width = (p.dur ? (p.pos / p.dur) * 100 : 0) + '%';
    pad.querySelector('.time').textContent = p.loop ? '🔁 ' + fmtTime(p.pos) : fmtTime(p.dur - p.pos);
  }
  requestAnimationFrame(animate);
}

// ---------------------------------------------------------------------------
// import
// Called straight from a drop handler: the files are captured before the first await.
async function importFiles(dataTransfer, bankId) {
  const dropped = sb.captureDrop(dataTransfer);
  const target = bankId || currentBank().id;
  const res = await sb.importDropped(dropped, target);
  if (res.imported.length || res.errors.length) reportImport(res);
}

function reportImport(res) {
  if (res.imported.length) toast(`${res.imported.length} sound diimport`);
  if (res.errors.length) toast(`Gagal: ${res.errors.slice(0, 3).join(' · ')}${res.errors.length > 3 ? ' …' : ''}`, true);
}

async function loadSamples() {
  const res = await sb.importSamples();
  reportImport(res);
  const last = state.lib.banks[state.lib.banks.length - 1];
  if (res.imported.length && last) selectBank(last.id);
}

function setupDrop() {
  const content = $('#content');
  let depth = 0;
  content.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    depth++;
    $('#dropOverlay').classList.remove('hidden');
  });
  content.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    depth = Math.max(0, depth - 1);
    if (!depth) $('#dropOverlay').classList.add('hidden');
  });
  content.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  });
  content.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    $('#dropOverlay').classList.add('hidden');
    await importFiles(e.dataTransfer);
  });
  // Don't let a stray drop navigate the window.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
}

// ---------------------------------------------------------------------------
// editor
function openModal(id) {
  $(id).classList.remove('hidden');
}
function closeModal(modal) {
  modal.classList.add('hidden');
  if (modal.id === 'editModal') state.editingId = null;
}

function openEditor(id) {
  state.editingId = id;
  fillEditor(true);
  openModal('#editModal');
}

function fillEditor(force) {
  const s = state.lib.sounds.find((x) => x.id === state.editingId);
  if (!s) {
    closeModal($('#editModal'));
    return;
  }
  const set = (sel, v) => {
    const e = $(sel);
    if (force || document.activeElement !== e) e.value = v;
  };
  set('#edName', s.name);
  set('#edEmoji', s.emoji);
  set('#edVolume', s.volume);
  $('#edVolVal').textContent = pct(s.volume);
  set('#edMode', s.mode);
  set('#edTrimStart', s.trimStart);
  set('#edTrimEnd', s.trimEnd);
  set('#edFadeIn', s.fadeIn);
  set('#edFadeOut', s.fadeOut);
  if (document.activeElement !== $('#edHotkey')) $('#edHotkey').value = s.hotkey;

  const colors = $('#edColors');
  colors.innerHTML = '';
  for (const c of PALETTE) {
    colors.append(el('button', { type: 'button', class: c === s.color ? 'sel' : '', style: `background:${c}`, onclick: () => upd({ color: c }) }));
  }
  const custom = el('input', { type: 'color', value: s.color, title: 'Warna lain' });
  custom.addEventListener('change', () => upd({ color: custom.value }));
  colors.append(custom);

  const bankSel = $('#edBank');
  bankSel.innerHTML = '';
  for (const b of state.lib.banks) bankSel.append(el('option', { value: b.id, selected: b.id === s.bankId }, b.name));

  const scenes = (state.status && state.status.obs.scenes) || [];
  const sceneSel = $('#edObsScene');
  sceneSel.innerHTML = '';
  sceneSel.append(el('option', { value: '' }, scenes.length ? '— tidak ganti scene —' : '— OBS belum terhubung —'));
  for (const sc of scenes) sceneSel.append(el('option', { value: sc, selected: sc === s.obsScene }, sc));
  if (s.obsScene && !scenes.includes(s.obsScene)) sceneSel.append(el('option', { value: s.obsScene, selected: true }, s.obsScene + ' (offline)'));

  const gainDb = s.gain ? (20 * Math.log10(s.gain)).toFixed(1) : '–';
  $('#edInfo').textContent = `Durasi ${s.duration ? s.duration.toFixed(2) + ' dtk' : '…'} · normalisasi ${gainDb} dB · file ${s.file}`;
}

function upd(patch) {
  if (state.editingId) sb.mutate('updateSound', state.editingId, patch);
}
const updSlow = debounce(upd, 120);

function setupEditor() {
  $('#edName').addEventListener('input', (e) => updSlow({ name: e.target.value }));
  $('#edEmoji').addEventListener('input', (e) => updSlow({ emoji: e.target.value }));
  $('#edVolume').addEventListener('input', (e) => {
    $('#edVolVal').textContent = pct(+e.target.value);
    updSlow({ volume: +e.target.value });
  });
  $('#edMode').addEventListener('change', (e) => upd({ mode: e.target.value }));
  for (const [sel, key] of [['#edTrimStart', 'trimStart'], ['#edTrimEnd', 'trimEnd'], ['#edFadeIn', 'fadeIn'], ['#edFadeOut', 'fadeOut']]) {
    $(sel).addEventListener('input', (e) => updSlow({ [key]: +e.target.value || 0 }));
  }
  $('#edBank').addEventListener('change', (e) => upd({ bankId: e.target.value }));
  $('#edObsScene').addEventListener('change', (e) => upd({ obsScene: e.target.value }));
  attachHotkeyCapture($('#edHotkey'), (accel) => {
    const clash = state.lib.sounds.find((x) => x.hotkey === accel && x.id !== state.editingId);
    if (clash) toast(`Hotkey ${accel} juga dipakai "${clash.name}"`, true);
    upd({ hotkey: accel });
  });
  $('#edHotkeyClear').addEventListener('click', () => {
    $('#edHotkey').value = '';
    upd({ hotkey: '' });
  });
  $('#edPreview').addEventListener('click', () => engine.press(state.editingId));
  $('#edDelete').addEventListener('click', () => {
    const s = state.lib.sounds.find((x) => x.id === state.editingId);
    if (s && confirm(`Hapus "${s.name}" dari soundboard?`)) {
      engine.stop(s.id, true);
      sb.mutate('deleteSound', s.id);
      closeModal($('#editModal'));
    }
  });
}

// ---------------------------------------------------------------------------
// settings
async function loadDevices() {
  try {
    const d = await sb.audioDevices();
    const map = (list, def) => [{ id: 'default', label: def || 'Default' }, ...list.map((x) => ({ id: x.id, label: x.name || x.id }))];
    state.devices.out = map(d.outputs, d.defaultOutput);
    state.devices.in = map(d.inputs, d.defaultInput);
  } catch (e) {
    toast('Daftar device audio gagal dibaca: ' + e, true);
  }
}

function fillDeviceSelect(sel, devices, value, emptyLabel) {
  sel.innerHTML = '';
  if (emptyLabel) sel.append(el('option', { value: '' }, emptyLabel));
  for (const d of devices) {
    const label = d.id === 'default' ? 'Default Windows — ' + d.label.replace(/^Default - /, '') : d.label;
    sel.append(el('option', { value: d.id, selected: d.id === value }, label));
  }
  if (value && !devices.some((d) => d.id === value)) sel.append(el('option', { value, selected: true }, '(device tidak terhubung)'));
}

async function openSettings(section) {
  await loadDevices();
  fillSettings(true);
  showSettingsSection(typeof section === 'string' ? section : state.stSection || 'audio');
  openModal('#settingsModal');
}

function showSettingsSection(id) {
  state.stSection = id;
  for (const s of document.querySelectorAll('#settingsModal section')) s.classList.toggle('on', s.dataset.sec === id);
  for (const b of document.querySelectorAll('#stNav button')) b.classList.toggle('on', b.dataset.sec === id);
  $('#settingsModal .dialog-body').scrollTop = 0;
}

function setupSettingsNav() {
  const nav = $('#stNav');
  for (const s of document.querySelectorAll('#settingsModal section')) {
    nav.append(el('button', { type: 'button', 'data-sec': s.dataset.sec, onclick: () => showSettingsSection(s.dataset.sec) },
      s.dataset.label, el('span', { class: 'dot' })));
  }
}

function navDot(sec, cls) {
  const d = document.querySelector(`#stNav button[data-sec="${sec}"] .dot`);
  if (d) d.className = 'dot ' + (cls || '');
}

function fillSettings(force) {
  const st = settings();
  const set = (sel, v, prop = 'value') => {
    const e = $(sel);
    if (force || document.activeElement !== e) e[prop] = v;
  };
  if (force) {
    fillDeviceSelect($('#stMonDevice'), state.devices.out, st.monitor.deviceId);
    fillDeviceSelect($('#stStrDevice'), state.devices.out, st.stream.deviceId, '— pilih device stream —');
    fillDeviceSelect($('#stMicDevice'), state.devices.in, st.mic.deviceId);
  }
  set('#stMonEnabled', st.monitor.enabled, 'checked');
  set('#stStrEnabled', st.stream.enabled, 'checked');
  set('#stMicEnabled', st.mic.enabled, 'checked');
  set('#stMonVol', st.monitor.volume);
  set('#stStrVol', st.stream.volume);
  set('#stMicVol', st.mic.volume);
  $('#stMonVolVal').textContent = pct(st.monitor.volume);
  $('#stStrVolVal').textContent = pct(st.stream.volume);
  $('#stMicVolVal').textContent = pct(st.mic.volume);
  set('#stNormalize', st.normalize, 'checked');
  set('#stTray', st.closeToTray, 'checked');
  set('#stUpdAuto', st.checkUpdates !== false, 'checked');
  set('#stPin', st.pin);
  set('#stStopHotkey', st.stopAllHotkey);
  set('#stObsEnabled', st.obs.enabled, 'checked');
  set('#stDcEnabled', st.discord.enabled, 'checked');
  set('#stDcId', st.discord.clientId);
  set('#stDcSecret', st.discord.clientSecret);
  set('#stDcWebhook', st.discord.webhook);
  set('#stObsUrl', st.obs.url);
  set('#stObsPass', st.obs.password);

  const es = (state.status && state.status.audio) || { monitor: {}, stream: {}, micError: '' };
  const warns = [];
  if (es.monitor.error) warns.push('Monitor: ' + es.monitor.error);
  if (es.stream.error) warns.push('Stream: ' + es.stream.error);
  if (es.stream.duplicate) warns.push('Device Stream sama dengan Monitor — sound hanya diputar sekali (tidak dobel).');
  if (st.stream.enabled && !st.stream.deviceId) warns.push('Pilih device untuk output Stream.');
  $('#stOutWarn').textContent = warns.join(' · ');
  $('#stMicWarn').textContent = es.micError;

  if (state.status) fillStatusSettings();
}

function fillStatusSettings() {
  const { server, adb, obs } = state.status;
  const st = settings();
  $('#stPort').textContent = server.port;
  $('#stServerErr').textContent = server.error || '';
  const hostSel = $('#stHost');
  if (document.activeElement !== hostSel) {
    hostSel.innerHTML = '';
    hostSel.append(el('option', { value: '' }, `Otomatis (${server.addresses[0] ? server.addresses[0].address : '-'})`));
    for (const a of server.addresses) hostSel.append(el('option', { value: a.address, selected: a.address === st.preferredHost }, `${a.address} — ${a.name}`));
  }

  const adbBox = $('#stAdb');
  adbBox.innerHTML = '';
  if (!adb.available) {
    adbBox.append(el('div', { class: 'warn tiny' }, 'adb tidak ditemukan — mode USB tidak tersedia.'));
  } else if (!adb.devices.length) {
    adbBox.append(el('div', { class: 'muted tiny' }, 'Belum ada HP lewat USB. Aktifkan Opsi Developer → USB debugging, lalu colok kabel.'));
  }
  for (const d of adb.devices) {
    let txt;
    if (d.state === 'unauthorized') txt = '⚠ Izinkan "USB debugging" di layar HP';
    else if (d.state !== 'device') txt = d.state;
    else if (d.reversed) txt = '✔ Siap — pilih USB di app';
    else txt = '✖ ' + (d.error || 'gagal adb reverse');
    adbBox.append(el('div', { class: 'dev' },
      el('span', {}, `${d.model || 'Android'} `, el('span', { class: 'muted mono tiny' }, d.serial)),
      el('span', { class: 'row' }, el('span', { class: 'tiny' }, txt),
        d.state === 'device' ? el('button', { class: 'btn small', onclick: () => sb.adbLaunch(d.serial).then((r) => toast(r.ok ? 'App dibuka di HP' : 'App belum terpasang di HP', !r.ok)) }, 'Buka app di HP') : null)));
  }

  const txtSel = $('#stObsText');
  if (document.activeElement !== txtSel) {
    txtSel.innerHTML = '';
    txtSel.append(el('option', { value: '' }, '— tidak dipakai —'));
    for (const n of obs.textSources) txtSel.append(el('option', { value: n, selected: n === st.obs.nowPlayingSource }, n));
    if (st.obs.nowPlayingSource && !obs.textSources.includes(st.obs.nowPlayingSource)) {
      txtSel.append(el('option', { value: st.obs.nowPlayingSource, selected: true }, st.obs.nowPlayingSource));
    }
  }
  const obsTxt = { off: 'Tidak aktif', connecting: 'Menghubungkan…', connected: `✔ Terhubung · ${obs.scenes.length} scene`, error: '✖ ' + obs.error };
  $('#stObsStatus').textContent = obsTxt[obs.state] || obs.state;
  $('#stObsStatus').className = 'tiny ' + (obs.state === 'error' ? 'warn' : 'muted');

  const dc = state.status.discord || { state: 'off' };
  const dcTxt = {
    off: st.discord.enabled ? 'Menunggu…' : 'Tidak aktif', connecting: 'Menghubungkan ke aplikasi Discord…',
    needAuth: 'Tersambung ke Discord, tinggal klik Izinkan', authorizing: 'Setujui di jendela Discord…',
    connected: '✔ Terhubung sebagai ' + dc.user, error: '✖ ' + dc.error,
  };
  $('#stDcStatus').textContent = (dcTxt[dc.state] || dc.state) + (dc.state === 'needAuth' && dc.error ? ' (' + dc.error + ')' : '');
  $('#stDcStatus').className = 'tiny ' + (dc.state === 'error' ? 'warn' : 'muted');
  $('#stDcAuth').disabled = !st.discord.enabled || !['needAuth', 'connected'].includes(dc.state);
  $('#stDcAuth').textContent = dc.state === 'connected' ? '🔑 Izinkan ulang' : '🔑 Izinkan di Discord';
}

function setupSettings() {
  const save = (patch) => sb.updateSettings(patch);
  const saveSlow = debounce(save, 150);
  $('#stMonEnabled').addEventListener('change', (e) => save({ monitor: { enabled: e.target.checked } }));
  $('#stStrEnabled').addEventListener('change', (e) => save({ stream: { enabled: e.target.checked } }));
  $('#stMicEnabled').addEventListener('change', (e) => save({ mic: { enabled: e.target.checked } }));
  $('#stMonDevice').addEventListener('change', (e) => save({ monitor: { deviceId: e.target.value } }));
  $('#stStrDevice').addEventListener('change', (e) => save({ stream: { deviceId: e.target.value, enabled: !!e.target.value } }));
  $('#stMicDevice').addEventListener('change', (e) => save({ mic: { deviceId: e.target.value } }));
  for (const [sel, key, lbl] of [['#stMonVol', 'monitor', '#stMonVolVal'], ['#stStrVol', 'stream', '#stStrVolVal'], ['#stMicVol', 'mic', '#stMicVolVal']]) {
    $(sel).addEventListener('input', (e) => {
      $(lbl).textContent = pct(+e.target.value);
      saveSlow({ [key]: { volume: +e.target.value } });
    });
  }
  $('#stNormalize').addEventListener('change', (e) => save({ normalize: e.target.checked }));
  $('#stTray').addEventListener('change', (e) => save({ closeToTray: e.target.checked }));
  $('#stHost').addEventListener('change', (e) => save({ preferredHost: e.target.value }));
  $('#stPinRegen').addEventListener('click', async () => {
    if (!confirm('Buat PIN baru? HP yang terhubung lewat WiFi harus memasukkan PIN baru.')) return;
    await sb.regeneratePin();
  });
  attachHotkeyCapture($('#stStopHotkey'), (accel) => save({ stopAllHotkey: accel }));
  $('#stStopHotkeyClear').addEventListener('click', () => save({ stopAllHotkey: '' }));
  $('#stObsEnabled').addEventListener('change', (e) => save({ obs: { enabled: e.target.checked } }));
  $('#stDcEnabled').addEventListener('change', (e) => save({ discord: { enabled: e.target.checked } }));
  $('#stDcId').addEventListener('change', (e) => save({ discord: { clientId: e.target.value.trim() } }));
  $('#stDcSecret').addEventListener('change', (e) => save({ discord: { clientSecret: e.target.value.trim() } }));
  $('#stDcWebhook').addEventListener('change', (e) => save({ discord: { webhook: e.target.value.trim() } }));
  $('#stDcAuth').addEventListener('click', async () => {
    $('#stDcAuth').disabled = true;
    try {
      await sb.discordAuthorize();
    } catch (err) {
      toast(String(err), true);
    }
    fillSettings(false);
  });
  $('#stObsUrl').addEventListener('change', (e) => save({ obs: { url: e.target.value.trim() } }));
  $('#stObsPass').addEventListener('change', (e) => save({ obs: { password: e.target.value } }));
  $('#stObsText').addEventListener('change', (e) => save({ obs: { nowPlayingSource: e.target.value } }));
  $('#stSamples').addEventListener('click', async () => {
    closeModal($('#settingsModal'));
    await loadSamples();
  });
  $('#stDataDir').addEventListener('click', () => sb.openDataDir());
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    await loadDevices();
    if (!$('#settingsModal').classList.contains('hidden')) fillSettings(true);
  });
}

// ---------------------------------------------------------------------------
// status
async function renderStatus() {
  const { server, adb, obs } = state.status;
  const chip = (id, cls, label) => {
    const c = $(id);
    c.className = 'chip ' + cls;
    c.querySelector('.label').textContent = label;
  };
  const n = server.clients.length;
  const title = (id, t) => { $(id).title = t; };
  if (server.error) {
    chip('#chipRemote', 'err', 'HP');
    title('#chipRemote', server.error);
  } else {
    chip('#chipRemote', n ? 'ok' : 'cta', n ? (n > 1 ? `${n} HP` : 'HP') : 'Hubungkan HP');
    title('#chipRemote', n ? server.clients.map((c) => (c.usb ? 'USB · ' : 'WiFi · ') + c.name).join('\n') : 'Scan QR dari HP untuk mengontrol deck');
  }
  navDot('remote', server.error ? 'err' : n ? 'ok' : '');

  // USB only shows up when a phone is actually plugged in.
  const ready = adb.devices.filter((d) => d.state === 'device' && d.reversed);
  const unauth = adb.devices.some((d) => d.state === 'unauthorized');
  $('#chipUsb').classList.toggle('hidden', !ready.length && !unauth);
  if (ready.length) chip('#chipUsb', 'ok', 'USB');
  else if (unauth) chip('#chipUsb', 'warn', 'USB');
  title('#chipUsb', ready.length ? `USB: ${ready[0].model || ready[0].serial}` : 'USB: izinkan USB debugging di HP');

  const obsMap = { off: ['', 'OBS belum dihubungkan — klik untuk mengatur'], connecting: ['warn', 'Menghubungkan ke OBS…'], connected: ['ok', 'OBS terhubung — klik untuk panel OBS'], error: ['err', 'Gagal terhubung ke OBS — klik untuk mengatur'] };
  const [oc, ot] = obsMap[obs.state] || ['', 'OBS'];
  chip('#chipObs', oc + (typeof obsUi !== 'undefined' && obsUi.open ? ' on' : ''), 'OBS');
  title('#chipObs', obs.error ? `${ot}\n${obs.error}` : ot);
  navDot('obs', oc);

  const dc = state.status.discord || { state: 'off' };
  const dcMap = { off: ['', 'Discord'], connecting: ['warn', 'Menghubungkan ke Discord…'], needAuth: ['warn', 'Discord perlu izin — klik untuk mengatur'], authorizing: ['warn', 'Menunggu izin di Discord'], connected: ['ok', 'Discord terhubung'], error: ['err', 'Discord gagal — klik untuk mengatur'] };
  const [dcc, dct] = dcMap[dc.state] || ['', 'Discord'];
  chip('#chipDiscord', dcc, 'Discord');
  title('#chipDiscord', dc.error ? `${dct}\n${dc.error}` : dct);
  $('#chipDiscord').classList.toggle('hidden', dc.state === 'off');
  navDot('discord', dc.state === 'off' ? '' : dcc);

  $('#cmAddr').textContent = `${server.host}:${server.port}`;
  $('#cmPin').textContent = server.pin;
  $('#cmUrl').textContent = server.url;
  if (server.url !== state.lastQr) {
    state.lastQr = server.url;
    $('#qrBig').src = await sb.qr(server.url);
  }
  const cl = $('#cmClients');
  cl.innerHTML = '';
  if (n) cl.append(el('h4', {}, 'Terhubung:'));
  for (const c of server.clients) cl.append(el('div', { class: 'client' }, c.usb ? '🔌' : '📶', c.name, el('span', { class: 'muted tiny' }, c.kind)));

  if (!$('#settingsModal').classList.contains('hidden')) fillStatusSettings();
}

// ---------------------------------------------------------------------------
// library updates
async function applyLibrary(lib) {
  state.lib = lib;
  if (!lib.banks.some((b) => b.id === state.bankId)) state.bankId = lib.banks[0].id;
  const st = lib.settings;
  if (document.activeElement !== $('#master')) $('#master').value = st.masterVolume;
  $('#masterVal').textContent = pct(st.masterVolume);
  renderBanks();
  renderGrid();
  if (state.editingId) fillEditor(false);
  if (!$('#settingsModal').classList.contains('hidden')) fillSettings(false);
  if (window.deckOnLibrary) window.deckOnLibrary();
}

// ---------------------------------------------------------------------------
async function main() {
  const init = await sb.init();
  $('#version').textContent = init.version;

  sb.onEngineState((items) => {
    const now = performance.now();
    state.playingItems = new Map(items.map((i) => [i.id, { ...i, at: now }]));
    onPlayingChange(items);
  });
  sb.onEngineDecode((id) => decodeInWebview(id));

  SBSort.attach($('#grid'), {
    item: '.pad',
    scroller: $('#grid'),
    pressClass: 'pressed',
    holdFires: (n) => (state.lib.sounds.find((x) => x.id === n.dataset.id) || {}).mode === 'hold',
    onPress: (n) => engine.press(n.dataset.id),
    onRelease: (n) => engine.release(n.dataset.id),
    onMove: (id, before) => sb.mutate('moveSound', id, before),
    targets: () => [...document.querySelectorAll('#banks li')]
      .filter((li) => state.search || li.dataset.id !== currentBank().id)
      .map((li) => ({ el: li, onDrop: (id) => { sb.mutate('updateSound', id, { bankId: li.dataset.id }); toast('Sound dipindah ke bank ' + li.querySelector('.bname').textContent); } })),
    onEnd: () => { if (state.deferGrid) { state.deferGrid = false; renderGrid(); } },
  });

  const size = +localStorage.getItem('padSize') || 150;
  document.documentElement.style.setProperty('--pad', size + 'px');
  $('#padSize').value = size;
  $('#padSize').addEventListener('input', (e) => {
    document.documentElement.style.setProperty('--pad', e.target.value + 'px');
    localStorage.setItem('padSize', e.target.value);
  });

  state.status = init.status;
  await applyLibrary(init.library);
  renderStatus();

  sb.onLibrary((lib) => applyLibrary(lib));
  sb.onStatus((st) => {
    state.status = st;
    renderStatus();
    if (!$('#settingsModal').classList.contains('hidden')) fillSettings(false);
  });
  sb.onToast((msg) => toast(msg));
  sb.onHotkeys(({ failed }) => {
    if (failed.length) {
      const msg = 'Hotkey dipakai aplikasi lain: ' + failed.join(', ');
      const w = $('#stHotkeyWarn');
      if (w) w.textContent = msg;
    } else {
      $('#stHotkeyWarn').textContent = '';
    }
  });

  $('#master').addEventListener('input', (e) => {
    $('#masterVal').textContent = pct(+e.target.value);
    sb.engineMaster(+e.target.value);
    debouncedMaster(+e.target.value);
  });
  const debouncedMaster = debounce((v) => sb.updateSettings({ masterVolume: v }), 120);

  $('#stopAll').addEventListener('click', () => engine.stopAll());
  $('#openSettings').addEventListener('click', openSettings);
  $('#chipUsb').addEventListener('click', () => openSettings('remote'));
  $('#chipDiscord').addEventListener('click', () => openSettings('discord'));
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-url]');
    if (!link) return;
    e.preventDefault();
    sb.openUrl(link.dataset.url);
  });
  $('#chipRemote').addEventListener('click', () => openModal('#connectModal'));
  $('#cmUrl').addEventListener('click', (e) => {
    e.preventDefault();
    sb.openUrl(state.status.server.url);
  });
  $('#addBank').addEventListener('click', async () => {
    const b = await sb.mutate('addBank', 'Bank ' + (state.lib.banks.length + 1));
    selectBank(b.id);
  });
  $('#importBtn').addEventListener('click', async () => reportImport(await sb.importDialog(currentBank().id)));
  $('#emptyImport').addEventListener('click', async () => reportImport(await sb.importDialog(currentBank().id)));
  $('#emptySamples').addEventListener('click', loadSamples);
  $('#search').addEventListener('input', (e) => {
    state.search = e.target.value.trim();
    renderBanks();
    renderGrid();
  });

  for (const m of document.querySelectorAll('.modal')) {
    m.addEventListener('pointerdown', (e) => { if (e.target === m) closeModal(m); });
    for (const b of m.querySelectorAll('[data-close]')) b.addEventListener('click', () => closeModal(m));
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') for (const m of document.querySelectorAll('.modal:not(.hidden)')) closeModal(m);
  });

  setupDrop();
  setupEditor();
  setupSettingsNav();
  setupSettings();
  requestAnimationFrame(animate);
}

main().catch((e) => {
  console.error(e);
  toast('Gagal memulai: ' + e.message, true);
});
