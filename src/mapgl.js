// The printed map on the GPU: paper, the grey key plate of the country, postcode borders, the halftone
// and the plants, drawn from scratch every frame straight into the map's own canvas. Nothing is cached
// or loaded per view, so zooming and transitions are just numbers changing.
//
// The halftone is a fragment shader: for every pixel it works out which dot of each ink it falls in,
// looks up that dot's postcode in the postcode raster and sizes the dot from the data.

const SCREEN_VS = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const HALFTONE_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D u_ids;    // postcode index + 1 per raster cell, 0 = outside
uniform sampler2D u_data;    // per postcode, 1024 per row: first half shared-scale cover t,b,g + focus A, second half own-scale cover + focus B
uniform int u_rows;          // rows in each half
uniform vec2 u_origin;       // raster origin in map units
uniform float u_R;           // raster cells per map unit
uniform ivec2 u_size;        // raster size
uniform vec3 u_view;         // zoom k, translate x, y (css px)
uniform float u_dpr;
uniform float u_h;           // canvas height in device px
uniform float u_cell0;       // halftone cell in map units at zoom level 0
uniform float u_z;           // zoom level: log2(k / fit)
uniform vec3 u_w;            // strength per ink
uniform float u_own;         // 0 = same scale for all inks, 1 = each ink on its own range
uniform vec4 u_focus;        // has focus A, has focus B, mix A->B, strength outside focus
uniform vec3 u_col[3];
uniform vec2 u_rot[3];       // cos, sin of each screen angle
uniform vec2 u_off[3];       // misregistration in css px
out vec4 outColor;

float postcode(vec2 w) {
  ivec2 c = ivec2(floor((w - u_origin) * u_R));
  if (c.x < 0 || c.y < 0 || c.x >= u_size.x || c.y >= u_size.y) return -1.0;
  return float(texelFetch(u_ids, c, 0).r) - 1.0;
}

// coverage (0..1) of ink k's screen at a point, for a screen with cell size cw (map units)
float screenAt(vec2 w, int k, float cw, float px) {
  vec2 cs = u_rot[k];
  vec2 uv = vec2(w.x * cs.x + w.y * cs.y, -w.x * cs.y + w.y * cs.x);
  vec2 b = floor(uv / cw);
  float a = 0.0;
  for (int i = 0; i < 2; i++) {
    for (int j = 0; j < 2; j++) {
      vec2 c = (b + vec2(float(i), float(j))) * cw;                    // dot centre, rotated space
      vec2 cm = vec2(c.x * cs.x - c.y * cs.y, c.x * cs.y + c.y * cs.x);  // back to map units
      float id = postcode(cm);
      if (id < 0.0) continue;
      ivec2 dc = ivec2(int(id) % 1024, int(id) / 1024);
      vec4 d0 = texelFetch(u_data, dc, 0);
      vec4 d1 = texelFetch(u_data, dc + ivec2(0, u_rows), 0);
      float cov = mix(d0[k], d1[k], u_own);
      if (cov <= 0.01) continue;
      float r = cw * 0.5 * sqrt(cov) * 1.15;
      float al = clamp((r - length(uv - c)) / px + 0.5, 0.0, 1.0);
      float fa = u_focus.x > 0.5 ? (d0.a > 0.5 ? 1.0 : u_focus.w) : 1.0;
      float fb = u_focus.y > 0.5 ? (d1.a > 0.5 ? 1.0 : u_focus.w) : 1.0;
      a = max(a, al * mix(fa, fb, u_focus.z));
    }
  }
  return a;
}

