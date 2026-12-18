// Background layer of the screen: black, dot grid, and a 90s-demo sine
// scroller that keeps announcing the classifier's current top guess.

const MSG_SEP = '   \u2022   ';

// 5×7 bitmap font in an 8-pixel cell, C64 / arcade style. Rows top → bottom.
const GLYPHS = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  B: ['11110','10001','10001','11110','10001','10001','11110'],
  C: ['01110','10001','10000','10000','10000','10001','01110'],
  D: ['11110','10001','10001','10001','10001','10001','11110'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  F: ['11111','10000','10000','11110','10000','10000','10000'],
  G: ['01110','10001','10000','10111','10001','10001','01111'],
  H: ['10001','10001','10001','11111','10001','10001','10001'],
  I: ['01110','00100','00100','00100','00100','00100','01110'],
  J: ['00111','00010','00010','00010','00010','10010','01100'],
  K: ['10001','10010','10100','11000','10100','10010','10001'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  M: ['10001','11011','10101','10101','10001','10001','10001'],
  N: ['10001','10001','11001','10101','10011','10001','10001'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  Q: ['01110','10001','10001','10001','10101','10010','01101'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  W: ['10001','10001','10001','10101','10101','10101','01010'],
  X: ['10001','10001','01010','00100','01010','10001','10001'],
  Y: ['10001','10001','10001','01010','00100','00100','00100'],
  Z: ['11111','00001','00010','00100','01000','10000','11111'],
  0: ['01110','10001','10011','10101','11001','10001','01110'],
  1: ['00100','01100','00100','00100','00100','00100','01110'],
  2: ['01110','10001','00001','00010','00100','01000','11111'],
  3: ['11111','00010','00100','00010','00001','10001','01110'],
  4: ['00010','00110','01010','10010','11111','00010','00010'],
  5: ['11111','10000','11110','00001','00001','10001','01110'],
  6: ['00110','01000','10000','11110','10001','10001','01110'],
  7: ['11111','00001','00010','00100','01000','01000','01000'],
  8: ['01110','10001','10001','01110','10001','10001','01110'],
  9: ['01110','10001','10001','01111','00001','00010','01100'],
  '%': ['11000','11001','00010','00100','01000','10011','00011'],
  '"': ['01010','01010','01010','00000','00000','00000','00000'],
  "'": ['00100','00100','01000','00000','00000','00000','00000'],
  '-': ['00000','00000','00000','11111','00000','00000','00000'],
  '.': ['00000','00000','00000','00000','00000','01100','01100'],
  ',': ['00000','00000','00000','00000','01100','00100','01000'],
  ':': ['00000','01100','01100','00000','01100','01100','00000'],
  '!': ['00100','00100','00100','00100','00100','00000','00100'],
  '?': ['01110','10001','00001','00010','00100','00000','00100'],
  '*': ['00000','00000','01110','01110','01110','00000','00000'],
  '(': ['00010','00100','01000','01000','01000','00100','00010'],
  ')': ['01000','00100','00010','00010','00010','00100','01000'],
  '/': ['00000','00001','00010','00100','01000','10000','00000'],
  '&': ['01100','10010','10100','01000','10101','10010','01101'],
  '+': ['00000','00100','00100','11111','00100','00100','00000'],
};
const ALIAS = { '\u201c': '"', '\u201d': '"', '\u2019': "'", '\u2022': '*', '\u00b7': '*' };
// pre-split into pixel coordinates
const PIX = {};
for (const [ch, rows] of Object.entries(GLYPHS)) {
  const px = [];
  rows.forEach((r, y) => { for (let x = 0; x < 5; x++) if (r[x] === '1') px.push(x, y); });
  PIX[ch] = px;
}
const ADVANCE = 6;   // font pixels per character (5 + 1 gap)


export class Scroller {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.tape = [];        // [{ ch, x }] glyphs on the tape, x in tape space
    this.tapeEnd = 0;      // tape-space x where the next message is appended
    this.offset = 0;       // how far the tape has scrolled
    this.last = 0;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    const d = Math.min(2, window.devicePixelRatio || 1);
    this.W = r.width; this.H = r.height; this.dpr = d;
    this.c.width = Math.max(1, Math.round(r.width * d));
    this.c.height = Math.max(1, Math.round(r.height * d));
    this.px = Math.max(5, Math.round(Math.min(22, r.height * 0.036)));   // one font pixel, in CSS px
    // starfield: x, y, depth (depth sets speed, size and brightness)
    this.stars = Array.from({ length: Math.round((r.width * r.height) / 5000) }, () => [Math.random() * r.width, Math.random() * r.height, 0.2 + Math.random() * 0.8]);
    this.size = this.px * 8;
    // static backdrop: black + dot grid
    this.bg = document.createElement('canvas');
    this.bg.width = this.c.width; this.bg.height = this.c.height;
    const b = this.bg.getContext('2d');
    b.scale(d, d);
    b.fillStyle = '#0a0a0a'; b.fillRect(0, 0, r.width, r.height);
    this.tape = []; this.tapeEnd = 0; this.offset = 0;
  }

  message(top) {
    if (!top || !top.length) return 'nn-16  \u00b7  neural network sequencer  \u00b7  move to play';
    const [name, p] = top[0];
    return `the network sees  \u201c${name}\u201d  ${Math.round(p * 100)}%`;
  }

  draw(top) {
    const g = this.g, W = this.W, H = this.H;
    if (!W || !H) return;
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, this.last ? now - this.last : 0);
    this.last = now;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.bg, 0, 0);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // first real guess: restart the tape from the right edge so it shows up now
    if (top && top.length && !this.hadTop) {
      this.hadTop = true;
      this.tape = [];
      this.tapeEnd = this.offset + W;
    }
    // keep the tape filled ahead; new text always picks up the latest guess
    const P = this.px, adv = ADVANCE * P;
    this.offset += dt * P * 18;
    while (this.tapeEnd - this.offset < W * 1.5) {
      const text = (this.message(top) + MSG_SEP).toUpperCase();
      for (const raw of text) {
        const ch = ALIAS[raw] || raw;
        this.tape.push({ ch: PIX[ch] ? ch : ' ', x: this.tapeEnd });
        this.tapeEnd += adv;
      }
    }
    while (this.tape.length && this.tape[0].x - this.offset < -adv) this.tape.shift();

    // starfield drifting left
    for (const st of this.stars) {
      st[0] -= dt * 14 * st[2];
      if (st[0] < 0) { st[0] += W; st[1] = Math.random() * H; }
      const tw = 0.55 + 0.45 * Math.sin(now * 3 + st[1]);
      g.fillStyle = `rgba(255,255,255,${0.12 + 0.35 * st[2] * tw})`;
      const sz = st[2] > 0.8 ? 2 : 1;
      g.fillRect(Math.round(st[0]), Math.round(st[1]), sz, sz);
    }

    // copper bars: thin rainbow lines along the top and bottom edges
    const cop = g.createLinearGradient(0, 0, W, 0);
    for (let i = 0; i <= 6; i++) cop.addColorStop(i / 6, `hsla(${(i * 60 + now * 50) % 360}, 95%, 55%, 0.55)`);
    g.fillStyle = cop;
    g.fillRect(0, 2, W, 2);
    g.fillRect(0, H - 4, W, 2);

    // sine scroller: letters stay upright and only shift up/down; each letter
    // is one solid colour from a rainbow that runs across the screen
    const baseY = H * 0.5 - 3.5 * P, amp = H * 0.3;
    for (const gl of this.tape) {
      const x = gl.x - this.offset;
      if (x > W) break;
      if (gl.ch === ' ' || x < -adv) continue;
      const xr = Math.round(x);
      const y0 = Math.round(baseY + Math.sin(now * 2.0 + (x / W) * 7.5) * amp);
      const hue = ((x / W) * 300 + now * 40) % 360;
      const px = PIX[gl.ch];
      // drop shadow one font-pixel down/right, then the letter
      g.fillStyle = 'rgba(0,0,0,0.55)';
      for (let i = 0; i < px.length; i += 2) g.fillRect(xr + (px[i] + 0.5) * P, y0 + (px[i + 1] + 0.5) * P, P, P);
      g.fillStyle = `hsla(${hue}, 95%, 58%, 0.28)`;
      for (let i = 0; i < px.length; i += 2) g.fillRect(xr + px[i] * P, y0 + px[i + 1] * P, P, P);
      // top highlight row, like the shiny edge on the reference
      g.fillStyle = `hsla(${hue}, 100%, 85%, 0.22)`;
      for (let i = 0; i < px.length; i += 2) if (px[i + 1] === 0 || GLYPHS[gl.ch][px[i + 1] - 1][px[i]] === '0') g.fillRect(xr + px[i] * P, y0 + px[i + 1] * P, P, Math.max(1, P * 0.3));
    }
  }
}
