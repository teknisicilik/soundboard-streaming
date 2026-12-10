'use strict';
// USB mode: watch for Android phones over adb and map the phone's localhost:<port>
// to this PC with `adb reverse`, so the app on the phone simply connects to
// 127.0.0.1 — no Wi-Fi needed and latency stays in the low milliseconds.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

function findAdb(resourcesPath, devDir) {
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'adb', 'adb.exe'));
  if (devDir) candidates.push(path.join(devDir, 'vendor', 'adb', 'adb.exe'));
  for (const env of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    if (process.env[env]) candidates.push(path.join(process.env[env], 'platform-tools', 'adb.exe'));
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  }
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch { /* ignore */ }
  }
  return 'adb'; // hope it's on PATH
}

function run(adb, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(adb, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') });
    });
  });
}

class AdbWatcher extends EventEmitter {
  constructor({ adbPath, getPort }) {
    super();
    this.adb = adbPath;
    this.getPort = getPort;
    this.devices = new Map(); // serial -> { serial, state, model, reversed, error }
    this.available = true;
    this.timer = null;
    this.busy = false;
    this.ticks = 0;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 2500);
  }

  stop() {
    clearInterval(this.timer);
  }

  async killServer() {
    await run(this.adb, ['kill-server'], 3000);
  }

  status() {
    return { available: this.available, adb: this.adb, devices: [...this.devices.values()] };
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    this.ticks++;
    try {
      const res = await run(this.adb, ['devices', '-l']);
      if (!res.ok && /ENOENT|not recognized|cannot find/i.test(res.err)) {
        if (this.available) {
          this.available = false;
          this.emit('status');
        }
        return;
      }
      this.available = true;
      const seen = new Set();
      let changed = false;
      for (const line of res.out.split(/\r?\n/).slice(1)) {
        const m = line.trim().match(/^(\S+)\s+(device|unauthorized|offline|authorizing|no permissions)\b(.*)$/);
        if (!m) continue;
        const [, serial, state, rest] = m;
        seen.add(serial);
        const model = (rest.match(/model:(\S+)/) || [])[1] || '';
        let dev = this.devices.get(serial);
        if (!dev) {
          dev = { serial, state, model: model.replace(/_/g, ' '), reversed: false, error: '' };
          this.devices.set(serial, dev);
          changed = true;
        }
        if (dev.state !== state) {
          dev.state = state;
          dev.reversed = false;
          changed = true;
        }
        // Every ~10 s make sure the mapping still exists (an adb server restart drops it).
        if (state === 'device' && dev.reversed && (this.ticks % 4 === 0)) {
          const l = await run(this.adb, ['-s', serial, 'reverse', '--list']);
          if (l.ok && !l.out.includes(`tcp:${this.getPort()}`)) dev.reversed = false;
        }
        if (state === 'device' && !dev.reversed) {
          const port = String(this.getPort());
          const r = await run(this.adb, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`]);
          dev.reversed = r.ok;
          dev.error = r.ok ? '' : r.err.trim().slice(0, 200);
          changed = true;
        }
      }
      for (const serial of [...this.devices.keys()]) {
        if (!seen.has(serial)) {
          this.devices.delete(serial);
          changed = true;
        }
      }
      if (changed) this.emit('status');
    } finally {
      this.busy = false;
    }
  }

  // Re-apply reverse mapping (e.g. after the port changes).
  resetReverse() {
    for (const d of this.devices.values()) d.reversed = false;
    this.tick();
  }

  // Launch the remote app on a connected phone, already set to USB mode.
  async launchApp(serial) {
    return run(this.adb, ['-s', serial, 'shell', 'am', 'start', '-n',
      'com.teknisicilik.soundboard/.MainActivity', '--es', 'mode', 'usb']);
  }
}

module.exports = { AdbWatcher, findAdb };
