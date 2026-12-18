/* global tf */
// MobileNet v1 (alpha 0.25) feature extractor.
// We tap four intermediate layers, global-average-pool each to a channel
// vector, normalise those online, and project the deep layers onto 16
// "note neurons" with a fixed sparse random matrix.

export const N_OUT = 16;

const TAPS = [
  { name: 'conv_pw_2_relu',  label: 'pw·02', show: 12 },
  { name: 'conv_pw_5_relu',  label: 'pw·05', show: 16 },
  { name: 'conv_pw_9_relu',  label: 'pw·09', show: 20 },
  { name: 'conv_pw_13_relu', label: 'pw·13', show: 24 },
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
  }

  async load(url, onProgress) {
    try { await tf.setBackend('webgl'); } catch (_) { /* fall back to default */ }
    await tf.ready();
    const base = await tf.loadLayersModel(url, { onProgress });
    this.model = tf.model({
      inputs: base.inputs,
      outputs: TAPS.map((t) => base.getLayer(t.name).output),
    });
    this.sizes = this.model.outputs.map((o) => o.shape[3]);
    this.offsets = [];
    let off = 0;
    for (const s of this.sizes) { this.offsets.push(off); off += s; }
    this.total = off;

    this.mean = new Float32Array(off);
    this.var = new Float32Array(off).fill(1);
    this.z = new Float32Array(off);
    this.zSlow = new Float32Array(off);
    this.dz = new Float32Array(off);

    // Sparse random projection from the two deepest taps to the note neurons.
    const rng = mulberry32(1337);
    const srcStart = this.offsets[2];
    const srcLen = this.sizes[2] + this.sizes[3];
    this.proj = [];
    for (let k = 0; k < N_OUT; k++) {
      const idx = new Int32Array(32), w = new Float32Array(32);
      for (let j = 0; j < 32; j++) {
        idx[j] = srcStart + Math.floor(rng() * srcLen);
        w[j] = rng() * 2 - 1;
      }
      this.proj.push({ idx, w });
    }
    this.oMean = new Float32Array(N_OUT);
    this.oVar = new Float32Array(N_OUT).fill(1);
    this.outZ = new Float32Array(N_OUT);

    this.layers = TAPS.map((t, i) => ({
      label: t.label,
      ch: this.sizes[i],
      show: Int32Array.from({ length: t.show }, (_, k) => Math.floor(((k + 0.5) * this.sizes[i]) / t.show)),
      act: new Float32Array(t.show),
    }));

    // Warm up the GPU programs so the first real frame doesn't stall.
    tf.tidy(() => { this.model.predict(tf.zeros([1, 224, 224, 3])); });
    this.ready = true;
  }

  async infer(canvas) {
    if (!this.ready || this.busy) return false;
    this.busy = true;
    try {
      const fmCh = this.fmCh;
      const [pooled, fm] = tf.tidy(() => {
        const x = tf.browser.fromPixels(canvas).toFloat().div(127.5).sub(1).expandDims(0);
        const outs = this.model.predict(x);
        const p = tf.concat(outs.map((o) => o.mean([1, 2]).reshape([-1])));
        const sel = tf.gather(outs[0], fmCh, 3);
        const small = tf.image.resizeBilinear(sel, [28, 28]).squeeze([0]);
        return [p, small];
      });
      const [pd, fd] = await Promise.all([pooled.data(), fm.data()]);
      pooled.dispose(); fm.dispose();
      this.update(pd);
      this.fm = fd;
      return true;
    } finally {
      this.busy = false;
    }
  }

  update(f) {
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
    const oa = n < 40 ? 1 / n : 0.01;
    for (let k = 0; k < N_OUT; k++) {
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

  pickChannels() {
    this.layers.forEach((L, t) => {
      const o = this.offsets[t], s = this.sizes[t];
      const order = Array.from({ length: s }, (_, j) => j).sort((a, b) => this.var[o + b] - this.var[o + a]);
      const top = order.slice(0, L.show.length).sort((a, b) => a - b);
      L.show = Int32Array.from(top);
      if (t === 0) this.fmCh = order.slice(0, 4);
    });
  }
}
