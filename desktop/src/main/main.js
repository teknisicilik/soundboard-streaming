'use strict';

const { app, BrowserWindow, ipcMain, dialog, globalShortcut, Tray, Menu, shell, session, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { Store } = require('./store');
const { RemoteServer } = require('./server');
const { AdbWatcher, findAdb } = require('./adb');
const { ObsClient } = require('./obs');
const { DeckRunner } = require('./deck-runner');

const ROOT = path.join(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'assets');

// Sounds are triggered remotely while the window may be hidden: never wait for a click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Test aid: SBS_USERDATA runs a second, isolated instance next to the user's own copy.
if (process.env.SBS_USERDATA) app.setPath('userData', process.env.SBS_USERDATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Portable EXE keeps its data next to the executable; installed app uses %APPDATA%.
const dataDir = process.env.SBS_USERDATA
  ? path.join(process.env.SBS_USERDATA, 'data')
  : process.env.PORTABLE_EXECUTABLE_DIR
  ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'SoundboardData')
  : path.join(app.getPath('userData'), 'data');

let win = null;
let tray = null;
let quitting = false;
let store;
let server;
let adb;
let obs;
let deck;
let playing = []; // [{id, pos, dur, loop}] as last reported by the audio engine
let registeredHotkeys = [];

function samplesDir() {
  const packaged = path.join(process.resourcesPath || '', 'samples');
  if (app.isPackaged && fs.existsSync(packaged)) return packaged;
  return path.join(ROOT, '..', 'samples');
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function engine(cmd) {
  send('engine:cmd', cmd);
}

function fullStatus() {
  return {
    server: server.status(),
    adb: adb.status(),
    obs: obs.status(),
  };
}

function pushStatus() {
  send('status', fullStatus());
  updateTrayTooltip();
}

// ---- hotkeys --------------------------------------------------------------
function registerHotkeys() {
  globalShortcut.unregisterAll();
  registeredHotkeys = [];
  const failed = [];
  const tryRegister = (accel, fn, label) => {
    if (!accel) return;
    try {
      if (globalShortcut.register(accel, fn)) registeredHotkeys.push(accel);
      else failed.push(`${accel} (${label})`);
    } catch {
      failed.push(`${accel} (${label})`);
    }
  };
  tryRegister(store.settings.stopAllHotkey, () => engine({ t: 'stopAll' }), 'Stop All');
  for (const p of store.data.deck.pages) {
    for (const b of p.buttons) {
      if (b.hotkey) tryRegister(b.hotkey, () => deck.down(b.id), 'Deck: ' + (b.label || p.name));
    }
  }
  for (const s of store.data.sounds) {
    if (s.hotkey) tryRegister(s.hotkey, () => engine({ t: 'play', id: s.id, source: 'hotkey' }), s.name);
  }
  send('hotkeys', { failed });
}

// ---- remote commands --------------------------------------------------------
function onRemoteCommand(msg, _meta, reply) {
  switch (msg.t) {
    case 'deckDown':
      if (typeof msg.id !== 'string') break;
      deck.down(msg.id).then((errs) => {
        for (const e of errs) reply({ t: 'toast', msg: e, err: true });
      });
      break;
    case 'deckUp':
      if (typeof msg.id === 'string') deck.up(msg.id);
      break;
    case 'obs':
      if (typeof msg.a !== 'string') break;
      if (msg.a === 'sceneSound') {
        setSceneSound(msg.scene, msg.id);
        break;
      }
      obs.command(msg).then((err) => {
        if (err) reply({ t: 'toast', msg: 'OBS: ' + err, err: true });
      });
      break;
    case 'play':
    case 'release':
    case 'stop':
      if (typeof msg.id === 'string' && store.getSound(msg.id)) engine({ t: msg.t, id: msg.id, source: 'remote' });
      break;
    case 'stopAll':
      engine({ t: 'stopAll' });
      break;
    case 'master':
      store.updateSettings({ masterVolume: Number(msg.v) });
      break;
    case 'volume':
      if (store.getSound(msg.id)) store.updateSound(msg.id, { volume: Number(msg.v) });
      break;
    default:
      break;
  }
}

// ---- OBS scene sounds ------------------------------------------------------------
// A sound can be attached to an OBS scene (or '*' = any scene): it plays whenever the
// program scene changes to it, whoever switched (OBS, hotkey, phone, a pad).
let padSceneSwitch = null; // {scene, id, at}: a pad just switched the scene itself

function setSceneSound(scene, id) {
  if (typeof scene !== 'string' || !scene) return;
  const map = { ...(store.settings.obs.sceneSounds || {}) };
  if (id && store.getSound(id)) map[scene] = id;
  else delete map[scene];
  store.updateSettings({ obs: { sceneSounds: map } });
}

function onProgramScene(scene) {
  const map = store.settings.obs.sceneSounds || {};
  const id = map[scene] || map['*'];
  if (!id || !store.getSound(id)) return;
  // Don't double-trigger when the pad that switched the scene is the scene's own sound.
  const p = padSceneSwitch;
  if (p && p.scene === scene && p.id === id && Date.now() - p.at < 3000) return;
  engine({ t: 'play', id, source: 'obs' });
}

// ---- window & tray ------------------------------------------------------------
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0b0f17',
    title: 'Soundboard Streaming',
    icon: path.join(ASSETS, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false, // keep the audio engine running while hidden in the tray
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) win.show();
  });
  // Dev aid: SBS_CAPTURE=<png> [SBS_CAPTURE_JS=<js>] saves a screenshot of the window.
  if (!app.isPackaged && process.env.SBS_CAPTURE) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 2500));
      if (process.env.SBS_CAPTURE_JS) await win.webContents.executeJavaScript(process.env.SBS_CAPTURE_JS).catch(() => {});
      await new Promise((r) => setTimeout(r, 2500));
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.SBS_CAPTURE, img.toPNG());
    });
  }
  win.on('close', (e) => {
    if (!quitting && store.settings.closeToTray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(ASSETS, 'tray.png'));
  tray = new Tray(img.isEmpty() ? nativeImage.createFromPath(path.join(ASSETS, 'icon.png')).resize({ width: 16 }) : img);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Buka Soundboard', click: showWindow },
    { label: 'Stop semua sound', click: () => engine({ t: 'stopAll' }) },
    { type: 'separator' },
    { label: 'Keluar', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
  updateTrayTooltip();
}

function updateTrayTooltip() {
  if (!tray || !server) return;
  const st = server.status();
  tray.setToolTip(`Soundboard Streaming\n${st.host}:${st.port} · PIN ${st.pin}\n${st.clients.length} remote terhubung`);
}

// ---- import -------------------------------------------------------------------
function importPaths(paths, bankId) {
  const imported = [];
  const errors = [];
  const walk = (p) => {
    let stat;
    try { stat = fs.statSync(p); } catch { return; }
    if (stat.isDirectory()) {
      for (const f of fs.readdirSync(p).sort()) walk(path.join(p, f));
      return;
    }
    try {
      imported.push(store.importFile(p, bankId).id);
    } catch (e) {
      errors.push(`${path.basename(p)}: ${e.message}`);
    }
  };
  for (const p of paths) walk(p);
  return { imported, errors };
}

function importSamples() {
  const dir = samplesDir();
  if (!fs.existsSync(dir)) return { imported: [], errors: ['Folder contoh tidak ditemukan'] };
  let manifest = {};
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'samples.json'), 'utf8')); } catch { /* optional */ }
  const groups = manifest.banks || [{ name: 'Contoh', files: fs.readdirSync(dir).filter((f) => !f.endsWith('.json') && !f.endsWith('.md')) }];
  const imported = [];
  const errors = [];
  for (const g of groups) {
    const bank = store.addBank(g.name);
    if (g.color) store.updateBank(bank.id, { color: g.color });
    for (const entry of g.files) {
      const item = typeof entry === 'string' ? { file: entry } : entry;
      try {
        const s = store.importFile(path.join(dir, item.file), bank.id, item.name);
        store.updateSound(s.id, { emoji: item.emoji || '', mode: item.mode || s.mode, color: item.color || s.color });
        imported.push(s.id);
      } catch (e) {
        errors.push(`${item.file}: ${e.message}`);
      }
    }
  }
  return { imported, errors };
}

