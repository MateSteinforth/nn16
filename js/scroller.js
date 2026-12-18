// Background layer of the screen: black, dot grid, and a 90s-demo sine
// scroller that keeps announcing the classifier's current top guess.

const MSG_SEP = '   \u2022   ';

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
    this.size = Math.max(48, Math.min(150, r.height * 0.24));
    this.font = `900 ${this.size}px "Arial Black", "Helvetica Neue", Helvetica, Arial, sans-serif`;
    // static backdrop: black + dot grid
    this.bg = document.createElement('canvas');
    this.bg.width = this.c.width; this.bg.height = this.c.height;
    const b = this.bg.getContext('2d');
    b.scale(d, d);
    b.fillStyle = '#0a0a0a'; b.fillRect(0, 0, r.width, r.height);
    b.fillStyle = '#1a1a1a';
    for (let x = 8; x < r.width; x += 16) for (let y = 8; y < r.height; y += 16) b.fillRect(x, y, 1, 1);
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
    g.font = this.font;
    g.textBaseline = 'middle';
    g.textAlign = 'left';

    // first real guess: restart the tape from the right edge so it shows up now
    if (top && top.length && !this.hadTop) {
      this.hadTop = true;
      this.tape = [];
      this.tapeEnd = this.offset + W;
    }
    // keep the tape filled one screen ahead; new text picks up the latest guess
    this.offset += dt * this.size * 1.6;
    while (this.tapeEnd - this.offset < W * 1.5) {
      const text = (this.message(top) + MSG_SEP).toUpperCase();
      for (const ch of text) {
        this.tape.push({ ch, x: this.tapeEnd });
        this.tapeEnd += g.measureText(ch).width + this.size * 0.04;
      }
    }
    while (this.tape.length && this.tape[0].x - this.offset < -this.size * 2) this.tape.shift();

    const baseY = H * 0.5, amp = H * 0.16;
    for (const gl of this.tape) {
      const x = gl.x - this.offset;
      if (x > W + this.size) break;
      if (gl.ch === ' ') continue;
      const ph = x / W;
      const y = baseY + Math.sin(now * 2.1 + ph * 6.3) * amp + Math.sin(now * 3.7 + ph * 13) * amp * 0.18;
      // per-letter hue cycling between the screen's accent colours
      const hue = (20 + 300 * (0.5 + 0.5 * Math.sin(now * 0.6 + ph * 4))) % 360;
      const rot = Math.cos(now * 2.1 + ph * 6.3) * 0.18;
      g.save();
      g.translate(x, y);
      g.rotate(rot);
      g.fillStyle = `hsla(${hue}, 85%, 58%, 0.16)`;
      g.fillText(gl.ch, 0, 0);
      // thin raster-bar highlight across the glyph
      g.fillStyle = 'rgba(255,255,255,0.05)';
      g.fillText(gl.ch, 0, -this.size * 0.04);
      g.restore();
    }
  }
}
