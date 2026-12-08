import * as d3 from 'd3';
import { INKS, P05, P98, SHARED_MAX, features, all } from './data.js';

// Shared geometry: project once into a fixed "base" space, keep a Path2D per postcode.
const BASE = [1000, 1200];
const projection = d3.geoMercator().fitSize(BASE, { type: 'FeatureCollection', features });
const pathGen = d3.geoPath(projection);
const PATHS = features.map((f) => new Path2D(pathGen(f)));
const BOUNDS = features.map((f) => pathGen.bounds(f));
const NL_BOUNDS = pathGen.bounds({ type: 'FeatureCollection', features });
export { projection };

// Small deterministic hash -> [0,1) floats, so the planted map is stable while panning.
function hash(i, j, l) {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(l + 7, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  const a = (h >>> 0) / 4294967296;
  let h2 = Math.imul(h ^ 0x9e3779b9, 2654435761);
  h2 ^= h2 >>> 15;
  const b = (h2 >>> 0) / 4294967296;
  let h3 = Math.imul(h2 ^ 0x85ebca6b, 3266489917);
  h3 ^= h3 >>> 16;
  return [a, b, (h3 >>> 0) / 4294967296];
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const GROW_DELAY = [0.3, 0.15, 0]; // trees, bushes, grass
const growEase = d3.easeBackOut.overshoot(1.4);

export function boundsOf(pcs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pcs) {
    const [[a, b], [c, d]] = BOUNDS[p.idx];
    x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d);
  }
  return [[x0, y0], [x1, y1]];
}

export class MapView {
  constructor(el, { interactive = false, onHover = null, onClick = null, insetLeft = () => 0, insetBottom = () => 0 } = {}) {
    this.insetLeft = insetLeft;
    this.insetBottom = insetBottom;
    this.el = el;
    this.opts = { mode: 'inks', scale: 'shared', inks: { t: true, b: true, g: true }, focus: null };
    this.onHover = onHover;
    this.onClick = onClick;
    this.canvas = document.createElement('canvas');
    this.overlay = document.createElement('canvas');
    this.canvas.className = 'ink-layer';
    this.overlay.className = 'ink-overlay';
    el.append(this.canvas, this.overlay);
    this.ctx = this.canvas.getContext('2d');
    this.octx = this.overlay.getContext('2d');
    this.idCanvas = document.createElement('canvas');
    this.idCtx = this.idCanvas.getContext('2d', { willReadFrequently: true });
    this.snap = document.createElement('canvas');
    this.t = d3.zoomIdentity;
    this.hoverIdx = -1;
    this.pinIdx = -1;
    this.idKey = '';
    this.growP = 1; // 0..1 progress of the "plants grow in" animation
    // Paper colour behind the map. The canvas paints it first and multiplies the inks onto it.
    const bg = getComputedStyle(el).backgroundColor;
    this.paper = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#f2ede1';

    this.resize();
    new ResizeObserver(() => { this.resize(); this.render(); }).observe(el);

    if (interactive) {
      this.zoom = d3.zoom()
        .scaleExtent([this.fitK * 0.8, this.fitK * 60])
        .on('zoom', (e) => { this.stopGrow(); this.t = e.transform; this.fast(); this.scheduleRender(); })
        .on('start', () => this.setHover(-1));
      d3.select(this.overlay).call(this.zoom).call(this.zoom.transform, this.t);
    }
    this.overlay.addEventListener('mousemove', (e) => {
      if (this.pending) return;
      const r = this.overlay.getBoundingClientRect();
      this.setHover(this.idAt(e.clientX - r.left, e.clientY - r.top), e);
    });
    this.overlay.addEventListener('mouseleave', () => this.setHover(-1));
    this.overlay.addEventListener('click', (e) => {
      const r = this.overlay.getBoundingClientRect();
      const idx = this.idAt(e.clientX - r.left, e.clientY - r.top);
      if (idx >= 0 && this.onClick) this.onClick(all[idx], e);
    });
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const first = !this.W;
    this.W = w; this.H = h; this.dpr = dpr;
    for (const c of [this.canvas, this.overlay]) { c.width = w * dpr; c.height = h * dpr; c.style.width = w + 'px'; c.style.height = h + 'px'; }
    this.idCanvas.width = w; this.idCanvas.height = h;
    this.snap.width = w * dpr; this.snap.height = h * dpr;
    this.fitK = this.fitTransform(NL_BOUNDS).k;
    if (first) this.t = this.fitTransform(NL_BOUNDS);
    this.idKey = '';
  }

