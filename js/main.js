import { Net, N_OUT } from './net.js';
import { Sequencer, SCALES, SOURCES, NOTE_NAMES, noteName } from './music.js';
import { Synth } from './synth.js';
import { Midi } from './midi.js';
import { Viz } from './viz.js';
import { NetView3D } from './viz3d.js';
import { setupKnob } from './ui.js';
import { Scroller } from './scroller.js';

const $ = (s) => document.querySelector(s);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

// ---------------------------------------------------------------- settings
const DEFAULTS = {
  bpm: 96, sens: 0.5, guide: 0, tone: 0.5, simplify: 0.55, vol: 0.8, source: 3,
  scale: 0, root: 9, octave: 0, bass: true, pad: true, audio: true, leadCh: 0, bassCh: 1, padCh: 2,
};
let P = { ...DEFAULTS };
// saved settings are untrusted input: keep only known keys of the right type, in range
const RANGES = { bpm: [60, 160], sens: [0, 1], guide: [0, 1], tone: [0, 1], simplify: [0, 1], vol: [0, 1],
  scale: [0, SCALES.length - 1], root: [0, 11], octave: [-2, 2], leadCh: [0, 15], bassCh: [0, 15], padCh: [0, 15] };
try {
  const saved = JSON.parse(localStorage.getItem('nn16.v2') || '{}');
  for (const k of Object.keys(DEFAULTS)) {
    const v = saved && saved[k];
    if (RANGES[k]) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        const int = ['bpm', 'scale', 'root', 'octave', 'leadCh', 'bassCh', 'padCh'].includes(k);
        P[k] = clamp(int ? Math.round(v) : v, RANGES[k][0], RANGES[k][1]);
      }
    } else if (k === 'source') {
      if (['mix', 0, 1, 2, 3].includes(v)) P.source = v;
    } else if (typeof v === 'boolean') P[k] = v;
  }
} catch (_) { /* ignore */ }
const save = () => { try { localStorage.setItem('nn16.v2', JSON.stringify(P)); } catch (_) { /* ignore */ } };

// ---------------------------------------------------------------- state
const brain = { out: new Float32Array(N_OUT), gate: 0 };
// Network in 3D (Three.js) between 2D input + sequencer panels.
// Falls back to the all-2D view if WebGL can't start.
const scroller = new Scroller($('#bgfx'));
let net3d = null, viz;
try { net3d = new NetView3D($('#gl')); viz = new Viz($('#viz'), { network: false }); }
catch (e) { console.warn('3d view unavailable, using 2d', e); $('#gl').remove(); viz = new Viz($('#viz')); }
const net = new Net();
const midi = new Midi();
let ctx = null, synth = null, seq = null;
let mode = null;              // 'cam' | 'mouse'
let netFailed = false;

const video = Object.assign(document.createElement('video'), { playsInline: true, muted: true });
const srcCanvas = Object.assign(document.createElement('canvas'), { width: 224, height: 224 });
const sctx = srcCanvas.getContext('2d');
const motCanvas = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
const mctx = motCanvas.getContext('2d', { willReadFrequently: true });
const gray = new Uint8Array(64 * 48);
const prevGray = new Uint8Array(64 * 48);
const motionMap = new Uint8Array(64 * 48);
let motion = 0, cx = 0.5;
let motCrop = [0, 0, 64, 48];
const ptr = { x: 0.5, y: 0.5 };
const trail = [];

// ---------------------------------------------------------------- status
const status = (msg) => { $('#status').textContent = msg; };
const led = (id, cls) => {
  const el = $(`#led-${id}`);
  el.classList.remove('on', 'ok');
  if (cls) el.classList.add(cls);
};
const ovMsg = (msg) => { $('#ov-msg').textContent = msg; };

