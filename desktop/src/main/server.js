'use strict';
// Remote-control server: one HTTP server (web remote + upload) with a WebSocket
// endpoint on the same port, plus a UDP responder so phones can find this PC on
// the LAN. Connections from loopback (USB through `adb reverse`, or this PC) are
// trusted; everything else must present the 6-digit PIN.

const http = require('http');
const dgram = require('dgram');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

const PROTOCOL_VERSION = 1;
const MAX_UPLOAD = 100 * 1024 * 1024;
const DISCOVER_MSG = 'SBS_DISCOVER';

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// LAN IPv4 addresses, best candidates first (real Wi-Fi/Ethernet before virtual adapters).
function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      const virtual = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Docker|Loopback|Tailscale|ZeroTier|Hamachi|vpn/i.test(name);
      let score = virtual ? 0 : 10;
      if (/wi-?fi|wlan|wireless/i.test(name)) score += 3;
      if (/ethernet/i.test(name)) score += 2;
      if (a.address.startsWith('192.168.')) score += 2;
      else if (a.address.startsWith('10.')) score += 1;
      out.push({ name, address: a.address, score });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

class RemoteServer extends EventEmitter {
  /**
   * @param {object} opts
   * @param {() => object} opts.getSettings
   * @param {() => object} opts.getLibrary
   * @param {() => object} opts.getPlaying
   * @param {string} opts.webDir  folder holding the web remote
   * @param {string} opts.version
   */
  constructor(opts) {
    super();
    this.opts = opts;
    this.clients = new Set();
    this.http = null;
    this.wss = null;
    this.udp = null;
    this.port = 0;
    this.error = '';
  }

