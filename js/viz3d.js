// Three.js view of just the network: four MobileNet layers as node grids in
// depth. It renders under the 2D canvas, which draws the webcam panel (left)
// and the sequencer (right). Edges into and out of the network attach to
// screen points supplied by the 2D layout, so they stay connected while you orbit.

import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from '../vendor/three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../vendor/three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../vendor/three/examples/jsm/postprocessing/OutputPass.js';

const LAYER_COL = [0x3d6cff, 0x22c07a, 0xf4f3ee, 0xff6fb5].map((h) => new THREE.Color(h));
const LAYER_X = [-3.3, -1.1, 1.1, 3.3];
const SP = 0.62;
const GRID = { 4: [2, 2], 8: [2, 4], 16: [4, 4], 32: [4, 8] };     // [cols (z), rows (y)]
const NET_W = 8.6, NET_H = 5.8;                                   // world extent to fit in view

function rng(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class NetView3D {
  constructor(canvas) {
    this.canvas = canvas;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }));
    r.setClearColor(0x000000, 0);   // transparent: the scroller canvas shows through
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    this.target = new THREE.Vector3(0, 0, 0);
    this.dist = 16;
    this.camera.position.copy(this.swayPos(0));

    const c = (this.controls = new OrbitControls(this.camera, canvas));
    c.target.copy(this.target);
    c.enableDamping = true; c.dampingFactor = 0.08;
    c.enablePan = false; c.enableZoom = false;     // keep page scrolling
    c.minPolarAngle = 0.7; c.maxPolarAngle = 2.2;
    c.minAzimuthAngle = -1.3; c.maxAzimuthAngle = 1.3;
    c.rotateSpeed = 0.6;
    this.lastUser = -1e9; this.dragging = false;
    this.onPick = null;          // (layerIndex) => void, set by main
    this.ray = new THREE.Raycaster();
    this.ptr = new THREE.Vector2();
    let down = null;
    canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const quick = performance.now() - down.t < 500;
      down = null;
      if (moved < 6 && quick) {
        const li = this.pick(e);
        if (li >= 0 && this.onPick) this.onPick(li);
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      canvas.style.cursor = this.pick(e) >= 0 ? 'pointer' : '';
    });
    c.addEventListener('start', () => { this.dragging = true; this.lastUser = performance.now(); });
    c.addEventListener('end', () => { this.dragging = false; this.lastUser = performance.now(); });

    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.25, 0.92);
    // add glow to colour only and leave alpha alone, so the canvas stays
    // transparent and the background scroller shows through
    const bm = bloom.blendMaterial;
    bm.blending = THREE.CustomBlending;
    bm.blendEquation = THREE.AddEquation;
    bm.blendSrc = THREE.OneFactor; bm.blendDst = THREE.OneFactor;
    bm.blendSrcAlpha = THREE.ZeroFactor; bm.blendDstAlpha = THREE.OneFactor;
    this.composer.addPass(bloom);
    this.composer.addPass(new OutputPass());

    this.M = new THREE.Matrix4(); this.V = new THREE.Vector3(); this.SC = new THREE.Vector3();
    this.C = new THREE.Color(); this.Q = new THREE.Quaternion();
    this.built = '';
    this.mid = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  swayPos(t) {
    const az = -0.45 + 0.35 * Math.sin(t * 0.08);
    const pol = 1.3 + 0.08 * Math.sin(t * 0.05 + 1);
    return new THREE.Vector3().setFromSphericalCoords(this.dist, pol, az).add(this.target);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.W = Math.max(1, rect.width); this.H = Math.max(1, rect.height);
    const dpr = Math.min(1.75, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.W, this.H, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.W, this.H);
    this.camera.aspect = this.W / this.H;
    this.mid = null;   // refit on next frame
  }

  // Centre the network in the middle region and pick a camera distance that fits it.
  fit(mid) {
    const key = `${mid.x0}|${mid.x1}|${mid.y0}|${mid.y1}|${this.W}|${this.H}`;
    if (this.mid === key) return;
    this.mid = key;
    const W = this.W, H = this.H;
    const cx = (mid.x0 + mid.x1) / 2, cy = (mid.y0 + mid.y1) / 2;
    this.camera.setViewOffset(W, H, W / 2 - cx, H / 2 - cy, W, H);
    const tanH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const fracW = Math.max(0.1, (mid.x1 - mid.x0) / W), fracH = Math.max(0.1, (mid.y1 - mid.y0) / H);
    const [nw, nh] = mid.vertical ? [NET_H, NET_W] : [NET_W, NET_H];
    const dW = nw / (2 * tanH * this.camera.aspect * fracW);
    const dH = nh / (2 * tanH * fracH);
    const dist = Math.min(60, Math.max(dW, dH) + 2.2);
    const off = this.camera.position.clone().sub(this.target);
    off.multiplyScalar(dist / (off.length() || this.dist));
    this.dist = dist;
    this.camera.position.copy(this.target).add(off);
    this.camera.updateProjectionMatrix();
  }

  // vertical: the network flows top → bottom (portrait / phone layout)
  build(layers, noteMap, vertical = false) {
    const key = layers.map((L) => L.act.length).join(',') + '|' + (noteMap ? noteMap.layer : 'mix') + '|' + vertical;
    if (key === this.built) return;
    this.built = key;
    const root = this.scene;
    while (root.children.length) root.remove(root.children[0]);
    const S = (this.group = new THREE.Group());
    if (vertical) S.rotation.z = -Math.PI / 2;   // layer x → screen y, input on top
    root.add(S);

    const grid = new THREE.GridHelper(30, 30, 0x222222, 0x141414);
    grid.position.y = vertical ? -4.6 : -2.9;
    root.add(grid);

    const frameMat = new THREE.LineBasicMaterial({ color: 0x3c3c3c });
    const selMat = new THREE.LineBasicMaterial({ color: new THREE.Color(0xff5b1a).multiplyScalar(0.9) });
    this.selLayer = noteMap ? noteMap.layer : -1;
    const sphere = new THREE.SphereGeometry(0.11, 16, 12);
    this.pos = []; this.meshes = []; this.tops = []; this.hit = [];
    layers.forEach((L, li) => {
      const n = L.act.length;
      const [cols, rows] = GRID[n] || [Math.ceil(Math.sqrt(n)), Math.ceil(n / Math.ceil(Math.sqrt(n)))];
      const pos = [];
      for (let i = 0; i < n; i++) {
        const c = i % cols, r = Math.floor(i / cols);
        pos.push(new THREE.Vector3(LAYER_X[li], (r - (rows - 1) / 2) * SP, (c - (cols - 1) / 2) * SP));
      }
      this.pos.push(pos);
      const mesh = new THREE.InstancedMesh(sphere, new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < n; i++) { mesh.setMatrixAt(i, this.M.makeTranslation(pos[i])); mesh.setColorAt(i, this.C.setScalar(0.3)); }
      S.add(mesh);
      this.meshes.push(mesh);
      const hy = (rows / 2) * SP, hz = (cols / 2) * SP, x = LAYER_X[li];
      S.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(x, -hy, -hz), new THREE.Vector3(x, hy, -hz), new THREE.Vector3(x, hy, hz), new THREE.Vector3(x, -hy, hz),
      ]), li === this.selLayer ? selMat : frameMat));
      this.tops.push(new THREE.Vector3(x, hy + 0.5, 0));
      // invisible hit box so the whole layer is clickable
      const hb = new THREE.Mesh(new THREE.BoxGeometry(0.7, hy * 2 + 0.3, hz * 2 + 0.3),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }));
      hb.position.set(x, 0, 0);
      hb.userData.layer = li;
      S.add(hb);
      this.hit.push(hb);
    });

    // edges: 'in' (2D input panel → L1), 'hid' (L → L+1), 'out' (L4 → 2D note meters)
    const R = rng(7);
    const segs = [];
    this.pos[0].forEach((p, d) => { for (let e = 0; e < 2; e++) segs.push({ kind: 'in', s: Math.floor(R() * 5), t: d }); });
    for (let li = 0; li < layers.length - 1; li++) {
      const A = this.pos[li], B = this.pos[li + 1];
      B.forEach((p, d) => { for (let e = 0; e < 4; e++) segs.push({ kind: 'hid', li, s: Math.floor(R() * A.length), t: d }); });
    }
    if (noteMap) {
      // one dedicated wire per note, straight from its channel in the chosen layer
      noteMap.nodes.forEach((s, k) => segs.push({ kind: 'map', li: noteMap.layer, s, t: k }));
    } else {
      const lastN = this.pos[layers.length - 1].length;
      for (let k = 0; k < 16; k++) for (let e = 0; e < 3; e++) segs.push({ kind: 'out', li: layers.length - 1, s: Math.floor(R() * lastN), t: k });
    }
    this.segs = segs;
    this.edgePos = new Float32Array(segs.length * 6);
    this.edgeCol = new Float32Array(segs.length * 6);
    segs.forEach((g, i) => {
      if (g.kind !== 'hid') return;
      const a = this.pos[g.li][g.s], b = this.pos[g.li + 1][g.t];
      this.edgePos.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 6);
    });
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(this.edgePos, 3).setUsage(THREE.DynamicDrawUsage));
    eg.setAttribute('color', new THREE.BufferAttribute(this.edgeCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.edges.frustumCulled = false;
    S.add(this.edges);
  }

  // Which layer (0..3) is under the pointer, or -1.
  pick(e) {
    if (!this.hit) return -1;
    const r = this.canvas.getBoundingClientRect();
    this.ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ptr, this.camera);
    const hits = this.ray.intersectObjects(this.hit, false);
    return hits.length ? hits[0].object.userData.layer : -1;
  }

  // Screen point → world point at the same camera distance as `ref`.
  anchor(sx, sy, ref, out) {
    const cam = this.camera;
    out.set((sx / this.W) * 2 - 1, -(sy / this.H) * 2 + 1, 0.5).unproject(cam);
    out.sub(cam.position).normalize();
    const d = ref.distanceTo(cam.position);
    return out.multiplyScalar(d).add(cam.position);
  }

  project(v) {
    const p = this.group.localToWorld(this.V.copy(v)).project(this.camera);
    return [((p.x + 1) / 2) * this.W, ((1 - p.y) / 2) * this.H];
  }

  // Renders one frame; returns layer label positions for the 2D overlay.
  draw(S, layout) {
    if (!this.W) return null;
    this.build(S.layers, S.noteMap, !!layout.mid.vertical);
    this.fit(layout.mid);
    const { M, SC, C, Q } = this;

    // camera sway when idle; update first so anchors use this frame's camera
    if (!this.dragging && performance.now() - this.lastUser > 6000) {
      this.camera.position.lerp(this.swayPos(performance.now() / 1000), 0.012);
    }
    this.controls.update();
    this.camera.updateMatrixWorld();

    // nodes
    S.layers.forEach((L, li) => {
      const mesh = this.meshes[li], pos = this.pos[li];
      for (let i = 0; i < pos.length; i++) {
        const a = L.act[i], s = 0.45 + 0.85 * a;
        mesh.setMatrixAt(i, M.compose(pos[i], Q, SC.set(s, s, s)));
        if (a > 0.62) C.copy(LAYER_COL[li]).multiplyScalar((li === 2 ? 0.35 : 0.5) + (li === 2 ? 0.75 : 0.9) * a);
        else C.setScalar(0.16 + 0.5 * a * a);
        mesh.setColorAt(i, C);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    });

    // edge endpoints that attach to the 2D panels
    const first = this.pos[0], lastL = this.pos[this.pos.length - 1];
    const srcL = this.selLayer >= 0 ? this.pos[this.selLayer] : lastL;
    const G = this.group;
    G.updateMatrixWorld();
    const refIn = G.localToWorld(first[Math.floor(first.length / 2)].clone());
    const refOut = G.localToWorld(srcL[Math.floor(srcL.length / 2)].clone());
    // anchors are found in world space, then stored in the group's frame
    const inW = layout.inPts.map(([x, y]) => G.worldToLocal(this.anchor(x, y, refIn, new THREE.Vector3())));
    const outW = layout.outPts.map(([x, y]) => G.worldToLocal(this.anchor(x, y, refOut, new THREE.Vector3())));

    const P = this.edgePos, col = this.edgeCol;
    this.segs.forEach((g, i) => {
      let a;
      if (g.kind === 'in') {
        const A = inW[g.s], B = first[g.t];
        P.set([A.x, A.y, A.z, B.x, B.y, B.z], i * 6);
        a = S.layers[0].act[g.t] * (0.2 + 0.8 * S.gate) * 0.7;
      } else if (g.kind === 'map') {
        const A = this.pos[g.li][g.s], B = outW[g.t];
        P.set([A.x, A.y, A.z, B.x, B.y, B.z], i * 6);
        a = 0.12 + 0.88 * S.out[g.t];          // always faintly visible so the mapping reads
        if (S.out[g.t] > S.thr) a = Math.max(a, 0.7);
      } else if (g.kind === 'out') {
        const A = lastL[g.s], B = outW[g.t];
        P.set([A.x, A.y, A.z, B.x, B.y, B.z], i * 6);
        a = S.layers[g.li].act[g.s] * S.out[g.t] * 1.3;
      } else {
        a = S.layers[g.li].act[g.s] * S.layers[g.li + 1].act[g.t];
      }
      let r, gg, b;
      if (a > 0.55) { r = 0.95 * a; gg = 0.34 * a; b = 0.1 * a; }
      else { const v = a < 0.05 ? 0 : a * 0.26; r = gg = b = v; }
      col[i * 6] = col[i * 6 + 3] = r;
      col[i * 6 + 1] = col[i * 6 + 4] = gg;
      col[i * 6 + 2] = col[i * 6 + 5] = b;
    });
    this.edges.geometry.attributes.position.needsUpdate = true;
    this.edges.geometry.attributes.color.needsUpdate = true;

    this.composer.render();

    return S.layers.map((L, i) => {
      const [x, y] = this.project(this.tops[i]);
      return { x, y, label: L.label, ch: L.ch, selected: i === this.selLayer };
    });
  }
}
