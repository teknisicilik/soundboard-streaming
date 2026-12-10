'use strict';
// obs-websocket v5 client. Besides the per-pad scene switch and the "now playing"
// text it keeps a live picture of OBS (scenes, outputs, audio inputs, sources of
// the program scene, stats) so the phone can act as an OBS remote.

const crypto = require('crypto');
const WebSocket = require('ws');
const { EventEmitter } = require('events');

function sha256b64(s) {
  return crypto.createHash('sha256').update(s).digest('base64');
}

// Event subscriptions: Scenes | Inputs | Transitions | Outputs | SceneItems | Ui
const EVENTS = (1 << 2) | (1 << 3) | (1 << 4) | (1 << 6) | (1 << 7) | (1 << 10);

function emptyLive() {
  return {
    scenes: [],          // display order (top of the OBS list first)
    program: '',
    preview: '',
    studio: false,
    stream: { active: false, reconnecting: false, time: 0, kbps: 0, dropped: 0 },
    record: { active: false, paused: false, time: 0 },
    replay: { available: false, active: false },
    vcam: { available: false, active: false },
    inputs: [],          // audio inputs: {name, muted, vol (mul 0..1+)}
    items: [],           // sources of the program scene: {id, name, enabled, group}
    stats: { cpu: 0, fps: 0, renderMissed: 0, outputSkipped: 0 },
  };
}

class ObsClient extends EventEmitter {
  constructor(getConfig) {
    super();
    this.getConfig = getConfig;
    this.ws = null;
    this.state = 'off'; // off | connecting | connected | error
    this.error = '';
    this.scenes = [];
    this.textSources = [];
    this.pending = new Map();
    this.reqId = 0;
    this.retryTimer = null;
    this.pollTimer = null;
    this.lastText = null;
    this.live = emptyLive();
    this.lastBytes = null;
    this.liveTimer = null;
  }

  status() {
    return { state: this.state, error: this.error, scenes: this.scenes, textSources: this.textSources };
  }

  /** Snapshot sent to remotes and the desktop OBS panel. */
  snapshot() {
    return {
      enabled: !!this.getConfig().enabled,
      state: this.state,
      error: this.error,
      ...this.live,
      sceneSounds: this.getConfig().sceneSounds || {}, // scene name (or '*') -> sound id
    };
  }

  _set(state, error = '') {
    this.state = state;
    this.error = error;
    this.emit('status');
    this._liveChanged(true);
  }

  // Coalesce bursts of events into one 'live' emit.
  refreshSnapshot() {
    this._liveChanged(true);
  }

