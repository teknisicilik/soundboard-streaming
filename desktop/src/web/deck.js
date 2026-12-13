'use strict';
// Deck buttons: shared by the desktop window and the web remote.
// Knows how to label a button, which emoji to show and how it should light up
// from the live state (OBS snapshot + playing sounds).
(function (global) {
  const TYPES = {
    sound: { label: 'Putar sound', icon: '🔊' },
    stopAll: { label: 'Stop semua sound', icon: '⏹️' },
    scene: { label: 'Ganti scene OBS', icon: '🎬', obs: true },
    transition: { label: 'Transisi (studio mode)', icon: '✨', obs: true },
    studio: { label: 'Studio mode', icon: '🎞️', obs: true, toggle: true },
    stream: { label: 'Stream (siaran)', icon: '📡', obs: true, toggle: true },
    record: { label: 'Rekam', icon: '⏺️', obs: true, toggle: true },
    recordPause: { label: 'Jeda / lanjut rekam', icon: '⏸️', obs: true },
    replay: { label: 'Replay buffer', icon: '⏪', obs: true, toggle: true },
    replaySave: { label: 'Simpan replay', icon: '💾', obs: true },
    vcam: { label: 'Virtual camera', icon: '📷', obs: true, toggle: true },
    mute: { label: 'Mute audio OBS', icon: '🎙️', obs: true, toggle: true },
    source: { label: 'Tampil / sembunyi source', icon: '👁️', obs: true, toggle: true },
    delay: { label: 'Tunggu (jeda waktu)', icon: '⏱️' },
    page: { label: 'Buka halaman deck', icon: '📁' },
    sysVolume: { label: 'Volume Windows', icon: '🔉', sys: true },
    sysMute: { label: 'Mute speaker Windows', icon: '🔇', sys: true, toggle: true },
    micMute: { label: 'Mute mic Windows', icon: '🎤', sys: true, toggle: true },
    appVolume: { label: 'Volume aplikasi', icon: '🎚️', sys: true },
    appMute: { label: 'Mute aplikasi', icon: '🔕', sys: true, toggle: true },
    media: { label: 'Tombol media (play/next)', icon: '⏯️', sys: true },
    keys: { label: 'Tekan kombinasi tombol', icon: '⌨️', sys: true },
    open: { label: 'Buka aplikasi / file / link', icon: '🚀', sys: true },
    discordMute: { label: 'Discord: mute mic', icon: '🎙️', discord: true, toggle: true },
    discordDeafen: { label: 'Discord: deafen', icon: '🎧', discord: true, toggle: true },
    discordVolume: { label: 'Discord: volume', icon: '🔊', discord: true },
    discordVoice: { label: 'Discord: masuk / keluar voice', icon: '📞', discord: true },
    discordMsg: { label: 'Discord: kirim pesan (webhook)', icon: '💬', discord: true },
  };
  const MEDIA = { playPause: '⏯️ Play / pause', next: '⏭️ Berikutnya', prev: '⏮️ Sebelumnya', stop: '⏹️ Stop' };
  const VOL_OPS = { set: 'Atur ke', up: 'Naikkan', down: 'Turunkan' };
  const ORDER = Object.keys(TYPES);

  function modeLabels(type) {
    if (type === 'mute') return { toggle: 'Toggle', on: 'Mute', off: 'Unmute' };
    if (type === 'source') return { toggle: 'Toggle', on: 'Tampilkan', off: 'Sembunyikan' };
    if (type === 'discordDeafen') return { toggle: 'Toggle', on: 'Deafen', off: 'Undeafen' };
    if (['sysMute', 'micMute', 'appMute', 'discordMute'].includes(type)) return { toggle: 'Toggle', on: 'Mute', off: 'Unmute' };
    return { toggle: 'Toggle', on: 'Mulai / nyalakan', off: 'Stop / matikan' };
  }

  function soundOf(ctx, id) {
    return (ctx.sounds || []).find((s) => s.id === id);
  }

  function pageOf(ctx, id) {
    return (ctx.pages || []).find((p) => p.id === id);
  }

  function dur(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }

  /** One-line description of an action, for editors and tooltips. */
  function describe(a, ctx) {
    const t = TYPES[a.type] || { label: a.type, icon: '?' };
    const mode = t.toggle && a.mode && a.mode !== 'toggle' ? ' · ' + modeLabels(a.type)[a.mode] : '';
    switch (a.type) {
      case 'sound': {
        const s = soundOf(ctx, a.id);
        return `${t.icon} ${s ? (s.emoji ? s.emoji + ' ' : '') + s.name : '(sound belum dipilih / terhapus)'}`;
      }
      case 'scene': return `${t.icon} Scene: ${a.name || '?'}`;
      case 'mute': return `${t.icon} Mute: ${a.input || '?'}${mode}`;
      case 'source': return `${t.icon} Source: ${a.source || '?'}${a.scene ? ' @ ' + a.scene : ''}${mode}`;
      case 'delay': return `${t.icon} Tunggu ${a.ms || 0} ms`;
      case 'sysVolume':
      case 'appVolume':
      case 'discordVolume': {
        const who = a.type === 'appVolume' ? ` ${a.app || '?'}` : a.type === 'discordVolume' ? (a.target === 'output' ? ' suara orang' : ' mic') : '';
        const v = a.op === 'up' ? '+' + a.value : a.op === 'down' ? '−' + a.value : a.value;
        return `${t.icon} ${t.label}${who}: ${v}${a.op === 'set' || !a.op ? '%' : ''}`;
      }
      case 'appMute': return `${t.icon} Mute ${a.app || '?'}${mode}`;
      case 'media': return `${MEDIA[a.key] || MEDIA.playPause}`;
      case 'keys': return `${t.icon} Tekan ${a.keys || '?'}`;
      case 'open': return `${t.icon} Buka ${a.name || a.target || '?'}`;
      case 'discordVoice': return `${t.icon} ${a.channel ? 'Masuk ' + (a.name || 'voice') : 'Keluar dari voice'}`;
      case 'discordMsg': return `${t.icon} Discord: "${(a.text || '').slice(0, 40)}"`;
      case 'page': {
        const p = pageOf(ctx, a.page);
        return `${t.icon} Halaman: ${p ? p.name : '?'}`;
      }
      default: return `${t.icon} ${t.label}${mode}`;
    }
  }

  function primary(btn) {
    return (btn.actions || []).find((a) => a.type !== 'delay') || null;
  }

  function label(btn, ctx) {
    if (btn.label) return btn.label;
    const a = primary(btn);
    if (!a) return 'Kosong';
    switch (a.type) {
      case 'sound': { const s = soundOf(ctx, a.id); return s ? s.name : 'Sound'; }
      case 'scene': return a.name || 'Scene';
      case 'mute': return a.input || 'Mute';
      case 'source': return a.source || 'Source';
      case 'page': { const p = pageOf(ctx, a.page); return p ? p.name : 'Halaman'; }
      case 'stopAll': return 'STOP';
      case 'stream': return 'Stream';
      case 'record': return 'Rekam';
      case 'replaySave': return 'Simpan replay';
      case 'sysVolume': return a.op === 'up' ? 'Vol +' : a.op === 'down' ? 'Vol −' : 'Vol ' + a.value + '%';
      case 'sysMute': return 'Speaker';
      case 'micMute': return 'Mic';
      case 'appVolume': case 'appMute': return a.app || 'Aplikasi';
      case 'media': return (MEDIA[a.key] || MEDIA.playPause).slice(3);
      case 'keys': return a.keys || 'Tombol';
      case 'open': return a.name || (a.target || 'Buka').replace(/^https?:\/\//, '').split(/[\\/]/).filter(Boolean).pop() || 'Buka';
      case 'discordMute': return 'Mic Discord';
      case 'discordDeafen': return 'Deafen';
      case 'discordVolume': return a.target === 'output' ? 'Suara Discord' : 'Mic Discord';
      case 'discordVoice': return a.channel ? (a.name || 'Voice') : 'Keluar voice';
      case 'discordMsg': return 'Pesan';
      default: return TYPES[a.type] ? TYPES[a.type].label : a.type;
    }
  }

  function emoji(btn, ctx) {
    if (btn.emoji) return btn.emoji;
    const a = primary(btn);
    if (!a) return '➕';
    if (a.type === 'sound') {
      const s = soundOf(ctx, a.id);
      if (s && s.emoji) return s.emoji;
    }
    if (a.type === 'media') return (MEDIA[a.key] || MEDIA.playPause).slice(0, 2);
    if (a.type === 'sysVolume') return a.op === 'up' ? '🔊' : a.op === 'down' ? '🔉' : '🔈';
    return (TYPES[a.type] || {}).icon || '🔘';
  }

  /** How the button lights up: {cls, badge}. */
  function state(btn, ctx) {
    const o = ctx.obs;
    const sys = ctx.sys || {};
    const dc = ctx.discord || {};
    const dcOn = dc.state === 'connected';
    const connected = !!(o && o.state === 'connected');
    const playing = ctx.playing || new Set();
    for (const a of btn.actions || []) {
      switch (a.type) {
        case 'sound':
          if (playing.has(a.id)) return { cls: 'playing', badge: '▶' };
          continue;
        case 'scene':
          if (!connected) break;
          if (o.program === a.name) return { cls: 'live', badge: 'TAYANG' };
          if (o.studio && o.preview === a.name) return { cls: 'green', badge: 'PREVIEW' };
          return { cls: '', badge: '' };
        case 'stream':
          if (!connected) break;
          if (o.stream.reconnecting) return { cls: 'amber', badge: 'RECONNECT' };
          return o.stream.active ? { cls: 'live', badge: 'LIVE ' + dur(o.stream.time) } : { cls: '', badge: '' };
        case 'record':
        case 'recordPause':
          if (!connected) break;
          if (o.record.active && o.record.paused) return { cls: 'amber', badge: 'JEDA ' + dur(o.record.time) };
          return o.record.active ? { cls: 'live', badge: 'REC ' + dur(o.record.time) } : { cls: '', badge: '' };
        case 'replay':
        case 'replaySave':
          if (!connected) break;
          return o.replay.active ? { cls: 'green', badge: 'ON' } : { cls: '', badge: '' };
        case 'vcam':
          if (!connected) break;
          return o.vcam.active ? { cls: 'green', badge: 'ON' } : { cls: '', badge: '' };
        case 'studio':
        case 'transition':
          if (!connected) break;
          return o.studio ? { cls: a.type === 'studio' ? 'green' : '', badge: a.type === 'transition' && o.preview ? '➜ ' + o.preview : 'ON' } : { cls: '', badge: '' };
        case 'mute': {
          if (!connected) break;
          const i = o.inputs.find((x) => x.name === a.input);
          if (!i) return { cls: 'dim', badge: 'tidak ada' };
          return i.muted ? { cls: 'live', badge: 'MUTE' } : { cls: '', badge: '' };
        }
        case 'source': {
          if (!connected) break;
          if (a.scene && a.scene !== o.program) return { cls: '', badge: '' };
          const it = o.items.find((x) => x.name === a.source);
          if (!it) return { cls: '', badge: '' };
          return it.enabled ? { cls: '', badge: '' } : { cls: 'dim', badge: 'TERSEMBUNYI' };
        }
        case 'sysMute':
          if (sys.volume == null) continue;
          return sys.muted ? { cls: 'live', badge: 'MUTE' } : { cls: '', badge: sys.volume + '%' };
        case 'sysVolume':
          if (sys.volume == null) continue;
          return sys.muted ? { cls: 'dim', badge: 'MUTE' } : { cls: '', badge: sys.volume + '%' };
        case 'micMute':
          if (sys.micVolume == null) return { cls: 'dim', badge: 'tidak ada mic' };
          return sys.micMuted ? { cls: 'live', badge: 'MIC MUTE' } : { cls: 'green', badge: 'MIC ON' };
        case 'discordMute':
          if (!dcOn) return { cls: 'nobs', badge: '', off: 'Discord belum terhubung' };
          return dc.mute || dc.deaf ? { cls: 'live', badge: 'MUTE' } : { cls: 'green', badge: 'ON' };
        case 'discordDeafen':
          if (!dcOn) return { cls: 'nobs', badge: '', off: 'Discord belum terhubung' };
          return dc.deaf ? { cls: 'live', badge: 'DEAFEN' } : { cls: '', badge: '' };
        case 'discordVolume':
          if (!dcOn) return { cls: 'nobs', badge: '', off: 'Discord belum terhubung' };
          return { cls: '', badge: Math.round(a.target === 'output' ? dc.outputVolume : dc.inputVolume) + '%' };
        case 'discordVoice':
          if (!dcOn) return { cls: 'nobs', badge: '', off: 'Discord belum terhubung' };
          if (!a.channel) return dc.channel ? { cls: '', badge: '' } : { cls: 'dim', badge: '' };
          return dc.channel && dc.channel.id === a.channel ? { cls: 'green', badge: 'DI VOICE' } : { cls: '', badge: '' };
        case 'discordMsg':
          if (dc.webhook === false) return { cls: 'nobs', badge: '', off: 'Webhook Discord belum diisi' };
          continue;
        default:
          continue;
      }
      // OBS action while OBS is offline
      return { cls: 'nobs', badge: '', off: 'OBS belum terhubung' };
    }
    return { cls: '', badge: '' };
  }

  /** Ask before running? Stopping/starting a live stream by accident is costly. */
  function needsConfirm(btn, ctx) {
    const o = ctx.obs;
    for (const a of btn.actions || []) {
      if (a.type === 'stream') return a.mode === 'on' ? 'Mulai STREAMING?' : a.mode === 'off' ? 'Hentikan STREAMING?' : (o && o.stream.active ? 'Hentikan STREAMING?' : 'Mulai STREAMING?');
      if (a.type === 'record' && a.mode !== 'on' && o && o.record.active) return 'Hentikan REKAMAN?';
    }
    return '';
  }

  function pageJump(btn) {
    const a = (btn.actions || []).find((x) => x.type === 'page');
    return a ? a.page : '';
  }

  function make(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /** Builds the button element (no event handlers). */
  function render(btn, ctx) {
    const node = make('div', 'dk-btn');
    node.dataset.id = btn.id;
    node.append(make('div', 'dk-badge'), make('div', 'dk-emoji'), make('div', 'dk-label'));
    update(node, btn, ctx);
    return node;
  }

  function update(node, btn, ctx) {
    const st = state(btn, ctx);
    node.style.setProperty('--c', btn.color || '#334155');
    node.className = 'dk-btn' + (st.cls ? ' ' + st.cls : '') + (node.classList.contains('down') ? ' down' : '');
    node.title = ((btn.actions || []).map((a) => describe(a, ctx)).join('\n') || 'Belum ada aksi') + (st.off ? '\n\n⚠ ' + st.off : '');
    const badge = node.querySelector('.dk-badge');
    badge.textContent = st.badge;
    badge.hidden = !st.badge;
    node.querySelector('.dk-emoji').textContent = emoji(btn, ctx);
    node.querySelector('.dk-label').textContent = label(btn, ctx);
  }

  global.SBDeck = { TYPES, ORDER, MEDIA, VOL_OPS, modeLabels, describe, label, emoji, state, needsConfirm, pageJump, render, update };
})(typeof window !== 'undefined' ? window : globalThis);