  fitTransform([[x0, y0], [x1, y1]], pad = 0.06) {
    const L = this.insetLeft(this.W); // room kept free for text cards on the left
    const w = this.W - L;
    const h = this.H - this.insetBottom(this.W, this.H); // room kept free for cards at the bottom (phones)
    const k = Math.min(w / (x1 - x0), h / (y1 - y0)) * (1 - pad * 2);
    return d3.zoomIdentity.translate(L + w / 2 - (k * (x0 + x1)) / 2, h / 2 - (k * (y0 + y1)) / 2).scale(k);
  }

  set(opts) { Object.assign(this.opts, opts); this.render(); }

  // grow: when the flight lands, the plants grow in from nothing.
  flyTo(bounds, duration = 1100, { grow = false } = {}) {
    const target = this.fitTransform(bounds || NL_BOUNDS, bounds ? 0.1 : 0.06);
    const from = this.t;
    if (this.anim) { this.anim.stop(); this.anim = null; }
    this.stopGrow();
    if (reducedMotion() || !duration) {
      this.applyT(target);
      if (grow) this.growIn(); else this.render();
      return;
    }
    // Mid-flight we keep showing what was on screen when the flight started, re-rendered sharply
    // whenever the stretched snapshot gets too blurry. The new mode only appears on landing.
    const flightOpts = this.lastOpts || this.opts;
    const mx = this.insetLeft(this.W) + (this.W - this.insetLeft(this.W)) / 2;
    const my = (this.H - this.insetBottom(this.W, this.H)) / 2;
    const vw = (t) => [(mx - t.x) / t.k, (my - t.y) / t.k, this.W / t.k];
    const interp = d3.interpolateZoom(vw(from), vw(target));
    const dur = Math.max(600, Math.min(duration, interp.duration * 0.9));
    this.anim = d3.timer((el) => {
      const u = Math.min(1, el / dur);
      const [cx, cy, w] = interp(d3.easeCubicInOut(u));
      const k = this.W / w;
      this.applyT(d3.zoomIdentity.translate(mx - cx * k, my - cy * k).scale(k));
      if (u >= 1) {
        this.anim.stop(); this.anim = null;
        if (grow) this.growIn(); else this.render();
        return;
      }
      if (!this.snapT || Math.abs(Math.log(k / this.snapT.k)) > Math.log(2.2)) this.render(flightOpts);
      else this.fast();
    });
  }

  growIn(ms = 1500) {
    this.stopGrow();
    if (reducedMotion()) { this.render(); return; }
    this.growP = 0;
    this.render();
    this.growAnim = d3.timer((el) => {
      this.growP = Math.min(1, el / ms);
      this.render();
      if (this.growP >= 1) this.stopGrow();
    });
  }
  stopGrow() {
    if (this.growAnim) { this.growAnim.stop(); this.growAnim = null; }
    this.growP = 1;
  }

  // Indices of postcodes whose bounding box is on screen.
  visible() {
    const { t, W, H } = this;
    const x0 = -t.x / t.k, y0 = -t.y / t.k, x1 = (W - t.x) / t.k, y1 = (H - t.y) / t.k;
    const out = [];
    for (let i = 0; i < BOUNDS.length; i++) {
      const b = BOUNDS[i];
      if (b[1][0] < x0 || b[0][0] > x1 || b[1][1] < y0 || b[0][1] > y1) continue;
      out.push(i);
    }
    return out;
  }

