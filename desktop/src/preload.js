'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function on(channel, fn) {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('sb', {
  init: () => ipcRenderer.invoke('app:init'),
  mutate: (op, ...args) => ipcRenderer.invoke('lib:mutate', op, ...args),
  readSound: (id) => ipcRenderer.invoke('sound:read', id),
  importDialog: (bankId) => ipcRenderer.invoke('import:dialog', bankId),
  importPaths: (paths, bankId) => ipcRenderer.invoke('import:paths', paths, bankId),
  importSamples: () => ipcRenderer.invoke('import:samples'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  regeneratePin: () => ipcRenderer.invoke('pin:regen'),
  qr: (text) => ipcRenderer.invoke('qr', text),
  openDataDir: () => ipcRenderer.invoke('open:dataDir'),
  openUrl: (url) => ipcRenderer.invoke('open:url', url),
  adbLaunch: (serial) => ipcRenderer.invoke('adb:launch', serial),
  obsRefresh: () => ipcRenderer.invoke('obs:refresh'),
  obsCmd: (cmd) => ipcRenderer.invoke('obs:cmd', cmd),
  obsSources: (scene) => ipcRenderer.invoke('obs:sources', scene),
  deckDown: (id) => ipcRenderer.invoke('deck:down', id),
  deckUp: (id) => ipcRenderer.invoke('deck:up', id),
  obsSceneSound: (scene, id) => ipcRenderer.invoke('obs:sceneSound', scene, id),
  onObs: (fn) => on('obs:live', fn),
  suspendHotkeys: (on) => ipcRenderer.invoke('hotkeys:suspend', on),
  engineState: (items) => ipcRenderer.send('engine:state', items),
  engineStarted: (id) => ipcRenderer.send('engine:started', id),
  onEngineCmd: (fn) => on('engine:cmd', fn),
  onLibrary: (fn) => on('lib:changed', fn),
  onStatus: (fn) => on('status', fn),
  onToast: (fn) => on('toast', fn),
  onHotkeys: (fn) => on('hotkeys', fn),
});
