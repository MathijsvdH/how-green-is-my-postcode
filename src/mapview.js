import * as d3 from 'd3';
import { INKS, P05, P98, SHARED_MAX, features, all } from './data.js';
import { createMapGL } from './mapgl.js';

// Shared geometry: project once into a fixed "base" space, keep a Path2D per postcode.
const BASE = [1000, 1200];
const projection = d3.geoMercator().fitSize(BASE, { type: 'FeatureCollection', features });
const pathGen = d3.geoPath(projection);
const PATHS = features.map((f) => new Path2D(pathGen(f)));
const BOUNDS = features.map((f) => pathGen.bounds(f));
const NL_BOUNDS = pathGen.bounds({ type: 'FeatureCollection', features });
const ALL_PATH = new Path2D();
for (const p of PATHS) ALL_PATH.addPath(p);
export { projection };

// Which postcode is at a point? Answered from a raster of the whole country, drawn once at load,
// so the map can redraw every frame while zooming without re-picking anything.
const RASTER = (() => {
  const [[x0, y0], [x1, y1]] = NL_BOUNDS;
  const R = Math.sqrt(9e6 / ((x1 - x0) * (y1 - y0))); // raster px per base unit, ~9 million cells
  const w = Math.ceil((x1 - x0) * R), h = Math.ceil((y1 - y0) * R);
  const ids = new Uint16Array(w * h); // postcode index + 1, 0 = outside
  const BAD = 0xffff;
  const STRIP = 512;
  const c = document.createElement('canvas');
  c.width = w; c.height = STRIP;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  for (let row0 = 0; row0 < h; row0 += STRIP) {
    const rows = Math.min(STRIP, h - row0);
    const wy0 = y0 + row0 / R, wy1 = y0 + (row0 + rows) / R;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, STRIP);
    ctx.setTransform(R, 0, 0, R, -x0 * R, -y0 * R - row0);
    for (let i = 0; i < PATHS.length; i++) {
      const b = BOUNDS[i];
      if (b[1][1] < wy0 || b[0][1] > wy1) continue;
      const id = i + 1;
      ctx.fillStyle = `rgb(${id & 255},${id >> 8},0)`;
      ctx.fill(PATHS[i]);
    }
    const d = ctx.getImageData(0, 0, w, rows).data;
    for (let y = 0; y < rows; y++) {
      const wy = y0 + (row0 + y + 0.5) / R;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const a = d[o + 3];
        if (a < 100) continue;
        const id = d[o] | (d[o + 1] << 8);
        let ok = a > 250 && d[o + 2] === 0 && id > 0 && id <= PATHS.length;
        if (ok) {
          // anti-aliased edges between two postcodes blend into a random colour: check it's plausible
          const b = BOUNDS[id - 1], wx = x0 + (x + 0.5) / R, m = 1.5 / R;
          ok = wx >= b[0][0] - m && wx <= b[1][0] + m && wy >= b[0][1] - m && wy <= b[1][1] + m;
        }
        ids[(row0 + y) * w + x] = ok ? id : BAD;
      }
    }
  }
  // edge pixels borrow a neighbour's postcode
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] !== BAD) continue;
    const l = i % w ? ids[i - 1] : 0, u = i >= w ? ids[i - w] : 0;
    ids[i] = l && l !== BAD ? l : u && u !== BAD ? u : 0;
  }
  return { ids, w, h, x0, y0, R };
})();

// With WebGL2 the GPU draws the whole map (paper, key plate, borders, halftone, plants) every frame.
// Without it, the canvas fallback below draws shapes as paths and the halftone from cached tiles.
let RINGS;
function mapGL(canvas) {
  if (!RINGS) {
    RINGS = [];
    let ring = null;
    const rec = {
      moveTo(x, y) { ring = [x, y]; RINGS.push(ring); },
      lineTo(x, y) { ring.push(x, y); },
      closePath() {}, arc() {}, rect() {},
    };
    const g = d3.geoPath(projection, rec);
    for (const f of features) g(f);
    RINGS = RINGS.filter((r) => r.length >= 6);
  }
  try {
    return createMapGL(canvas, { raster: RASTER, rings: RINGS, all, inks: INKS, P05, P98, SHARED_MAX });
  } catch (e) {
    console.warn('WebGL map failed, using the canvas fallback.', e);
    return null;
  }
}
const KEY = [0xe6 / 255, 0xe0 / 255, 0xd1 / 255]; // the light grey of the key plate