void main() {
  vec2 css = vec2(gl_FragCoord.x, u_h - gl_FragCoord.y) / u_dpr;
  float L = floor(u_z), f = u_z - L;
  float next = smoothstep(0.55, 1.0, f);   // a finer screen fades in as the dots double in size
  float cw = u_cell0 / exp2(L);
  float px = 1.0 / (u_view.x * u_dpr);     // one device pixel in map units
  vec3 col = vec3(1.0);
  for (int k = 0; k < 3; k++) {
    if (u_w[k] < 0.004) continue;
    vec2 w = (css - u_off[k] - u_view.yz) / u_view.x;
    float a = screenAt(w, k, cw, px) * (1.0 - next);
    if (next > 0.01) a += screenAt(w, k, cw * 0.5, px) * next;
    col *= mix(vec3(1.0), u_col[k], a * 0.92 * u_w[k]);   // inks multiply, like overprinting
  }
  outColor = vec4(col, 1.0);
}`;

// shapes in map units, placed with the current zoom
const SHAPE_VS = `#version 300 es
in vec2 p;
uniform vec3 u_view;   // k, tx, ty (css px)
uniform vec2 u_vp;     // canvas size in css px
void main() {
  vec2 s = p * u_view.x + u_view.yz;
  gl_Position = vec4(s.x / u_vp.x * 2.0 - 1.0, 1.0 - s.y / u_vp.y * 2.0, 0.0, 1.0);
}`;

// one quad per border segment, so lines can be thicker than one pixel
const LINE_VS = `#version 300 es
in vec4 seg;           // segment ends in map units
uniform vec3 u_view;
uniform vec2 u_vp;
uniform float u_hw;    // half the line width, css px
void main() {
  vec2 A = seg.xy * u_view.x + u_view.yz, B = seg.zw * u_view.x + u_view.yz;
  vec2 d = B - A;
  float L = length(d);
  vec2 dir = L > 1e-6 ? d / L : vec2(1.0, 0.0), nrm = vec2(-dir.y, dir.x);
  int v = gl_VertexID;
  vec2 s = (v < 2 ? A - dir * u_hw : B + dir * u_hw) + nrm * u_hw * (v % 2 == 0 ? -1.0 : 1.0);
  gl_Position = vec4(s.x / u_vp.x * 2.0 - 1.0, 1.0 - s.y / u_vp.y * 2.0, 0.0, 1.0);
}`;

const SOLID_FS = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 outColor;
void main() { outColor = u_color; }`;

// Plants: one quad per plant, the shape itself drawn as a distance field in the fragment shader.
const PLANT_VS = `#version 300 es
in vec4 a0;            // x, y (css px), size, line width
in vec4 a1;            // kind (0 tree, 1 bush, 2 grass), lean, alpha, -
uniform vec2 u_vp;
uniform vec2 u_off[3];
out vec2 v_p;          // css px from the plant's anchor
flat out vec4 v_a0;
flat out vec4 v_a1;
void main() {
  float sz = a0.z, pad = a0.w + 2.0;
  vec2 c = vec2(0.0, -0.13 * sz), hs = vec2(0.5 * sz + pad, 0.6 * sz + pad);
  int v = gl_VertexID;
  v_p = c + hs * vec2(v % 2 == 0 ? -1.0 : 1.0, v < 2 ? -1.0 : 1.0);
  v_a0 = a0; v_a1 = a1;
  vec2 s = a0.xy + u_off[int(a1.x)] + v_p;
  gl_Position = vec4(s.x / u_vp.x * 2.0 - 1.0, 1.0 - s.y / u_vp.y * 2.0, 0.0, 1.0);
}`;

