'use strict';
/* global sb, el, toast, $, state, obsUi, openModal, closeModal, attachHotkeyCapture, PALETTE, debounce, SBDeck */
// Deck view: Stream-Deck-like pages of buttons, each running a list of actions.

const DECK_COLORS = ['#334155', ...PALETTE];

const deckUi = {
  view: localStorage.getItem('view') || 'deck',
  pageId: localStorage.getItem('deckPage') || '',
  editingId: null,
  sys: {}, // Windows speaker / mic
  discord: {}, // Discord voice state
};

function deckData() {
  return (state.lib && state.lib.deck) || { pages: [] };
}

function deckPage() {
  const pages = deckData().pages;
  return pages.find((p) => p.id === deckUi.pageId) || pages[0];
}

function deckCtx() {
  return {
    sounds: state.lib ? state.lib.sounds : [],
    pages: deckData().pages,
    obs: obsUi.snap,
    playing: state.playing,
    sys: deckUi.sys,
    discord: deckUi.discord,
  };
}

function findButton(id) {
  for (const p of deckData().pages) {
    const b = p.buttons.find((x) => x.id === id);
    if (b) return { page: p, btn: b };
  }
  return null;
}

// ---------------------------------------------------------------------------
// view switch
function setView(v) {
  deckUi.view = v;
  localStorage.setItem('view', v);
  for (const b of document.querySelectorAll('#views button')) b.classList.toggle('on', b.dataset.v === v);
  $('#soundMain').classList.toggle('hidden', v !== 'sound');
  $('#deckMain').classList.toggle('hidden', v !== 'deck');
  if (v === 'deck') renderDeck();
}

function selectPage(id) {
  deckUi.pageId = id;
  localStorage.setItem('deckPage', id);
  renderDeck();
}

// ---------------------------------------------------------------------------
// pages sidebar
function renderPages() {
  const ul = $('#pages');
  ul.innerHTML = '';
  const cur = deckPage();
  for (const p of deckData().pages) {
    const li = el('li', { class: cur && p.id === cur.id ? 'active' : '', 'data-id': p.id },
      el('span', { class: 'bname' }, p.name),
      el('button', { class: 'bedit', title: 'Ubah nama / hapus halaman', onclick: (e) => { e.stopPropagation(); pageMenu(p); } }, '✎'));
    li.title = `${p.buttons.length} tombol · klik dua kali untuk ganti nama`;
    li.addEventListener('click', () => selectPage(p.id));
    li.addEventListener('dblclick', () => pageMenu(p));
    li.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('text/sb-deck')) {
        e.preventDefault();
        li.classList.add('drop');
      }
    });
    li.addEventListener('dragleave', () => li.classList.remove('drop'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drop');
      const id = e.dataTransfer.getData('text/sb-deck');
      if (id) sb.mutate('moveButton', id, null, p.id);
    });
    ul.append(li);
  }
}

function pageMenu(p) {
  const choice = prompt(`Halaman "${p.name}"\n\nKetik nama baru untuk mengganti nama,\natau ketik HAPUS untuk menghapus halaman beserta tombolnya.`, p.name);
  if (choice == null) return;
  if (choice.trim().toUpperCase() === 'HAPUS') {
    if (deckData().pages.length <= 1) return toast('Minimal harus ada satu halaman', true);
    sb.mutate('deletePage', p.id);
    return;
  }
  if (choice.trim()) sb.mutate('updatePage', p.id, { name: choice.trim() });
}

// ---------------------------------------------------------------------------
// grid
function renderDeck() {
  if (!state.lib) return;
  renderPages();
  const page = deckPage();
  if (!page) return;
  const colsSel = $('#deckCols');
  if (!colsSel.options.length) for (let n = 2; n <= 10; n++) colsSel.append(el('option', { value: n }, n));
  colsSel.value = page.cols;
  const grid = $('#deckGrid');
  grid.style.setProperty('--cols', page.cols);
  grid.innerHTML = '';
  const ctx = deckCtx();
  for (const b of page.buttons) grid.append(deckButtonEl(b, ctx));
  // Fill the rest of the device with empty keys, always leaving at least one
  // free key to add a new button.
  const rows = Math.max(3, Math.ceil((page.buttons.length + 1) / page.cols));
  for (let i = page.buttons.length; i < rows * page.cols; i++) grid.append(slotEl(page));
  deckUi.rows = rows;
  fitDeck();
}

