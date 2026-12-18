/* global tf */
// MobileNet v1 (alpha 0.25) feature extractor.
// We tap four intermediate layers, global-average-pool each to a channel
// vector, normalise those online, and project the deep layers onto 16
// "note neurons" with a fixed sparse random matrix.

export const N_OUT = 32;   // max note neurons (pw·13 drives 32)

const TAPS = [
  // displayed nodes double per tap, like the real channel counts (32→64→128→256)
  { name: 'conv_pw_2_relu',  label: 'pw·02', show: 4 },
  { name: 'conv_pw_5_relu',  label: 'pw·05', show: 8 },
  { name: 'conv_pw_9_relu',  label: 'pw·09', show: 16 },
  { name: 'conv_pw_13_relu', label: 'pw·13', show: 32 },
];

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

export class Net {
  constructor() {
    this.ready = false;
    this.busy = false;
    this.frames = 0;
    this.fm = null;          // 28x28x4 feature maps from the first tap
    this.fmCh = [0, 1, 2, 3];
    this.source = 'mix';     // 'mix' or a tap index 0..3 that drives the notes
    this.noteMap = null;     // { layer, nodes[16] } when a single layer drives the notes
    this.classes = null;     // ImageNet class names
    this.classScore = new Map();
    this.top = [];           // smoothed top-5 [name, prob]
  }

  async load(url, classesUrl, onProgress) {
    try { await tf.setBackend('webgl'); } catch (_) { /* fall back to default */ }
    await tf.ready();
    const base = await tf.loadLayersModel(url, { onProgress });
    // four feature taps + the original classifier output (1000 ImageNet classes)
    this.model = tf.model({
      inputs: base.inputs,
      outputs: [...TAPS.map((t) => base.getLayer(t.name).output), base.getLayer('reshape_2').output],
    });
    this.sizes = this.model.outputs.slice(0, TAPS.length).map((o) => o.shape[3]);
    try { this.classes = await (await fetch(classesUrl)).json(); } catch (_) { this.classes = null; }
    this.offsets = [];
    let off = 0;
    for (const s of this.sizes) { this.offsets.push(off); off += s; }
    this.total = off;

    this.mean = new Float32Array(off);
    this.var = new Float32Array(off).fill(1);
    this.z = new Float32Array(off);
    this.zSlow = new Float32Array(off);
    this.dz = new Float32Array(off);

    this.oMean = new Float32Array(N_OUT);
    this.oVar = new Float32Array(N_OUT).fill(1);
    this.outZ = new Float32Array(N_OUT);
    this.oFrames = 0;

    this.layers = TAPS.map((t, i) => ({
      label: t.label,
      ch: this.sizes[i],
      show: Int32Array.from({ length: t.show }, (_, k) => Math.floor(((k + 0.5) * this.sizes[i]) / t.show)),
      act: new Float32Array(t.show),
    }));
    this.buildProj();

    // Warm up the GPU programs so the first real frame doesn't stall.
    tf.tidy(() => { this.model.predict(tf.zeros([1, 224, 224, 3])); });
    this.ready = true;
  }

  setSource(src) {
    if (src === this.source) return;
    this.source = src;
    if (this.ready) this.buildProj();
  }

  // How the 16 note neurons read the network:
  //  'mix'  – each note is a fixed random blend of 32 channels from pw·09 + pw·13
  //  0..3   – note k is exactly one channel of that layer (the k-th displayed node)
  buildProj() {
    this.proj = [];
    if (this.source === 'mix') {
      const rng = mulberry32(1337);
      const srcStart = this.offsets[2], srcLen = this.sizes[2] + this.sizes[3];
      for (let k = 0; k < 16; k++) {
        const idx = new Int32Array(32), w = new Float32Array(32);
        for (let j = 0; j < 32; j++) { idx[j] = srcStart + Math.floor(rng() * srcLen); w[j] = rng() * 2 - 1; }
        this.proj.push({ idx, w });
      }
      this.noteMap = null;
    } else {
      const L = this.layers[this.source], o = this.offsets[this.source];
      const nodes = [];
      for (let k = 0; k < L.show.length; k++) {
        const ni = k;
        nodes.push(ni);
        this.proj.push({ idx: Int32Array.of(o + L.show[ni]), w: Float32Array.of(1) });
      }
      this.noteMap = { layer: this.source, nodes };
    }
    this.nOut = this.proj.length;
    this.oMean.fill(0); this.oVar.fill(1); this.oFrames = 0;   // re-learn output ranges quickly
  }

