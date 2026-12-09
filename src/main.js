import * as d3 from 'd3';
import './style.css';
import { INKS, NL, all, byPc, cities, cityName } from './data.js';
import { MapView, boundsOf } from './mapview.js';
import { packet } from './packet.js';

{
  const f1 = d3.format('.1f');
  const ALL_INKS = { t: true, b: true, g: true };
  const cityIdx = (names) => new Set(all.filter((p) => names.includes(p.city)).map((p) => p.idx));
  const bigNames = cities.map((c) => c.city);
  const ehv = all.filter((p) => p.city === 'Eindhoven');
  const randstad = all.filter((p) => ['Amsterdam', 'Haarlem', "'s-Gravenhage", 'Rotterdam', 'Utrecht', 'Leiden'].includes(p.city));

  // -------------------------------------------------------------------------
  // Story: sticky map driven by scroll steps
  // -------------------------------------------------------------------------
  // On phones the cards sit at the bottom of the screen, so the map fits itself into the room above the
  // current card. Cards differ a lot in height, so that room is measured per step.
  let cardRoom = 0, sizeRoom = 0;
  const story = new MapView(document.getElementById('storyMap'), {
    onHover: (p, e) => tipFor(p, e),
    insetLeft: (w) => (w > 900 ? Math.min(560, w * 0.4) : 0),
    insetBottom: (w, h) => (w > 900 ? 0 : Math.min(h * 0.72, cardRoom || h * 0.5)),
    sizeInsetBottom: (w, h) => (w > 900 ? 0 : Math.min(h * 0.72, sizeRoom || cardRoom || h * 0.5)),
  });
  const note = document.getElementById('storyNote');
  const STEPS = {
    hero: { mode: 'inks', scale: 'shared', inks: ALL_INKS, focus: null, bounds: null, note: 'Same scale for all three inks · 0 to 70% of surface' },
    inks: { mode: 'inks', scale: 'shared', inks: ALL_INKS, focus: null, bounds: null, note: 'Same scale for all three inks · 0 to 70% of surface' },
    bushes: { mode: 'inks', scale: 'own', inks: { t: false, b: true, g: false }, focus: null, bounds: null, note: 'Pink ink only · stretched to its own range (5th to 98th percentile)' },
    cities: { mode: 'inks', scale: 'shared', inks: ALL_INKS, focus: cityIdx(bigNames), bounds: boundsOf(randstad), note: 'The 20 biggest cities at full strength · rest faded' },
    plant: { mode: 'plant', scale: 'shared', inks: ALL_INKS, focus: new Set(ehv.map((p) => p.idx)), bounds: boundsOf(ehv), note: 'Eindhoven, planted: one mark per grid point, chosen by share' },
  };
  const roomUnder = (name) => { // the card's height, its bottom margin and its shadow
    const card = document.querySelector(`.step[data-step="${name}"] .card`);
    return card ? card.offsetHeight + innerHeight * 0.04 + 16 : 0;
  };
  let current = null;
  function goStep(name) {
    if (name === current) return;
    current = name;
    const s = STEPS[name];
    note.textContent = s.note;
    cardRoom = roomUnder(name);
    // The inks and pink steps show the country at one size: the size that fits above the shorter card.
    // Above the taller one the country starts near the top and its tip may sit behind the card.
    sizeRoom = name === 'inks' || name === 'bushes' ? Math.min(roomUnder('inks'), roomUnder('bushes')) : cardRoom;
    story.transitionTo({ mode: s.mode, scale: s.scale, inks: s.inks, focus: s.focus }, { bounds: s.bounds, duration: 1400 });
  }
  const steps = [...document.querySelectorAll('.step')];
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      steps.forEach((s) => s.classList.toggle('active', s === e.target));
      goStep(e.target.dataset.step);
    }
  }, {
    // A step starts when it reaches the middle of the screen. On phones the cards sit at the bottom and
    // the map moves into the space above them, so wait until the previous card has mostly scrolled away.
    rootMargin: matchMedia('(max-width: 900px)').matches ? '-25% 0px -74% 0px' : '-45% 0px -45% 0px',
  });
  steps.forEach((s) => io.observe(s));
  steps[0].classList.add('active');
  goStep('hero');
  // without WebGL2, draw the halftone tiles for every step ahead of time (with it, this does nothing)
  for (const s of Object.values(STEPS)) story.prewarm(s, s.bounds);

  // printed city bars
  const cityRows = [...cities, { city: 'NL', ...NL, total: NL.total }].sort((a, b) => b.total - a.total);
  const maxTot = d3.max(cityRows, (d) => d.total);
  document.getElementById('cityBars').innerHTML = cityRows.map((c) => {
    let x = 0;
    const segs = INKS.map((ink) => {
      const w = (c[ink.key] / maxTot) * 100;
      const s = `<i style="left:calc(${(x / maxTot) * 100}% + 2px);width:calc(${w}% - 2px);background:${ink.ink}"></i>`;
      x += c[ink.key];
      return s;
    }).join('');
    return `<div class="cb${c.city === 'NL' ? ' nl' : ''}"><span class="nm">${c.city === 'NL' ? 'Netherlands' : cityName(c.city)}</span><span class="bars">${segs}</span><span class="num">${d3.format('.0f')(c.total)}%</span></div>`;
  }).join('');

  // -------------------------------------------------------------------------
  // Details on demand: explore map + seed packet for one postcode
  // -------------------------------------------------------------------------
  const sidePacket = document.getElementById('packet');
  let pinned = byPc.get(5612);

  // Rebuilding the packet (an SVG with a turbulence filter) for every postcode the mouse crosses
  // is expensive, so only preview one once the pointer rests on it for a moment.
  let shownPc = null, hoverTimer = 0;
  function showPacket(p, opts) {
    clearTimeout(hoverTimer);
    if (p.pc4 === shownPc && !opts.animate) return;
    shownPc = p.pc4;
    sidePacket.innerHTML = packet(p, opts);
  }
  const explore = new MapView(document.getElementById('exploreMap'), {
    interactive: true,
    mode: 'auto', // zoom in far enough and the inks turn into plants
    onHover: (p, e, changed) => {
      tipFor(p, e);
      if (!changed) return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => showPacket(p || pinned, { animate: false }), p ? 120 : 0);
    },
    onClick: (p) => print(p, { fly: false }),
  });

  function print(p, { fly = true, animate = true } = {}) {
    pinned = p;
    showPacket(p, { animate });
    explore.pin(p);
    if (fly) {
      const [[x0, y0], [x1, y1]] = boundsOf([p]);
      const m = Math.max(x1 - x0, y1 - y0, 6) * 2.2;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      explore.flyTo([[cx - m, cy - m], [cx + m, cy + m]], 1100);
    }
  }

  const modeSeg = document.getElementById('modeSeg');
  modeSeg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    const mode = b.dataset.v;
    if (mode === explore.opts.mode) return;
    modeSeg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    // Plants are only a few pixels at country scale: zoom to the pinned postcode's town first.
    if (mode === 'plant' && explore.t.k < explore.fitK * 6) {
      const town = all.filter((d) => d.city === pinned.city);
      const [[x0, y0], [x1, y1]] = boundsOf(town.length ? town : [pinned]);
      const m = Math.max(x1 - x0, y1 - y0, 30) / 2;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      explore.transitionTo({ mode }, { bounds: [[cx - m, cy - m], [cx + m, cy + m]], duration: 1200 });
    } else explore.transitionTo({ mode }, { duration: 900 });
  }));

  const EXAMPLES = [[1012, 'Amsterdam centre'], [5612, 'Eindhoven'], [3707, 'Zeist forest'], [8896, 'Terschelling']];
  const ex = document.getElementById('examples');
  ex.innerHTML = EXAMPLES.map(([pc, l]) => `<button data-pc="${pc}"><b>${pc}</b>${l}</button>`).join('') + '<button data-pc="random">Surprise me</button>';
  ex.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const p = b.dataset.pc === 'random' ? all[Math.floor(Math.random() * all.length)] : byPc.get(+b.dataset.pc);
    document.getElementById('pcInput').value = p.pc4;
    document.getElementById('err').textContent = '';
    print(p);
  });

  document.getElementById('search').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = document.getElementById('pcInput').value.trim().slice(0, 4);
    const err = document.getElementById('err');
    const p = byPc.get(+v);
    if (!/^\d{4}$/.test(v)) { err.textContent = 'Type the four digits of a Dutch postcode.'; return; }
    if (!p) { err.textContent = `No data for ${v}. It may be a new postcode without a shape, or not exist.`; return; }
    err.textContent = '';
    print(p);
  });

  print(pinned, { fly: false, animate: false });

  // -------------------------------------------------------------------------
  // Tooltip
  // -------------------------------------------------------------------------
  const tip = document.getElementById('tip');
  function tipFor(p, e) {
    if (!p || !e) { tip.hidden = true; return; }
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    tip.innerHTML = `<b>${p.pc4}</b> ${esc(p.name)}<br>${esc(cityName(p.city))} · T ${f1(p.t)}% · B ${f1(p.b)}% · G ${f1(p.g)}%`;
    tip.hidden = false;
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
    const y = Math.min(e.clientY + 16, innerHeight - tip.offsetHeight - 8);
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }
}