function slotEl(page) {
  const s = el('div', { class: 'dk-slot', title: 'Tambah tombol' });
  s.addEventListener('click', () => openPicker());
  s.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/sb-deck')) return;
    e.preventDefault();
    s.classList.add('drop-before');
  });
  s.addEventListener('dragleave', () => s.classList.remove('drop-before'));
  s.addEventListener('drop', (e) => {
    s.classList.remove('drop-before');
    const id = e.dataTransfer.getData('text/sb-deck');
    if (!id) return;
    e.preventDefault();
    sb.mutate('moveButton', id, null, page.id);
  });
  return s;
}

/** Size the keys so the whole device fits the window, like the hardware. */
function fitDeck() {
  const stage = $('#deckStage');
  const page = deckPage();
  if (!stage || !page || !stage.clientWidth) return;
  const cols = page.cols;
  const rows = deckUi.rows || 3;
  const gap = 10;
  const availW = stage.clientWidth - 44;
  const availH = stage.clientHeight - 44;
  // bezel = 15% of a key on each side → total = n·k + 0.3·k + (n−1)·gap
  const k = Math.floor(Math.min(
    (availW - (cols - 1) * gap) / (cols + 0.3),
    (availH - (rows - 1) * gap) / (rows + 0.3),
  ));
  const key = Math.max(64, Math.min(170, k));
  const dev = stage.querySelector('.deck-device');
  dev.style.setProperty('--key', key + 'px');
  dev.style.setProperty('--bezel', Math.round(key * .15) + 'px');
}

function deckButtonEl(b, ctx) {
  const node = SBDeck.render(b, ctx);
  node.draggable = true;
  if (b.hotkey) node.append(el('span', { class: 'dk-hk' }, b.hotkey));
  node.append(el('button', { class: 'dk-edit', title: 'Edit', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); openDeckEditor(b.id); } }, '⋯'));

  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    pressButton(b, node);
  });
  const up = () => {
    if (!node.classList.contains('down')) return;
    node.classList.remove('down');
    sb.deckUp(b.id);
  };
  node.addEventListener('pointerup', up);
  node.addEventListener('pointerleave', up);
  node.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openDeckEditor(b.id);
  });
  node.addEventListener('dragstart', (e) => {
    node.classList.remove('down');
    e.dataTransfer.setData('text/sb-deck', b.id);
    e.dataTransfer.effectAllowed = 'move';
    node.classList.add('dragging');
  });
  node.addEventListener('dragend', () => node.classList.remove('dragging'));
  node.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/sb-deck')) return;
    e.preventDefault();
    node.classList.add('drop-before');
  });
  node.addEventListener('dragleave', () => node.classList.remove('drop-before'));
  node.addEventListener('drop', (e) => {
    node.classList.remove('drop-before');
    const id = e.dataTransfer.getData('text/sb-deck');
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    sb.mutate('moveButton', id, b.id);
  });
  return node;
}

async function pressButton(b, node) {
  const ask = SBDeck.needsConfirm(b, deckCtx());
  if (ask && !confirm(ask)) return;
  if (node && !ask) node.classList.add('down');
  const jump = SBDeck.pageJump(b);
  if (jump && deckData().pages.some((p) => p.id === jump)) selectPage(jump);
  const errs = await sb.deckDown(b.id);
  for (const e of errs || []) toast(e, true);
  if (ask) sb.deckUp(b.id);
}

