'use strict';
// window.sb: the API the renderer uses to talk to the Rust side (src-tauri).
// Same surface as the old Electron preload, on top of Tauri invoke/listen.

(() => {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  function on(event, fn) {
    const off = listen(event, (e) => fn(e.payload));
    return () => off.then((un) => un());
  }

  // Dropped files: no paths in the webview, so read them here and send the bytes.
  // Folders are walked through the (synchronously captured) FileSystem entries.
  function entriesOf(dataTransfer) {
    const items = [...(dataTransfer.items || [])];
    const entries = items.map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
    if (entries.length) return { entries };
    return { files: [...(dataTransfer.files || [])] };
  }

  async function filesFromEntry(entry) {
    if (entry.isFile) return [await new Promise((res, rej) => entry.file(res, rej))];
    if (!entry.isDirectory) return [];
    const reader = entry.createReader();
    const all = [];
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      all.push(...batch);
    }
    all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const out = [];
    for (const e of all) out.push(...(await filesFromEntry(e)));
    return out;
  }

  async function importDropped(captured, bankId) {
    let files = captured.files || [];
    if (captured.entries) {
      files = [];
      for (const e of captured.entries) files.push(...(await filesFromEntry(e)));
    }
    const res = { imported: [], errors: [] };
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const r = await invoke('import_bytes', bytes, {
          headers: { 'x-name': encodeURIComponent(f.name), 'x-bank': encodeURIComponent(bankId || '') },
        });
        res.imported.push(...r.imported);
        res.errors.push(...r.errors);
      } catch (e) {
        res.errors.push(`${f.name}: ${e}`);
      }
    }
    return res;
  }

  window.sb = {
    init: () => invoke('app_init'),
    mutate: (op, ...args) => invoke('lib_mutate', { op, args }),
    readSound: (id) => invoke('sound_read', { id }).then((ab) => new Uint8Array(ab)),
    importDialog: (bankId) => invoke('import_dialog', { bankId: bankId || '' }),
    importPaths: (paths, bankId) => invoke('import_paths', { paths, bankId: bankId || '' }),
    importSamples: () => invoke('import_samples'),
    // Call synchronously inside the drop handler (the DataTransfer empties afterwards).
    captureDrop: (dataTransfer) => entriesOf(dataTransfer),
    importDropped,
    updateSettings: (patch) => invoke('settings_update', { patch }),
    regeneratePin: () => invoke('pin_regen'),
    qr: (text) => invoke('qr', { text }),
    openDataDir: () => invoke('open_data_dir'),
    openUrl: (url) => invoke('open_url', { url }),
    adbLaunch: (serial) => invoke('adb_launch', { serial }),
    obsRefresh: () => invoke('obs_refresh'),
    obsCmd: (cmd) => invoke('obs_cmd', { cmd: cmd || {} }),
    obsSources: (scene) => invoke('obs_sources', { scene: scene || null }),
    deckDown: (id) => invoke('deck_down', { id }),
    deckUp: (id) => invoke('deck_up', { id }),
    obsSceneSound: (scene, id) => invoke('obs_scene_sound', { scene, id: id || null }),
    onObs: (fn) => on('obs:live', fn),
    onSys: (fn) => on('sys:live', fn),
    onDiscord: (fn) => on('discord:live', fn),
    discordAuthorize: () => invoke('discord_authorize'),
    discordChannels: () => invoke('discord_channels'),
    winAudioApps: () => invoke('win_audio_apps'),
    winStartApps: () => invoke('win_start_apps'),
    updateStatus: () => invoke('update_status'),
    updateCheck: () => invoke('update_check'),
    updateInstall: () => invoke('update_install'),
    onUpdate: (fn) => on('update:status', fn),
    pickPath: (kind) => invoke('pick_path', { kind }),
    suspendHotkeys: (on) => invoke('hotkeys_suspend', { on: !!on }),
    engineCmd: (cmd) => invoke('engine_cmd', { cmd }),
    engineMaster: (v) => invoke('engine_master', { v }),
    enginePcm: (id, f32) => invoke('engine_pcm', new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength), { headers: { 'x-sound-id': id } }),
    audioDevices: () => invoke('audio_devices'),
    onEngineState: (fn) => on('engine:state', fn),
    onEngineDecode: (fn) => on('engine:decode', fn),
    onLibrary: (fn) => on('lib:changed', fn),
    onStatus: (fn) => on('status', fn),
    onToast: (fn) => on('toast', fn),
    onHotkeys: (fn) => on('hotkeys', fn),
  };
})();