  applyT(t) {
    this.t = t;
    if (this.zoom) d3.select(this.overlay).property('__zoom', t);
  }

  // Cheap preview while zooming: scale the last full render.
  fast() {
    if (!this.snapT) return;
    const { ctx, dpr } = this;
    const s = this.t.k / this.snapT.k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(s, 0, 0, s, (this.t.x - this.snapT.x * s) * dpr, (this.t.y - this.snapT.y * s) * dpr);
    ctx.drawImage(this.snap, 0, 0);
    this.pending = true;
    this.drawOverlay();
  }
  scheduleRender() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render(), 130);
  }

  buildIds() {
    const key = `${this.W}x${this.H}|${this.t.k}|${this.t.x}|${this.t.y}`;
    if (key === this.idKey) return;
    const c = this.idCtx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.W, this.H);
    c.setTransform(this.t.k, 0, 0, this.t.k, this.t.x, this.t.y);
    for (const i of this.visible()) {
      const id = i + 1;
      c.fillStyle = `rgb(${id & 255},${(id >> 8) & 255},0)`;
      c.fill(PATHS[i]);
    }
    this.ids = new Uint32Array(c.getImageData(0, 0, this.W, this.H).data.buffer);
    this.idKey = key;
  }
  idAt(x, y) {
    if (!this.ids) return -1;
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.W || y >= this.H) return -1;
    const v = this.ids[y * this.W + x];
    if ((v >>> 24) !== 255 || ((v >>> 16) & 255) !== 0) return -1;
    const id = (v & 0xffff) - 1;
    return id >= 0 && id < all.length ? id : -1;
  }

  coverage(p, key, scale) {
    // 'own': stretch each ink between its 5th and 98th percentile, so differences inside one type show
    const v = scale === 'own' ? (p[key] - P05[key]) / (P98[key] - P05[key]) : p[key] / SHARED_MAX;
    return Math.max(0, Math.min(1, v));
  }

  render(opts = this.opts) {
    if (!this.W) return;
    this.pending = false;
    this.lastOpts = { ...opts };
    this.buildIds();
    const { ctx, dpr, t } = this;
    const focus = opts.focus; // Set of idx or null
    const vis = this.visible();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.paper;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // silhouette: the bare paper of each postcode, a light grey "key plate"
    ctx.setTransform(dpr * t.k, 0, 0, dpr * t.k, dpr * t.x, dpr * t.y);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = '#e6e0d1';
    for (const i of vis) ctx.fill(PATHS[i]);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = 'rgba(242,237,225,.9)';
    ctx.lineWidth = Math.min(1.2, 0.9 / t.k * 2) ;
    if (t.k > this.fitK * 3) for (const i of vis) ctx.stroke(PATHS[i]);

    ctx.globalCompositeOperation = 'multiply';
    if (opts.mode === 'plant') this.drawPlants(focus, opts);
    else this.drawHalftone(focus, opts);
    ctx.globalCompositeOperation = 'source-over';

    // keep a snapshot for fast zoom previews
    const sc = this.snap.getContext('2d');
    sc.clearRect(0, 0, this.snap.width, this.snap.height);
    sc.drawImage(this.canvas, 0, 0);
    this.snapT = t;
    this.drawOverlay();
  }

  drawHalftone(focus, opts) {
    const { ctx, dpr, W, H } = this;
    const cell = Math.max(5, Math.min(9, 4.5 + this.t.k / this.fitK * 0.25));
    const diag = Math.hypot(W, H);
    const cx = W / 2, cy = H / 2;
    for (const ink of INKS) {
      if (!opts.inks[ink.key]) continue;
      const a = (ink.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
      const on = new Path2D(), off = new Path2D();
      const n = Math.ceil(diag / cell / 2) + 1;
      for (let i = -n; i <= n; i++) {
        for (let j = -n; j <= n; j++) {
          const u = i * cell, v = j * cell;
          const x = cx + u * ca - v * sa, y = cy + u * sa + v * ca;
          if (x < -cell || y < -cell || x > W + cell || y > H + cell) continue;
          const idx = this.idAt(x, y);
          if (idx < 0) continue;
          const c = this.coverage(all[idx], ink.key, opts.scale);
          if (c <= 0.01) continue;
          const r = (cell / 2) * Math.sqrt(c) * 1.15;
          const target = focus && !focus.has(idx) ? off : on;
          target.moveTo(x + r, y);
          target.arc(x, y, r, 0, Math.PI * 2);
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, ink.off[0] * dpr, ink.off[1] * dpr); // slight misregistration, like a real riso pass
      ctx.fillStyle = ink.ink;
      ctx.globalAlpha = 0.92;
      ctx.fill(on);
      ctx.globalAlpha = 0.16;
      ctx.fill(off);
      ctx.globalAlpha = 1;
    }
  }

  drawPlants(focus, opts) {
    const { ctx, dpr, W, H, t } = this;
    const grow = this.growP;
    const L = Math.round(Math.log2(t.k / this.fitK) * 1.0);
    const sMap = 15 / (this.fitK * 2 ** L);
    const s = sMap * t.k; // spacing in screen px
    const bx0 = -t.x / t.k, by0 = -t.y / t.k, bx1 = (W - t.x) / t.k, by1 = (H - t.y) / t.k;
    const P = { tc: new Path2D(), ts: new Path2D(), b: new Path2D(), g: new Path2D() };
    const Q = { tc: new Path2D(), ts: new Path2D(), b: new Path2D(), g: new Path2D() };
    for (let i = Math.floor(bx0 / sMap) - 1; i <= Math.ceil(bx1 / sMap) + 1; i++) {
      for (let j = Math.floor(by0 / sMap) - 1; j <= Math.ceil(by1 / sMap) + 1; j++) {
        const [h1, h2, h3] = hash(i, j, L);
        const bx = (i + 0.5 + (h1 - 0.5) * 0.85) * sMap, by = (j + 0.5 + (h2 - 0.5) * 0.85) * sMap;
        const x = bx * t.k + t.x, py = by * t.k + t.y;
        if (x < -s || py < -s || x > W + s || py > H + s) continue;
        const idx = this.idAt(x, py);
        if (idx < 0) continue;
        const p = all[idx];
        const sum = Math.max(1, (p.t + p.b + p.g) / 100);
        const pt = opts.inks.t ? p.t / 100 / sum : 0;
        const pb = opts.inks.b ? p.b / 100 / sum : 0;
        const pg = opts.inks.g ? p.g / 100 / sum : 0;
        const kind = h3 < pt ? 0 : h3 < pt + pb ? 1 : h3 < pt + pb + pg ? 2 : -1;
        if (kind < 0) continue;
        const T = focus && !focus.has(idx) ? Q : P;
        const sz0 = s * (0.85 + h1 * 0.3);
        // Grow in: grass sprouts first, then bushes, then trees, each plant with its own delay,
        // scaled up from its base with a little overshoot.
        let e = 1;
        if (grow < 1) {
          const u = (grow - GROW_DELAY[kind] - h2 * 0.3) / 0.4;
          if (u <= 0) continue;
          if (u < 1) e = Math.max(0.01, growEase(u));
        }
        const sz = sz0 * e;
        const y = py + sz0 * 0.42 * (1 - e);
        if (kind === 0) {
          const r = sz * 0.36;
          T.ts.moveTo(x, y + sz * 0.42); T.ts.lineTo(x, y);
          T.tc.moveTo(x + r, y - r * 0.6); T.tc.arc(x, y - r * 0.6, r, 0, Math.PI * 2);
          const r2 = r * 0.62;
          T.tc.moveTo(x + r * 0.55 + r2, y - r * 1.25); T.tc.arc(x + r * 0.55, y - r * 1.25, r2, 0, Math.PI * 2);
        } else if (kind === 1) {
          const r = sz * 0.17;
          for (const [dx, dy] of [[-1, 0.2], [1, 0.2], [0, -0.6]]) {
            T.b.moveTo(x + dx * r + r, y + dy * r); T.b.arc(x + dx * r, y + dy * r, r * 1.15, 0, Math.PI * 2);
          }
        } else {
          const l = sz * 0.42;
          for (const a of [-0.45, -0.1, 0.25, 0.55]) {
            T.g.moveTo(x + a * l * 0.5, y + l * 0.35);
            T.g.quadraticCurveTo(x + a * l * 0.6, y - l * 0.1, x + a * l * 1.05 + (h2 - 0.5) * 2, y - l * 0.6);
          }
        }
      }
    }
    const lw = Math.max(1, s / 11);
    const draw = (Z, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.setTransform(dpr, 0, 0, dpr, -0.8 * dpr, 0.9 * dpr);
      ctx.strokeStyle = INKS[2].ink; ctx.lineWidth = lw * 1.1; ctx.lineCap = 'round'; ctx.stroke(Z.g);
      ctx.setTransform(dpr, 0, 0, dpr, 1.1 * dpr, -0.7 * dpr);
      ctx.fillStyle = INKS[1].ink; ctx.fill(Z.b);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = INKS[0].ink; ctx.fill(Z.tc);
      ctx.strokeStyle = INKS[0].ink; ctx.lineWidth = lw * 1.2; ctx.stroke(Z.ts);
    };
    draw(P, 0.9);
    draw(Q, 0.15);
    ctx.globalAlpha = 1;
  }

  setHover(idx, e) {
    const changed = idx !== this.hoverIdx;
    if (!changed && idx < 0) return;
    this.hoverIdx = idx;
    if (changed) this.drawOverlay();
    if (this.onHover) this.onHover(idx >= 0 ? all[idx] : null, e, changed);
  }
  pin(p) { this.pinIdx = p ? p.idx : -1; this.drawOverlay(); }

  drawOverlay() {
    const { octx, dpr, t } = this;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    octx.setTransform(dpr * t.k, 0, 0, dpr * t.k, dpr * t.x, dpr * t.y);
    octx.strokeStyle = '#1d1b18';
    for (const i of [this.pinIdx, this.hoverIdx]) {
      if (i < 0) continue;
      octx.lineWidth = 2 / t.k;
      octx.stroke(PATHS[i]);
    }
    // a postcode that is tiny on screen gets a ring and its number, so you can find it
    if (this.pinIdx >= 0) {
      const [[x0, y0], [x1, y1]] = BOUNDS[this.pinIdx];
      const sx = ((x0 + x1) / 2) * t.k + t.x, sy = ((y0 + y1) / 2) * t.k + t.y;
      const size = Math.max(x1 - x0, y1 - y0) * t.k;
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (size < 30) {
        octx.lineWidth = 2;
        octx.beginPath(); octx.arc(sx, sy, 15, 0, Math.PI * 2); octx.stroke();
      }
      const label = String(all[this.pinIdx].pc4);
      octx.font = '700 13px Archivo, Arial, sans-serif';
      const w = octx.measureText(label).width;
      const lx = sx + Math.max(18, size / 2 + 6), ly = sy - 10;
      octx.fillStyle = '#1d1b18';
      octx.fillRect(lx - 4, ly - 12, w + 8, 18);
      octx.fillStyle = '#f2ede1';
      octx.fillText(label, lx, ly + 1);
    }
  }
}

export const NL_BOX = NL_BOUNDS;
export { PATHS, BOUNDS, pathGen };