/** Live state only (OBS, playing): patch the buttons in place. */
function refreshDeckState() {
  if (deckUi.view !== 'deck') return;
  const page = deckPage();
  if (!page) return;
  const ctx = deckCtx();
  for (const b of page.buttons) {
    const node = document.querySelector(`#deckGrid .dk-btn[data-id="${b.id}"]`);
    if (node) SBDeck.update(node, b, ctx);
  }
  if (deckUi.editingId) renderPreview();
}

async function addButton(preset) {
  const page = deckPage();
  const b = await sb.mutate('addButton', page.id, preset || { actions: [] });
  if (!preset) openDeckEditor(b.id);
}

// ---------------------------------------------------------------------------
// editor
function openDeckEditor(id) {
  deckUi.editingId = id;
  fillDeckEditor(true);
  openModal('#deckModal');
}

function updBtn(patch) {
  if (deckUi.editingId) return sb.mutate('updateButton', deckUi.editingId, patch);
}
const updBtnSlow = debounce(updBtn, 150);

function renderPreview() {
  const f = findButton(deckUi.editingId);
  if (!f) return;
  const box = $('#dkPreview');
  box.innerHTML = '';
  box.append(SBDeck.render(f.btn, deckCtx()));
}

function fillDeckEditor(force) {
  const f = findButton(deckUi.editingId);
  if (!f) {
    closeModal($('#deckModal'));
    deckUi.editingId = null;
    return;
  }
  const { btn, page } = f;
  const ctx = deckCtx();
  const set = (sel, v) => {
    const e = $(sel);
    if (force || document.activeElement !== e) e.value = v;
  };
  set('#dkLabel', btn.label);
  $('#dkLabel').placeholder = 'otomatis: ' + SBDeck.label({ ...btn, label: '' }, ctx);
  set('#dkEmoji', btn.emoji);
  $('#dkEmoji').placeholder = SBDeck.emoji({ ...btn, emoji: '' }, ctx);
  if (document.activeElement !== $('#dkHotkey')) $('#dkHotkey').value = btn.hotkey;
  const ps = $('#dkPage');
  ps.innerHTML = '';
  for (const p of deckData().pages) ps.append(el('option', { value: p.id, selected: p.id === page.id }, p.name));

  const colors = $('#dkColors');
  colors.innerHTML = '';
  for (const c of DECK_COLORS) colors.append(el('button', { type: 'button', class: c === btn.color ? 'sel' : '', style: `background:${c}`, onclick: () => updBtn({ color: c }) }));
  const custom = el('input', { type: 'color', value: btn.color, title: 'Warna lain' });
  custom.addEventListener('change', () => updBtn({ color: custom.value }));
  colors.append(custom);

  renderPreview();
  // Don't rebuild the action rows while the user is typing in one of them
  // (a focused ✕ / ↑ / ↓ button must not block the rebuild).
  const ae = document.activeElement;
  const typing = ae && $('#dkActions').contains(ae) && ae.matches('input:not([readonly]), textarea');
  if (force || !typing) renderActions(btn);
}

function soundSelect(value, onChange) {
  const sel = el('select', { onchange: (e) => onChange(e.target.value) });
  sel.append(el('option', { value: '' }, '— pilih sound —'));
  for (const b of state.lib.banks) {
    const g = el('optgroup', { label: b.name });
    for (const s of state.lib.sounds.filter((x) => x.bankId === b.id)) {
      g.append(el('option', { value: s.id, selected: s.id === value }, `${s.emoji ? s.emoji + ' ' : ''}${s.name}`));
    }
    if (g.children.length) sel.append(g);
  }
  if (value && !state.lib.sounds.some((s) => s.id === value)) sel.append(el('option', { value, selected: true }, '(sound terhapus)'));
  return sel;
}

