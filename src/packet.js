import * as d3 from 'd3';
import { INKS, MEDIAN, P98, cityName, features, totalPercentile, imbalancePercentile } from './data.js';

const LABEL = { t: 'trees', b: 'bushes', g: 'grass' };
const f1 = d3.format('.1f');

// One generative flower per postcode: tree share -> outer teal petals,
// bush share -> inner pink petals, grass share -> sunflower leaves on the stem.
function flower(p) {
  const rnd = d3.randomLcg(((p.pc4 * 9301 + 49297) % 233280) / 233280);
  const cx = 130, cy = 120;
  const tN = Math.max(3, Math.min(14, Math.round(p.t / 4.5)));
  const tL = 30 + 48 * Math.min(1, p.t / 60);
  const bN = Math.max(2, Math.min(12, Math.round(p.b)));
  const bL = 12 + 24 * Math.min(1, p.b / 16);
  const gN = Math.max(1, Math.min(9, Math.round(p.g / 9)));
  const sway = (rnd() - 0.5) * 34;
  const stemTop = [cx, cy], stemBot = [cx + sway * 0.4, 318];
  const ctrl = [cx + sway, 230];
  const at = (u) => [
    (1 - u) ** 2 * stemBot[0] + 2 * (1 - u) * u * ctrl[0] + u * u * stemTop[0],
    (1 - u) ** 2 * stemBot[1] + 2 * (1 - u) * u * ctrl[1] + u * u * stemTop[1],
  ];
  const petal = (len, wid, ang) => {
    const r = (ang * Math.PI) / 180;
    const x = Math.cos(r), y = Math.sin(r);
    const nx = -y, ny = x;
    const tip = [cx + x * len, cy + y * len];
    return `M${cx},${cy} Q${cx + x * len * 0.5 + nx * wid},${cy + y * len * 0.5 + ny * wid} ${tip[0]},${tip[1]} Q${cx + x * len * 0.5 - nx * wid},${cy + y * len * 0.5 - ny * wid} ${cx},${cy}Z`;
  };
  const rot0 = rnd() * 360;
  const tPet = d3.range(tN).map((i) => petal(tL * (0.85 + rnd() * 0.3), 9 + tL * 0.16, rot0 + (i * 360) / tN + (rnd() - 0.5) * 12)).join(' ');
  const bPet = d3.range(bN).map((i) => petal(bL * (0.85 + rnd() * 0.3), 5 + bL * 0.25, rot0 + 360 / tN / 2 + (i * 360) / bN)).join(' ');
  const leaves = d3.range(gN).map((i) => {
    const u = 0.12 + (i / Math.max(1, gN)) * 0.62 + rnd() * 0.05;
    const [x, y] = at(u);
    const side = i % 2 ? 1 : -1;
    const len = 26 + rnd() * 22, lift = 18 + rnd() * 16;
    const tx = x + side * len, ty = y - lift;
    return `M${x},${y} Q${x + side * len * 0.35},${y - lift * 1.3} ${tx},${ty} Q${x + side * len * 0.75},${y + 6} ${x},${y}Z`;
  }).join(' ');
  return `
  <svg viewBox="0 0 260 330" class="flower" role="img" aria-label="Generated flower for postcode ${p.pc4}">
    <defs><filter id="wob${p.pc4}"><feTurbulence type="fractalNoise" baseFrequency="0.04" numOctaves="2" seed="${p.pc4 % 97}"/><feDisplacementMap in="SourceGraphic" scale="3.2"/></filter></defs>
    <g filter="url(#wob${p.pc4})" style="mix-blend-mode:multiply">
      <path d="M${stemBot[0]},${stemBot[1]} Q${ctrl[0]},${ctrl[1]} ${cx},${cy}" fill="none" stroke="${INKS[0].ink}" stroke-width="4" stroke-linecap="round" opacity=".85"/>
      <path class="pass-2" d="${leaves}" fill="${INKS[2].ink}" opacity=".9" style="mix-blend-mode:multiply"/>
      <path class="pass-0" d="${tPet}" fill="${INKS[0].ink}" opacity=".78" style="mix-blend-mode:multiply"/>
      <path class="pass-1" d="${bPet}" fill="${INKS[1].ink}" opacity=".88" style="mix-blend-mode:multiply" transform="translate(1.5,-1)"/>
      <circle class="pass-2" cx="${cx}" cy="${cy}" r="11" fill="${INKS[2].ink}" style="mix-blend-mode:multiply"/>
      <circle class="pass-1" cx="${cx + 1.5}" cy="${cy - 1}" r="6" fill="${INKS[1].ink}" style="mix-blend-mode:multiply"/>
    </g>
  </svg>`;
}