// ---------------------------------------------------------------- input
function drawSource(now) {
  if (mode === 'cam' && video.readyState >= 2) {
    const vw = video.videoWidth, vh = video.videoHeight, s = Math.min(vw, vh);
    sctx.save(); if (mirror) { sctx.translate(224, 0); sctx.scale(-1, 1); }
    sctx.drawImage(video, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, 224, 224);
    sctx.restore();
    // where the square network crop sits inside the 64×48 motion frame
    motCrop = [((vw - s) / 2 / vw) * 64, ((vh - s) / 2 / vh) * 48, (s / vw) * 64, (s / vh) * 48];
    mctx.save(); if (mirror) { mctx.translate(64, 0); mctx.scale(-1, 1); }
    mctx.drawImage(video, 0, 0, vw, vh, 0, 0, 64, 48);
    mctx.restore();
    return true;
  }
  if (mode === 'mouse') {
    const g = sctx;
    g.fillStyle = '#3b3b3b'; g.fillRect(0, 0, 224, 224);
    g.fillStyle = '#6c6c6c'; g.fillRect(18, 140, 64, 84);
    g.fillStyle = '#1e1e1e'; g.beginPath(); g.arc(172, 58, 30, 0, 7); g.fill();
    trail.push({ x: ptr.x * 224, y: ptr.y * 224 });
    if (trail.length > 14) trail.shift();
    trail.forEach((p, i) => {
      const a = (i + 1) / trail.length;
      g.fillStyle = `hsl(${(now / 20 + i * 12) % 360} 80% ${25 + a * 55}%)`;
      g.beginPath(); g.arc(p.x, p.y, 6 + a * 22, 0, 7); g.fill();
    });
    mctx.drawImage(srcCanvas, 0, 0, 64, 48);
    motCrop = [0, 0, 64, 48];
    return true;
  }
  return false;
}

function computeMotion() {
  const d = mctx.getImageData(0, 0, 64, 48).data;
  let cnt = 0, sx = 0;
  for (let i = 0; i < 3072; i++) {
    const p = i * 4;
    const v = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
    gray[i] = v;
    const m = Math.abs(v - prevGray[i]) > 22 ? 1 : 0;
    motionMap[i] = m;
    if (m) { cnt++; sx += i % 64; }
    prevGray[i] = v;
  }
  if (skipMotion > 0) { skipMotion--; motionMap.fill(0); cnt = 0; }
  motion = cnt / 3072;
  if (cnt > 6) cx += 0.25 * (sx / cnt / 63 - cx);
}

// Turn network output + motion into the 16 smoothed note activations.
function updateBrain() {
  const sensK = 0.4 + P.sens * 2.1;
  const gateT = clamp(((motion - 0.004) * sensK) / 0.05, 0, 1);
  brain.gate += (gateT > brain.gate ? 0.35 : 0.04) * (gateT - brain.gate);
  const guide = net.ready ? P.guide : 1;
  const nN = SOURCES[P.source].n;
  const alpha = lerp(0.55, 0.18, P.simplify);
  // soft on/off: modest movement opens the full range, stillness = silence
  const knee = Math.pow(clamp(brain.gate / 0.3, 0, 1), 0.7);
  for (let k = nN; k < N_OUT; k++) brain.out[k] = 0;
  for (let k = 0; k < nN; k++) {
    // ~25% of neurons sit above threshold while you move.
    const netT = net.ready ? sigmoid(2.2 * net.outZ[k] - 0.8) : 0;
    // "guide": horizontal motion position steers pitch (left = low).
    const gauss = Math.exp(-((k / (nN - 1) - cx) ** 2) / (2 * 0.09 * 0.09));
    const steer = Math.max(0.5 * netT, gauss * (0.6 + 0.4 * netT));
    const mix = (1 - guide) * netT + guide * steer;
    const target = clamp(mix, 0, 1) * knee;
    brain.out[k] += alpha * (target - brain.out[k]);
    if (!Number.isFinite(brain.out[k])) brain.out[k] = 0;
  }
}

