// Scale mapping + step sequencer.
// Reads continuous neuron activations (brain.out, 0..1) and turns them into
// quantised, scale-locked note events on a 16th-note grid.

export const SCALES = [
  ['minor penta', [0, 3, 5, 7, 10]],
  ['major penta', [0, 2, 4, 7, 9]],
  ['major', [0, 2, 4, 5, 7, 9, 11]],
  ['minor', [0, 2, 3, 5, 7, 8, 10]],
  ['dorian', [0, 2, 3, 5, 7, 9, 10]],
  ['phrygian', [0, 1, 3, 5, 7, 8, 10]],
  ['lydian', [0, 2, 4, 6, 7, 9, 11]],
  ['mixolydian', [0, 2, 4, 5, 7, 9, 10]],
  ['harmonic min', [0, 2, 3, 5, 7, 8, 11]],
  ['blues', [0, 3, 5, 6, 7, 10]],
  ['hirajoshi', [0, 2, 3, 7, 8]],
  ['whole tone', [0, 2, 4, 6, 8, 10]],
];

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

// How much musical complexity each note source gets. Fewer nodes → fewer
// notes, one voice, slower grid; more nodes → wide range, polyphony, 16ths.
export const SOURCES = {
  mix: { n: 16, complexity: 0.6 },
  0: { n: 4, complexity: 0 },
  1: { n: 8, complexity: 0.33 },
  2: { n: 16, complexity: 0.66 },
  3: { n: 32, complexity: 1 },
};

const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii'];
const lerp = (a, b, t) => a + (b - a) * t;
const mod = (a, n) => ((a % n) + n) % n;

export class Sequencer {
  constructor(ctx, brain, onEvent) {
    this.ctx = ctx;
    this.brain = brain;     // { out: Float32Array(16), gate: 0..1 }
    this.onEvent = onEvent;

    this.bpm = 96;
    this.simplify = 0.5;
    this.scale = SCALES[0][1];
    this.root = 9;
    this.octave = 0;
    this.bassOn = true;

    this.playing = false;
    this.step = 0;
    this.nextTime = 0;
    this.timer = null;
    this.history = [];      // [step, time] pairs for drawing the grid

    this.nNotes = 16;
    this.complexity = 0.6;
    this.armed = new Array(32).fill(true);
    this.lastFire = new Int32Array(32).fill(-9999);
    this.chord = 0;
    this.lastLeadDeg = null;
    this.padOn = true;
    this.voicing = null;     // last pad chord (MIDI notes) for voice leading
  }

  get stepDur() { return 60 / this.bpm / 4; }
  // Simplify fader, shifted by the source layer's complexity.
  sEff() { return Math.min(1, Math.max(0, this.simplify + (0.5 - this.complexity) * 0.8)); }
  thr() { return lerp(0.45, 0.58, this.sEff()); }

  rootBase() {
    let b = 60 + this.root;
    if (this.root >= 6) b -= 12;
    return b + 12 * this.octave;
  }

  // Highest scale degree used: at most ~4 octaves.
  maxDeg() { return Math.min(this.nNotes, 4 * this.scale.length + 1); }

  // Centre the range: wide sources start lower.
  leadBase() {
    const octs = this.maxDeg() / this.scale.length;
    return this.rootBase() - 12 * Math.max(0, Math.round((octs - 2) / 2));
  }

  // 4 notes = a chord (root, 3rd, 5th, octave); otherwise one neuron per scale
  // step, lowest = root, folded into the range so very wide sources share notes.
  degOf(k) {
    const len = this.scale.length;
    if (this.nNotes <= 4) return [0, 2, 4, len][k] ?? k;
    const n = this.nNotes, m = this.maxDeg();
    return n <= m ? k : Math.floor((k * m) / n);
  }

  degToMidi(deg, base) {
    const len = this.scale.length;
    return base + 12 * Math.floor(deg / len) + this.scale[mod(deg, len)];
  }

  midiOf(k) { return this.degToMidi(this.degOf(k), this.leadBase()); }

  isChordTone(deg) {
    const r = mod(deg - this.chord, this.scale.length);
    return r === 0 || r === 2 || r === 4;
  }