function idxAtWorld(wx, wy) {
  const { ids, w, h, x0, y0, R } = RASTER;
  const x = Math.floor((wx - x0) * R), y = Math.floor((wy - y0) * R);
  if (x < 0 || y < 0 || x >= w || y >= h) return -1;
  return ids[y * w + x] - 1;
}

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
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const GROW_DELAY = [0.3, 0.15, 0]; // trees, bushes, grass: grass sprouts first
const growEase = d3.easeBackOut.overshoot(1.4);
const OUT = 0.17; // strength of postcodes outside the focus
const CELL = 5; // halftone cell in screen px at the start of each zoom level (doubles, then the next level fades in)
// The halftone is drawn once into tiles (per ink, zoom level and setting) and cached; every frame
// then only pastes tiles. Tiles are drawn at 1.4x the level's base zoom so they stay sharp.
const TILE = 256;
const TILE_SCALE = 1.4;
const idle = window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 30));
const AUTO_PLANT = [2.6, 3.6]; // in "auto" mode, ink turns into plants between these zoom levels (log2 of zoom vs. whole country)

export function boundsOf(pcs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pcs) {
    const [[a, b], [c, d]] = BOUNDS[p.idx];
    x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d);
  }
  return [[x0, y0], [x1, y1]];
}

export class MapView {
  constructor(el, { interactive = false, mode = 'inks', onHover = null, onClick = null, insetLeft = () => 0, insetBottom = () => 0, sizeInsetBottom = null } = {}) {
    this.insetLeft = insetLeft;
    this.insetBottom = insetBottom;
    this.sizeInsetBottom = sizeInsetBottom || insetBottom; // the room used to size the map, if it differs
    this.el = el;
    this.opts = { mode, scale: 'shared', inks: { t: true, b: true, g: true }, focus: null };
    // Everything the picture depends on, as numbers that can be animated.
    const look = this.lookOf(this.opts);
    this.state = { w: { t: 1, b: 1, g: 1 }, own: 0, plant: mode === 'plant' ? 1 : 0, auto: mode === 'auto' ? 1 : 0, fA: null, fB: null, fm: 1, lookA: look, lookB: look, lm: 1 };
    this.onHover = onHover;
    this.onClick = onClick;
    this.canvas = document.createElement('canvas');
    this.gl = mapGL(this.canvas);
    if (!this.gl) {
      this.canvas = document.createElement('canvas'); // a canvas that tried WebGL can't switch to 2D
      this.ctx = this.canvas.getContext('2d');
    }
    this.overlay = document.createElement('canvas');
    this.canvas.className = 'ink-layer';
    this.overlay.className = 'ink-overlay';
    el.append(this.canvas, this.overlay);
    this.octx = this.overlay.getContext('2d');
    this.t = d3.zoomIdentity;
    this.hoverIdx = -1;
    this.pinIdx = -1;
    this.tiles = new Map(); // key -> canvas, in least-recently-used order
    this.focusIds = new WeakMap();
    this.focusCount = 0;
    this.warmQueue = [];
    // Paper colour behind the map. The canvas paints it first and multiplies the inks onto it.
    const bg = getComputedStyle(el).backgroundColor;
    this.paper = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#f2ede1';

    this.resize();
    new ResizeObserver(() => { this.resize(); this.render(); }).observe(el);

    if (interactive) {
      this.zoom = d3.zoom()
        .scaleExtent([this.fitK * 0.8, this.fitK * 60])
        .on('start', () => this.setHover(-1))
        .on('zoom', (e) => {
          if (e.sourceEvent) this.finishAnim(true); // the user takes over mid-animation
          this.t = e.transform;
          this.requestRender();
        });
      d3.select(this.overlay).call(this.zoom).call(this.zoom.transform, this.t);
    }
    this.overlay.addEventListener('mousemove', (e) => {
      if (this.anim) return;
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
    const fitK = this.fitTransform(NL_BOUNDS).k;
    if (fitK !== this.fitK || dpr !== this.tileDpr) { this.tiles.clear(); this.warmQueue.length = 0; }
    this.fitK = fitK;
    this.tileDpr = dpr;
    // enough tiles for the worst frame (two zoom levels, two looks fading) a few times over
    const perLevel = (Math.ceil((w * dpr * 2) / TILE) + 1) * (Math.ceil((h * dpr * 2) / TILE) + 1);
    this.maxTiles = Math.max(200, perLevel * 3);
    if (first) {
      this.t = this.fitTransform(NL_BOUNDS);
      this.prewarm({ scale: 'shared', inks: { t: true, b: true, g: true }, focus: null }, null);
    }
  }

  // ---- halftone tiles -------------------------------------------------------
  // A "look" is everything that changes the halftone itself: which inks print, which scale, which focus.
  lookOf(o) {
    const mask = (o.inks.t ? 1 : 0) | (o.inks.b ? 2 : 0) | (o.inks.g ? 4 : 0);
    return { mask, own: o.scale === 'own' ? 1 : 0, focus: o.focus ?? null };
  }
  lookKey(look) {
    let fid = 0;
    if (look.focus) {
      if (!this.focusIds.has(look.focus)) this.focusIds.set(look.focus, ++this.focusCount);
      fid = this.focusIds.get(look.focus);
    }
    return `${look.mask}|${look.own}|${fid}`;
  }
  tileGeom(L) {
    const ts = this.fitK * 2 ** L * TILE_SCALE * this.dpr; // tile px per base unit
    return { ts, tw: TILE / ts };
  }
  // Cached tile, or a freshly drawn one when `draw` is true. All three inks are printed into one tile.
  tile(look, L, tx, ty, draw) {
    const key = `${this.lookKey(look)}|${L}|${tx}|${ty}`;
    const hit = this.tiles.get(key);
    if (hit) { this.tiles.delete(key); this.tiles.set(key, hit); return hit; }
    if (!draw) return null;
    // always a fresh canvas: reusing an evicted one can stall while the GPU is still reading it
    const c = Object.assign(document.createElement('canvas'), { width: TILE, height: TILE });
    const g = c.getContext('2d');
    const { ts, tw } = this.tileGeom(L);
    const cw = CELL / (this.fitK * 2 ** L);
    const wx0 = tx * tw, wy0 = ty * tw;
    const bx0 = wx0 - cw, by0 = wy0 - cw, bx1 = wx0 + tw + cw, by1 = wy0 + tw + cw;
    const { mask, own, focus } = look;
    let first = true;
    INKS.forEach((ink, ii) => {
      if (!(mask & (1 << ii))) return;
      const key2 = ink.key, p05 = P05[key2], span = P98[key2] - P05[key2];
      const a = (ink.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
      const ox = ink.off[0] * TILE_SCALE * this.dpr, oy = ink.off[1] * TILE_SCALE * this.dpr; // slight misregistration, like a real riso pass
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const [x, y] of [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]]) {
        const u = x * ca + y * sa, v = -x * sa + y * ca;
        u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
      }
      const pin = new Path2D(), pout = new Path2D();
      for (let i = Math.floor(u0 / cw); i <= Math.ceil(u1 / cw); i++) {
        const u = i * cw;
        for (let j = Math.floor(v0 / cw); j <= Math.ceil(v1 / cw); j++) {
          const v = j * cw;
          const wx = u * ca - v * sa, wy = u * sa + v * ca;
          if (wx < bx0 || wx > bx1 || wy < by0 || wy > by1) continue;
          const idx = idxAtWorld(wx, wy);
          if (idx < 0) continue;
          // 'own' scale: stretch each ink between its 5th and 98th percentile, so differences inside one type show
          const val = all[idx][key2];
          const cov = own ? clamp01((val - p05) / span) : clamp01(val / SHARED_MAX);
          if (cov <= 0.01) continue;
          const r = (cw / 2) * Math.sqrt(cov) * 1.15 * ts;
          const x = (wx - wx0) * ts + ox, y = (wy - wy0) * ts + oy;
          const P = focus && !focus.has(idx) ? pout : pin;
          P.moveTo(x + r, y);
          P.arc(x, y, r, 0, Math.PI * 2);
        }
      }
      g.globalCompositeOperation = first ? 'source-over' : 'multiply';
      first = false;
      g.fillStyle = ink.ink;
      g.globalAlpha = 0.92;
      g.fill(pin);
      g.globalAlpha = 0.92 * OUT;
      g.fill(pout);
    });
    this.tiles.set(key, c);
    while (this.tiles.size > this.maxTiles) {
      this.tiles.delete(this.tiles.keys().next().value);
    }
    return c;
  }

  // Queue tiles to draw in idle moments, so they are ready before they are needed.
  warm(look, L, box) {
    if (L < 0) return;
    const [[nx0, ny0], [nx1, ny1]] = NL_BOUNDS;
    const b = [Math.max(nx0, box[0]), Math.max(ny0, box[1]), Math.min(nx1, box[2]), Math.min(ny1, box[3])];
    if (b[0] >= b[2] || b[1] >= b[3]) return;
    const { tw } = this.tileGeom(L);
    for (let tx = Math.floor(b[0] / tw); tx <= Math.floor(b[2] / tw); tx++) {
      for (let ty = Math.floor(b[1] / tw); ty <= Math.floor(b[3] / tw); ty++) this.warmQueue.push([look, L, tx, ty]);
    }
    // never queue more than the cache can hold next to what is on screen
    const cap = Math.floor(this.maxTiles * 0.6);
    if (this.warmQueue.length > cap) this.warmQueue.length = cap;
    if (this.warming) return;
    this.warming = true;
    const step = (dl) => {
      while (this.warmQueue.length && dl.timeRemaining() > 3) {
        const [lk, l, x, y] = this.warmQueue.shift();
        this.tile(lk, l, x, y, true);
      }
      if (this.warmQueue.length) idle(step); else this.warming = false;
    };
    idle(step);
  }

  // Everything a move to `opts` + `bounds` will need: the whole country at the first level, and the
  // levels a flight there passes through.
  prewarm(opts, bounds) {
    if (!this.W || this.gl) return; // the GPU needs no preparation
    const look = this.lookOf(opts);
    const target = this.fitTransform(bounds || NL_BOUNDS, bounds ? 0.1 : 0.06);
    const zt = Math.max(0, Math.log2(target.k / this.fitK));
    const tb = [-target.x / target.k, -target.y / target.k, (this.W - target.x) / target.k, (this.H - target.y) / target.k];
    const cx = (tb[0] + tb[2]) / 2, cy = (tb[1] + tb[3]) / 2;
    for (let L = 0; L <= (bounds ? Math.floor(zt) + 1 : 0); L++) {
      const g = 2 ** Math.max(0, zt - L - 0.5); // the view at this level during the flight
      const hw = ((tb[2] - tb[0]) / 2) * g, hh = ((tb[3] - tb[1]) / 2) * g;
      this.warm(look, L, [cx - hw, cy - hh, cx + hw, cy + hh]);
    }
  }

  // After the map settles, get the levels just above and below the current one ready, plus a margin.
  warmAround() {
    clearTimeout(this.warmTimer);
    this.warmTimer = setTimeout(() => {
      const z = Math.log2(this.t.k / this.fitK);
      const [x0, y0, x1, y1] = this.viewBox();
      const mx = (x1 - x0) * 0.25, my = (y1 - y0) * 0.25;
      const st = this.state;
      const L = Math.floor(z);
      this.warmQueue.length = 0; // what is around the current view matters more than older plans
      for (const l of [L, L + 1, L - 1]) this.warm(st.lookB, l, [x0 - mx, y0 - my, x1 + mx, y1 + my]);
    }, 150);
  }

  fitTransform([[x0, y0], [x1, y1]], pad = 0.06) {
    const L = this.insetLeft(this.W); // room kept free for text cards on the left
    const w = this.W - L;
    const h = this.H - this.insetBottom(this.W, this.H); // room kept free for cards at the bottom (phones)
    const hs = this.H - this.sizeInsetBottom(this.W, this.H);
    const k = Math.min(w / (x1 - x0), hs / (y1 - y0)) * (1 - pad * 2);
    // centred in the room above the card; if it doesn't fit there, it starts just below the top edge
    const mh = k * (y1 - y0), top = this.H * 0.02;
    const ty = mh + 2 * top <= h ? h / 2 - (k * (y0 + y1)) / 2 : top - k * y0;
    return d3.zoomIdentity.translate(L + w / 2 - (k * (x0 + x1)) / 2, ty).scale(k);
  }

  applyT(t) {
    this.t = t;
    if (this.zoom) d3.select(this.overlay).property('__zoom', t);
  }

  requestRender() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }

  // Move to new settings (mode, scale, inks, focus) and optionally fly to `bounds` (null = whole country).
  // Everything is animated together, so a step in the story blends into the next one, in both directions.
  transitionTo(opts, { bounds, duration = 1400 } = {}) {
    this.stopAnim();
    this.opts = { ...this.opts, ...opts };
    const o = this.opts;
    const s0 = this.state;
    const from = s0.fm >= 0.5 ? s0.fB : s0.fA;
    const to = o.focus ?? null;
    const S = { w: { ...s0.w }, own: s0.own, plant: s0.plant, auto: s0.auto };
    const T = {
      w: { t: o.inks.t ? 1 : 0, b: o.inks.b ? 1 : 0, g: o.inks.g ? 1 : 0 },
      own: o.scale === 'own' ? 1 : 0,
      plant: o.mode === 'plant' ? 1 : 0,
      auto: o.mode === 'auto' ? 1 : 0,
    };
    const lookFrom = s0.lm >= 0.5 ? s0.lookB : s0.lookA;
    const lookTo = this.lookOf(o);
    const sameLook = this.lookKey(lookFrom) === this.lookKey(lookTo);
    const st = (this.state = { ...S, w: { ...S.w }, fA: from, fB: to, fm: from === to ? 1 : 0, lookA: lookFrom, lookB: lookTo, lm: sameLook ? 1 : 0 });
    const fm0 = st.fm, lm0 = st.lm;
    if (!sameLook && !this.gl) this.prewarm(o, bounds === undefined ? null : bounds);
    const tTo = bounds === undefined ? null : this.fitTransform(bounds || NL_BOUNDS, bounds ? 0.1 : 0.06);

    const finish = (keepT) => {
      Object.assign(st, { own: T.own, plant: T.plant, auto: T.auto, fm: 1, lm: 1 });
      st.w = { ...T.w };
      if (tTo && !keepT) this.applyT(tTo);
      this.render();
    };
    if (reducedMotion() || !duration) { finish(false); return; }

    // flight
    let interp = null, flyDur = 0, mx = 0, my = 0;
    if (tTo) {
      mx = this.insetLeft(this.W) + (this.W - this.insetLeft(this.W)) / 2;
      my = (this.H - this.insetBottom(this.W, this.H)) / 2;
      const vw = (t) => [(mx - t.x) / t.k, (my - t.y) / t.k, this.W / t.k];
      interp = d3.interpolateZoom(vw(this.t), vw(tTo));
      flyDur = Math.max(600, Math.min(duration, interp.duration * 0.9));
    }
    // timing: growing plants waits for the landing, everything else blends during the flight
    const into = T.plant > S.plant + 0.01;
    const restEnd = Math.max(800, flyDur * 0.85);
    const plantStart = into ? flyDur * 0.85 : 0;
    const plantEnd = plantStart + (into ? 1600 : 800);
    const total = Math.max(restEnd, plantEnd, flyDur);

    this.animEnd = finish;
    this.anim = d3.timer((el) => {
      if (interp) {
        const [cx, cy, w] = interp(d3.easeCubicInOut(Math.min(1, el / flyDur)));
        const k = this.W / w;
        this.applyT(d3.zoomIdentity.translate(mx - cx * k, my - cy * k).scale(k));
      }
      const r = d3.easeCubicInOut(clamp01(el / restEnd));
      for (const key of ['t', 'b', 'g']) st.w[key] = lerp(S.w[key], T.w[key], r);
      st.lm = lerp(lm0, 1, r);
      st.own = lerp(S.own, T.own, r);
      st.auto = lerp(S.auto, T.auto, r);
      st.fm = lerp(fm0, 1, r);
      const p = clamp01((el - plantStart) / (plantEnd - plantStart));
      st.plant = lerp(S.plant, T.plant, into ? p : d3.easeCubicInOut(p));
      if (el >= total) { this.stopAnim(); finish(false); return; }
      this.render();
    });
  }
  flyTo(bounds, duration = 1100) { this.transitionTo({}, { bounds, duration }); }
  stopAnim() { if (this.anim) { this.anim.stop(); this.anim = null; } }
  finishAnim(keepT) { if (this.anim) { this.stopAnim(); this.animEnd(keepT); } }