// ---------------------------------------------------------------- events → sound
function onEvent(e) {
  if (synth && P.audio) {
    if (e.voice === 'pad') synth.pad(e.notes, e.vel, e.time, e.dur);
    else synth[e.voice](e.midi, e.vel, e.time, e.dur);
  }
  if (midi.port) {
    const lat = ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000;
    const ts = performance.now() + (e.time - ctx.currentTime) * 1000 + lat;
    if (e.voice === 'pad') for (const m of e.notes) midi.note(P.padCh, m, e.vel, ts, e.dur * 1000);
    else midi.note(e.voice === 'lead' ? P.leadCh : P.bassCh, e.midi, e.vel, ts, e.dur * 1000);
  }
  if (e.voice !== 'pad') viz.addEvent(e);
  else if (window.nn16) { const a = (window.nn16.pads = window.nn16.pads || []); a.push(e.notes); if (a.length > 20) a.shift(); }
}

// ---------------------------------------------------------------- render loop
let lastT = performance.now(), fps = 60, netMs = 0, idleT = 0;
const fakeLayers = [4, 8, 16, 32].map((n, i) => ({ label: `pw·${['02', '05', '09', '13'][i]}`, ch: [32, 64, 128, 256][i], act: new Float32Array(n) }));

function frame(now) {
  requestAnimationFrame(frame);
  const dt = now - lastT; lastT = now;
  fps = lerp(fps, 1000 / Math.max(1, dt), 0.05);

  if (mode && drawSource(now)) {
    computeMotion();
    if (net.ready && !net.busy) {
      const t0 = performance.now();
      net.infer(srcCanvas).then((ok) => { if (ok) netMs = lerp(netMs, performance.now() - t0, 0.1); })
        .catch((e) => console.error(e));
    }
    updateBrain();
  } else {
    // idle animation behind the start screen
    idleT += dt / 1000;
    fakeLayers.forEach((L, li) => L.act.forEach((_, i) => {
      L.act[i] = 0.5 + 0.5 * Math.sin(idleT * (0.6 + li * 0.2) + i * 0.9 + li);
    }));
    for (let k = 0; k < N_OUT; k++) brain.out[k] = 0.3 + 0.3 * Math.sin(idleT * 0.8 + k * 0.5);
  }
  const st = buildState();
  scroller.draw(st.top);
  if (net3d) st.netLabels = net3d.draw(st, viz.layout(st.layers, st.nNotes));
  viz.draw(st);
}

function buildState() {
  const at = ctx ? ctx.currentTime : performance.now() / 1000;
  let curStep = 0;
  const hist = seq ? seq.history : [];
  for (let i = hist.length - 1; i >= 0; i--) if (hist[i][1] <= at) { curStep = hist[i][0] % 16; break; }
  const s = seq || shadowSeq;
  const rowLabels = [], chordRows = [];
  const nN = SOURCES[P.source].n;
  for (let k = 0; k < nN; k++) {
    rowLabels.push(noteName(s.midiOf(k)));
    chordRows.push(s.isChordTone(s.degOf(k)));
  }
  const using = mode === 'cam' ? 'cam' : mode === 'mouse' ? 'ptr' : '—';
  return {
    now: at,
    gray: mode ? gray : null,
    src: mode ? srcCanvas : null,
    motCrop,
    motionMap: mode ? motionMap : null,
    layers: net.ready ? net.layers : fakeLayers,
    fm: net.ready ? net.fm : null,
    out: brain.out,
    gate: brain.gate,
    cx,
    guide: net.ready ? P.guide : 1,
    thr: s.thr(),
    history: hist,
    win: (16 * 60) / P.bpm,
    rowLabels, chordRows,
    chordLabel: seq ? seq.chordName() : '',
    nNotes: nN,
    noteMap: net.ready ? net.noteMap : (P.source === 'mix' ? null : { layer: P.source, nodes: Array.from({ length: nN }, (_, k) => k) }),
    top: net.ready ? net.top : [],
    sourceDesc: SOURCE_DESC[P.source],
    bpm: P.bpm,
    simplify: P.simplify,
    scaleName: SCALES[P.scale][0],
    rootName: NOTE_NAMES[P.root],
    bassOn: P.bass,
    playing: !!(seq && seq.playing),
    curStep,
    perf: `${using} · ${Math.round(fps)}fps${net.ready ? ` · net ${Math.round(netMs)}ms` : netFailed ? ' · net off' : ''}`,
  };
}

// A sequencer without an audio context, just for labels before start.
const shadowSeq = new Sequencer({ currentTime: 0 }, brain, () => {});

