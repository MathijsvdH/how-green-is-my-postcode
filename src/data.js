import * as d3 from 'd3';
import geo from './data/pc4.json';

// Riso inks. Trees = teal, bushes = fluorescent pink, grass = sunflower.
// Overprinted with multiply: teal × sunflower = olive green, pink × sunflower = red, teal × pink = violet.
export const INKS = [
  { key: 't', label: 'Trees', ink: '#00838a', angle: 15, off: [0, 0] },
  { key: 'b', label: 'Bushes', ink: '#ff48b0', angle: 75, off: [1.1, -0.7] },
  { key: 'g', label: 'Grass', ink: '#ffb511', angle: 45, off: [-0.8, 0.9] },
];

const CITY_LABEL = { "'s-Gravenhage": 'Den Haag', "'s-Hertogenbosch": 'Den Bosch' };
export const cityName = (c) => CITY_LABEL[c] ?? c;

export const features = geo.features.filter((f) => f.properties.t != null);
// The shapes come with GeoJSON (counter-clockwise) winding; d3-geo wants the opposite,
// otherwise a polygon is read as "the whole globe minus this postcode".
for (const f of features) {
  for (const poly of f.geometry.coordinates) {
    if (d3.geoArea({ type: 'Polygon', coordinates: poly }) > 2 * Math.PI) for (const ring of poly) ring.reverse();
  }
}
export const all = features.map((f, i) => {
  const p = f.properties;
  p.idx = i;
  p.total = p.t + p.b + p.g;
  const shares = [p.t, p.b, p.g].map((v) => (p.total > 0 ? v / p.total : 1 / 3));
  p.imbalance = 1 - -d3.sum(shares, (s) => (s > 0 ? s * Math.log(s) : 0)) / Math.log(3);
  return p;
});
export const byPc = new Map(all.map((p) => [p.pc4, p]));

const sorted = (k) => all.map((d) => d[k]).sort(d3.ascending);
export const P05 = { t: d3.quantile(sorted('t'), 0.05), b: d3.quantile(sorted('b'), 0.05), g: d3.quantile(sorted('g'), 0.05) };
export const P98 = { t: d3.quantile(sorted('t'), 0.98), b: d3.quantile(sorted('b'), 0.98), g: d3.quantile(sorted('g'), 0.98) };
export const SHARED_MAX = 70; // the same scale for all three inks
export const NL = { t: d3.mean(all, (d) => d.t), b: d3.mean(all, (d) => d.b), g: d3.mean(all, (d) => d.g) };
NL.total = NL.t + NL.b + NL.g;

const totals = sorted('total');
export const totalPercentile = (v) => d3.bisectLeft(totals, v) / totals.length;
const imbs = sorted('imbalance');
export const imbalancePercentile = (v) => d3.bisectLeft(imbs, v) / imbs.length;
const med = { t: d3.median(all, (d) => d.t), b: d3.median(all, (d) => d.b), g: d3.median(all, (d) => d.g) };
export const MEDIAN = med;

export const cities = d3
  .rollups(all.filter((d) => d.big), (v) => ({ n: v.length, t: d3.mean(v, (d) => d.t), b: d3.mean(v, (d) => d.b), g: d3.mean(v, (d) => d.g) }), (d) => d.city)
  .map(([city, v]) => ({ city, ...v, total: v.t + v.b + v.g }))
  .sort((a, b) => b.total - a.total);