// Text input with suggestions (works while OBS is offline too).
let dlCount = 0;
function comboInput(value, options, placeholder, onChange, onFocus) {
  const id = 'dl' + (++dlCount);
  const list = el('datalist', { id });
  const fill = (opts) => {
    list.innerHTML = '';
    for (const o of opts) list.append(el('option', { value: o }));
  };
  fill(options);
  const input = el('input', { value: value || '', list: id, placeholder });
  input.addEventListener('change', () => onChange(input.value.trim()));
  if (onFocus) input.addEventListener('focus', async () => fill(await onFocus()));
  const wrap = el('div', { style: 'display:flex' }, input, list);
  input.style.flex = '1';
  return wrap;
}

function modeSelect(a, onChange) {
  const labels = SBDeck.modeLabels(a.type);
  const sel = el('select', { onchange: (e) => onChange(e.target.value) });
  for (const [k, v] of Object.entries(labels)) sel.append(el('option', { value: k, selected: (a.mode || 'toggle') === k }, v));
  return sel;
}

function numberInput(value, min, max, step, onChange) {
  const n = el('input', { type: 'number', min, max, step, value });
  n.addEventListener('change', () => onChange(Math.max(min, Math.min(max, +n.value || 0))));
  return n;
}

function opSelect(a, onChange) {
  const sel = el('select', { onchange: (e) => onChange(e.target.value) });
  for (const [k, v] of Object.entries(SBDeck.VOL_OPS)) sel.append(el('option', { value: k, selected: (a.op || 'set') === k }, v));
  return sel;
}

function textInput(value, placeholder, onChange) {
  const i = el('input', { value: value || '', placeholder });
  i.addEventListener('change', () => onChange(i.value.trim()));
  return i;
}

function keysInput(a, onChange) {
  const i = el('input', { value: a.keys || '', readonly: true, placeholder: 'klik lalu tekan kombinasi' });
  attachHotkeyCapture(i, onChange);
  return i;
}

let startApps = null; // Start Menu apps, loaded once per session
function openPicker(a, save) {
  const input = el('input', { value: a.target || '', placeholder: 'atau ketik path / https://…' });
  input.addEventListener('change', () => { a.target = input.value.trim(); a.name = ''; save(); });
  const apps = el('select', { title: 'Aplikasi dari Start Menu' }, el('option', { value: '' }, '🚀 Pilih aplikasi…'));
  const fillApps = (list) => {
    apps.length = 1;
    for (const x of list) apps.append(el('option', { value: x.path, selected: x.path === a.target }, x.name));
  };
  if (startApps) fillApps(startApps);
  else sb.winStartApps().then((list) => { startApps = list; fillApps(list); });
  apps.addEventListener('change', () => {
    if (!apps.value) return;
    a.target = apps.value;
    a.name = apps.selectedOptions[0].textContent;
    save();
  });
  const pick = (kind) => async () => {
    const r = await sb.pickPath(kind);
    if (!r) return;
    a.target = r;
    a.name = r.split(/[\\/]/).filter(Boolean).pop().replace(/\.(exe|lnk|url|bat|cmd)$/i, '');
    save();
  };
  const small = 'flex:0 0 auto';
  return [apps, input,
    el('button', { class: 'ab', type: 'button', style: small, title: 'Pilih file / program (.exe)…', onclick: pick('file') }, '📄'),
    el('button', { class: 'ab', type: 'button', style: small, title: 'Pilih folder…', onclick: pick('folder') }, '📁')];
}

function discordChannelSelect(a, onChange) {
  const sel = el('select', {});
  const cur = a.channel ? el('option', { value: a.channel, selected: true }, a.name || a.channel) : null;
  sel.append(el('option', { value: '' }, '— keluar dari voice —'));
  if (cur) sel.append(cur);
  sel.append(el('option', { value: '', disabled: true }, 'memuat daftar voice channel…'));
  sb.discordChannels().then((list) => {
    sel.innerHTML = '';
    sel.append(el('option', { value: '' }, '— keluar dari voice —'));
    let found = false;
    for (const g of [...new Set(list.map((c) => c.guild))]) {
      const og = el('optgroup', { label: g });
      for (const c of list.filter((x) => x.guild === g)) {
        found = found || c.id === a.channel;
        og.append(el('option', { value: c.id, selected: c.id === a.channel }, c.name));
      }
      sel.append(og);
    }
    if (a.channel && !found) sel.append(el('option', { value: a.channel, selected: true }, (a.name || a.channel) + ' (tidak ditemukan)'));
  }, (err) => {
    const last = sel.lastChild;
    last.textContent = String(err);
  });
  sel.addEventListener('change', () => {
    const o = sel.selectedOptions[0];
    onChange(sel.value, sel.value ? o.textContent : '');
  });
  return sel;
}