// ---------------------------------------------------------------- note source
const SOURCE_DESC = {
  mix: 'mix · 16 notes, each a random blend of 32 deep channels (pw·09 + pw·13)',
  0: 'pw·02 · early: edges, colour contrast · 4 channels → 4 notes, one voice, slow',
  1: 'pw·05 · textures, corners, patterns · 8 channels → 8 notes, sparse',
  2: 'pw·09 · shapes and object parts · 16 channels → 16 notes, busier',
  3: 'pw·13 · deepest, object-level · 32 channels → 32 notes, dense and polyphonic',
};
if (net3d) net3d.onPick = (li) => { P.source = li; apply(); };   // click a layer in 3D

// ---------------------------------------------------------------- apply settings
function apply() {
  for (const s of [seq, shadowSeq]) {
    if (!s) continue;
    s.bpm = P.bpm; s.simplify = P.simplify; s.scale = SCALES[P.scale][1];
    s.root = P.root; s.octave = P.octave; s.bassOn = P.bass; s.padOn = P.pad;
    s.nNotes = SOURCES[P.source].n; s.complexity = SOURCES[P.source].complexity;
  }
  if (synth) {
    synth.setBpm(P.bpm); synth.setTone(P.tone); synth.setVolume(P.vol); synth.setMuted(!P.audio);
  }
  midi.leadCh = P.leadCh; midi.bassCh = P.bassCh; midi.padCh = P.padCh;
  if (net.source !== P.source) viz.events.length = 0;   // rows mean different notes now
  net.setSource(P.source);
  $('#scale-name').textContent = SCALES[P.scale][0];
  $('#oct-val').textContent = (P.octave > 0 ? '+' : '') + P.octave;
  $('#audio').setAttribute('aria-pressed', P.audio);
  $('#bass').setAttribute('aria-pressed', P.bass);
  $('#pad').setAttribute('aria-pressed', P.pad);
  document.querySelectorAll('.pk').forEach((k) => {
    const sel = +k.dataset.pc === P.root;
    k.classList.toggle('sel', sel);
    k.setAttribute('aria-pressed', sel);
  });
  led('audio', ctx && P.audio ? 'on' : null);
  save();
}

function updatePlay() {
  const on = !!(seq && seq.playing);
  $('#play').classList.toggle('playing', on);
  $('#play-glyph').textContent = on ? '■' : '▶';
}

// ---------------------------------------------------------------- controls
setupKnob($('#enc-bpm'), { min: 60, max: 160, step: 1, value: P.bpm, def: DEFAULTS.bpm, format: (v) => `${v}`, onChange: (v) => { P.bpm = v; apply(); } });
setupKnob($('#enc-sens'), { min: 0, max: 1, step: 0.01, value: P.sens, def: DEFAULTS.sens, format: (v) => `${Math.round(v * 100)}`, onChange: (v) => { P.sens = v; apply(); } });
setupKnob($('#enc-guide'), { min: 0, max: 1, step: 0.01, value: P.guide, def: DEFAULTS.guide, format: (v) => `${Math.round(v * 100)}`, onChange: (v) => { P.guide = v; apply(); } });
setupKnob($('#enc-tone'), { min: 0, max: 1, step: 0.01, value: P.tone, def: DEFAULTS.tone, format: (v) => `${Math.round(v * 100)}`, onChange: (v) => { P.tone = v; apply(); } });

setupKnob($('#enc-simplify'), { min: 0, max: 1, step: 0.01, value: P.simplify, def: DEFAULTS.simplify, format: (v) => `${Math.round(v * 100)}`, onChange: (v) => { P.simplify = v; apply(); } });
setupKnob($('#enc-vol'), { min: 0, max: 1, step: 0.01, value: P.vol, def: DEFAULTS.vol, format: (v) => `${Math.round(v * 100)}`, onChange: (v) => { P.vol = v; apply(); } });

