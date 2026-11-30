// Builds webapp/shared/geo.js: the real shape of every territory, drawn from Natural Earth
// country outlines (the world-atlas package).
//
//   npm run build:map
//
// How a territory gets its shape:
//   1. Modern countries are grouped into blocks (France; Germany + Poland; the USSR; ...).
//   2. Each block is cut between its territories: every point goes to the nearest territory
//      seed (a city or region centre). A one-territory block keeps its whole outline.
// So coastlines and most outer borders are real; borders inside a block are straight cuts.
// The script also works out which territories share a land border, so the rules and the
// picture can never disagree about who is next to whom.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { feature } from 'topojson-client';
import { geoConicConformal } from 'd3-geo';
import { geoProject } from 'd3-geo-projection';
import { Delaunay } from 'd3-delaunay';
import { polygonArea, polygonCentroid, polygonContains } from 'd3-polygon';
import polygonClipping from 'polygon-clipping';

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const world = require('world-atlas/countries-50m.json');

export const BOARD = { w: 1400, h: 1180 };

// Territory seeds: [longitude, latitude].
const SEEDS = {
  SCO: [-4, 57], MID: [-1.8, 53.6], ENG: [-0.3, 51.5],
  PAR: [2.4, 48.8], NOR: [-1.6, 48.4], LOR: [6.2, 48.6], LYO: [4.8, 45.9], AQU: [0, 44.6], MRS: [5.6, 43.6],
  BNL: [5, 51.6],
  BER: [13.4, 52.5], RUH: [7.6, 51.2], BAV: [11.6, 48.8], HAM: [9.9, 53.8], SIL: [17, 51], PRU: [20.8, 54.2],
  WAR: [21.2, 52.2], KRA: [20.6, 50.2],
  AUS: [14.5, 47.5], CZE: [16.5, 49.4], HUN: [19.4, 47.1], RUM: [25, 45.8], YUG: [19, 44.2], BUL: [25.3, 42.7],
  GRE: [22.4, 39.4], ALB: [20, 41.1], TUR: [33, 39.2],
  DEN: [9.6, 56], NRW: [9.5, 61.5], SWE: [15.5, 60.5], FIN: [26, 63], BAL: [24.8, 57],
  MIL: [9.6, 45.3], RMA: [12.5, 42.3], NAP: [15.6, 40.6], SIC: [14.1, 37.6],
  MOS: [37.6, 55.8], LEN: [31, 60], BEL: [28, 53.6], UKR: [31, 49.6], SMO: [33, 54.4], CRI: [34.5, 46.3],
  STA: [44.5, 48.8], CAU: [44.5, 42.3],
  MAD: [-4, 40.2], BCN: [0.4, 41.5], POR: [-8, 39.6],
  ALG: [3, 34], TUN: [9.6, 34.5], LIB: [17.5, 30.5], EGY: [29.5, 28.5],
};

// Blocks: modern countries -> the territories that share their land.
const BLOCKS = [
  [['United Kingdom'], ['SCO', 'MID', 'ENG']],
  [['France'], ['PAR', 'NOR', 'LOR', 'LYO', 'AQU', 'MRS']],
  [['Belgium', 'Netherlands', 'Luxembourg'], ['BNL']],
  [['Germany', 'Poland', '#Kaliningrad'], ['BER', 'RUH', 'BAV', 'HAM', 'SIL', 'PRU', 'WAR', 'KRA']],
  [['Austria'], ['AUS']],
  [['Czechia', 'Slovakia'], ['CZE']],
  [['Hungary'], ['HUN']],
  [['Romania', 'Moldova'], ['RUM']],
  [['Slovenia', 'Croatia', 'Bosnia and Herz.', 'Serbia', 'Montenegro', 'Macedonia', 'Kosovo'], ['YUG']],
  [['Bulgaria'], ['BUL']], [['Greece'], ['GRE']], [['Albania'], ['ALB']], [['Turkey'], ['TUR']],
  [['Denmark'], ['DEN']], [['Norway'], ['NRW']], [['Sweden'], ['SWE']], [['Finland'], ['FIN']],
  [['Estonia', 'Latvia', 'Lithuania'], ['BAL']],
  [['Italy'], ['MIL', 'RMA', 'NAP', 'SIC']],
  [['#Russia', 'Belarus', 'Ukraine', 'Georgia', 'Armenia', 'Azerbaijan'], ['MOS', 'LEN', 'BEL', 'UKR', 'SMO', 'CRI', 'STA', 'CAU']],
  [['Spain'], ['MAD', 'BCN']], [['Portugal'], ['POR']],
  [['Algeria'], ['ALG']], [['Tunisia'], ['TUN']], [['Libya'], ['LIB']], [['Egypt'], ['EGY']],
];