function renderActions(btn) {
  const box = $('#dkActions');
  box.innerHTML = '';
  const o = obsUi.snap || {};
  const actions = btn.actions.map((a) => ({ ...a }));
  const save = () => updBtn({ actions });
  if (!actions.length) box.append(el('div', { class: 'dk-empty-hint' }, 'Belum ada aksi. Pilih aksi dari daftar "＋ Tambah aksi…" di bawah.'));

  actions.forEach((a, i) => {
    const t = SBDeck.TYPES[a.type] || { label: a.type, icon: '?' };
    const p = el('div', { class: 'p' });
    const setF = (k) => (v) => { a[k] = v; save(); };
    switch (a.type) {
      case 'sound': p.append(soundSelect(a.id, setF('id'))); break;
      case 'scene': p.append(comboInput(a.name, o.scenes || [], 'nama scene', setF('name'))); break;
      case 'mute':
        p.append(comboInput(a.input, (o.inputs || []).map((x) => x.name), 'sumber audio', setF('input')), modeSelect(a, setF('mode')));
        break;
      case 'source':
        p.append(
          comboInput(a.scene, o.scenes || [], 'scene (kosong = yang tayang)', setF('scene')),
          comboInput(a.source, (o.items || []).map((x) => x.name), 'nama source', setF('source'), () => sb.obsSources(a.scene || '')),
          modeSelect(a, setF('mode')));
        break;
      case 'delay': {
        const n = el('input', { type: 'number', min: 0, max: 10000, step: 50, value: a.ms || 0 });
        n.addEventListener('change', () => { a.ms = Math.max(0, Math.min(10000, +n.value || 0)); save(); });
        p.append(n, el('span', { class: 'muted tiny', style: 'flex:0 0 auto;align-self:center' }, 'ms'));
        break;
      }
      case 'sysVolume':
      case 'appVolume':
      case 'discordVolume': {
        if (a.type === 'appVolume') p.append(comboInput(a.app, [], 'nama aplikasi (mis. chrome)', setF('app'), () => sb.winAudioApps()));
        if (a.type === 'discordVolume') {
          const tg = el('select', { onchange: (e) => { a.target = e.target.value; save(); } },
            el('option', { value: 'input', selected: a.target !== 'output' }, 'Mic (input)'),
            el('option', { value: 'output', selected: a.target === 'output' }, 'Suara orang (output)'));
          p.append(tg);
        }
        const max = a.type === 'discordVolume' ? 200 : 100;
        p.append(opSelect(a, setF('op')), numberInput(a.value != null ? a.value : 50, 0, max, 1, setF('value')),
          el('span', { class: 'muted tiny', style: 'flex:0 0 auto;align-self:center' }, '%'));
        break;
      }
      case 'appMute':
        p.append(comboInput(a.app, [], 'nama aplikasi (mis. chrome)', setF('app'), () => sb.winAudioApps()), modeSelect(a, setF('mode')));
        break;
      case 'media': {
        const sel = el('select', { onchange: (e) => { a.key = e.target.value; save(); } });
        for (const [k, v] of Object.entries(SBDeck.MEDIA)) sel.append(el('option', { value: k, selected: (a.key || 'playPause') === k }, v));
        p.append(sel);
        break;
      }
      case 'keys': p.append(keysInput(a, setF('keys'))); break;
      case 'open': p.append(...openPicker(a, save)); break;
      case 'discordVoice':
        p.append(discordChannelSelect(a, (id, name) => { a.channel = id; a.name = name; save(); }));
        break;
      case 'discordMsg': p.append(textInput(a.text, 'isi pesan, mis. Aku LIVE sekarang! @everyone', setF('text'))); break;
      case 'page': {
        const sel = el('select', { onchange: (e) => { a.page = e.target.value; save(); } });
        sel.append(el('option', { value: '' }, '— pilih halaman —'));
        for (const pg of deckData().pages) sel.append(el('option', { value: pg.id, selected: pg.id === a.page }, pg.name));
        p.append(sel);
        break;
      }
      default:
        if (t.toggle) p.append(modeSelect(a, setF('mode')));
        else p.append(el('span', { class: 'muted tiny', style: 'align-self:center' }, ''));
    }
    const move = (d) => {
      const j = i + d;
      if (j < 0 || j >= actions.length) return;
      [actions[i], actions[j]] = [actions[j], actions[i]];
      save();
    };
    box.append(el('div', { class: 'dk-act' },
      el('span', { class: 't' }, `${i + 1}. ${t.icon} ${t.label}`),
      p,
      el('button', { class: 'ab', type: 'button', title: 'Naik', onclick: () => move(-1) }, '↑'),
      el('button', { class: 'ab', type: 'button', title: 'Turun', onclick: () => move(1) }, '↓'),
      el('button', { class: 'ab', type: 'button', title: 'Hapus aksi', onclick: () => { actions.splice(i, 1); save(); } }, '✕')));
  });
}