// ---- IPC ----------------------------------------------------------------------
function setupIpc() {
  ipcMain.handle('app:init', () => ({
    library: store.data,
    status: fullStatus(),
    obs: obs.snapshot(),
    version: app.getVersion(),
    dataDir,
  }));

  ipcMain.handle('lib:mutate', (_e, op, ...args) => {
    switch (op) {
      case 'addBank': return store.addBank(...args);
      case 'updateBank': return store.updateBank(...args);
      case 'moveBank': return store.moveBank(...args);
      case 'deleteBank': return store.deleteBank(...args);
      case 'updateSound': return store.updateSound(...args);
      case 'patchSounds': return store.patchSounds(...args);
      case 'moveSound': return store.moveSound(...args);
      case 'deleteSound': return store.deleteSound(...args);
      case 'addPage': return store.addPage(...args);
      case 'updatePage': return store.updatePage(...args);
      case 'movePage': return store.movePage(...args);
      case 'deletePage': return store.deletePage(...args);
      case 'addButton': return store.addButton(...args);
      case 'updateButton': return store.updateButton(...args);
      case 'duplicateButton': return store.duplicateButton(...args);
      case 'moveButton': return store.moveButton(...args);
      case 'deleteButton': return store.deleteButton(...args);
      default: throw new Error('unknown op ' + op);
    }
  });

  ipcMain.handle('sound:read', (_e, id) => {
    const s = store.getSound(id);
    if (!s) return null;
    return fs.promises.readFile(store.soundPath(s));
  });

  ipcMain.handle('import:dialog', async (_e, bankId) => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Import sound',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'webm', 'opus', 'mp4'] }],
    });
    if (res.canceled) return { imported: [], errors: [] };
    return importPaths(res.filePaths, bankId);
  });
  ipcMain.handle('import:paths', (_e, paths, bankId) => importPaths(paths, bankId));
  ipcMain.handle('import:samples', () => importSamples());

  ipcMain.handle('settings:update', (_e, patch) => {
    const conn = (o) => JSON.stringify([o.enabled, o.url, o.password]);
    const before = conn(store.settings.obs);
    const st = store.updateSettings(patch);
    if (patch && 'stopAllHotkey' in patch) registerHotkeys();
    if (conn(st.obs) !== before) obs.reconfigure();
    pushStatus();
    return st;
  });
  ipcMain.handle('pin:regen', () => {
    const pin = store.regeneratePin();
    pushStatus();
    return pin;
  });
  ipcMain.handle('qr', (_e, text) => QRCode.toDataURL(text, { margin: 1, width: 360, color: { dark: '#0b0f17', light: '#ffffff' } }));
  ipcMain.handle('open:dataDir', () => shell.openPath(dataDir));
  ipcMain.handle('open:url', (_e, url) => { if (/^https?:/.test(url)) shell.openExternal(url); });
  ipcMain.handle('adb:launch', (_e, serial) => adb.launchApp(serial));
  ipcMain.handle('obs:refresh', () => obs.refreshAll());
  ipcMain.handle('obs:cmd', (_e, cmd) => obs.command(cmd || {}));
  ipcMain.handle('obs:sources', (_e, scene) => obs.sceneSources(scene));
  ipcMain.handle('deck:down', (_e, id) => deck.down(id));
  ipcMain.handle('deck:up', (_e, id) => deck.up(id));
  ipcMain.handle('obs:sceneSound', (_e, scene, id) => setSceneSound(scene, id));
  ipcMain.handle('hotkeys:suspend', (_e, on) => { if (on) globalShortcut.unregisterAll(); else registerHotkeys(); });

  ipcMain.on('engine:state', (_e, items) => {
    playing = Array.isArray(items) ? items : [];
    server.broadcast({ t: 'playing', items: playing });
    if (store.settings.obs.enabled && store.settings.obs.nowPlayingSource) {
      const last = playing[playing.length - 1];
      const s = last && store.getSound(last.id);
      obs.setNowPlaying(s ? `${s.emoji ? s.emoji + ' ' : ''}${s.name}` : '');
    }
  });
  ipcMain.on('engine:started', (_e, id) => {
    const s = store.getSound(id);
    if (s && s.obsScene && store.settings.obs.enabled) {
      padSceneSwitch = { scene: s.obsScene, id: s.id, at: Date.now() };
      obs.switchScene(s.obsScene);
    }
  });
}