  // Postcode under a screen point.
  idAt(x, y) {
    const { t } = this;
    return idxAtWorld((x - t.x) / t.k, (y - t.y) / t.k);
  }

  // Visible part of the country, in base units.
  viewBox() {
    const { t, W, H } = this;
    const [[nx0, ny0], [nx1, ny1]] = NL_BOUNDS;
    return [Math.max(nx0, -t.x / t.k), Math.max(ny0, -t.y / t.k), Math.min(nx1, (W - t.x) / t.k), Math.min(ny1, (H - t.y) / t.k)];
  }

  // Focus can blend from one set of postcodes to another. Each postcode falls in one of four
  // buckets (in the old focus? in the new one?), and each bucket gets one strength per frame.
  bucket(idx) {
    const { fA, fB } = this.state;
    return (fA && fA.has(idx) ? 2 : 0) | (fB && fB.has(idx) ? 1 : 0);
  }
  focusAlphas() {
    const { fA, fB, fm } = this.state;
    return [0, 1, 2, 3].map((b) => lerp(fA ? (b & 2 ? 1 : OUT) : 1, fB ? (b & 1 ? 1 : OUT) : 1, fm));
  }

  render() {
    if (!this.W) return;
    const { ctx, dpr, t, state: st } = this;
    const z = Math.log2(t.k / this.fitK);
    const plant = lerp(st.plant, smooth(AUTO_PLANT[0], AUTO_PLANT[1], z), st.auto);
    const box = this.viewBox();

    if (this.gl) {
      if (!this.paperRGB) {
        const c = d3.rgb(this.paper);
        this.paperRGB = [c.r / 255, c.g / 255, c.b / 255];
      }
      const fade = 1 - plant;
      this.gl.draw({
        dpr, t, z,
        paper: this.paperRGB, key: KEY,
        borders: smooth(1.2, 1.9, z), // postcode borders fade in once you zoom in a bit
        borderW: Math.min(1.2 * t.k, 1.8),
        cell0: CELL / this.fitK,
        weights: plant < 0.999 ? [st.w.t * fade, st.w.b * fade, st.w.g * fade] : [0, 0, 0],
        own: st.own, fA: st.fA, fB: st.fB, fm: st.fm, out: OUT,
        plants: plant > 0.001 ? this.plantList(box, z, plant) : null,
      });
      this.drawOverlay();
      return;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.paper;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // silhouette: the bare paper of each postcode, a light grey "key plate"
    const vis = [];
    for (let i = 0; i < BOUNDS.length; i++) {
      const b = BOUNDS[i];
      if (b[1][0] < box[0] || b[0][0] > box[2] || b[1][1] < box[1] || b[0][1] > box[3]) continue;
      vis.push(i);
    }
    ctx.setTransform(dpr * t.k, 0, 0, dpr * t.k, dpr * t.x, dpr * t.y);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = '#e6e0d1';
    if (vis.length > 1500) ctx.fill(ALL_PATH);
    else for (const i of vis) ctx.fill(PATHS[i]);
    const borders = smooth(1.2, 1.9, z); // postcode borders fade in once you zoom in a bit
    if (borders > 0) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = borders;
      ctx.strokeStyle = 'rgba(242,237,225,.9)';
      ctx.lineWidth = Math.min(1.2, (0.9 / t.k) * 2);
      for (const i of vis) ctx.stroke(PATHS[i]);
      ctx.globalAlpha = 1;
    }

    ctx.globalCompositeOperation = 'multiply';
    if (plant < 0.999) this.drawHalftone(box, z, 1 - plant);
    if (plant > 0.001) this.drawPlants(this.plantList(box, z, plant));
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    this.drawOverlay();
  }