const ACTION_GROUPS = [
  ['Sound & deck', (t) => !t.obs && !t.sys && !t.discord],
  ['OBS', (t) => t.obs],
  ['Windows', (t) => t.sys],
  ['Discord', (t) => t.discord],
];
const GROUP_COLOR = { OBS: '#2f5fd0', Windows: '#3a4250', Discord: '#5865f2' };

/** A new action with sensible defaults filled in. */
function defaultAction(type) {
  const a = { type };
  const o = obsUi.snap || {};
  if (type === 'delay') a.ms = 300;
  if (type === 'sound') {
    const s = state.lib.sounds.find((x) => x.bankId === state.bankId) || state.lib.sounds[0];
    if (s) a.id = s.id;
  }
  if (type === 'scene' && o.scenes && o.scenes.length) a.name = o.scenes[0];
  if (type === 'mute' && o.inputs && o.inputs.length) a.input = o.inputs[0].name;
  if (type === 'page') {
    const other = deckData().pages.find((p) => p.id !== deckPage().id);
    if (other) a.page = other.id;
  }
  if (type === 'sysVolume' || type === 'appVolume') Object.assign(a, { op: 'up', value: 10 });
  if (type === 'discordVolume') Object.assign(a, { target: 'output', op: 'set', value: 100 });
  if (type === 'discordMsg') a.text = 'Aku sedang LIVE sekarang!';
  if (['studio', 'stream', 'record', 'replay', 'vcam', 'mute', 'source', 'sysMute', 'micMute', 'appMute', 'discordMute', 'discordDeafen'].includes(type)) a.mode = 'toggle';
  return a;
}

// ---------------------------------------------------------------------------
// Action picker: what an empty key turns into (like dragging an action onto a key).
function openPicker() {
  const body = $('#pickBody');
  body.innerHTML = '';
  for (const [name, test] of ACTION_GROUPS) {
    const tiles = el('div', { class: 'pick-grid' });
    for (const k of SBDeck.ORDER) {
      const t = SBDeck.TYPES[k];
      if (!test(t)) continue;
      tiles.append(el('button', { class: 'pick', type: 'button', onclick: () => pickAction(k, name) },
        el('span', { class: 'pi' }, t.icon), el('span', { class: 'pl' }, ((s) => s[0].toUpperCase() + s.slice(1))(t.label.replace(/^Discord: /, '')))));
    }
    body.append(el('div', { class: 'pick-h' }, name), tiles);
  }
  openModal('#pickModal');
}