// ---------- projection ----------

const projection = geoConicConformal().parallels([38, 58]).rotate([-17, 0]);
projection.fitExtent([[0, 0], [BOARD.w, BOARD.h]], {
  type: 'MultiPoint', coordinates: [[-10.5, 35.5], [-9, 58.5], [46, 60], [44, 39], [17, 69.5], [16, 28.2], [31, 28.2]],
});
projection.clipExtent([[-2, -2], [BOARD.w + 2, BOARD.h + 2]]);

const countries = feature(world, world.objects.countries).features;
const byName = Object.fromEntries(countries.map((f) => [f.properties.name, f]));

// Kaliningrad is part of modern Russia but was German East Prussia: split it off.
function russiaParts() {
  const polys = byName.Russia.geometry.coordinates;
  const isKaliningrad = (poly) => poly[0].every(([lon, lat]) => lon > 19 && lon < 23.2 && lat > 54 && lat < 55.5);
  return {
    '#Kaliningrad': { type: 'MultiPolygon', coordinates: polys.filter(isKaliningrad) },
    '#Russia': { type: 'MultiPolygon', coordinates: polys.filter((p) => !isKaliningrad(p)) },
  };
}
const special = russiaParts();

// Project a country to board coordinates. Returns polygon-clipping's MultiPolygon form.
function projected(name) {
  const geometry = special[name] || byName[name]?.geometry;
  if (!geometry) throw new Error(`No country named ${name}`);
  const out = geoProject({ type: 'Feature', geometry }, projection);
  if (!out || !out.geometry) return [];
  const g = out.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.filter((p) => p[0].length >= 4);
}

const boardRect = [[[0, 0], [BOARD.w, 0], [BOARD.w, BOARD.h], [0, BOARD.h], [0, 0]]];
const onBoard = (multi) => (multi.length ? polygonClipping.intersection(multi, [boardRect]) : []);
const union = (list) => (list.length ? polygonClipping.union(...list.filter((m) => m.length)) : []);

// ---------- cut the blocks into territories ----------

const shapes = {};
const used = new Set();
for (const [names, tids] of BLOCKS) {
  names.forEach((n) => used.add(n.startsWith('#') ? 'Russia' : n));
  const land = onBoard(union(names.map(projected)));
  if (tids.length === 1) { shapes[tids[0]] = land; continue; }
  const pts = tids.map((tid) => projection(SEEDS[tid]));
  const voronoi = Delaunay.from(pts).voronoi([-500, -500, BOARD.w + 500, BOARD.h + 500]);
  tids.forEach((tid, i) => {
    const cell = voronoi.cellPolygon(i);
    shapes[tid] = polygonClipping.intersection(land, [[cell]]);
  });
}
const neutral = onBoard(union(countries.filter((f) => !used.has(f.properties.name)).map((f) => projected(f.properties.name))));

// Drop specks too small to see, and round to half a pixel.
const round = (v) => Math.round(v * 2) / 2;
function tidy(multi, minArea) {
  return multi
    .map((poly) => poly.map((ring) => {
      const out = [];
      for (const [x, y] of ring) {
        const p = [round(x), round(y)];
        const last = out[out.length - 1];
        if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
      }
      return out;
    }).filter((ring) => ring.length >= 4))
    .filter((poly) => poly.length && Math.abs(polygonArea(poly[0])) >= minArea);
}
const toPath = (multi) => multi.map((poly) => poly.map((ring) => `M${ring.map(([x, y]) => `${x},${y}`).join('L')}Z`).join('')).join('');

// Where the unit counter sits: the point of the biggest piece that is furthest from its edge.
function labelPoint(multi, seed) {
  const main = multi.slice().sort((a, b) => Math.abs(polygonArea(b[0])) - Math.abs(polygonArea(a[0])))[0];
  const ring = main[0];
  const inside = (p) => polygonContains(ring, p) && !main.slice(1).some((hole) => polygonContains(hole, p));
  const distToEdge = (p) => {
    let best = Infinity;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
      const dx = x2 - x1, dy = y2 - y1;
      const t = Math.max(0, Math.min(1, ((p[0] - x1) * dx + (p[1] - y1) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(p[0] - x1 - t * dx, p[1] - y1 - t * dy));
    }
    return best;
  };
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best = null, bestScore = -1;
  const consider = (p, bonus = 0) => {
    if (!inside(p)) return;
    const score = Math.min(distToEdge(p), 60) + bonus;
    if (score > bestScore) { bestScore = score; best = p; }
  };
  const step = Math.max(4, Math.min(x1 - x0, y1 - y0) / 24);
  for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) consider([x, y]);
  consider(seed, 6); // prefer the named city when it is about as roomy
  consider(polygonCentroid(ring));
  return (best || seed).map(Math.round);
}