const PLANT_FS = `#version 300 es
precision highp float;
in vec2 v_p;
flat in vec4 v_a0;
flat in vec4 v_a1;
uniform float u_dpr;
uniform vec3 u_col[3];
out vec4 outColor;
float seg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0));
}
void main() {
  vec2 p = v_p;
  float sz = v_a0.z, lw = v_a0.w;
  int kind = int(v_a1.x);
  float d = 1e9;
  if (kind == 0) {          // tree: a stem and two round crowns
    float r = sz * 0.36;
    d = seg(p, vec2(0.0, sz * 0.42), vec2(0.0)) - lw * 0.6;
    d = min(d, length(p - vec2(0.0, -r * 0.6)) - r);
    d = min(d, length(p - vec2(r * 0.55, -r * 1.25)) - r * 0.62);
  } else if (kind == 1) {   // bush: three overlapping blobs
    float r = sz * 0.17;
    d = length(p - vec2(-r, 0.2 * r)) - r * 1.15;
    d = min(d, length(p - vec2(r, 0.2 * r)) - r * 1.15);
    d = min(d, length(p - vec2(0.0, -0.6 * r)) - r * 1.15);
  } else {                  // grass: four bent blades
    float l = sz * 0.42;
    for (int i = 0; i < 4; i++) {
      float a = i == 0 ? -0.45 : i == 1 ? -0.1 : i == 2 ? 0.25 : 0.55;
      vec2 p0 = vec2(a * l * 0.5, l * 0.35), c = vec2(a * l * 0.6, -l * 0.1);
      vec2 p2 = vec2(a * l * 1.05 + (v_a1.y - 0.5) * 2.0, -l * 0.6);
      vec2 m = 0.25 * p0 + 0.5 * c + 0.25 * p2;
      d = min(d, min(seg(p, p0, m), seg(p, m, p2)) - lw * 0.55);
    }
  }
  float cov = clamp(0.5 - d * u_dpr, 0.0, 1.0) * v_a1.z;
  if (cov < 0.002) discard;
  outColor = vec4(mix(vec3(1.0), u_col[kind], cov), 1.0);
}`;

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// The geometry and data are the same for every map: prepare them once.
let prepared;
function prepare({ rings, all, inks, P05, P98, SHARED_MAX }) {
  if (prepared) return prepared;
  // Each postcode ring as a fan of triangles from its first point. Drawn into the stencil with
  // "invert", every point inside a postcode ends up flipped an odd number of times: even-odd fill.
  let nFan = 0, nSeg = 0;
  for (const r of rings) { nFan += Math.max(0, r.length / 2 - 2) * 3; nSeg += r.length / 2; }
  const fan = new Float32Array(nFan * 2), segs = new Float32Array(nSeg * 4);
  let fi = 0, si = 0;
  for (const r of rings) {
    const m = r.length / 2;
    for (let i = 1; i < m - 1; i++) {
      fan[fi++] = r[0]; fan[fi++] = r[1];
      fan[fi++] = r[2 * i]; fan[fi++] = r[2 * i + 1];
      fan[fi++] = r[2 * i + 2]; fan[fi++] = r[2 * i + 3];
    }
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      segs[si++] = r[2 * i]; segs[si++] = r[2 * i + 1]; segs[si++] = r[2 * j]; segs[si++] = r[2 * j + 1];
    }
  }
  // per-postcode cover on both scales
  const n = all.length, COLS = 1024, rows = Math.ceil(n / COLS), half = COLS * rows;
  const data = new Float32Array(half * 2 * 4);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  all.forEach((p, i) => {
    inks.forEach((ink, k) => {
      const v = p[ink.key];
      data[i * 4 + k] = clamp01(v / SHARED_MAX);
      data[(half + i) * 4 + k] = clamp01((v - P05[ink.key]) / (P98[ink.key] - P05[ink.key]));
    });
  });
  return (prepared = { fan, nFan, segs, nSeg, data, n, COLS, rows, half });
}

