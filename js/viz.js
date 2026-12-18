// Canvas renderer for the "screen": dithered input, feature maps, network
// columns with live edges, 16 note neurons, and a scrolling piano roll.

const C = {
  bg: '#0a0a0a', dot: '#1a1a1a', dim: '#2a2a2a', mid: '#5f5e5a', txt: '#8e8d88',
  hi: '#f4f3ee', orange: '#ff5b1a', blue: '#3d6cff', green: '#22c07a', pink: '#ff6fb5',
};
const LAYER_COL = [C.blue, C.green, C.hi, C.pink];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const BASS = 32;   // event row index for the bass voice
const FONT = '10px ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace';

function rng(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Viz {
  // opts.network = false: draw only the 2D input + sequencer panels and leave
  // the middle transparent for the 3D network view underneath.
  constructor(canvas, opts = {}) {
    this.network = opts.network !== false;
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.events = [];
    this.thumb = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
    this.tg = this.thumb.getContext('2d');
    this.timg = this.tg.createImageData(64, 48);
    this.fmc = Object.assign(document.createElement('canvas'), { width: 112, height: 28 });
    this.fg = this.fmc.getContext('2d');
    this.fimg = this.fg.createImageData(112, 28);
    this.fmMax = new Float32Array(4).fill(1e-3);
    this.edges = null;
    this.edgeKey = '';
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    const d = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = d; this.W = r.width; this.H = r.height;
    this.c.width = Math.max(1, Math.round(r.width * d));
    this.c.height = Math.max(1, Math.round(r.height * d));
    // cached dot grid background
    this.bg = document.createElement('canvas');
    this.bg.width = this.c.width; this.bg.height = this.c.height;
    const b = this.bg.getContext('2d');
    b.scale(d, d);
    b.fillStyle = C.bg; b.fillRect(0, 0, r.width, r.height);
    b.fillStyle = C.dot;
    for (let x = 8; x < r.width; x += 16) for (let y = 8; y < r.height; y += 16) b.fillRect(x, y, 1, 1);
  }

  addEvent(e) {
    this.events.push({ t0: e.time, t1: e.time + e.dur, row: e.voice === 'bass' ? BASS : e.row, vel: e.vel, midi: e.midi });
    if (this.events.length > 600) this.events.splice(0, this.events.length - 600);
  }

  buildEdges(counts) {
    const key = counts.join(',');
    if (key === this.edgeKey) return;
    this.edgeKey = key;
    const r = rng(7);
    this.edges = [];
    for (let i = 0; i < counts.length - 1; i++) {
      const list = [];
      for (let d = 0; d < counts[i + 1]; d++) {
        for (let e = 0; e < 3; e++) list.push([Math.floor(r() * counts[i]), d]);
      }
      this.edges.push(list);
    }
  }

  layout(layers, n = 16) {
    const W = this.W, H = this.H;
    if (!this.network && H > W * 1.1) return this.layoutPortrait(layers, n);
    const pad = 16, top = 34, bot = H - 30;
    // thumbnail (0.75·w) + maps (≈0.25·w) + top-5 block must fit the height
    const inW = Math.max(90, Math.min(200, W * 0.16, (bot - top - 168) / 1.25));
    const thH = inW;   // square: the exact 224×224 crop the network sees
    const fmS = (inW - 9) / 4;
    const clsH = 112;   // "model sees" top-5 block under the feature maps
    const inH = thH + 22 + fmS + 22 + clsH;
    const inX = pad, inY = Math.max(top + 6, (top + bot) / 2 - inH / 2);

    const outX = Math.round(W * (W < 900 ? 0.64 : 0.56));
    const rollX0 = outX + 20, rollX1 = W - pad;
    const rTop = top + 2, rBot = bot - 24;
    const rowH = (rBot - rTop) / n;
    const rowY = (k) => rBot - (k + 0.5) * rowH;
    const bassY = bot - 9;

    const nL = layers.length;
    const hx0 = inX + inW + 48, hx1 = outX - 70;
    const colX = layers.map((_, i) => hx0 + ((hx1 - hx0) * i) / (nL - 1));
    const nodeY = (n, i) => {
      const span = Math.min(bot - top - 16, n * 20);
      return (top + bot) / 2 - span / 2 + (span * (i + 0.5)) / n;
    };
    const counts = [5, ...layers.map((L) => L.act.length), n];
    const midX0 = inX + inW + 14, midX1 = outX - 46;
    // where network edges attach: thumbnail edge / meter edge (2D mode),
    // or the panel boundaries (3D mode, where 2D stubs bridge the gap)
    const inPts = Array.from({ length: 5 }, (_, i) => [this.network ? inX + inW : midX0, inY + (thH * (i + 0.5)) / 5]);
    const outPts = Array.from({ length: n }, (_, k) => [this.network ? outX - 40 : midX1, rowY(k)]);
    const fmY = inY + thH + 18;
    return {
      W, H, pad, top, bot, inW, thH, fmS, inX, inY, outX, rollX0, rollX1, rTop, rBot, rowH, rowY, bassY,
      n, nL, colX, nodeY, counts, inPts, outPts, mid: { x0: midX0, x1: midX1, y0: top - 6, y1: bot + 4 },
      fmX: inX, fmY, clsX: inX, clsY: fmY + fmS + 50, clsW: inW,
    };
  }

  // Phone / portrait: input + top-5 on top, network in the middle (flowing
  // downward in 3D), notes as columns at the bottom with time falling down.
  layoutPortrait(layers, n) {
    const W = this.W, H = this.H, pad = 12;
    const bandH = Math.round(Math.max(110, Math.min(190, H * 0.24)));
    const inW = bandH - 2 * pad - 10, thH = inW, inX = pad, inY = pad;
    const clsX = inX + inW + 14, clsW = W - pad - clsX, clsY = inY + 8;
    const fmY = clsY + 4 * 19 + 18;
    const fmS = Math.min((clsW - 9) / 4, bandH - 6 - fmY);
    const outH = Math.round(Math.max(150, Math.min(280, H * 0.32)));
    const oy0 = H - outH;
    const laneW = (W - 2 * pad) / (n + 1.6);
    const colXk = (k) => pad + (k + 0.5) * laneW;
    const my0 = oy0 + 10, mh = 18;
    const q = Math.max(3, Math.min(10, laneW * 0.7));
    const ry0 = my0 + mh + q + 8, ry1 = H - 24;
    const inPts = Array.from({ length: 5 }, (_, i) => [inX + (inW * (i + 0.5)) / 5, bandH]);
    const outPts = Array.from({ length: n }, (_, k) => [colXk(k), oy0]);
    return {
      portrait: true, W, H, pad, n, inX, inY, inW, thH, fmX: clsX, fmY, fmS, clsX, clsY, clsW,
      bandH, oy0, laneW, colXk, bassX0: pad + (n + 0.4) * laneW, bassX1: W - pad, my0, mh, q, ry0, ry1,
      inPts, outPts, counts: [5, ...layers.map((L) => L.act.length), n],
      mid: { x0: 0, x1: W, y0: bandH, y1: oy0, vertical: true },
    };
  }

  draw(S) {
    const g = this.g, W = this.W, H = this.H;
    if (!W || !H) return;
    const layers = S.layers;
    const Lo = this.layout(layers, S.nNotes || 16);
    const {
      pad, top, bot, inW, thH, fmS, inX, inY, outX, rollX0, rollX1, rTop, rBot, rowH, rowY, bassY,
      n, nL, colX, nodeY, counts, inPts, mid, fmX, fmY, clsX, clsY, clsW,
    } = Lo;
    const PT = !!Lo.portrait;
    const now = S.now;

    g.setTransform(1, 0, 0, 1, 0, 0);
    if (this.network) {
      g.drawImage(this.bg, 0, 0);
    } else {
      // translucent panels left/right; the background scroller shows through
      // fully in the middle (3D) and faintly behind the 2D panels
      const d = this.dpr;
      g.clearRect(0, 0, this.c.width, this.c.height);
      g.fillStyle = 'rgba(10,10,10,0.62)';
      if (PT) {
        g.fillRect(0, 0, this.c.width, Math.round(mid.y0 * d));
        g.fillRect(0, Math.round(mid.y1 * d), this.c.width, this.c.height - Math.round(mid.y1 * d));
      } else {
        g.fillRect(0, 0, Math.round(mid.x0 * d), this.c.height);
        g.fillRect(Math.round(mid.x1 * d), 0, this.c.width - Math.round(mid.x1 * d), this.c.height);
      }
    }
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.font = FONT;
    g.textBaseline = 'middle';
    if (PT) {
      g.fillStyle = '#1d1d1d';
      g.fillRect(0, Math.round(mid.y0), this.W, 1);
      g.fillRect(0, Math.round(mid.y1), this.W, 1);
      g.fillStyle = `rgba(244,243,238,${0.15 + 0.5 * S.gate})`;
      for (const [x] of inPts) g.fillRect(Math.round(x), inY + thH + 12, 1, mid.y0 - inY - thH - 12);
      for (let k = 0; k < n; k++) {
        g.fillStyle = S.out[k] > S.thr ? 'rgba(255,91,26,.8)' : `rgba(244,243,238,${0.08 + 0.4 * S.out[k]})`;
        g.fillRect(Math.round(Lo.colXk(k)), mid.y1, 1, Lo.my0 - mid.y1);
      }
    } else if (!this.network) {
      g.fillStyle = '#1d1d1d';
      g.fillRect(Math.round(mid.x0), mid.y0, 1, mid.y1 - mid.y0);
      g.fillRect(Math.round(mid.x1), mid.y0, 1, mid.y1 - mid.y0);
      // stubs bridging the 2D panels to the 3D edges
      g.fillStyle = `rgba(244,243,238,${0.15 + 0.5 * S.gate})`;
      for (const [, y] of inPts) g.fillRect(inX + inW, Math.round(y), mid.x0 - inX - inW, 1);
      for (let k = 0; k < n; k++) {
        g.fillStyle = S.out[k] > S.thr ? 'rgba(255,91,26,.8)' : `rgba(244,243,238,${0.08 + 0.4 * S.out[k]})`;
        g.fillRect(mid.x1, Math.round(rowY(k)), outX - 38 - mid.x1, 1);
      }
    }
    if (this.network) this.buildEdges(counts);

    // (no on-screen labels: the screen keeps only the top-5 readout)

    // ---- input: the 224² crop the network sees, greyscale, motion tinted orange
    const d = this.timg.data;
    if (S.src) {
      g.save();
      g.imageSmoothingEnabled = true;
      g.filter = 'grayscale(1) contrast(1.15) brightness(0.9)';
      g.drawImage(S.src, inX, inY, inW, thH);
      g.restore();
      if (S.motionMap) {
        for (let i = 0; i < 3072; i++) {
          const p = i * 4;
          d[p] = 255; d[p + 1] = 91; d[p + 2] = 26; d[p + 3] = S.motionMap[i] ? 190 : 0;
        }
        this.tg.putImageData(this.timg, 0, 0);
        const [mx, my, mw, mh] = S.motCrop || [0, 0, 64, 48];
        g.imageSmoothingEnabled = true;
        g.drawImage(this.thumb, mx, my, mw, mh, inX, inY, inW, thH);
      }
    } else {
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 64; x++) {
        const i = y * 64 + x, p = i * 4;
        const lum = S.gray ? S.gray[i] / 255 : 0.25 + 0.25 * Math.sin(x * 0.2 + now * 1.3) * Math.cos(y * 0.25 - now);
        const th = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
        if (S.motionMap && S.motionMap[i]) { d[p] = 255; d[p + 1] = 91; d[p + 2] = 26; }
        else if (lum > th) { d[p] = 216; d[p + 1] = 215; d[p + 2] = 210; }
        else { d[p] = 14; d[p + 1] = 14; d[p + 2] = 14; }
        d[p + 3] = 255;
      }
    }
    this.tg.putImageData(this.timg, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.thumb, inX, inY, inW, thH);
    }
    g.strokeStyle = '#333'; g.lineWidth = 1;
    g.strokeRect(inX + 0.5, inY + 0.5, inW - 1, thH - 1);
    if (S.guide > 0.02 && S.gate > 0.05) {
      const gx = inX + S.cx * inW;
      g.fillStyle = C.orange;
      g.fillRect(gx - 1, inY - 5, 2, 4);
      g.fillRect(gx - 1, inY + thH + 1, 2, 4);
    }
    // motion meter
    g.fillStyle = C.dim;
    g.fillRect(inX, inY + thH + 8, inW, 2);
    g.fillStyle = C.orange;
    g.fillRect(inX, inY + thH + 8, inW * Math.min(1, S.gate), 2);

    // feature maps
    if (S.fm) {
      const fd = this.fimg.data;
      for (let c = 0; c < 4; c++) {
        let mx = 1e-3;
        for (let i = 0; i < 784; i++) mx = Math.max(mx, S.fm[i * 4 + c]);
        this.fmMax[c] = Math.max(mx, this.fmMax[c] * 0.97);
        for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) {
          const v = Math.min(1, S.fm[(y * 28 + x) * 4 + c] / this.fmMax[c]);
          const p = (y * 112 + c * 28 + x) * 4;
          // black → blue → white ramp
          const r = v < 0.6 ? 61 * (v / 0.6) : 61 + (244 - 61) * ((v - 0.6) / 0.4);
          const gg = v < 0.6 ? 108 * (v / 0.6) : 108 + (243 - 108) * ((v - 0.6) / 0.4);
          const b = v < 0.6 ? 255 * (v / 0.6) : 255 - (255 - 238) * ((v - 0.6) / 0.4);
          fd[p] = r; fd[p + 1] = gg; fd[p + 2] = b; fd[p + 3] = 255;
        }
      }
      this.fg.putImageData(this.fimg, 0, 0);
    }
    for (let c = 0; c < 4 && fmS >= 12; c++) {
      const x = fmX + c * (fmS + 3);
      if (S.fm) g.drawImage(this.fmc, c * 28, 0, 28, 28, x, fmY, fmS, fmS);
      g.strokeStyle = '#2a2a2a';
      g.strokeRect(x + 0.5, fmY + 0.5, fmS - 1, fmS - 1);
    }
    g.textAlign = 'left'; g.fillStyle = C.dim;

    // ---- the model's own output: ImageNet top-5
    const top5 = S.top || [];
    const maxP = Math.max(0.05, top5.length ? top5[0][1] : 0);
    for (let i = 0; i < 5; i++) {
      const y = clsY + i * 19;
      const [name, p] = top5[i] || ['—', 0];
      g.fillStyle = '#1c1c1c'; g.fillRect(clsX, y + 6, clsW, 3);
      g.fillStyle = i === 0 ? C.orange : '#8a8984';
      g.fillRect(clsX, y + 6, clsW * Math.min(1, p / maxP), 3);
      g.fillStyle = i === 0 ? C.hi : C.txt;
      let label = name;
      const pct = top5[i] ? `${Math.round(p * 100)}%` : '';
      const room = clsW - g.measureText(pct).width - 6;
      while (label.length > 1 && g.measureText(label).width > room) label = label.slice(0, -2) + '…';
      g.fillText(label, clsX, y - 1);
      g.textAlign = 'right'; g.fillStyle = C.mid; g.fillText(pct, clsX + clsW, y - 1); g.textAlign = 'left';
    }
    if (PT) { this.drawNotesPortrait(S, Lo); return; }

    // ---- edges (bucketed by alpha to keep state changes low)
    if (this.network) {
    const ALPH = [0.07, 0.14, 0.26, 0.42];
    const paths = ALPH.map(() => new Path2D());
    const hot = new Path2D();
    const push = (a, x0, y0, x1, y1) => {
      if (a < 0.04) return;
      const p = a > 0.55 ? hot : paths[Math.min(3, Math.floor(a * 5))];
      p.moveTo(x0, y0); p.lineTo(x1, y1);
    };
    this.edges[0].forEach(([s, t]) => {
      const a = layers[0].act[t] * (0.25 + 0.75 * S.gate) * 0.8;
      push(a, inPts[s][0], inPts[s][1], colX[0], nodeY(counts[1], t));
    });
    for (let i = 0; i < nL - 1; i++) {
      const A = layers[i].act, B = layers[i + 1].act;
      this.edges[i + 1].forEach(([s, t]) => {
        push(A[s] * B[t], colX[i], nodeY(A.length, s), colX[i + 1], nodeY(B.length, t));
      });
    }
    const last = layers[nL - 1].act;
    this.edges[nL].forEach(([s, t]) => {
      push(last[s] * S.out[t] * 1.3, colX[nL - 1], nodeY(last.length, s), outX - 40, rowY(t));
    });
    g.lineWidth = 1;
    paths.forEach((p, i) => { g.strokeStyle = `rgba(244,243,238,${ALPH[i]})`; g.stroke(p); });
    g.strokeStyle = 'rgba(255,91,26,.75)'; g.stroke(hot);

    // ---- nodes
    layers.forEach((L, li) => {
      const n = L.act.length;
      const sp = Math.min(bot - top - 16, n * 20) / n;
      const r = Math.max(2, Math.min(5, sp * 0.32));
      for (let i = 0; i < n; i++) {
        const x = colX[li], y = nodeY(n, i), a = L.act[i];
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
        g.fillStyle = C.bg; g.fill();
        g.strokeStyle = '#3a3a3a'; g.stroke();
        g.beginPath(); g.arc(x, y, Math.max(0.5, r * Math.sqrt(a)), 0, Math.PI * 2);
        g.globalAlpha = 0.35 + 0.65 * a;
        g.fillStyle = a > 0.62 ? LAYER_COL[li] : '#cfcec9';
        g.fill();
        g.globalAlpha = 1;
      }
    });
    }

    // ---- note neurons (meter + label), aligned with roll rows
    const lastHit = new Float64Array(BASS + 1).fill(-1);
    for (const e of this.events) if (e.t0 <= now && e.t0 > lastHit[e.row]) lastHit[e.row] = e.t0;
    g.textAlign = 'left';
    if (rowH < 12) g.font = '8px ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace';
    for (let k = 0; k < n; k++) {
      const y = rowY(k), a = S.out[k];
      const mh = Math.max(2, Math.min(6, rowH * 0.36));
      g.fillStyle = '#1c1c1c'; g.fillRect(outX - 38, y - mh / 2, 30, mh);
      g.fillStyle = a > S.thr ? C.orange : '#b9b8b3';
      g.fillRect(outX - 38, y - mh / 2, 30 * a, mh);
      g.fillStyle = C.hi; g.fillRect(outX - 38 + 30 * S.thr, y - mh / 2 - 1, 1, mh + 2);

      const age = now - lastHit[k];
      if (lastHit[k] > 0 && age < 0.25) {
        g.save();
        g.globalAlpha = 1 - age / 0.25;
        g.shadowColor = C.orange; g.shadowBlur = 12;
        g.fillStyle = C.orange;
        const q = Math.max(3, Math.min(10, rowH * 0.7));
        g.fillRect(outX + 2, y - q / 2, q, q);
        g.restore();
      }
      g.fillStyle = age < 0.25 ? '#0a0a0a' : S.chordRows[k] ? '#d8d7d2' : C.mid;
    }
    g.font = FONT;
    // bass label
    const bAge = now - lastHit[BASS];
    if (lastHit[BASS] > 0 && bAge < 0.25) {
      g.save(); g.globalAlpha = 1 - bAge / 0.25; g.fillStyle = C.blue;
      g.shadowColor = C.blue; g.shadowBlur = 12;
      g.fillRect(outX + 2, bassY - 5, 10, 10); g.restore();
    }
    g.fillStyle = lastHit[BASS] > 0 && bAge < 0.25 ? '#0a0a0a' : S.bassOn ? C.blue : C.dim;

    // ---- roll
    const win = S.win;
    const rw = rollX1 - rollX0;
    const xOf = (t) => rollX1 - ((now - t) / win) * rw;
    for (let k = 0; k < n; k++) {
      if (!S.chordRows[k]) continue;
      g.fillStyle = '#121212';
      g.fillRect(rollX0, rowY(k) - rowH / 2, rw, rowH);
    }
    g.fillStyle = '#0d1120';
    g.fillRect(rollX0, bassY - 7, rw, 14);
    for (const [step, t] of S.history) {
      if (step % 4) continue;
      const x = xOf(t);
      if (x < rollX0 || x > rollX1) continue;
      g.fillStyle = step % 16 === 0 ? '#2c2c2c' : '#171717';
      g.fillRect(Math.round(x), rTop, 1, bot - rTop);
    }
    const cutoff = now - win;
    let firstLive = 0;
    while (firstLive < this.events.length && this.events[firstLive].t1 < cutoff) firstLive++;
    if (firstLive > 0) this.events.splice(0, firstLive);
    for (const e of this.events) {
      if (e.t0 > now || (e.row !== BASS && e.row >= n)) continue;
      const x0 = Math.max(rollX0, xOf(e.t0));
      const x1 = Math.min(rollX1, xOf(Math.min(e.t1, now)));
      if (x1 <= x0) continue;
      const live = e.t1 > now;
      if (e.row === BASS) {
        g.fillStyle = live ? '#6f93ff' : C.blue;
        g.fillRect(x0, bassY - 4, Math.max(1.5, x1 - x0), 8);
      } else {
        const y = rowY(e.row), h = Math.max(2, rowH * 0.6);
        g.globalAlpha = live ? 1 : 0.45 + 0.4 * (e.vel / 127);
        g.fillStyle = live ? C.orange : C.hi;
        g.fillRect(x0, y - h / 2, Math.max(1.5, x1 - x0), h);
        g.globalAlpha = 1;
      }
    }
    g.fillStyle = C.orange;
    g.fillRect(rollX1 - 1, rTop, 1, bot - rTop);

    // ---- footer: step lights + readouts
    const fy = H - 13;
    const cur = S.curStep;
    for (let i = 0; i < 16; i++) {
      g.fillStyle = S.playing && cur === i ? C.orange : i % 4 === 0 ? '#3a3a3a' : '#222';
      g.fillRect(pad + i * 11, fy - 3, 7, 7);
    }
    g.textAlign = 'left';
    g.fillStyle = C.txt;
    g.textAlign = 'right';
    g.fillStyle = C.dim;
  }

  // Portrait: one column per note (low → high, left → right), bass lane on
  // the right; newest notes enter at the top and fall downward.
  drawNotesPortrait(S, Lo) {
    const g = this.g, now = S.now;
    const { n, colXk, laneW, my0, mh, q, ry0, ry1, bassX0, bassX1, pad, H } = Lo;
    const lastHit = new Float64Array(BASS + 1).fill(-1);
    for (const e of this.events) if (e.t0 <= now && e.t0 > lastHit[e.row]) lastHit[e.row] = e.t0;
    const mw = Math.max(2, Math.min(8, laneW * 0.4));
    for (let k = 0; k < n; k++) {
      const x = colXk(k), a = S.out[k];
      g.fillStyle = '#1c1c1c'; g.fillRect(x - mw / 2, my0, mw, mh);
      g.fillStyle = a > S.thr ? C.orange : '#b9b8b3';
      g.fillRect(x - mw / 2, my0 + mh * (1 - a), mw, mh * a);
      g.fillStyle = C.hi; g.fillRect(x - mw / 2 - 1, my0 + mh * (1 - S.thr), mw + 2, 1);
      const age = now - lastHit[k];
      if (lastHit[k] > 0 && age < 0.25) {
        g.save(); g.globalAlpha = 1 - age / 0.25;
        g.shadowColor = C.orange; g.shadowBlur = 12; g.fillStyle = C.orange;
        g.fillRect(x - q / 2, my0 + mh + 4, q, q); g.restore();
      }
    }
    const bx = (bassX0 + bassX1) / 2, bAge = now - lastHit[BASS];
    if (lastHit[BASS] > 0 && bAge < 0.25) {
      g.save(); g.globalAlpha = 1 - bAge / 0.25; g.fillStyle = C.blue;
      g.shadowColor = C.blue; g.shadowBlur = 12;
      g.fillRect(bx - 5, my0 + mh + 4, 10, 10); g.restore();
    }

    const win = S.win, rh = ry1 - ry0;
    const yOf = (t) => ry0 + ((now - t) / win) * rh;
    for (let k = 0; k < n; k++) {
      if (!S.chordRows[k]) continue;
      g.fillStyle = '#121212';
      g.fillRect(colXk(k) - laneW / 2, ry0, laneW, rh);
    }
    g.fillStyle = '#0d1120';
    g.fillRect(bassX0, ry0, bassX1 - bassX0, rh);
    for (const [step, t] of S.history) {
      if (step % 4) continue;
      const y = yOf(t);
      if (y < ry0 || y > ry1) continue;
      g.fillStyle = step % 16 === 0 ? '#2c2c2c' : '#171717';
      g.fillRect(pad, Math.round(y), bassX1 - pad, 1);
    }
    const cutoff = now - win;
    let firstLive = 0;
    while (firstLive < this.events.length && this.events[firstLive].t1 < cutoff) firstLive++;
    if (firstLive > 0) this.events.splice(0, firstLive);
    const w = Math.max(2, laneW * 0.6);
    for (const e of this.events) {
      if (e.t0 > now || (e.row !== BASS && e.row >= n)) continue;
      const y1 = Math.min(ry1, yOf(e.t0));
      const y0 = Math.max(ry0, yOf(Math.min(e.t1, now)));
      if (y1 <= y0) continue;
      const live = e.t1 > now;
      if (e.row === BASS) {
        g.fillStyle = live ? '#6f93ff' : C.blue;
        g.fillRect(bx - 4, y0, 8, Math.max(1.5, y1 - y0));
      } else {
        g.globalAlpha = live ? 1 : 0.45 + 0.4 * (e.vel / 127);
        g.fillStyle = live ? C.orange : C.hi;
        g.fillRect(colXk(e.row) - w / 2, y0, w, Math.max(1.5, y1 - y0));
        g.globalAlpha = 1;
      }
    }
    g.fillStyle = C.orange;
    g.fillRect(pad, ry0, bassX1 - pad, 1);

    const fy = H - 13, cur = S.curStep;
    for (let i = 0; i < 16; i++) {
      g.fillStyle = S.playing && cur === i ? C.orange : i % 4 === 0 ? '#3a3a3a' : '#222';
      g.fillRect(pad + i * 11, fy - 3, 7, 7);
    }
  }
}
