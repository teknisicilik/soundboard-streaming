'use strict';
// Minimal obs-websocket v5 client: switch scene per pad and write a
// "now playing" text into a Text (GDI+) source.

const crypto = require('crypto');
const WebSocket = require('ws');
const { EventEmitter } = require('events');

function sha256b64(s) {
  return crypto.createHash('sha256').update(s).digest('base64');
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
    this.lastText = null;
  }

  status() {
    return { state: this.state, error: this.error, scenes: this.scenes, textSources: this.textSources };
  }

  _set(state, error = '') {
    this.state = state;
    this.error = error;
    this.emit('status');
  }

  reconfigure() {
    this.disconnect();
    if (this.getConfig().enabled) this.connect();
  }

  disconnect() {
    clearTimeout(this.retryTimer);
    if (this.ws) {
      this.ws.removeAllListeners();
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    for (const p of this.pending.values()) p.reject(new Error('disconnected'));
    this.pending.clear();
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
    if (this.ws) {
      this.ws.removeAllListeners();
      try { this.ws.terminate(); } catch { /* ignore */ }
      this.ws = null;
    }
    this._set('error', msg);
    clearTimeout(this.retryTimer);
    if (this.getConfig().enabled) this.retryTimer = setTimeout(() => this.connect(), 5000);
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const { op, d } = msg;
    if (op === 0) { // Hello
      const identify = { rpcVersion: 1, eventSubscriptions: 4 /* Scenes */ };
      if (d.authentication) {
        const secret = sha256b64(this.getConfig().password + d.authentication.salt);
        identify.authentication = sha256b64(secret + d.authentication.challenge);
      }
      this.ws.send(JSON.stringify({ op: 1, d: identify }));
    } else if (op === 2) { // Identified
      this._set('connected');
      this.refreshLists();
    } else if (op === 5) { // Event
      if (/^Scene(Created|Removed|NameChanged)$/.test(d.eventType)) this.refreshLists();
    } else if (op === 7) { // RequestResponse
      const p = this.pending.get(d.requestId);
      if (!p) return;
      this.pending.delete(d.requestId);
      if (d.requestStatus && d.requestStatus.result) p.resolve(d.responseData || {});
      else p.reject(new Error((d.requestStatus && d.requestStatus.comment) || 'OBS request gagal'));
    }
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

  async refreshLists() {
    try {
      const sl = await this.request('GetSceneList');
      this.scenes = (sl.scenes || []).map((s) => s.sceneName).reverse();
      const il = await this.request('GetInputList');
      this.textSources = (il.inputs || [])
        .filter((i) => /text/i.test(i.inputKind || ''))
        .map((i) => i.inputName);
      this.emit('status');
    } catch { /* ignore */ }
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