// The postcode's own outline, printed with three rotated halftone screens.
function shape(p) {
  const f = features[p.idx];
  const proj = d3.geoMercator().fitSize([150, 104], f);
  const d = d3.geoPath(proj)(f);
  const pats = INKS.map((ink) => {
    const c = Math.min(1, p[ink.key] / P98[ink.key]);
    const r = (6 / 2) * Math.sqrt(c) * 1.28;
    return `<pattern id="ht${ink.key}${p.pc4}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(${ink.angle})"><circle cx="3" cy="3" r="${r.toFixed(2)}" fill="${ink.ink}"/></pattern>`;
  }).join('');
  return `<svg viewBox="0 0 150 104" class="pk-shape" aria-hidden="true"><defs>${pats}</defs>
    <path d="${d}" fill="#e6e0d1"/>
    ${INKS.map((ink) => `<path class="pass-${INKS.indexOf(ink)}" d="${d}" fill="url(#ht${ink.key}${p.pc4})" style="mix-blend-mode:multiply"/>`).join('')}
    <path d="${d}" fill="none" stroke="#1d1b18" stroke-width=".8"/></svg>`;
}

export function packet(p, { animate = true } = {}) {
  const pct = Math.round(totalPercentile(p.total) * 100);
  const bal = Math.round((1 - imbalancePercentile(p.imbalance)) * 100);
  const lead = ['t', 'b', 'g'].reduce((a, k) => (p[k] > p[a] ? k : a), 't');
  const ratios = ['t', 'b', 'g'].map((k) => [k, p[k] / MEDIAN[k]]).sort((a, b) => a[1] - b[1]);
  const [lackK, lackR] = ratios[0];
  const needs = lackR < 0.9 ? `Could use more ${LABEL[lackK]}: ${Math.round((1 - lackR) * 100)}% below the Dutch median.` : 'Well stocked: every type is at or above the Dutch median.';
  return `
  <article class="packet${animate ? ' printing' : ''}">
    <div class="pk-head">
      <span>Postcode seed packet</span><span>No. ${p.pc4}</span>
    </div>
    <h3 class="pk-name">${escape(p.name || cityName(p.city))}</h3>
    ${cityName(p.city) !== p.name ? `<div class="pk-city">${escape(cityName(p.city))}</div>` : ''}
    ${flower(p)}
    <div class="pk-rows">
      ${INKS.map((ink, i) => `<div class="pk-row pass-${i}"><span>${ink.label}</span><span class="pk-bar"><i style="width:${Math.min(100, p[ink.key] / 0.8)}%;background:${ink.ink}"></i></span><span class="num">${f1(p[ink.key])}%</span></div>`).join('')}
    </div>
    <div class="pk-foot">
      ${shape(p)}
      <ul>
        <li><b>${f1(p.total)}%</b> green in total, ${pct < 3 ? 'one of the least green postcodes in the country' : pct > 97 ? 'one of the greenest postcodes in the country' : `more than ${pct}% of Dutch postcodes`}.</li>
        <li>${LABEL[lead][0].toUpperCase() + LABEL[lead].slice(1)}-led mix, more balanced than ${bal}% of postcodes.</li>
        <li>${needs}</li>
      </ul>
    </div>
  </article>`;
}

function escape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