  // Fallback without WebGL2. Halftone screens anchored to the map, so zooming feels like moving a loupe over a print.
  // Dots grow with the zoom; when they get twice as big, a finer screen fades in over them.
  // A change of inks, scale or focus cross-fades between two cached looks.
  drawHalftone(box, z, fade) {
    const { ctx, dpr, t, state: st } = this;
    const [bx0, by0, bx1, by1] = box;
    if (bx0 >= bx1 || by0 >= by1) return;
    const L = Math.floor(z), f = z - L;
    const next = smooth(0.55, 1, f);
    const levels = [[L, 1 - next], [L + 1, next]].filter(([, w]) => w > 0.01);
    const looks = st.lm > 0.99 ? [[st.lookB, 1]] : [[st.lookA, 1 - st.lm], [st.lookB, st.lm]].filter(([, w]) => w > 0.01);
    const deadline = performance.now() + 9; // time allowed for drawing missing tiles this frame
    let missing = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingQuality = 'medium';
    const sx = (wx) => Math.round((wx * t.k + t.x) * dpr);
    const sy = (wy) => Math.round((wy * t.k + t.y) * dpr);
    for (const [look, wk] of looks) {
      for (const [lv, wl] of levels) {
        const al = wk * wl * fade;
        if (al < 0.003) continue;
        ctx.globalAlpha = al;
        const { tw } = this.tileGeom(lv);
        for (let tx = Math.floor(bx0 / tw); tx <= Math.floor(bx1 / tw); tx++) {
          const X0 = sx(tx * tw), X1 = sx((tx + 1) * tw);
          for (let ty = Math.floor(by0 / tw); ty <= Math.floor(by1 / tw); ty++) {
            const Y0 = sy(ty * tw), Y1 = sy((ty + 1) * tw);
            const c = this.tile(look, lv, tx, ty, performance.now() < deadline);
            if (c) { ctx.drawImage(c, X0, Y0, X1 - X0, Y1 - Y0); continue; }
            missing = true;
            // not drawn yet: stretch the matching part of a coarser tile, if that one is ready
            for (let up = 1; up <= 4; up++) {
              const d = 2 ** up, ptx = Math.floor(tx / d), pty = Math.floor(ty / d);
              const p = this.tile(look, lv - up, ptx, pty, false);
              if (!p) continue;
              const s = TILE / d;
              ctx.drawImage(p, (tx - ptx * d) * s, (ty - pty * d) * s, s, s, X0, Y0, X1 - X0, Y1 - Y0);
              break;
            }
          }
        }
      }
    }
    ctx.globalAlpha = 1;
    if (missing) this.requestRender(); // keep filling in tiles on the next frames
    else if (!this.anim && this.zoom) this.warmAround(); // free-zoom map: get the neighbouring levels ready
  }