  start() {
    const { port, discoveryPort } = this.opts.getSettings();
    this.port = port;
    this.http = http.createServer((req, res) => this._onHttp(req, res));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
    this.http.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname !== '/ws') return socket.destroy();
      this.wss.handleUpgrade(req, socket, head, (ws) => this._onSocket(ws, req));
    });
    this.http.on('error', (err) => {
      this.error = err.code === 'EADDRINUSE' ? `Port ${port} sudah dipakai aplikasi lain` : err.message;
      this.emit('status');
    });
    this.http.listen(port, '0.0.0.0', () => {
      this.error = '';
      this.emit('status');
    });

    this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udp.on('message', (msg, rinfo) => {
      if (msg.toString('utf8').trim() !== DISCOVER_MSG) return;
      const reply = JSON.stringify({
        t: 'sbs',
        name: os.hostname(),
        port: this.port,
        version: PROTOCOL_VERSION,
      });
      this.udp.send(reply, rinfo.port, rinfo.address);
    });
    this.udp.on('error', () => { /* discovery is best effort */ });
    this.udp.bind(discoveryPort, '0.0.0.0');
  }

  stop() {
    for (const ws of this.clients) ws.terminate();
    this.clients.clear();
    try { this.wss && this.wss.close(); } catch { /* ignore */ }
    try { this.http && this.http.close(); } catch { /* ignore */ }
    try { this.udp && this.udp.close(); } catch { /* ignore */ }
  }

  status() {
    const settings = this.opts.getSettings();
    const addrs = lanAddresses();
    const host = (settings.preferredHost && addrs.find((a) => a.address === settings.preferredHost)?.address)
      || addrs[0]?.address || '127.0.0.1';
    return {
      port: this.port,
      host,
      addresses: addrs,
      pin: settings.pin,
      url: `http://${host}:${this.port}/?pin=${settings.pin}`,
      error: this.error,
      clients: [...this.clients].map((c) => ({ name: c.meta.name, kind: c.meta.kind, usb: c.meta.loopback })),
    };
  }

  _authorized(req, pin) {
    const addr = req.socket.remoteAddress;
    if (isLoopback(addr)) return true;
    return String(pin || '') === this.opts.getSettings().pin;
  }

  // ---- HTTP --------------------------------------------------------------
  _onHttp(req, res) {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return this._sendFile(res, path.join(this.opts.webDir, 'remote.html'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/manifest.json') {
      return this._sendFile(res, path.join(this.opts.webDir, 'manifest.json'), 'application/manifest+json');
    }
    if (req.method === 'GET' && url.pathname === '/icon.png') {
      return this._sendFile(res, path.join(this.opts.webDir, 'icon.png'), 'image/png');
    }
    if (req.method === 'GET' && url.pathname === '/deck.js') {
      return this._sendFile(res, path.join(this.opts.webDir, 'deck.js'), 'text/javascript; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/deck.css') {
      return this._sendFile(res, path.join(this.opts.webDir, 'deck.css'), 'text/css; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ t: 'sbs', name: os.hostname(), port: this.port, version: PROTOCOL_VERSION }));
    }
    if (req.method === 'POST' && url.pathname === '/upload') {
      return this._onUpload(req, res, url);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }

  _sendFile(res, file, type) {
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': type });
      res.end(buf);
    });
  }

  _onUpload(req, res, url) {
    const pin = req.headers['x-pin'] || url.searchParams.get('pin');
    const reply = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (!this._authorized(req, pin)) return reply(401, { ok: false, error: 'PIN salah' });
    const name = path.basename(String(url.searchParams.get('name') || req.headers['x-filename'] || 'upload.mp3'));
    const bankId = url.searchParams.get('bank') || '';
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_UPLOAD) {
        aborted = true;
        reply(413, { ok: false, error: 'File terlalu besar (maks 100 MB)' });
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const sound = this.opts.onUpload(Buffer.concat(chunks), name, bankId);
        reply(200, { ok: true, id: sound.id, name: sound.name });
      } catch (e) {
        reply(400, { ok: false, error: e.message });
      }
    });
  }

  // ---- WebSocket ---------------------------------------------------------
  _onSocket(ws, req) {
    ws.meta = {
      authed: false,
      loopback: isLoopback(req.socket.remoteAddress),
      name: 'Remote',
      kind: 'unknown',
      alive: true,
    };
    ws.on('pong', () => { ws.meta.alive = true; });
    const helloTimer = setTimeout(() => { if (!ws.meta.authed) ws.close(4001, 'hello timeout'); }, 5000);

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;

      if (!ws.meta.authed) {
        if (msg.t !== 'hello') return;
        if (!this._authorized(req, msg.pin)) {
          this._send(ws, { t: 'error', code: 'bad_pin', message: 'PIN salah' });
          clearTimeout(helloTimer);
          return setTimeout(() => ws.close(4003, 'bad pin'), 50);
        }
        clearTimeout(helloTimer);
        ws.meta.authed = true;
        ws.meta.name = String(msg.name || 'Remote').slice(0, 40);
        ws.meta.kind = String(msg.client || 'unknown').slice(0, 20);
        this.clients.add(ws);
        this._send(ws, { t: 'welcome', server: os.hostname(), version: PROTOCOL_VERSION, usb: ws.meta.loopback, features: ['obs', 'deck'] });
        this._send(ws, { t: 'library', ...this.opts.getLibrary() });
        this._send(ws, { t: 'playing', items: this.opts.getPlaying() });
        if (this.opts.getObs) this._send(ws, { t: 'obs', ...this.opts.getObs() });
        if (this.opts.getDeck) this._send(ws, { t: 'deck', ...this.opts.getDeck() });
        this.emit('status');
        return;
      }

      if (msg.t === 'ping') return this._send(ws, { t: 'pong', ts: msg.ts });
      this.emit('command', msg, ws.meta, (obj) => this._send(ws, obj));
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (this.clients.delete(ws)) this.emit('status');
    });
    ws.on('error', () => { /* close follows */ });
  }

  heartbeat() {
    for (const ws of this.clients) {
      if (!ws.meta.alive) { ws.terminate(); continue; }
      ws.meta.alive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }

  _send(ws, obj) {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  broadcast(obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.clients) if (ws.readyState === 1) ws.send(s);
  }
}

module.exports = { RemoteServer, lanAddresses, PROTOCOL_VERSION };