const GEO = {};
for (const tid of Object.keys(SEEDS)) {
  const multi = tidy(shapes[tid] || [], 6);
  if (!multi.length) throw new Error(`${tid} has no land on the board`);
  shapes[tid] = multi;
  const [x, y] = labelPoint(multi, projection(SEEDS[tid]));
  GEO[tid] = { x, y, d: toPath(multi) };
}
const neutralPath = toPath(tidy(neutral, 10));

// ---------- who shares a land border ----------

// Paint every territory onto a grid and count the places where two of them touch.
const CELL = 2;
const gw = Math.ceil(BOARD.w / CELL), gh = Math.ceil(BOARD.h / CELL);
const grid = new Int16Array(gw * gh).fill(-1);
const ids = Object.keys(SEEDS);
ids.forEach((tid, index) => {
  for (const poly of shapes[tid]) {
    const ring = poly[0];
    const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
    const gx0 = Math.max(0, Math.floor(Math.min(...xs) / CELL)), gx1 = Math.min(gw - 1, Math.ceil(Math.max(...xs) / CELL));
    const gy0 = Math.max(0, Math.floor(Math.min(...ys) / CELL)), gy1 = Math.min(gh - 1, Math.ceil(Math.max(...ys) / CELL));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const p = [gx * CELL + CELL / 2, gy * CELL + CELL / 2];
        if (polygonContains(ring, p) && !poly.slice(1).some((hole) => polygonContains(hole, p))) grid[gy * gw + gx] = index;
      }
    }
  }
});
const touch = {};
const note = (a, b) => { if (a >= 0 && b >= 0 && a !== b) { const k = a < b ? `${a}-${b}` : `${b}-${a}`; touch[k] = (touch[k] || 0) + 1; } };
// Look two cells across so a border that falls between grid cells still counts.
for (let gy = 0; gy < gh; gy++) {
  for (let gx = 0; gx < gw; gx++) {
    const a = grid[gy * gw + gx];
    if (a < 0) continue;
    for (const [dx, dy] of [[1, 0], [0, 1], [2, 0], [0, 2]]) {
      if (gx + dx < gw && gy + dy < gh) note(a, grid[(gy + dy) * gw + gx + dx]);
    }
  }
}
const MIN_BORDER = 14; // grid contacts; a shorter touch is a corner, not a border
const landEdges = Object.entries(touch).filter(([, n]) => n >= MIN_BORDER)
  .map(([k]) => k.split('-').map((i) => ids[Number(i)]).sort()).sort((a, b) => (a.join() < b.join() ? -1 : 1));

// ---------- write ----------

const lines = [
  '// GENERATED by tools/build-map.mjs from Natural Earth outlines. Do not edit by hand:',
  '// change the seeds or blocks in that script and run "npm run build:map".',
  '',
  `export const BOARD = ${JSON.stringify(BOARD)};`,
  '',
  '// Territories that share a land border, worked out from the shapes below.',
  `export const LAND_EDGES = ${JSON.stringify(landEdges)};`,
  '',
  '// Land nobody can enter (Switzerland, Ireland, the Levant, ...).',
  `export const NEUTRAL_LAND = ${JSON.stringify(neutralPath)};`,
  '',
  '// x, y: where the unit counter sits. d: the SVG outline.',
  'export const GEO = {',
  ...ids.map((tid) => `  ${tid}: ${JSON.stringify(GEO[tid])},`),
  '};',
  '',
];
const file = path.join(root, 'webapp', 'shared', 'geo.js');
fs.writeFileSync(file, lines.join('\n'));
console.log(`Wrote ${path.relative(root, file)}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB, ${ids.length} territories, ${landEdges.length} land borders.`);
if (process.argv.includes('--edges')) for (const e of landEdges) console.log(' ', e.join(' - '), touch[[ids.indexOf(e[0]), ids.indexOf(e[1])].sort((a, b) => a - b).join('-')]);