  _liveChanged(now) {
    if (now) {
      clearTimeout(this.liveTimer);
      this.liveTimer = null;
      this.emit('live', this.snapshot());
      return;
    }
    if (this.liveTimer) return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      this.emit('live', this.snapshot());
    }, 40);
  }

  reconfigure() {
    this.disconnect();
    if (this.getConfig().enabled) this.connect();
  }

  disconnect() {
    clearTimeout(this.retryTimer);
    clearInterval(this.pollTimer);
    if (this.ws) {
      this.ws.removeAllListeners();
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    for (const p of this.pending.values()) p.reject(new Error('disconnected'));
    this.pending.clear();
    this.live = emptyLive();
    this._set('off');
  }

  connect() {
    const cfg = this.getConfig();
    if (!cfg.enabled) return;
    this._set('connecting');
    let ws;
    try {
      ws = new WebSocket(cfg.url, 'obswebsocket.json', { handshakeTimeout: 4000 });
    } catch (e) {
      return this._fail(e.message);
    }
    this.ws = ws;
    ws.on('message', (raw) => this._onMessage(raw));
    ws.on('error', (e) => this._fail(e.code === 'ECONNREFUSED' ? 'OBS tidak berjalan / WebSocket server OBS mati' : e.message));
    ws.on('close', (code, reason) => {
      if (code === 4009) this._fail('Password OBS salah');
      else if (this.state === 'connected' || this.state === 'connecting') this._fail(String(reason || 'Koneksi OBS terputus'));
    });
  }

  _fail(msg) {
    clearInterval(this.pollTimer);
    if (this.ws) {
      this.ws.removeAllListeners();
      try { this.ws.terminate(); } catch { /* ignore */ }
      this.ws = null;
    }
    for (const p of this.pending.values()) p.reject(new Error('disconnected'));
    this.pending.clear();
    this.live = emptyLive();
    this._set('error', msg);
    clearTimeout(this.retryTimer);
    if (this.getConfig().enabled) this.retryTimer = setTimeout(() => this.connect(), 5000);
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const { op, d } = msg;
    if (op === 0) { // Hello
      const identify = { rpcVersion: 1, eventSubscriptions: EVENTS };
      if (d.authentication) {
        const secret = sha256b64((this.getConfig().password || '') + d.authentication.salt);
        identify.authentication = sha256b64(secret + d.authentication.challenge);
      }
      this.ws.send(JSON.stringify({ op: 1, d: identify }));
    } else if (op === 2) { // Identified
      this._set('connected');
      this.refreshAll();
      clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => this._poll(), 1000);
    } else if (op === 5) { // Event
      this._onEvent(d.eventType, d.eventData || {});
    } else if (op === 7) { // RequestResponse
      const p = this.pending.get(d.requestId);
      if (!p) return;
      this.pending.delete(d.requestId);
      if (d.requestStatus && d.requestStatus.result) p.resolve(d.responseData || {});
      else p.reject(new Error((d.requestStatus && d.requestStatus.comment) || 'OBS request gagal'));
    }
  }

  _onEvent(type, e) {
    const L = this.live;
    switch (type) {
      case 'CurrentProgramSceneChanged':
        if (e.sceneName !== L.program) this.emit('program', e.sceneName);
        L.program = e.sceneName;
        this.refreshItems();
        break;
      case 'CurrentPreviewSceneChanged':
        L.preview = e.sceneName;
        break;
      case 'StudioModeStateChanged':
        L.studio = !!e.studioModeEnabled;
        if (L.studio) this.request('GetCurrentPreviewScene').then((r) => { L.preview = r.currentPreviewSceneName || r.sceneName || ''; this._liveChanged(); }).catch(() => {});
        break;
      case 'SceneListChanged':
      case 'SceneCreated':
      case 'SceneRemoved':
      case 'SceneNameChanged':
        this.refreshLists();
        return;
      case 'InputCreated':
      case 'InputRemoved':
      case 'InputNameChanged':
        this.refreshLists();
        this.refreshItems();
        return;
      case 'InputMuteStateChanged': {
        const i = L.inputs.find((x) => x.name === e.inputName);
        if (i) i.muted = !!e.inputMuted;
        break;
      }
      case 'InputVolumeChanged': {
        const i = L.inputs.find((x) => x.name === e.inputName);
        if (i) i.vol = e.inputVolumeMul;
        break;
      }
      case 'StreamStateChanged':
        L.stream.active = !!e.outputActive;
        L.stream.reconnecting = e.outputState === 'OBS_WEBSOCKET_OUTPUT_RECONNECTING';
        if (!L.stream.active) { L.stream.time = 0; L.stream.kbps = 0; this.lastBytes = null; }
        break;
      case 'RecordStateChanged':
        L.record.active = !!e.outputActive;
        if (e.outputState === 'OBS_WEBSOCKET_OUTPUT_PAUSED') L.record.paused = true;
        else if (e.outputState === 'OBS_WEBSOCKET_OUTPUT_RESUMED' || e.outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED') L.record.paused = false;
        if (!L.record.active) { L.record.paused = false; L.record.time = 0; }
        break;
      case 'ReplayBufferStateChanged':
        L.replay.active = !!e.outputActive;
        break;
      case 'ReplayBufferSaved':
        this.emit('notice', 'Replay disimpan');
        break;
      case 'VirtualcamStateChanged':
        L.vcam.active = !!e.outputActive;
        break;
      case 'SceneItemEnableStateChanged':
        if (e.sceneName === L.program) {
          const it = L.items.find((x) => x.id === e.sceneItemId);
          if (it) it.enabled = !!e.sceneItemEnabled;
        }
        break;
      case 'SceneItemCreated':
      case 'SceneItemRemoved':
      case 'SceneItemListReindexed':
        if (e.sceneName === L.program) this.refreshItems();
        return;
      default:
        return;
    }
    this._liveChanged();
  }

  request(requestType, requestData) {
    if (!this.ws || this.state !== 'connected') return Promise.reject(new Error('OBS belum terhubung'));
    const requestId = String(++this.reqId);
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
      setTimeout(() => {
        if (this.pending.delete(requestId)) reject(new Error('OBS timeout'));
      }, 4000);
    });
  }

  async refreshAll() {
    await this.refreshLists();
    await Promise.all([this.refreshOutputs(), this.refreshItems()]);
  }

  async refreshLists() {
    try {
      const sl = await this.request('GetSceneList');
      this.scenes = (sl.scenes || []).slice().sort((a, b) => b.sceneIndex - a.sceneIndex).map((s) => s.sceneName);
      this.live.scenes = this.scenes;
      this.live.program = sl.currentProgramSceneName || this.live.program;
      this.live.preview = sl.currentPreviewSceneName || '';
      const il = await this.request('GetInputList');
      const inputs = il.inputs || [];
      this.textSources = inputs.filter((i) => /text/i.test(i.inputKind || '')).map((i) => i.inputName);
      // Audio inputs are the ones that answer GetInputMute.
      const audio = await Promise.all(inputs.map(async (i) => {
        try {
          const m = await this.request('GetInputMute', { inputName: i.inputName });
          const v = await this.request('GetInputVolume', { inputName: i.inputName }).catch(() => ({ inputVolumeMul: 1 }));
          return { name: i.inputName, muted: !!m.inputMuted, vol: v.inputVolumeMul };
        } catch {
          return null;
        }
      }));
      this.live.inputs = audio.filter(Boolean);
      this.emit('status');
      this._liveChanged();
    } catch { /* ignore */ }
  }

  async refreshItems() {
    const scene = this.live.program;
    if (!scene) return;
    try {
      const r = await this.request('GetSceneItemList', { sceneName: scene });
      if (scene !== this.live.program) return;
      this.live.items = (r.sceneItems || [])
        .slice()
        .sort((a, b) => b.sceneItemIndex - a.sceneItemIndex)
        .map((i) => ({ id: i.sceneItemId, name: i.sourceName, enabled: !!i.sceneItemEnabled, group: !!i.isGroup }));
      this._liveChanged();
    } catch { /* ignore */ }
  }

  async refreshOutputs() {
    const L = this.live;
    const [studio, stream, record, replay, vcam] = await Promise.all([
      this.request('GetStudioModeEnabled').catch(() => null),
      this.request('GetStreamStatus').catch(() => null),
      this.request('GetRecordStatus').catch(() => null),
      this.request('GetReplayBufferStatus').catch(() => null),
      this.request('GetVirtualCamStatus').catch(() => null),
    ]);
    if (studio) L.studio = !!studio.studioModeEnabled;
    if (stream) this._applyStream(stream);
    if (record) this._applyRecord(record);
    L.replay = { available: !!replay, active: !!(replay && replay.outputActive) };
    L.vcam = { available: !!vcam, active: !!(vcam && vcam.outputActive) };
    this._liveChanged();
  }

  _applyStream(s) {
    const st = this.live.stream;
    st.active = !!s.outputActive;
    st.reconnecting = !!s.outputReconnecting;
    st.time = Math.round((s.outputDuration || 0) / 1000);
    st.dropped = s.outputTotalFrames ? s.outputSkippedFrames / s.outputTotalFrames : 0;
    const now = Date.now();
    if (st.active && this.lastBytes && s.outputBytes >= this.lastBytes.bytes) {
      const dt = (now - this.lastBytes.at) / 1000;
      if (dt > 0.2) st.kbps = Math.round(((s.outputBytes - this.lastBytes.bytes) * 8) / 1000 / dt);
    }
    this.lastBytes = st.active ? { bytes: s.outputBytes || 0, at: now } : null;
    if (!st.active) st.kbps = 0;
  }

  _applyRecord(r) {
    const rec = this.live.record;
    rec.active = !!r.outputActive;
    rec.paused = !!r.outputPaused;
    rec.time = Math.round((r.outputDuration || 0) / 1000);
  }

  async _poll() {
    if (this.state !== 'connected') return;
    this.pollN = (this.pollN || 0) + 1;
    const L = this.live;
    const [stream, record, stats] = await Promise.all([
      this.request('GetStreamStatus').catch(() => null),
      this.request('GetRecordStatus').catch(() => null),
      this.pollN % 2 ? this.request('GetStats').catch(() => null) : null,
    ]);
    if (stream) this._applyStream(stream);
    if (record) this._applyRecord(record);
    if (stats) {
      L.stats = {
        cpu: Math.round((stats.cpuUsage || 0) * 10) / 10,
        fps: Math.round((stats.activeFps || 0) * 10) / 10,
        renderMissed: stats.renderSkippedFrames || 0,
        outputSkipped: stats.outputSkippedFrames || 0,
      };
    }
    this._liveChanged();
  }

  // ---- actions ------------------------------------------------------------
  /** Runs a remote/desktop command. Resolves to an error message or ''. */
  async command(c) {
    const L = this.live;
    // on: true/false = set that state (no-op when already there), undefined = toggle.
    const toggle = async (on, start, stop, cur) => {
      const want = on === undefined ? !cur : !!on;
      if (want === !!cur) return;
      await this.request(want ? start : stop);
    };
    try {
      switch (c.a) {
        case 'scene':
          if (L.studio && c.preview) await this.request('SetCurrentPreviewScene', { sceneName: c.name });
          else await this.request('SetCurrentProgramScene', { sceneName: c.name });
          break;
        case 'transition':
          await this.request('TriggerStudioModeTransition');
          break;
        case 'studio':
          await this.request('SetStudioModeEnabled', { studioModeEnabled: c.on === undefined ? !L.studio : !!c.on });
          break;
        case 'stream':
          await toggle(c.on, 'StartStream', 'StopStream', L.stream.active);
          break;
        case 'record':
          await toggle(c.on, 'StartRecord', 'StopRecord', L.record.active);
          break;
        case 'recordPause':
          await this.request(L.record.paused ? 'ResumeRecord' : 'PauseRecord');
          break;
        case 'replay':
          await toggle(c.on, 'StartReplayBuffer', 'StopReplayBuffer', L.replay.active);
          break;
        case 'replaySave':
          await this.request('SaveReplayBuffer');
          break;
        case 'vcam':
          await toggle(c.on, 'StartVirtualCam', 'StopVirtualCam', L.vcam.active);
          break;
        case 'mute': {
          const i = L.inputs.find((x) => x.name === c.name);
          const muted = c.on === undefined ? !(i && i.muted) : !!c.on;
          await this.request('SetInputMute', { inputName: c.name, inputMuted: muted });
          if (i) { i.muted = muted; this._liveChanged(); }
          break;
        }
        case 'volume': {
          const v = Math.max(0, Math.min(1, Number(c.v) || 0));
          await this.request('SetInputVolume', { inputName: c.name, inputVolumeMul: v });
          const i = L.inputs.find((x) => x.name === c.name);
          if (i) i.vol = v;
          break;
        }
        case 'item': {
          const it = L.items.find((x) => x.id === Number(c.id));
          const on = c.on === undefined ? !(it && it.enabled) : !!c.on;
          await this.request('SetSceneItemEnabled', { sceneName: L.program, sceneItemId: Number(c.id), sceneItemEnabled: on });
          if (it) { it.enabled = on; this._liveChanged(); }
          break;
        }
        case 'itemByName': {
          // Deck buttons store scene + source names (ids differ per scene).
          const sceneName = c.scene || L.program;
          const { sceneItemId } = await this.request('GetSceneItemId', { sceneName, sourceName: c.source });
          let on = c.on;
          if (on === undefined) {
            const cur = await this.request('GetSceneItemEnabled', { sceneName, sceneItemId });
            on = !cur.sceneItemEnabled;
          }
          await this.request('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled: !!on });
          if (sceneName === L.program) {
            const it = L.items.find((x) => x.id === sceneItemId);
            if (it) { it.enabled = !!on; this._liveChanged(); }
          }
          break;
        }
        case 'refresh':
          await this.refreshAll();
          break;
        default:
          return 'Perintah OBS tidak dikenal';
      }
      return '';
    } catch (e) {
      return e.message;
    }
  }

  /** Source names of any scene (for the deck editor). */
  async sceneSources(sceneName) {
    try {
      const r = await this.request('GetSceneItemList', { sceneName: sceneName || this.live.program });
      return (r.sceneItems || []).slice().sort((a, b) => b.sceneItemIndex - a.sceneItemIndex).map((i) => i.sourceName);
    } catch {
      return [];
    }
  }

  async switchScene(sceneName) {
    if (!sceneName) return;
    try { await this.request('SetCurrentProgramScene', { sceneName }); } catch { /* ignore */ }
  }

  async setNowPlaying(text) {
    const src = this.getConfig().nowPlayingSource;
    if (!src || text === this.lastText) return;
    this.lastText = text;
    try { await this.request('SetInputSettings', { inputName: src, inputSettings: { text } }); } catch { /* ignore */ }
  }
}

module.exports = { ObsClient };