  async infer(canvas) {
    if (!this.ready || this.busy) return false;
    this.busy = true;
    try {
      const fmCh = this.fmCh;
      const res = tf.tidy(() => {
        const x = tf.browser.fromPixels(canvas).toFloat().div(127.5).sub(1).expandDims(0);
        const outs = this.model.predict(x);
        const feats = outs.slice(0, TAPS.length);
        const p = tf.concat(feats.map((o) => o.mean([1, 2]).reshape([-1])));
        const sel = tf.gather(feats[0], fmCh, 3);
        const small = tf.image.resizeBilinear(sel, [28, 28]).squeeze([0]);
        const { values, indices } = tf.topk(outs[TAPS.length].reshape([-1]), 5);
        return [p, small, values, indices];
      });
      const [pd, fd, tv, ti] = await Promise.all(res.map((t) => t.data()));
      res.forEach((t) => t.dispose());
      this.update(pd);
      this.fm = fd;
      this.updateClasses(tv, ti);
      return true;
    } finally {
      this.busy = false;
    }
  }

  update(f) {
    // a single non-finite frame (bad GPU readback, half-loaded weights) would
    // poison the running statistics forever, so drop it
    for (let j = 0; j < f.length; j++) if (!Number.isFinite(f[j])) return;
    this.frames++;
    const n = this.frames;
    const a = n < 40 ? 1 / n : 0.004;
    const { mean, var: v, z, zSlow, dz } = this;

    for (let j = 0; j < this.total; j++) {
      const d = f[j] - mean[j];
      mean[j] += a * d;
      v[j] = n === 1 ? 1e-4 : (1 - a) * v[j] + a * d * d;
    }

    // Per-tap std floor so near-dead channels don't amplify sensor noise.
    for (let t = 0; t < this.sizes.length; t++) {
      const o = this.offsets[t], s = this.sizes[t];
      let avg = 0;
      for (let j = o; j < o + s; j++) avg += Math.sqrt(v[j]);
      const floor = Math.max(1e-3, 0.35 * (avg / s));
      for (let j = o; j < o + s; j++) {
        const zj = (f[j] - mean[j]) / Math.max(Math.sqrt(v[j]), floor);
        dz[j] = zj - zSlow[j];
        zSlow[j] += 0.12 * (zj - zSlow[j]);
        z[j] = zj;
      }
    }

    // After a short warm-up, display the liveliest channels of each tap.
    if (n === 60) this.pickChannels();

    for (const L of this.layers) {
      const o = this.offsets[this.layers.indexOf(L)];
      for (let i = 0; i < L.show.length; i++) {
        const target = sigmoid(1.4 * z[o + L.show[i]]);
        L.act[i] += 0.35 * (target - L.act[i]);
      }
    }

    // Note neurons: mix of "what the scene is" (z) and "what is changing" (dz).
    this.oFrames++;
    const oa = this.oFrames < 40 ? 1 / this.oFrames : 0.01;
    for (let k = 0; k < this.proj.length; k++) {
      const { idx, w } = this.proj[k];
      let pre = 0;
      for (let j = 0; j < idx.length; j++) pre += w[j] * (0.35 * z[idx[j]] + dz[idx[j]]);
      pre /= Math.sqrt(idx.length);
      const d = pre - this.oMean[k];
      this.oMean[k] += oa * d;
      this.oVar[k] = (1 - oa) * this.oVar[k] + oa * d * d;
      this.outZ[k] = (pre - this.oMean[k]) / Math.max(Math.sqrt(this.oVar[k]), 0.15);
    }
  }

  // Smooth the top-5 guesses over time so the readout doesn't flicker.
  updateClasses(vals, idx) {
    const sc = this.classScore;
    for (const [k, v] of sc) { const nv = v * 0.88; if (nv < 0.004) sc.delete(k); else sc.set(k, nv); }
    for (let i = 0; i < idx.length; i++) if (Number.isFinite(vals[i])) sc.set(idx[i], (sc.get(idx[i]) || 0) + 0.12 * vals[i]);
    this.top = [...sc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([k, v]) => [this.classes ? this.classes[k] : `class ${k}`, v]);
  }

  pickChannels() {
    this.layers.forEach((L, t) => {
      const o = this.offsets[t], s = this.sizes[t];
      const order = Array.from({ length: s }, (_, j) => j).sort((a, b) => this.var[o + b] - this.var[o + a]);
      const top = order.slice(0, L.show.length).sort((a, b) => a - b);
      L.show = Int32Array.from(top);
      if (t === 0) this.fmCh = order.slice(0, 4);
    });
    if (this.source !== 'mix') this.buildProj();
  }
}
