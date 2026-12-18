// Small WebAudio preview synth: detuned-saw lead + saw/sine bass,
// tempo-synced dotted-8th delay and a generated-noise reverb.

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

function makeImpulse(ctx, seconds = 2.6) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
  }
  return buf;
}

export class Synth {
  constructor(ctx) {
    this.ctx = ctx;
    this.tone = 0.5;
    this.voices = 0;

    const master = (this.master = ctx.createGain());
    master.gain.value = 0.8;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.2;
    master.connect(comp).connect(ctx.destination);

    this.out = ctx.createGain();       // mute switch
    this.out.connect(master);

    // delay
    this.delay = ctx.createDelay(2);
    this.delay.delayTime.value = 0.45;
    const fb = ctx.createGain(); fb.gain.value = 0.35;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2600;
    this.delayIn = ctx.createGain(); this.delayIn.gain.value = 0.28;
    this.delayIn.connect(this.delay);
    this.delay.connect(dlp).connect(fb).connect(this.delay);
    dlp.connect(this.out);

    // reverb
    const conv = ctx.createConvolver();
    conv.buffer = makeImpulse(ctx);
    this.revIn = ctx.createGain(); this.revIn.gain.value = 1;
    const revOut = ctx.createGain(); revOut.gain.value = 0.28;
    this.revIn.connect(conv).connect(revOut).connect(this.out);

    // buses
    this.leadBus = ctx.createGain(); this.leadBus.gain.value = 0.2;
    this.leadBus.connect(this.out);
    this.leadBus.connect(this.delayIn);
    this.leadBus.connect(this.revIn);

    this.bassBus = ctx.createGain(); this.bassBus.gain.value = 0.42;
    this.bassBus.connect(this.out);
    const bassRev = ctx.createGain(); bassRev.gain.value = 0.12;
    this.bassBus.connect(bassRev).connect(this.revIn);

    // pad bus: mostly wet, slow movement
    this.padBus = ctx.createGain(); this.padBus.gain.value = 0.11;
    this.padBus.connect(this.out);
    const padRev = ctx.createGain(); padRev.gain.value = 0.9;
    this.padBus.connect(padRev).connect(this.revIn);
    this.padBus.connect(this.delayIn);
  }

  setBpm(bpm) { this.delay.delayTime.setTargetAtTime((60 / bpm) * 0.75, this.ctx.currentTime, 0.05); }
  setMuted(m) { this.out.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.02); }
  setVolume(v) { this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03); }
  setTone(t) { this.tone = t; }

  _track(nodes, last) {
    this.voices++;
    last.onended = () => {
      this.voices--;
      for (const n of nodes) n.disconnect();
    };
  }

  // warm pluck: triangle + soft saw, gentle low-pass that closes quickly
  lead(midi, vel, t, dur) {
    if (![midi, vel, t, dur].every(Number.isFinite)) return;
    if (this.voices > 20) return;
    const ctx = this.ctx, f = mtof(midi), v = vel / 127;
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'triangle'; o2.type = 'sawtooth';
    o1.frequency.value = f; o2.frequency.value = f; o2.detune.value = 6;
    const sawG = ctx.createGain(); sawG.gain.value = 0.35;

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass'; filt.Q.value = 0.8;
    const base = 500 + this.tone * this.tone * 2600;
    filt.frequency.setValueAtTime(Math.min(12000, base * (2 + 2.5 * v)), t);
    filt.frequency.exponentialRampToValueAtTime(base, t + 0.35);

    const vca = ctx.createGain();
    vca.gain.setValueAtTime(0, t);
    vca.gain.linearRampToValueAtTime(v * 0.8, t + 0.012);
    vca.gain.setTargetAtTime(v * 0.32, t + 0.012, 0.22);
    vca.gain.setTargetAtTime(0, t + dur, 0.18);

    const pan = ctx.createStereoPanner();
    pan.pan.value = (((midi % 12) / 11) - 0.5) * 0.7;

    o1.connect(filt); o2.connect(sawG).connect(filt);
    filt.connect(vca).connect(pan).connect(this.leadBus);
    const end = t + dur + 1.0;
    o1.start(t); o2.start(t); o1.stop(end); o2.stop(end);
    this._track([o1, o2, sawG, filt, vca, pan], o1);
  }

  // pad chord: per note two detuned saws + a sine, dark filter, slow swell
  pad(notes, vel, t, dur) {
    if (!Array.isArray(notes) || ![vel, t, dur].every(Number.isFinite)) return;
    const ctx = this.ctx, v = vel / 127;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass'; filt.Q.value = 0.6;
    const cut = 380 + this.tone * 1500;
    filt.frequency.setValueAtTime(cut * 0.6, t);
    filt.frequency.linearRampToValueAtTime(cut, t + Math.min(2, dur * 0.4));
    const vca = ctx.createGain();
    vca.gain.setValueAtTime(0, t);
    vca.gain.linearRampToValueAtTime(v * 0.5, t + Math.min(0.9, dur * 0.25));
    vca.gain.setTargetAtTime(0, t + dur, 0.6);
    filt.connect(vca).connect(this.padBus);
    const end = t + dur + 3;
    const nodes = [filt, vca];
    let first = null;
    for (const m of notes) {
      if (!Number.isFinite(m)) continue;
      const f = mtof(m);
      for (const [type, det, g] of [['sawtooth', -9, 0.3], ['sawtooth', 9, 0.3], ['sine', 0, 0.5]]) {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = det;
        const gn = ctx.createGain(); gn.gain.value = g / Math.sqrt(notes.length);
        o.connect(gn).connect(filt);
        o.start(t); o.stop(end);
        nodes.push(o, gn);
        if (!first) first = o;
      }
    }
    if (first) this._track(nodes, first);
  }

  bass(midi, vel, t, dur) {
    if (![midi, vel, t, dur].every(Number.isFinite)) return;
    if (this.voices > 20) return;
    const ctx = this.ctx, f = mtof(midi), v = vel / 127;
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'sawtooth'; o2.type = 'sine';
    o1.frequency.value = f; o2.frequency.value = f;
    const mix = ctx.createGain(); mix.gain.value = 0.22;   // mostly sine: round and warm

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass'; filt.Q.value = 1.2;
    const base = 140 + this.tone * 500;
    filt.frequency.setValueAtTime(base * 2.6, t);
    filt.frequency.exponentialRampToValueAtTime(base, t + 0.18);

    const vca = ctx.createGain();
    vca.gain.setValueAtTime(0, t);
    vca.gain.linearRampToValueAtTime(v, t + 0.004);
    vca.gain.setTargetAtTime(v * 0.7, t + 0.004, 0.15);
    vca.gain.setTargetAtTime(0, t + dur, 0.06);

    o1.connect(mix).connect(filt); o2.connect(filt);
    filt.connect(vca).connect(this.bassBus);
    const end = t + dur + 0.4;
    o1.start(t); o2.start(t); o1.stop(end); o2.stop(end);
    this._track([o1, o2, mix, filt, vca], o1);
  }
}