  chordName() {
    const len = this.scale.length;
    const name = NOTE_NAMES[(this.root + this.scale[this.chord]) % 12];
    if (len !== 7) return name;
    const third = mod(this.scale[mod(this.chord + 2, 7)] - this.scale[this.chord], 12);
    const r = ROMAN[this.chord];
    return `${name} · ${third === 4 ? r.toUpperCase() : r}`;
  }

  start() {
    if (this.playing) return;
    this.playing = true;
    this.step = 0;
    this.nextTime = this.ctx.currentTime + 0.06;
    this.timer = setInterval(() => this.pump(), 25);
    this.pump();
  }

  stop() {
    this.playing = false;
    clearInterval(this.timer);
    this.timer = null;
    this.armed.fill(true);
  }

  pump() {
    const now = this.ctx.currentTime;
    if (this.nextTime < now - 0.2) this.nextTime = now + 0.05;  // recover after tab throttling
    const ahead = now + 0.12;
    while (this.nextTime < ahead) {
      this.tick(this.step, this.nextTime);
      this.nextTime += this.stepDur;
      this.step++;
    }
  }

  tick(step, t) {
    this.history.push([step, t]);
    if (this.history.length > 200) this.history.shift();
    if (document.hidden) return;

    const s = this.sEff();
    const chordBars = s > 0.6 ? 2 : 1;
    if (step % (16 * chordBars) === 0) {
      this.pickChord();
      if (this.padOn) this.padTick(t, 16 * chordBars * this.stepDur);
    }
    if (this.bassOn) this.bassTick(step, t, s);
    this.leadTick(step, t, s);
  }

  leadTick(step, t, s) {
    const out = this.brain.out;
    const div = s < 0.3 ? 1 : s < 0.7 ? 2 : 4;          // 16ths → 8ths → quarters
    if (step % div) return;

    const thr = this.thr();
    const hyst = 0.08;
    const maxV = Math.max(1, Math.min(Math.ceil(this.nNotes / 5), Math.round(lerp(6, 1, s))));  // polyphony limit
    const rearm = div * Math.round(lerp(2, 4, s));

    const cands = [];
    for (let k = 0; k < this.nNotes; k++) {
      if (!this.armed[k] && (out[k] < thr - hyst || step - this.lastFire[k] >= rearm)) this.armed[k] = true;
      if (!this.armed[k] || out[k] <= thr) continue;
      const deg = this.degOf(k);
      let sc = out[k];
      sc += this.isChordTone(deg) ? 0.3 * s : -0.15 * s;
      if (this.lastLeadDeg !== null) sc -= 0.03 * s * Math.abs(deg - this.lastLeadDeg);
      cands.push([sc, k, deg]);
    }
    // Calm end: if nothing crossed threshold but you're moving, still play the
    // strongest chord-friendly neuron so "simple" never means "silent".
    if (!cands.length && s > 0.5 && this.brain.gate > 0.15) {
      let best = null;
      for (let k = 0; k < this.nNotes; k++) {
        if (!this.armed[k] || out[k] < 0.22) continue;
        const deg = this.degOf(k);
        const sc = out[k] + (this.isChordTone(deg) ? 0.3 : 0);
        if (!best || sc > best[0]) best = [sc, k, deg];
      }
      if (best) cands.push(best);
    }
    cands.sort((a, b) => b[0] - a[0]);

    const base = this.leadBase();
    const used = new Set();
    const sd = this.stepDur;
    for (const [, k, deg] of cands) {
      if (used.size >= maxV) break;
      const midi = this.degToMidi(deg, base);
      if (used.has(midi)) continue;
      used.add(midi);
      this.armed[k] = false;
      this.lastFire[k] = step;
      const vel = Math.min(127, Math.round(45 + out[k] * 70 + (step % 4 === 0 ? 12 : 0)));
      const dur = div * sd * lerp(0.45, 0.95, s) * (1 + 0.5 * s * out[k]);
      this.onEvent({ voice: 'lead', time: t, dur, midi, vel, row: k });
      this.lastLeadDeg = deg;
    }
  }