// root keyboard: one octave, white + black keys
(function buildKeyboard() {
  const kb = $('#keyboard');
  const whites = [0, 2, 4, 5, 7, 9, 11];
  const blacks = { 1: 0, 3: 1, 6: 3, 8: 4, 10: 5 };  // pc → index of white key to its left
  whites.forEach((pc, i) => {
    const b = document.createElement('button');
    b.className = 'pk w'; b.dataset.pc = pc; b.style.left = `${(i * 100) / 7}%`;
    b.setAttribute('aria-label', `root ${NOTE_NAMES[pc]}`);
    kb.appendChild(b);
  });
  for (const [pc, wi] of Object.entries(blacks)) {
    const b = document.createElement('button');
    b.className = 'pk b'; b.dataset.pc = pc; b.style.left = `calc(${((+wi + 1) * 100) / 7}% - 4.7%)`;
    b.setAttribute('aria-label', `root ${NOTE_NAMES[pc]}`);
    kb.appendChild(b);
  }
  kb.addEventListener('click', (e) => {
    const k = e.target.closest('.pk');
    if (!k) return;
    P.root = +k.dataset.pc; apply();
  });
})();

const stepScale = (d) => { P.scale = (P.scale + d + SCALES.length) % SCALES.length; apply(); };
$('#scale-prev').addEventListener('click', () => stepScale(-1));
$('#scale-next').addEventListener('click', () => stepScale(1));
$('#oct-down').addEventListener('click', () => { P.octave = Math.max(-2, P.octave - 1); apply(); });
$('#oct-up').addEventListener('click', () => { P.octave = Math.min(2, P.octave + 1); apply(); });
$('#bass').addEventListener('click', () => { P.bass = !P.bass; apply(); });
$('#pad').addEventListener('click', () => { P.pad = !P.pad; apply(); });
$('#audio').addEventListener('click', () => { P.audio = !P.audio; apply(); });
$('#play').addEventListener('click', togglePlay);

function panic() {
  midi.panic();
  if (synth) { synth.setMuted(true); setTimeout(() => apply(), 120); }
}

async function togglePlay() {
  if (!seq) { await start(false); return; }
  if (seq.playing) { seq.stop(); midi.panic(); } else { await ctx.resume(); seq.start(); }
  updatePlay();
}

// MIDI
for (const id of ['#ch-lead', '#ch-bass', '#ch-pad']) {
  const sel = $(id);
  for (let c = 0; c < 16; c++) sel.add(new Option(String(c + 1), c));
}
$('#ch-lead').value = P.leadCh;
$('#ch-bass').value = P.bassCh;
$('#ch-pad').value = P.padCh;
$('#ch-pad').addEventListener('change', (e) => { midi.panic(); P.padCh = +e.target.value; apply(); });
$('#ch-lead').addEventListener('change', (e) => { midi.panic(); P.leadCh = +e.target.value; apply(); });
$('#ch-bass').addEventListener('change', (e) => { midi.panic(); P.bassCh = +e.target.value; apply(); });

function fillPorts() {
  const sel = $('#midi-out');
  const cur = midi.port ? midi.port.id : sel.value;
  sel.innerHTML = '';
  sel.add(new Option('— none —', ''));
  for (const o of midi.outputs()) sel.add(new Option(o.name, o.id));
  sel.disabled = false;
  sel.value = midi.outputs().some((o) => o.id === cur) ? cur : '';
  if (!sel.value && midi.outputs().length) { sel.value = midi.outputs()[0].id; }
  midi.select(sel.value);
  led('midi', midi.port ? 'on' : null);
}
midi.onchange = fillPorts;
$('#midi-enable').addEventListener('click', async () => {
  try {
    await midi.enable();
    $('#midi-enable').setAttribute('aria-pressed', 'true');
    fillPorts();
    status(midi.outputs().length ? 'midi ready' : 'midi on · no output ports found (mac: enable the IAC driver)');
  } catch (e) {
    status(e.message || 'midi permission denied');
  }
});
$('#midi-out').addEventListener('change', (e) => {
  midi.select(e.target.value);
  led('midi', midi.port ? 'on' : null);
});

// keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'm' || e.key === 'M') { P.audio = !P.audio; apply(); }
  else if (e.key === 'c' || e.key === 'C') toggleInput();
  else if (e.key === 'f' || e.key === 'F') flipCamera();
  else if (e.key >= '1' && e.key <= '5') { P.source = e.key === '1' ? 'mix' : +e.key - 2; apply(); }
  else if (e.key === 'ArrowLeft') stepScale(-1);
  else if (e.key === 'ArrowRight') stepScale(1);
  else if (e.key === 'Escape') panic();
});

// pointer input (fallback mode, also nice on touch screens)
$('#screen').addEventListener('pointermove', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  ptr.x = clamp((e.clientX - r.left) / r.width, 0, 1);
  ptr.y = clamp((e.clientY - r.top) / r.height, 0, 1);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { brain.gate = 0; brain.out.fill(0); midi.panic(); }
});

// ---------------------------------------------------------------- input switch
let stream = null, skipMotion = 0;
// camera choice: phones flip front/back by facingMode, desktops cycle devices
const isTouch = navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches;
let facing = 'user', camIdx = 0, cams = [], mirror = true;

const isBack = (d) => /back|rear|environment|r\u00fcck|arri|tr\u00e1s|tras|posterior/i.test(d.label);
// the camera to open: on phones the plain front / back camera (labels are
// known after permission), on desktop the device at camIdx
function pickCam() {
  if (!cams.length || !cams[0].label) return null;
  if (!isTouch) return cams[camIdx] || null;
  const list = cams.filter((d) => (facing === 'environment') === isBack(d));
  // prefer the plain wide camera over ultra-wide / tele / dual
  return list.find((d) => !/ultra|tele|dual|triple/i.test(d.label)) || list[0] || null;
}
function camConstraints(exactFacing = false) {
  const v = { width: { ideal: 640 }, height: { ideal: 480 } };
  const d = pickCam();
  if (d) v.deviceId = { exact: d.deviceId };
  else v.facingMode = exactFacing ? { exact: facing } : facing;
  return { video: v, audio: false };
}

async function listCams() {
  try {
    cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  } catch { cams = []; }
  const cur = stream && stream.getVideoTracks()[0];
  const id = cur && cur.getSettings().deviceId;
  const i = cams.findIndex((d) => d.deviceId === id);
  if (i >= 0) camIdx = i;
  if (isTouch && cur) {
    const fm = cur.getSettings().facingMode;
    facing = fm ? (fm === 'environment' ? 'environment' : 'user') : isBack(cur) ? 'environment' : 'user';
  }
  $('#flip').hidden = $('#flip-cap').hidden = cams.length < 2;
}

function updateMirror() {
  const t = stream && stream.getVideoTracks()[0];
  const fm = t && t.getSettings().facingMode;
  // mirror the selfie camera only; rear / external cameras show as-is
  mirror = fm ? fm === 'user' : isTouch ? facing === 'user' : camIdx === 0 || cams.length < 2 || /face|front|built-in|integrated/i.test(cams[camIdx]?.label || '');
}

async function flipCamera() {
  if (mode !== 'cam' || switching) return;
  switching = true;
  const prev = { facing, camIdx };
  try {
    if (isTouch) facing = facing === 'user' ? 'environment' : 'user';
    else camIdx = (camIdx + 1) % Math.max(1, cams.length);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia(camConstraints(true));
    } catch (e) {
      console.warn(e);
      ({ facing, camIdx } = prev);
      stream = await navigator.mediaDevices.getUserMedia(camConstraints());
    }
    await listCams();
    video.srcObject = stream;
    await video.play();
    updateMirror();
    skipMotion = 3;
    const t = stream.getVideoTracks()[0];
    status(`camera · ${t.label || facing}`.toLowerCase());
    ovMsg('');
  } catch (e) {
    console.warn(e);
    await setInput('mouse');
  } finally { switching = false; }
}