  // Each point of a grid becomes a tree, bush, tuft of grass or nothing, with the postcode's shares as odds.
  // `grow` (0..1) lets them sprout: grass first, then bushes, then trees. Zooming a level deeper, the
  // old plants shrink away while a denser set grows in.
  // Where the plants go: a jittered grid, one plant per point, its kind picked by the postcode's shares.
  // Returns { data, n } with 8 numbers per plant: x, y (css px), size, line width, kind, lean, alpha, 0.
  plantList(box, z, grow) {
    const { t, state: st } = this;
    const zp = z + 0.5, L = Math.floor(zp), f = zp - L;
    const next = smooth(0.55, 1, f);
    const levels = [[L, grow * (1 - next)], [L + 1, grow * next]].filter(([, g]) => g > 0.001);
    const fa = this.focusAlphas();
    const inkW = [st.w.t, st.w.b, st.w.g];
    const [bx0, by0, bx1, by1] = box;
    let out = this.plantBuf || (this.plantBuf = new Float32Array(8 * 4096));
    let n = 0;
    if (bx0 >= bx1 || by0 >= by1) return { data: out, n };
    for (const [lv, g] of levels) {
      const sMap = 15 / (this.fitK * 2 ** lv);
      const s = sMap * t.k; // spacing in screen px
      const lw = Math.max(1, s / 11);
      for (let i = Math.floor(bx0 / sMap) - 1; i <= Math.ceil(bx1 / sMap) + 1; i++) {
        for (let j = Math.floor(by0 / sMap) - 1; j <= Math.ceil(by1 / sMap) + 1; j++) {
          const [h1, h2, h3] = hash(i, j, lv);
          const wx = (i + 0.5 + (h1 - 0.5) * 0.85) * sMap, wy = (j + 0.5 + (h2 - 0.5) * 0.85) * sMap;
          const idx = idxAtWorld(wx, wy);
          if (idx < 0) continue;
          const p = all[idx];
          const sum = Math.max(1, (p.t + p.b + p.g) / 100);
          const pt = p.t / 100 / sum, pb = p.b / 100 / sum, pg = p.g / 100 / sum;
          const kind = h3 < pt ? 0 : h3 < pt + pb ? 1 : h3 < pt + pb + pg ? 2 : -1;
          if (kind < 0) continue;
          const alpha = 0.9 * fa[this.bucket(idx)] * inkW[kind];
          if (alpha < 0.003) continue;
          let e = 1;
          if (g < 1) {
            const u = (g - GROW_DELAY[kind] - h2 * 0.3) / 0.4;
            if (u <= 0) continue;
            if (u < 1) e = Math.max(0.01, growEase(u));
          }
          const sz0 = s * (0.85 + h1 * 0.3), sz = sz0 * e;
          if (n * 8 + 8 > out.length) {
            const bigger = new Float32Array(out.length * 2);
            bigger.set(out);
            out = this.plantBuf = bigger;
          }
          const o = n++ * 8;
          out[o] = wx * t.k + t.x;
          out[o + 1] = wy * t.k + t.y + sz0 * 0.42 * (1 - e); // grow up from the base of the plant
          out[o + 2] = sz;
          out[o + 3] = lw;
          out[o + 4] = kind;
          out[o + 5] = h2;
          out[o + 6] = alpha;
          out[o + 7] = 0;
        }
      }
    }
    return { data: out, n };
  }

