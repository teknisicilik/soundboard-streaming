'use strict';
// Runs deck buttons: each button is a list of actions executed in order on the PC
// (sounds through the audio engine, OBS actions through obs-websocket). `page`
// actions only change what the remote shows and are handled there.

const MODE_ON = { on: true, off: false, toggle: undefined };

class DeckRunner {
  /**
   * @param {object} o
   * @param {import('./store').Store} o.store
   * @param {{command: (c: object) => Promise<string>}} o.obs
   * @param {(cmd: object) => void} o.engine   audio engine command sink
   * @param {(msg: string) => void} [o.onError]
   */
  constructor({ store, obs, engine, onError }) {
    this.store = store;
    this.obs = obs;
    this.engine = engine;
    this.onError = onError || (() => {});
    this.held = new Map(); // button id -> sound ids pressed (released on up)
  }

  /** Button pressed. Resolves when every action ran; returns the errors. */
  async down(id) {
    const btn = this.store.getButton(id);
    if (!btn) return ['Tombol tidak ada'];
    const errors = [];
    const sounds = [];
    this.held.set(id, sounds);
    for (const a of btn.actions) {
      const err = await this._run(a, sounds);
      if (err) {
        errors.push(err);
        this.onError(err);
      }
    }
    return errors;
  }

  /** Button released: lets go of "hold" sounds started by it. */
  up(id) {
    const sounds = this.held.get(id) || [];
    this.held.delete(id);
    for (const sid of sounds) this.engine({ t: 'release', id: sid });
  }

  async _run(a, sounds) {
    const obs = (c) => this.obs.command(c).then((e) => (e ? 'OBS: ' + e : ''));
    switch (a.type) {
      case 'sound':
        if (!this.store.getSound(a.id)) return 'Sound sudah dihapus';
        this.engine({ t: 'play', id: a.id, source: 'deck' });
        sounds.push(a.id);
        return '';
      case 'stopAll':
        this.engine({ t: 'stopAll' });
        return '';
      case 'delay':
        await new Promise((r) => setTimeout(r, Math.min(10000, Math.max(0, a.ms || 0))));
        return '';
      case 'scene':
        return obs({ a: 'scene', name: a.name });
      case 'transition':
      case 'recordPause':
      case 'replaySave':
        return obs({ a: a.type });
      case 'studio':
      case 'stream':
      case 'record':
      case 'replay':
      case 'vcam':
        return obs({ a: a.type, on: MODE_ON[a.mode] });
      case 'mute':
        return obs({ a: 'mute', name: a.input, on: MODE_ON[a.mode] });
      case 'source':
        return obs({ a: 'itemByName', scene: a.scene, source: a.source, on: MODE_ON[a.mode] === undefined ? undefined : MODE_ON[a.mode] });
      default:
        return ''; // 'page' is client side
    }
  }
}

module.exports = { DeckRunner };