async function setInput(want) {
  if (want === 'cam') {
    try {
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia(camConstraints());
        video.srcObject = stream;
      }
      await video.play();
      mode = 'cam';
      await listCams();
      updateMirror();
    } catch (e) {
      console.warn(e);
      stream = null;
      mode = 'mouse';
      status('camera unavailable · using pointer input');
    }
  } else {
    // release the camera so the browser's camera light goes off
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; }
    mode = 'mouse';
    trail.length = 0;
  }
  if (mode !== 'cam') $('#flip').hidden = $('#flip-cap').hidden = true;
  skipMotion = 2;   // ignore the frame-difference spike from swapping sources
  led('cam', mode === 'cam' ? 'on' : null);
  const b = $('#input');
  b.setAttribute('aria-pressed', String(mode === 'cam'));
  $('#input-glyph').textContent = mode === 'cam' ? '◉' : '↖';
  b.setAttribute('aria-label', `Input: ${mode === 'cam' ? 'camera' : 'pointer'} (C to switch)`);
  $('#input-cap').textContent = mode === 'cam' ? 'cam' : 'pointer';
  if (seq && seq.playing) status(mode === 'cam' ? 'camera input' : 'pointer input · move across the screen');
  return mode;
}

let switching = false;
async function toggleInput() {
  if (switching) return;
  if (!seq) { await start(true); return; }
  switching = true;
  try { await setInput(mode === 'cam' ? 'mouse' : 'cam'); } finally { switching = false; }
}
$('#input').addEventListener('click', toggleInput);
$('#flip').addEventListener('click', flipCamera);

// ---------------------------------------------------------------- start
// iOS: Web Audio is muted by the ring/silent switch unless the page's audio
// session is "playback". Safari 17+ has an API for it; older iOS gets the
// same effect from a silent looping <audio> element started on a tap.
let silentEl = null;
function unlockIOSAudio() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  if (silentEl || !/iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent))) return;
  // 0.1 s of 8 kHz 8-bit silence as a WAV
  const n = 800, b = new Uint8Array(44 + n), v = new DataView(b.buffer);
  const str = (o, t) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, 'data'); v.setUint32(40, n, true); b.fill(128, 44);
  silentEl = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
  silentEl.loop = true; silentEl.setAttribute('playsinline', '');
  silentEl.play().catch(() => {});
}
// iOS suspends or "interrupts" the context (camera start, calls, app switch):
// resume on the next touch
for (const ev of ['pointerdown', 'touchend', 'keydown']) {
  document.addEventListener(ev, () => {
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
    if (silentEl && silentEl.paused) silentEl.play().catch(() => {});
  }, { passive: true });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
});

async function start(useCam) {
  $('#start-cam').disabled = $('#start-mouse').disabled = true;
  ovMsg('booting…');
  try {
    unlockIOSAudio();
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      synth = new Synth(ctx);
      seq = new Sequencer(ctx, brain, onEvent);
    }
    // iOS only unlocks audio for sound started inside the tap itself
    const blip = ctx.createBufferSource();
    blip.buffer = ctx.createBuffer(1, 1, 22050);
    blip.connect(ctx.destination); blip.start(0);
    await ctx.resume();
    apply();

    if (useCam) ovMsg('waiting for camera permission…');
    await setInput(useCam ? 'cam' : 'mouse');

    if (!net.ready && !netFailed) {
      ovMsg('loading network…');
      try {
        await net.load('model/mobilenet_v1_025/model.json', 'model/imagenet_classes.json', (p) => ovMsg(`loading network ${Math.round(p * 100)}%`));
        led('net', 'ok');
      } catch (e) {
        console.error(e);
        netFailed = true;
        status('network failed to load · motion-only mode');
      }
    }

    $('#overlay').classList.add('hidden');
    seq.start();
    updatePlay();
    if (mode === 'mouse') status(netFailed ? 'pointer mode · motion only' : 'pointer mode · move across the screen');
    else if (!netFailed) status('move to play · try simplify + guide');
  } catch (e) {
    console.error(e);
    ovMsg(`error: ${e.message}`);
    $('#start-cam').disabled = $('#start-mouse').disabled = false;
  }
}

$('#start-cam').addEventListener('click', () => start(true));
$('#start-mouse').addEventListener('click', () => start(false));

window.nn16 = { brain, net, viz, net3d, P };  // handy for poking around in devtools
apply();
if (!midi.supported) $('#midi-enable').title = 'web midi is not available in this browser';
requestAnimationFrame(frame);