export function createMapGL(canvas, opts) {
  const { raster, inks } = opts;
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, stencil: true });
  if (!gl) return null;
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (raster.w > maxTex || raster.h > maxTex) return null;

  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const program = (vs, fs) => {
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    const U = new Proxy({}, { get: (c, n) => (n in c ? c[n] : (c[n] = gl.getUniformLocation(prog, n))) });
    return { prog, U };
  };
  const ht = program(SCREEN_VS, HALFTONE_FS);
  const shape = program(SHAPE_VS, SOLID_FS);
  const line = program(LINE_VS, SOLID_FS);
  const plantP = program(PLANT_VS, PLANT_FS);

  const { fan, nFan, segs, nSeg, data, n, COLS, rows, half } = prepare(opts);
  const vao = (fill) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); fill(); gl.bindVertexArray(null); return v; };
  const buffer = (arr, usage = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, usage); return b; };
  const attrib = (prog, name, size, stride = 0, offset = 0, divisor = 0) => {
    const l = gl.getAttribLocation(prog, name);
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, offset);
    if (divisor) gl.vertexAttribDivisor(l, divisor);
  };
  const fanVAO = vao(() => { buffer(fan); attrib(shape.prog, 'p', 2); });
  const segVAO = vao(() => { buffer(segs); attrib(line.prog, 'seg', 4, 0, 0, 1); });
  const screenVAO = vao(() => { buffer(new Float32Array([-1, -1, 3, -1, -1, 3])); attrib(ht.prog, 'p', 2); });
  let plantBuf, plantCap = 0;
  const plantVAO = vao(() => {
    plantBuf = buffer(new Float32Array(8), gl.DYNAMIC_DRAW);
    attrib(plantP.prog, 'a0', 4, 32, 0, 1);
    attrib(plantP.prog, 'a1', 4, 32, 16, 1);
  });

  // postcode raster
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const ids = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, ids);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, raster.w, raster.h, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, raster.ids);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  // per-postcode data (the focus flags in it change per map, so each map has its own copy)
  const myData = data.slice();
  const dataTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, dataTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, COLS, rows * 2, 0, gl.RGBA, gl.FLOAT, myData);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) gl.texParameteri(gl.TEXTURE_2D, k, v);

  const cols = inks.flatMap((ink) => hex(ink.ink));
  gl.useProgram(ht.prog);
  const U = ht.U;
  gl.uniform1i(U.u_ids, 0);
  gl.uniform1i(U.u_data, 1);
  gl.uniform1i(U.u_rows, rows);
  gl.uniform2f(U.u_origin, raster.x0, raster.y0);
  gl.uniform1f(U.u_R, raster.R);
  gl.uniform2i(U.u_size, raster.w, raster.h);
  gl.uniform3fv(U['u_col[0]'], cols);
  gl.uniform2fv(U['u_rot[0]'], inks.flatMap((ink) => [Math.cos((ink.angle * Math.PI) / 180), Math.sin((ink.angle * Math.PI) / 180)]));
  gl.uniform2fv(U['u_off[0]'], inks.flatMap((ink) => ink.off));
  gl.useProgram(plantP.prog);
  gl.uniform3fv(plantP.U['u_col[0]'], cols);
  gl.uniform2fv(plantP.U['u_off[0]'], [0, 0, 1.1, -0.7, -0.8, 0.9]); // the plant inks are slightly off register too

  let focusA, focusB;
  function setFocus(fA, fB) {
    if (fA === focusA && fB === focusB) return;
    focusA = fA; focusB = fB;
    for (let i = 0; i < n; i++) {
      myData[i * 4 + 3] = fA && fA.has(i) ? 1 : 0;
      myData[(half + i) * 4 + 3] = fB && fB.has(i) ? 1 : 0;
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, COLS, rows * 2, gl.RGBA, gl.FLOAT, myData);
  }

  // Draw the whole map. paper and key are rgb 0..1; borders is the strength of the postcode borders;
  // weights fade each ink of the halftone; plants is { data, n }, 8 floats per plant.
  function draw({ dpr, t, paper, key, borders, borderW, cell0, z, weights, own, fA, fB, fm, out, plants }) {
    const w = canvas.width, h = canvas.height;
    const vp = [w / dpr, h / dpr];
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.clearColor(paper[0], paper[1], paper[2], 1);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    // key plate: the country in light grey, multiplied into the paper
    gl.useProgram(shape.prog);
    gl.uniform3f(shape.U.u_view, t.k, t.x, t.y);
    gl.uniform2f(shape.U.u_vp, vp[0], vp[1]);
    gl.bindVertexArray(fanVAO);
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 0, 1);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    gl.drawArrays(gl.TRIANGLES, 0, nFan);
    gl.colorMask(true, true, true, true);
    gl.stencilFunc(gl.EQUAL, 1, 1);
    gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO); // paint each pixel once
    gl.uniform4f(shape.U.u_color, paper[0] * key[0], paper[1] * key[1], paper[2] * key[2], 1);
    gl.drawArrays(gl.TRIANGLES, 0, nFan);
    gl.disable(gl.STENCIL_TEST);

    // postcode borders in paper colour
    gl.enable(gl.BLEND);
    if (borders > 0.004) {
      gl.useProgram(line.prog);
      gl.uniform3f(line.U.u_view, t.k, t.x, t.y);
      gl.uniform2f(line.U.u_vp, vp[0], vp[1]);
      gl.uniform1f(line.U.u_hw, borderW / 2);
      gl.uniform4f(line.U.u_color, paper[0], paper[1], paper[2], 0.9 * borders);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(segVAO);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nSeg);
    }

    // everything from here is ink: multiplied over what is already printed
    gl.blendFunc(gl.DST_COLOR, gl.ZERO);
    if (weights[0] + weights[1] + weights[2] > 0.004) {
      setFocus(fA, fB);
      gl.useProgram(ht.prog);
      gl.bindVertexArray(screenVAO);
      gl.uniform3f(U.u_view, t.k, t.x, t.y);
      gl.uniform1f(U.u_dpr, dpr);
      gl.uniform1f(U.u_h, h);
      gl.uniform1f(U.u_cell0, cell0);
      gl.uniform1f(U.u_z, z);
      gl.uniform3f(U.u_w, weights[0], weights[1], weights[2]);
      gl.uniform1f(U.u_own, own);
      gl.uniform4f(U.u_focus, fA ? 1 : 0, fB ? 1 : 0, fm, out);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    if (plants && plants.n) {
      gl.useProgram(plantP.prog);
      gl.uniform2f(plantP.U.u_vp, vp[0], vp[1]);
      gl.uniform1f(plantP.U.u_dpr, dpr);
      gl.bindVertexArray(plantVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, plantBuf);
      const len = plants.n * 8;
      if (len > plantCap) { plantCap = plants.data.length; gl.bufferData(gl.ARRAY_BUFFER, plantCap * 4, gl.DYNAMIC_DRAW); }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, plants.data, 0, len);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, plants.n);
    }
    gl.bindVertexArray(null);
  }
  return { draw };
}
