// Web MIDI output (Chrome / Edge / Firefox with permission; not Safari).

export class Midi {
  constructor() {
    this.access = null;
    this.port = null;
    this.leadCh = 0;
    this.bassCh = 1;
    this.padCh = 2;
    this.onchange = null;
  }

  get supported() { return typeof navigator.requestMIDIAccess === 'function'; }

  async enable() {
    if (!this.supported) throw new Error('web midi is not available in this browser (try chrome or edge)');
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this.onchange && this.onchange();
    return this.outputs();
  }

  outputs() { return this.access ? [...this.access.outputs.values()] : []; }

  select(id) {
    this.panic();
    this.port = id && this.access ? this.access.outputs.get(id) || null : null;
  }

  // tsMs is a performance.now()-based timestamp.
  note(ch, midi, vel, tsMs, durMs) {
    if (!this.port) return;
    try {
      this.port.send([0x90 | ch, midi, vel], tsMs);
      this.port.send([0x80 | ch, midi, 0], tsMs + durMs);
    } catch (e) { console.warn('midi send failed', e); }
  }

  panic() {
    if (!this.port) return;
    try {
      if (typeof this.port.clear === 'function') this.port.clear();
      for (const ch of new Set([this.leadCh, this.bassCh, this.padCh])) {
        this.port.send([0xB0 | ch, 123, 0]);
        this.port.send([0xB0 | ch, 120, 0]);
      }
    } catch (e) { console.warn('midi panic failed', e); }
  }
}
