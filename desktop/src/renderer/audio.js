'use strict';
/* global window */
// Audio engine. Every sound is decoded once and kept in RAM, then played on up to
// two outputs at the same time: "Monitor" (what you hear) and "Stream" (a device
// OBS/Discord listens to, e.g. VB-Cable). Each output is its own AudioContext
// bound to a device with setSinkId.

(function () {
  const STOP_FADE = 0.025;
  const MAX_VOICES_PER_SOUND = 8;
  const TARGET_RMS = Math.pow(10, -18 / 20);

  function analyzeLoudness(buffer) {
    // Gated RMS over 50 ms blocks (ignores near-silence), capped so the peak stays below 0 dBFS.
    const block = Math.max(1, Math.floor(buffer.sampleRate * 0.05));
    const chans = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
    const n = buffer.length;
    let peak = 0;
    let gatedSum = 0;
    let gatedBlocks = 0;
    const gate = Math.pow(10, -50 / 20);
    for (let start = 0; start < n; start += block) {
      const end = Math.min(n, start + block);
      let sum = 0;
      let count = 0;
      for (let i = start; i < end; i += 2) {
        let v = 0;
        for (const ch of chans) {
          const s = ch[i];
          v += s;
          const a = s < 0 ? -s : s;
          if (a > peak) peak = a;
        }
        v /= chans.length;
        sum += v * v;
        count++;
      }
      const rms = Math.sqrt(sum / Math.max(1, count));
      if (rms > gate) {
        gatedSum += rms * rms;
        gatedBlocks++;
      }
    }
    if (!gatedBlocks || peak === 0) return 1;
    const rms = Math.sqrt(gatedSum / gatedBlocks);
    let gain = TARGET_RMS / rms;
    gain = Math.min(gain, 0.98 / peak);
    return Math.min(4, Math.max(0.1, gain));
  }

  class Output {
    constructor(name) {
      this.name = name;
      this.ctx = null;
      this.master = null;
      this.deviceId = null;
      this.error = '';
      this.micSource = null;
      this.micGain = null;
      this.micStream = null;
    }

    async ensure(deviceId) {
      if (!this.ctx) {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
        this.deviceId = 'default';
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      const want = deviceId || 'default';
      if (want !== this.deviceId) {
        try {
          await this.ctx.setSinkId(want === 'default' ? '' : want);
          this.deviceId = want;
          this.error = '';
        } catch (e) {
          this.error = 'Device tidak tersedia, memakai default';
          try { await this.ctx.setSinkId(''); } catch { /* ignore */ }
          this.deviceId = 'default';
        }
      }
      return this;
    }

    async close() {
      this.stopMic();
      if (this.ctx) {
        try { await this.ctx.close(); } catch { /* ignore */ }
      }
      this.ctx = null;
      this.master = null;
      this.deviceId = null;
    }

    setVolume(v) {
      if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015);
    }

    async startMic(deviceId, volume) {
      if (!this.ctx) return;
      if (this.micStream && this.micDevice === deviceId) {
        this.micGain.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.02);
        return;
      }
      this.stopMic();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      this.micStream = stream;
      this.micDevice = deviceId;
      this.micSource = this.ctx.createMediaStreamSource(stream);
      this.micGain = this.ctx.createGain();
      this.micGain.gain.value = volume;
      // Mic bypasses the soundboard master volume.
      this.micSource.connect(this.micGain).connect(this.ctx.destination);
    }

    stopMic() {
      if (this.micStream) this.micStream.getTracks().forEach((t) => t.stop());
      try { this.micSource && this.micSource.disconnect(); } catch { /* ignore */ }
      this.micStream = null;
      this.micSource = null;
      this.micGain = null;
      this.micDevice = null;
    }
  }

  class AudioEngine {
    constructor({ readSound, onState, onStarted, onAnalyzed }) {
      this.readSound = readSound;
      this.onState = onState;
      this.onStarted = onStarted;
      this.onAnalyzed = onAnalyzed;
      this.monitor = new Output('monitor');
      this.stream = new Output('stream');
      this.settings = null;
      this.sounds = new Map();
      this.buffers = new Map();
      this.loading = new Map();
      this.voices = new Map(); // soundId -> [voice]
      this.decodeCtx = new OfflineAudioContext(2, 1, 48000);
      this.micError = '';
      this._tick = setInterval(() => { if (this.voices.size) this._emit(); }, 1000);
    }

    // ---- configuration -------------------------------------------------------
    async configure(settings) {
      this.settings = settings;
      const mon = settings.monitor;
      const str = settings.stream;
      if (mon.enabled) await this.monitor.ensure(mon.deviceId);
      else await this.monitor.close();
      const streamDev = str.deviceId || 'default';
      const sameAsMonitor = mon.enabled && streamDev === (mon.deviceId || 'default');
      this.streamDuplicate = str.enabled && sameAsMonitor;
      if (str.enabled && !sameAsMonitor) await this.stream.ensure(streamDev);
      else await this.stream.close();
      this.applyVolumes();
      await this._configureMic();
    }

    async _configureMic() {
      const mic = this.settings.mic;
      this.micError = '';
      const target = this.stream.ctx ? this.stream : null;
      if (!mic.enabled || !target) {
        this.stream.stopMic();
        if (mic.enabled && !target) this.micError = 'Aktifkan output Stream (device berbeda dari Monitor) untuk mic passthrough';
        return;
      }
      try {
        await target.startMic(mic.deviceId, mic.volume);
      } catch (e) {
        this.micError = 'Mic gagal dibuka: ' + e.message;
      }
    }

    applyVolumes() {
      if (!this.settings) return;
      const m = this.settings.masterVolume;
      this.monitor.setVolume(m * this.settings.monitor.volume);
      this.stream.setVolume(m * this.settings.stream.volume);
      if (this.stream.micGain) this.stream.micGain.gain.setTargetAtTime(this.settings.mic.volume, this.stream.ctx.currentTime, 0.02);
    }

    outputs() {
      return [this.monitor, this.stream].filter((o) => o.ctx);
    }

    status() {
      return {
        monitor: { active: !!this.monitor.ctx, error: this.monitor.error },
        stream: { active: !!this.stream.ctx, error: this.stream.error, duplicate: this.streamDuplicate },
        micError: this.micError,
      };
    }

    // ---- library ---------------------------------------------------------------
    setLibrary(sounds) {
      const ids = new Set();
      for (const s of sounds) {
        ids.add(s.id);
        this.sounds.set(s.id, s);
      }
      for (const id of [...this.sounds.keys()]) {
        if (!ids.has(id)) {
          this.stop(id, true);
          this.sounds.delete(id);
          this.buffers.delete(id);
        }
      }
      // Pre-decode everything so the first press is instant.
      for (const s of sounds) this.load(s.id).catch(() => {});
    }

    load(id) {
      if (this.buffers.has(id)) return Promise.resolve(this.buffers.get(id));
      if (this.loading.has(id)) return this.loading.get(id);
      const p = (async () => {
        const bytes = await this.readSound(id);
        if (!bytes) throw new Error('file hilang');
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const buffer = await this.decodeCtx.decodeAudioData(ab);
        this.buffers.set(id, buffer);
        const s = this.sounds.get(id);
        if (s && (s.gain == null || !s.duration)) {
          this.onAnalyzed(id, {
            gain: s.gain == null ? analyzeLoudness(buffer) : s.gain,
            duration: buffer.duration,
          });
        }
        return buffer;
      })();
      this.loading.set(id, p);
      p.catch(() => {}).finally(() => this.loading.delete(id));
      return p;
    }

    // ---- playback --------------------------------------------------------------
    isPlaying(id) {
      return (this.voices.get(id) || []).length > 0;
    }

    async press(id) {
      const s = this.sounds.get(id);
      if (!s) return;
      switch (s.mode) {
        case 'toggle':
        case 'loop':
          if (this.isPlaying(id)) return this.stop(id);
          return this._start(s, s.mode === 'loop');
        case 'restart':
          this.stop(id, true);
          return this._start(s, false);
        case 'hold':
          if (this.isPlaying(id)) this.stop(id, true);
          return this._start(s, false);
        case 'overlap':
        default:
          return this._start(s, false);
      }
    }

    release(id) {
      const s = this.sounds.get(id);
      if (s && s.mode === 'hold') this.stop(id);
    }

    async _start(s, loop) {
      let buffer;
      try {
        buffer = await this.load(s.id);
      } catch {
        return;
      }
      const outs = this.outputs();
      if (!outs.length) return;
      const list = this.voices.get(s.id) || [];
      while (list.length >= MAX_VOICES_PER_SOUND) this._stopVoice(list.shift(), true);

      const start = Math.min(s.trimStart || 0, Math.max(0, buffer.duration - 0.01));
      const end = s.trimEnd > start ? Math.min(s.trimEnd, buffer.duration) : buffer.duration;
      const dur = Math.max(0.01, end - start);
      const level = (s.volume ?? 1) * (this.settings.normalize ? (s.gain ?? 1) : 1);
      const fadeIn = Math.min(s.fadeIn || 0, dur / 2);
      const fadeOut = Math.min(s.fadeOut || 0, dur / 2);

      const voice = { soundId: s.id, nodes: [], loop, dur, level, fadeOut, done: false, startedAt: 0, ctx: outs[0].ctx };
      for (const out of outs) {
        const ctx = out.ctx;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const g = ctx.createGain();
        src.connect(g).connect(out.master);
        const t0 = ctx.currentTime + 0.005;
        if (fadeIn > 0) {
          g.gain.setValueAtTime(0, t0);
          g.gain.linearRampToValueAtTime(level, t0 + fadeIn);
        } else {
          g.gain.setValueAtTime(level, t0);
        }
        if (loop) {
          src.loop = true;
          src.loopStart = start;
          src.loopEnd = end;
          src.start(t0, start);
        } else {
          if (fadeOut > 0) {
            g.gain.setValueAtTime(level, t0 + dur - fadeOut);
            g.gain.linearRampToValueAtTime(0, t0 + dur);
          }
          src.start(t0, start, dur);
        }
        if (out === outs[0]) voice.startedAt = t0;
        voice.nodes.push({ src, g, ctx });
      }
      voice.nodes[0].src.onended = () => this._finish(voice);
      list.push(voice);
      this.voices.set(s.id, list);
      this.onStarted(s.id);
      this._emit();
    }

    _finish(voice) {
      if (voice.done) return;
      voice.done = true;
      const list = this.voices.get(voice.soundId);
      if (list) {
        const i = list.indexOf(voice);
        if (i >= 0) list.splice(i, 1);
        if (!list.length) this.voices.delete(voice.soundId);
      }
      for (const n of voice.nodes) {
        try { n.g.disconnect(); } catch { /* ignore */ }
      }
      this._emit();
    }

    _stopVoice(voice, quick) {
      if (voice.done) return;
      const fade = quick ? STOP_FADE : Math.max(STOP_FADE, voice.fadeOut || 0);
      for (const { src, g, ctx } of voice.nodes) {
        const t = ctx.currentTime;
        try {
          g.gain.cancelScheduledValues(t);
          g.gain.setValueAtTime(g.gain.value, t);
          g.gain.linearRampToValueAtTime(0, t + fade);
          src.stop(t + fade + 0.01);
        } catch { /* already stopped */ }
      }
      // Remove from the "playing" list right away so the UI reacts instantly.
      const list = this.voices.get(voice.soundId);
      if (list) {
        const i = list.indexOf(voice);
        if (i >= 0) list.splice(i, 1);
        if (!list.length) this.voices.delete(voice.soundId);
      }
      voice.done = true;
      setTimeout(() => {
        for (const n of voice.nodes) {
          try { n.g.disconnect(); } catch { /* ignore */ }
        }
      }, (fade + 0.1) * 1000);
    }

    stop(id, quick) {
      const list = this.voices.get(id);
      if (!list) return;
      for (const v of [...list]) this._stopVoice(v, quick);
      this.voices.delete(id);
      this._emit();
    }

    stopAll() {
      for (const id of [...this.voices.keys()]) this.stop(id, true);
      this._emit();
    }

    progress(id) {
      const list = this.voices.get(id);
      if (!list || !list.length) return null;
      const v = list[list.length - 1];
      let pos = v.ctx.currentTime - v.startedAt;
      if (v.loop) pos %= v.dur;
      return { pos: Math.max(0, Math.min(v.dur, pos)), dur: v.dur, loop: v.loop };
    }

    playingList() {
      const items = [];
      for (const id of this.voices.keys()) {
        const p = this.progress(id);
        if (p) items.push({ id, pos: +p.pos.toFixed(3), dur: +p.dur.toFixed(3), loop: p.loop });
      }
      return items;
    }

    _emit() {
      this.onState(this.playingList());
    }
  }

  window.AudioEngine = AudioEngine;
})();