  bassTick(step, t, s) {
    const gate = this.brain.gate;
    if (gate < 0.06) return;
    const base = this.rootBase() - 24;
    const root = this.degToMidi(this.chord, base);
    const pc = this.scale[this.chord];
    const fifth = root + (this.scale.includes((pc + 7) % 12) ? 7 : 12);
    const sd = this.stepDur;
    const bs = step % 16;
    let midi = null, dur = 0;

    if (s > 0.66) {
      if (bs === 0) { midi = root; dur = 16 * sd * 0.95; }
    } else if (s > 0.33) {
      if (bs === 0) { midi = root; dur = 8 * sd * 0.9; }
      else if (bs === 8) { midi = gate > 0.3 ? fifth : root; dur = 8 * sd * 0.9; }
    } else {
      const pattern = { 0: root, 3: root, 6: fifth, 8: root, 11: root + 12, 14: fifth };
      if (bs in pattern && (bs === 0 || bs === 8 || gate > 0.4)) { midi = pattern[bs]; dur = 2 * sd * 0.8; }
    }
    if (midi === null) return;
    this.onEvent({ voice: 'bass', time: t, dur, midi, vel: bs % 8 === 0 ? 100 : 82, row: -1 });
  }

  // Lush pad: the current chord as stacked scale-thirds (7ths, 9ths; quartal
  // colours in pentatonic scales), each voice moved to the nearest octave of
  // the previous chord so the harmony glides instead of jumping.
  padTick(t, dur) {
    if (this.brain.gate < 0.05) { this.voicing = null; return; }
    const tones = 3 + Math.round(this.complexity * 2);          // triad … 9th chord
    const base = this.rootBase() - 12;                           // around C3–C5
    const pcs = [];
    for (let i = 0; i < tones; i++) pcs.push(this.degToMidi(this.chord + 2 * i, base));
    let notes;
    if (!this.voicing) {
      notes = pcs.slice();
    } else {
      // move each tone to the octave closest to the previous voicing's centre
      const centre = this.voicing.reduce((a, b) => a + b, 0) / this.voicing.length;
      notes = pcs.map((m) => {
        let best = m, bd = Infinity;
        for (let o = -24; o <= 24; o += 12) { const d = Math.abs(m + o - centre); if (d < bd) { bd = d; best = m + o; } }
        return best;
      });
      notes[0] = Math.min(...notes) === notes[0] ? notes[0] : notes[0] - 12;   // keep the root at the bottom
    }
    // keep the chord's centre in a warm mid register (≈ D3–F#4) so it can't drift away
    let mean = notes.reduce((a, b) => a + b, 0) / notes.length;
    while (mean < 52) { notes = notes.map((m) => m + 12); mean += 12; }
    while (mean > 66) { notes = notes.map((m) => m - 12); mean -= 12; }
    notes = [...new Set(notes.map((m) => Math.max(40, Math.min(84, m))))].sort((a, b) => a - b);
    this.voicing = notes;
    this.onEvent({ voice: 'pad', time: t, dur: dur * 0.98, notes, vel: 70, row: -2 });
  }

  pickChord() {
    const len = this.scale.length;
    const out = this.brain.out;
    const s = this.sEff();
    if (this.brain.gate < 0.05) { this.chord = 0; return; }
    const cands = len === 7 ? [0, 3, 4, 5, 1, 2] : Array.from({ length: len }, (_, i) => i);
    const prior = len === 7 ? { 0: 0.35, 3: 0.25, 4: 0.25, 5: 0.2, 1: 0.1, 2: 0.05 } : { 0: 0.3 };
    let best = this.chord, bestSc = -Infinity;
    for (const c of cands) {
      let sc = (prior[c] || 0) * (0.5 + s);
      for (let k = 0; k < this.nNotes; k++) {
        const r = mod(this.degOf(k) - c, len);
        if (r === 0 || r === 2 || r === 4) sc += out[k] * 0.15;
      }
      sc += Math.random() * lerp(0.5, 0.15, s);
      if (c === this.chord) sc -= 0.1;
      if (sc > bestSc) { bestSc = sc; best = c; }
    }
    this.chord = best;
  }
}