async function pickAction(type, group) {
  closeModal($('#pickModal'));
  const a = defaultAction(type);
  const preset = { actions: [a] };
  if (GROUP_COLOR[group]) preset.color = GROUP_COLOR[group];
  if (type === 'stopAll') preset.color = '#d92626';
  if (type === 'sound') {
    const s = state.lib.sounds.find((x) => x.id === a.id);
    if (s) preset.color = s.color;
  }
  const b = await sb.mutate('addButton', deckPage().id, preset);
  openDeckEditor(b.id);
}

function setupDeckEditor() {
  const typeSel = $('#dkNewType');
  typeSel.append(el('option', { value: '' }, '＋ Tambah aksi…'));
  for (const [name, test] of ACTION_GROUPS) {
    const g = el('optgroup', { label: name });
    for (const k of SBDeck.ORDER) if (test(SBDeck.TYPES[k])) g.append(el('option', { value: k }, `${SBDeck.TYPES[k].icon} ${SBDeck.TYPES[k].label}`));
    typeSel.append(g);
  }
  // Choosing an action adds it right away (a separate "add" button was easy to miss).
  typeSel.addEventListener('change', () => {
    const f = findButton(deckUi.editingId);
    const type = typeSel.value;
    typeSel.value = '';
    if (!f || !type) return;
    const a = defaultAction(type);
    updBtn({ actions: [...f.btn.actions, a] }).then(() => fillDeckEditor(true));
  });
  $('#dkLabel').addEventListener('input', (e) => updBtnSlow({ label: e.target.value }));
  $('#dkEmoji').addEventListener('input', (e) => updBtnSlow({ emoji: e.target.value }));
  $('#dkPage').addEventListener('change', (e) => updBtn({ pageId: e.target.value }));
  attachHotkeyCapture($('#dkHotkey'), (accel) => updBtn({ hotkey: accel }));
  $('#dkHotkeyClear').addEventListener('click', () => {
    $('#dkHotkey').value = '';
    updBtn({ hotkey: '' });
  });
  $('#dkTest').addEventListener('click', async () => {
    const f = findButton(deckUi.editingId);
    if (f) await pressButton(f.btn, null).then(() => sb.deckUp(f.btn.id));
  });
  $('#dkDuplicate').addEventListener('click', async () => {
    const copy = await sb.mutate('duplicateButton', deckUi.editingId);
    if (copy) openDeckEditor(copy.id);
  });
  $('#dkDelete').addEventListener('click', () => {
    const f = findButton(deckUi.editingId);
    if (!f || !confirm(`Hapus tombol "${SBDeck.label(f.btn, deckCtx())}"?`)) return;
    sb.mutate('deleteButton', f.btn.id);
    closeModal($('#deckModal'));
    deckUi.editingId = null;
  });
  $('#deckModal').addEventListener('click', () => { /* keep */ });
  // closing via ✕ / Selesai / backdrop
  new MutationObserver(() => {
    if ($('#deckModal').classList.contains('hidden')) deckUi.editingId = null;
  }).observe($('#deckModal'), { attributes: true, attributeFilter: ['class'] });
}