  // Canvas fallback for the plants.
  drawPlants({ data, n }) {
    const { ctx, dpr } = this;
    const groups = new Map(); // kind|alpha -> paths
    for (let q = 0; q < n; q++) {
      const o = q * 8;
      const x = data[o], y = data[o + 1], sz = data[o + 2], lw = data[o + 3], kind = data[o + 4], h2 = data[o + 5];
      const key = `${kind}|${data[o + 6].toFixed(3)}`;
      let G = groups.get(key);
      if (!G) groups.set(key, (G = { kind, alpha: data[o + 6], lw, fill: new Path2D(), stroke: new Path2D() }));
      if (kind === 0) {
        const r = sz * 0.36;
        G.stroke.moveTo(x, y + sz * 0.42); G.stroke.lineTo(x, y);
        G.fill.moveTo(x + r, y - r * 0.6); G.fill.arc(x, y - r * 0.6, r, 0, Math.PI * 2);
        const r2 = r * 0.62;
        G.fill.moveTo(x + r * 0.55 + r2, y - r * 1.25); G.fill.arc(x + r * 0.55, y - r * 1.25, r2, 0, Math.PI * 2);
      } else if (kind === 1) {
        const r = sz * 0.17;
        for (const [dx, dy] of [[-1, 0.2], [1, 0.2], [0, -0.6]]) {
          G.fill.moveTo(x + dx * r + r * 1.15, y + dy * r); G.fill.arc(x + dx * r, y + dy * r, r * 1.15, 0, Math.PI * 2);
        }
      } else {
        const l = sz * 0.42;
        for (const a of [-0.45, -0.1, 0.25, 0.55]) {
          G.stroke.moveTo(x + a * l * 0.5, y + l * 0.35);
          G.stroke.quadraticCurveTo(x + a * l * 0.6, y - l * 0.1, x + a * l * 1.05 + (h2 - 0.5) * 2, y - l * 0.6);
        }
      }
    }
    const OFF = [[0, 0], [1.1, -0.7], [-0.8, 0.9]]; // the plant inks are slightly off register too
    ctx.lineCap = 'round';
    for (const G of groups.values()) {
      const ink = INKS[G.kind].ink;
      ctx.setTransform(dpr, 0, 0, dpr, OFF[G.kind][0] * dpr, OFF[G.kind][1] * dpr);
      ctx.globalAlpha = G.alpha;
      ctx.fillStyle = ink; ctx.strokeStyle = ink;
      ctx.lineWidth = G.lw * (G.kind === 0 ? 1.2 : 1.1);
      ctx.fill(G.fill);
      ctx.stroke(G.stroke);
    }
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
