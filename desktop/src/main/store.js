'use strict';
// Library persistence: banks, sounds and settings live in library.json inside the
// user-data folder; audio files are copied into <userData>/sounds so the library
// keeps working even if the originals are moved or deleted.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const AUDIO_EXT = ['.mp3', '.wav', '.ogg', '.oga', '.flac', '.m4a', '.aac', '.webm', '.opus', '.mp4'];
const MODES = ['overlap', 'restart', 'toggle', 'loop', 'hold'];
// Deck (Stream-Deck-like page of buttons). Each button runs a list of actions.
const DECK_ACTIONS = ['sound', 'stopAll', 'scene', 'transition', 'studio', 'stream', 'record', 'recordPause',
  'replay', 'replaySave', 'vcam', 'mute', 'source', 'delay', 'page'];
const TOGGLE_MODES = ['toggle', 'on', 'off'];
const PALETTE = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#64748b'];

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function newPin() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function clamp(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function defaultSettings() {
  return {
    pin: newPin(),
    port: 4460,
    discoveryPort: 4461,
    preferredHost: '',
    masterVolume: 1,
    monitor: { enabled: true, deviceId: 'default', volume: 1 },
    stream: { enabled: false, deviceId: '', volume: 1 },
    normalize: true,
    mic: { enabled: false, deviceId: 'default', volume: 1 },
    stopAllHotkey: 'Ctrl+Alt+End',
    obs: { enabled: false, url: 'ws://127.0.0.1:4455', password: '', nowPlayingSource: '', sceneSounds: {} },
    closeToTray: true,
  };
}

class Store extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.soundsDir = path.join(dir, 'sounds');
    this.file = path.join(dir, 'library.json');
    fs.mkdirSync(this.soundsDir, { recursive: true });
    this.data = this._load();
    this._saveTimer = null;
    if (!fs.existsSync(this.file)) this.flush();
  }

  _load() {
    let data = null;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      data = null;
    }
    const defaults = defaultSettings();
    if (!data || typeof data !== 'object') {
      data = { version: 1, settings: defaults, banks: [], sounds: [] };
    }
    data.settings = { ...defaults, ...(data.settings || {}) };
    for (const k of ['monitor', 'stream', 'mic', 'obs']) {
      data.settings[k] = { ...defaults[k], ...(data.settings[k] || {}) };
    }
    if (!/^\d{6}$/.test(data.settings.pin)) data.settings.pin = newPin();
    data.banks = Array.isArray(data.banks) ? data.banks : [];
    data.sounds = Array.isArray(data.sounds) ? data.sounds : [];
    if (data.banks.length === 0) data.banks.push({ id: newId(), name: 'Utama', color: '#3b82f6' });
    const pages = data.deck && Array.isArray(data.deck.pages) ? data.deck.pages : [];
    data.deck = { pages: pages.filter((p) => p && p.id).map((p) => this._cleanPage(p)) };
    if (!data.deck.pages.length) data.deck.pages.push(this._cleanPage({ id: newId(), name: 'Utama' }));
    const bankIds = new Set(data.banks.map((b) => b.id));
    data.sounds = data.sounds.filter((s) => s && s.id && s.file).map((s) => ({
      ...this._soundDefaults(),
      ...s,
      bankId: bankIds.has(s.bankId) ? s.bankId : data.banks[0].id,
    }));
    return data;
  }

  _soundDefaults() {
    return {
      name: 'Sound',
      emoji: '',
      color: '#3b82f6',
      volume: 1,
      mode: 'restart',
      trimStart: 0,
      trimEnd: 0,
      fadeIn: 0,
      fadeOut: 0,
      hotkey: '',
      obsScene: '',
      gain: null,
      duration: 0,
    };
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this._saveTimer);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  changed(what) {
    this.save();
    this.emit('changed', what);
  }

  get settings() {
    return this.data.settings;
  }

  soundPath(sound) {
    return path.join(this.soundsDir, sound.file);
  }

  getSound(id) {
    return this.data.sounds.find((s) => s.id === id);
  }

  // ---- banks -------------------------------------------------------------
  addBank(name) {
    const color = PALETTE[this.data.banks.length % PALETTE.length];
    const bank = { id: newId(), name: String(name || 'Bank baru').slice(0, 40), color };
    this.data.banks.push(bank);
    this.changed('library');
    return bank;
  }

  updateBank(id, patch) {
    const bank = this.data.banks.find((b) => b.id === id);
    if (!bank) return null;
    if (patch.name != null) bank.name = String(patch.name).slice(0, 40) || bank.name;
    if (patch.color != null) bank.color = String(patch.color);
    this.changed('library');
    return bank;
  }

  moveBank(id, toIndex) {
    const i = this.data.banks.findIndex((b) => b.id === id);
    if (i < 0) return;
    const [bank] = this.data.banks.splice(i, 1);
    this.data.banks.splice(clamp(toIndex, 0, this.data.banks.length, this.data.banks.length), 0, bank);
    this.changed('library');
  }

  deleteBank(id) {
    if (this.data.banks.length <= 1) return false;
    const removed = this.data.sounds.filter((s) => s.bankId === id);
    this.data.banks = this.data.banks.filter((b) => b.id !== id);
    this.data.sounds = this.data.sounds.filter((s) => s.bankId !== id);
    for (const s of removed) this._unlinkFile(s);
    this.changed('library');
    return true;
  }

  // ---- sounds ------------------------------------------------------------
  importFile(srcPath, bankId, nameOverride) {
    const ext = path.extname(srcPath).toLowerCase();
    if (!AUDIO_EXT.includes(ext)) throw new Error(`Format tidak didukung: ${ext || '(tanpa ekstensi)'}`);
    const id = newId();
    const file = id + ext;
    fs.copyFileSync(srcPath, path.join(this.soundsDir, file));
    return this._addSound(id, file, bankId, nameOverride || path.basename(srcPath, ext));
  }

  importBuffer(buffer, fileName, bankId) {
    const ext = path.extname(fileName).toLowerCase();
    if (!AUDIO_EXT.includes(ext)) throw new Error(`Format tidak didukung: ${ext || '(tanpa ekstensi)'}`);
    const id = newId();
    const file = id + ext;
    fs.writeFileSync(path.join(this.soundsDir, file), buffer);
    return this._addSound(id, file, bankId, path.basename(fileName, ext));
  }

  _addSound(id, file, bankId, name) {
    const bank = this.data.banks.find((b) => b.id === bankId) || this.data.banks[0];
    const count = this.data.sounds.filter((s) => s.bankId === bank.id).length;
    const sound = {
      ...this._soundDefaults(),
      id,
      file,
      bankId: bank.id,
      name: prettifyName(name),
      color: PALETTE[count % PALETTE.length],
    };
    this.data.sounds.push(sound);
    this.changed('library');
    return sound;
  }

  updateSound(id, patch) {
    const s = this.getSound(id);
    if (!s) return null;
    if (patch.name != null) s.name = String(patch.name).slice(0, 60) || s.name;
    if (patch.emoji != null) s.emoji = String(patch.emoji).slice(0, 8);
    if (patch.color != null) s.color = String(patch.color).slice(0, 16);
    if (patch.volume != null) s.volume = clamp(patch.volume, 0, 2, s.volume);
    if (patch.mode != null && MODES.includes(patch.mode)) s.mode = patch.mode;
    if (patch.trimStart != null) s.trimStart = clamp(patch.trimStart, 0, 36000, 0);
    if (patch.trimEnd != null) s.trimEnd = clamp(patch.trimEnd, 0, 36000, 0);
    if (patch.fadeIn != null) s.fadeIn = clamp(patch.fadeIn, 0, 30, 0);
    if (patch.fadeOut != null) s.fadeOut = clamp(patch.fadeOut, 0, 30, 0);
    if (patch.hotkey != null) s.hotkey = String(patch.hotkey).slice(0, 60);
    if (patch.obsScene != null) s.obsScene = String(patch.obsScene).slice(0, 120);
    if (patch.gain !== undefined) s.gain = patch.gain == null ? null : clamp(patch.gain, 0.05, 8, 1);
    if (patch.duration != null) s.duration = clamp(patch.duration, 0, 360000, 0);
    if (patch.bankId != null && this.data.banks.some((b) => b.id === patch.bankId) && patch.bankId !== s.bankId) {
      s.bankId = patch.bankId;
      // move to the end of the new bank
      this.data.sounds = this.data.sounds.filter((x) => x !== s);
      this.data.sounds.push(s);
    }
    this.changed('library');
    return s;
  }

  // Silent metadata updates (loudness/duration found by the audio engine), one save for many.
  patchSounds(patches) {
    let any = false;
    for (const { id, gain, duration } of patches || []) {
      const s = this.getSound(id);
      if (!s) continue;
      if (gain != null) s.gain = clamp(gain, 0.05, 8, 1);
      if (duration != null) s.duration = clamp(duration, 0, 360000, 0);
      any = true;
    }
    if (any) this.changed('library');
  }

  // Reorder: place sound `id` before sound `beforeId` (or at end of its bank if null)
  moveSound(id, beforeId) {
    const s = this.getSound(id);
    if (!s || id === beforeId) return;
    this.data.sounds = this.data.sounds.filter((x) => x !== s);
    const target = beforeId ? this.data.sounds.findIndex((x) => x.id === beforeId) : -1;
    if (target >= 0) {
      s.bankId = this.data.sounds[target].bankId;
      this.data.sounds.splice(target, 0, s);
    } else {
      this.data.sounds.push(s);
    }
    this.changed('library');
  }

  deleteSound(id) {
    const s = this.getSound(id);
    if (!s) return;
    this.data.sounds = this.data.sounds.filter((x) => x !== s);
    this._unlinkFile(s);
    this.changed('library');
  }

  _unlinkFile(s) {
    try {
      fs.unlinkSync(this.soundPath(s));
    } catch {
      /* already gone */
    }
  }

  // ---- deck --------------------------------------------------------------
  _cleanPage(p) {
    return {
      id: String(p.id),
      name: String(p.name || 'Halaman').slice(0, 40),
      cols: clamp(p.cols, 2, 10, 4),
      buttons: (Array.isArray(p.buttons) ? p.buttons : []).filter((b) => b && b.id).map((b) => this._cleanButton(b)),
    };
  }

  _cleanButton(b) {
    return {
      id: String(b.id),
      label: String(b.label || '').slice(0, 40),
      emoji: String(b.emoji || '').slice(0, 8),
      color: String(b.color || '#334155').slice(0, 16),
      hotkey: String(b.hotkey || '').slice(0, 60),
      actions: (Array.isArray(b.actions) ? b.actions : []).map((a) => this._cleanAction(a)).filter(Boolean).slice(0, 20),
    };
  }

  _cleanAction(a) {
    if (!a || !DECK_ACTIONS.includes(a.type)) return null;
    const out = { type: a.type };
    const str = (v, n = 120) => String(v == null ? '' : v).slice(0, n);
    if (a.type === 'sound') out.id = str(a.id, 40);
    if (a.type === 'scene') out.name = str(a.name);
    if (a.type === 'mute') out.input = str(a.input);
    if (a.type === 'source') { out.scene = str(a.scene); out.source = str(a.source); }
    if (a.type === 'delay') out.ms = clamp(a.ms, 0, 10000, 500);
    if (a.type === 'page') out.page = str(a.page, 40);
    if (['studio', 'stream', 'record', 'replay', 'vcam', 'mute', 'source'].includes(a.type)) {
      out.mode = TOGGLE_MODES.includes(a.mode) ? a.mode : 'toggle';
    }
    return out;
  }

  getPage(id) {
    return this.data.deck.pages.find((p) => p.id === id);
  }

  getButton(id) {
    for (const p of this.data.deck.pages) {
      const b = p.buttons.find((x) => x.id === id);
      if (b) return b;
    }
    return null;
  }

  addPage(name) {
    const page = this._cleanPage({ id: newId(), name: name || `Halaman ${this.data.deck.pages.length + 1}` });
    this.data.deck.pages.push(page);
    this.changed('deck');
    return page;
  }

  updatePage(id, patch) {
    const p = this.getPage(id);
    if (!p) return null;
    if (patch.name != null) p.name = String(patch.name).slice(0, 40) || p.name;
    if (patch.cols != null) p.cols = clamp(patch.cols, 2, 10, p.cols);
    this.changed('deck');
    return p;
  }

  movePage(id, toIndex) {
    const pages = this.data.deck.pages;
    const i = pages.findIndex((p) => p.id === id);
    if (i < 0) return;
    const [page] = pages.splice(i, 1);
    pages.splice(clamp(toIndex, 0, pages.length, pages.length), 0, page);
    this.changed('deck');
  }

  deletePage(id) {
    if (this.data.deck.pages.length <= 1) return false;
    this.data.deck.pages = this.data.deck.pages.filter((p) => p.id !== id);
    this.changed('deck');
    return true;
  }

  /** Adds one button, or several when given an array. */
  addButton(pageId, btn) {
    const page = this.getPage(pageId) || this.data.deck.pages[0];
    const list = (Array.isArray(btn) ? btn : [btn || {}]).map((b) => this._cleanButton({ ...b, id: newId() }));
    page.buttons.push(...list);
    this.changed('deck');
    return Array.isArray(btn) ? list : list[0];
  }

  updateButton(id, patch) {
    const b = this.getButton(id);
    if (!b) return null;
    const next = this._cleanButton({ ...b, ...patch, id });
    Object.assign(b, next);
    if (patch.pageId) {
      const to = this.getPage(patch.pageId);
      const from = this.data.deck.pages.find((p) => p.buttons.includes(b));
      if (to && from && to !== from) {
        from.buttons = from.buttons.filter((x) => x !== b);
        to.buttons.push(b);
      }
    }
    this.changed('deck');
    return b;
  }

  duplicateButton(id) {
    const b = this.getButton(id);
    if (!b) return null;
    const page = this.data.deck.pages.find((p) => p.buttons.includes(b));
    const copy = this._cleanButton({ ...JSON.parse(JSON.stringify(b)), id: newId(), hotkey: '' });
    page.buttons.splice(page.buttons.indexOf(b) + 1, 0, copy);
    this.changed('deck');
    return copy;
  }

  // Place button `id` before `beforeId`, or at the end of `pageId` when beforeId is null.
  moveButton(id, beforeId, pageId) {
    const b = this.getButton(id);
    if (!b || id === beforeId) return;
    for (const p of this.data.deck.pages) p.buttons = p.buttons.filter((x) => x !== b);
    const target = beforeId && this.data.deck.pages.find((p) => p.buttons.some((x) => x.id === beforeId));
    if (target) target.buttons.splice(target.buttons.findIndex((x) => x.id === beforeId), 0, b);
    else (this.getPage(pageId) || this.data.deck.pages[0]).buttons.push(b);
    this.changed('deck');
  }

  deleteButton(id) {
    for (const p of this.data.deck.pages) p.buttons = p.buttons.filter((x) => x.id !== id);
    this.changed('deck');
  }

  remoteDeck() {
    return { pages: this.data.deck.pages };
  }

  // ---- settings ----------------------------------------------------------
  updateSettings(patch) {
    const st = this.data.settings;
    for (const [k, v] of Object.entries(patch || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && st[k] && typeof st[k] === 'object') {
        st[k] = { ...st[k], ...v };
      } else if (k in st) {
        st[k] = v;
      }
    }
    st.masterVolume = clamp(st.masterVolume, 0, 1.5, 1);
    for (const k of ['monitor', 'stream', 'mic']) st[k].volume = clamp(st[k].volume, 0, 2, 1);
    this.changed('settings');
    return st;
  }

  regeneratePin() {
    this.data.settings.pin = newPin();
    this.changed('settings');
    return this.data.settings.pin;
  }

  // Data sent to remote controllers: no file paths, no secrets.
  remoteLibrary() {
    return {
      banks: this.data.banks.map(({ id, name, color }) => ({ id, name, color })),
      sounds: this.data.sounds.map((s) => ({
        id: s.id,
        bankId: s.bankId,
        name: s.name,
        emoji: s.emoji,
        color: s.color,
        volume: s.volume,
        mode: s.mode,
        duration: effectiveDuration(s),
        hotkey: s.hotkey,
      })),
      master: this.data.settings.masterVolume,
    };
  }
}

function effectiveDuration(s) {
  const end = s.trimEnd > 0 ? Math.min(s.trimEnd, s.duration || s.trimEnd) : s.duration;
  return Math.max(0, (end || 0) - (s.trimStart || 0));
}

function prettifyName(name) {
  return String(name)
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'Sound';
}

module.exports = { Store, AUDIO_EXT, MODES, DECK_ACTIONS, newId };