// ---------------------------------------------------------------------------
// auto fill
function openFill() {
  const o = obsUi.snap || {};
  const on = o.state === 'connected';
  const body = $('#fillBody');
  body.innerHTML = '';
  const row = (id, text, checked, disabled, extra) => el('label', { class: 'check fill-row' },
    el('input', { type: 'checkbox', id, checked: checked && !disabled, disabled }), text, extra || null);
  if (!on) body.append(el('div', { class: 'warn tiny', style: 'margin-bottom:10px' }, 'OBS belum terhubung, jadi tombol OBS tidak bisa dibuat otomatis. Hubungkan dulu di Pengaturan → OBS.'));
  body.append(row('fScenes', `🎬 Satu tombol per scene OBS (${on ? o.scenes.length : 0})`, true, !on));
  body.append(row('fOutputs', '📡 Stream, ⏺️ Rekam' + (on && o.replay.available ? ', 💾 Simpan replay' : ''), true, !on));
  body.append(row('fMute', `🎙️ Mute tiap sumber audio OBS (${on ? o.inputs.length : 0})`, true, !on));
  body.append(row('fStop', '⏹️ STOP semua sound', true, false));
  const bankSel = el('select', {});
  for (const b of state.lib.banks) bankSel.append(el('option', { value: b.id }, `${b.name} (${state.lib.sounds.filter((s) => s.bankId === b.id).length})`));
  bankSel.id = 'fBank';
  body.append(row('fSounds', '🔊 Semua sound dari bank', !on, false, bankSel));
  openModal('#fillModal');
}

function doFill() {
  const o = obsUi.snap || {};
  const checked = (id) => { const e = document.getElementById(id); return e && e.checked && !e.disabled; };
  const list = [];
  if (checked('fScenes')) for (const n of o.scenes) list.push({ color: '#1e3a8a', actions: [{ type: 'scene', name: n }] });
  if (checked('fOutputs')) {
    list.push({ color: '#7f1d1d', actions: [{ type: 'stream', mode: 'toggle' }] });
    list.push({ color: '#7f1d1d', actions: [{ type: 'record', mode: 'toggle' }] });
    if (o.replay && o.replay.available) list.push({ color: '#14532d', actions: [{ type: 'replaySave' }] });
  }
  if (checked('fMute')) for (const i of o.inputs) list.push({ color: '#3f3f46', actions: [{ type: 'mute', input: i.name, mode: 'toggle' }] });
  if (checked('fSounds')) {
    const bank = $('#fBank').value;
    for (const s of state.lib.sounds.filter((x) => x.bankId === bank)) list.push({ color: s.color, actions: [{ type: 'sound', id: s.id }] });
  }
  if (checked('fStop')) list.push({ color: '#ef4444', actions: [{ type: 'stopAll' }] });
  closeModal($('#fillModal'));
  if (!list.length) return;
  sb.mutate('addButton', deckPage().id, list).then(() => toast(`${list.length} tombol ditambahkan`));
}

// ---------------------------------------------------------------------------
(function setupDeckView() {
  for (const b of document.querySelectorAll('#views button')) b.addEventListener('click', () => setView(b.dataset.v));
  $('#addPage').addEventListener('click', async () => {
    const p = await sb.mutate('addPage');
    selectPage(p.id);
  });
  $('#deckFill').addEventListener('click', openFill);
  $('#fillGo').addEventListener('click', doFill);
  $('#pickEmpty').addEventListener('click', () => { closeModal($('#pickModal')); addButton(); });
  $('#deckCols').addEventListener('change', (e) => sb.mutate('updatePage', deckPage().id, { cols: +e.target.value }));
  new ResizeObserver(() => fitDeck()).observe($('#deckStage'));
  setupDeckEditor();
  // This listener is registered before obs-panel.js's (that one waits for init),
  // so take the snapshot from the event instead of reading a stale obsUi.snap.
  sb.onObs((snap) => {
    obsUi.snap = snap;
    refreshDeckState();
  });
  sb.onSys((s) => { deckUi.sys = s; refreshDeckState(); });
  sb.onDiscord((d) => { deckUi.discord = d; refreshDeckState(); });
  sb.init().then((i) => {
    deckUi.sys = i.sys || {};
    deckUi.discord = i.discord || {};
    refreshDeckState();
  });
  // app.js calls these hooks
  window.deckOnLibrary = () => {
    if (deckUi.view === 'deck') renderDeck();
    if (deckUi.editingId) fillDeckEditor(false);
  };
  window.deckOnPlaying = refreshDeckState;
  setView(deckUi.view);
})();