// ---- lifecycle ------------------------------------------------------------------
app.on('second-instance', showWindow);

app.whenReady().then(() => {
  app.setAppUserModelId('com.teknisicilik.soundboard');

  const media = new Set(['media', 'speaker-selection', 'audioCapture']);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(media.has(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => media.has(perm));

  store = new Store(dataDir);
  server = new RemoteServer({
    getSettings: () => store.settings,
    getLibrary: () => store.remoteLibrary(),
    getPlaying: () => playing,
    getObs: () => obs.snapshot(),
    getDeck: () => store.remoteDeck(),
    webDir: path.join(__dirname, '..', 'web'),
    onUpload: (buf, name, bankId) => {
      const s = store.importBuffer(buf, name, bankId);
      send('toast', `Sound "${s.name}" diterima dari HP`);
      return s;
    },
  });
  server.on('command', onRemoteCommand);
  server.on('status', pushStatus);

  adb = new AdbWatcher({
    adbPath: findAdb(app.isPackaged ? process.resourcesPath : null, ROOT),
    getPort: () => store.settings.port,
  });
  adb.on('status', pushStatus);

  obs = new ObsClient(() => store.settings.obs);
  obs.on('status', pushStatus);
  let lastObs = '';
  obs.on('live', (snap) => {
    const json = JSON.stringify(snap);
    if (json === lastObs) return;
    lastObs = json;
    server.broadcast({ t: 'obs', ...snap });
    send('obs:live', snap);
  });
  obs.on('program', onProgramScene);
  deck = new DeckRunner({ store, obs, engine });
  obs.on('notice', (msg) => {
    send('toast', 'OBS: ' + msg);
    server.broadcast({ t: 'toast', msg: 'OBS: ' + msg });
  });

  store.on('changed', (what) => {
    send('lib:changed', store.data);
    if (what === 'deck') {
      server.broadcast({ t: 'deck', ...store.remoteDeck() });
      registerHotkeys();
    } else if (what === 'library') {
      server.broadcast({ t: 'library', ...store.remoteLibrary() });
      registerHotkeys();
    } else {
      server.broadcast({ t: 'master', v: store.settings.masterVolume });
      obs.refreshSnapshot(); // scene sounds live in the settings
    }
  });

  setupIpc();
  createWindow();
  createTray();
  server.start();
  adb.start();
  if (store.settings.obs.enabled) obs.connect();
  registerHotkeys();
  setInterval(() => server.heartbeat(), 10000);
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  try { store.flush(); } catch { /* ignore */ }
  server && server.stop();
  if (adb) {
    adb.stop();
    // Only stop the adb server we shipped; leave a developer's own adb alone.
    if (app.isPackaged && adb.adb.startsWith(process.resourcesPath)) adb.killServer();
  }
  obs && obs.disconnect();
});

app.on('window-all-closed', () => {
  // keep running in the tray
});
