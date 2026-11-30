// Map data for Götterdämmerung: Europe 1938. Used by the browser AND the server.
// Every balance number for nations and territories lives in this file and in config.js.

// Nations. major = one of the five a player can pick. ally = patron major of a minor nation.
// Allied nations never fight each other and pass supply through each other's land.
import { GEO, LAND_EDGES, BOARD } from './geo.js';

export { BOARD };

export const NATIONS = {
  GER: { name: 'Germany', major: true, color: '#737867', capital: 'BER' },
  SOV: { name: 'USSR', major: true, color: '#9c4335', capital: 'MOS' },
  UK: { name: 'United Kingdom', major: true, color: '#b98a5c', capital: 'ENG' },
  FRA: { name: 'France', major: true, color: '#4f7397', capital: 'PAR' },
  ITA: { name: 'Italy', major: true, color: '#5e8a58', capital: 'RMA' },

  BNL: { name: 'Low Countries', ally: 'FRA', color: '#c08a4a', capital: 'BNL' },
  POL: { name: 'Poland', ally: 'FRA', color: '#b79aa6', capital: 'WAR' },
  CZE: { name: 'Czechoslovakia', ally: 'FRA', color: '#6f9f9f', capital: 'CZE' },
  HUN: { name: 'Hungary', ally: 'ITA', color: '#8a9a5c', capital: 'HUN' },
  BUL: { name: 'Bulgaria', ally: 'ITA', color: '#7b8c59', capital: 'BUL' },
  GRE: { name: 'Greece', ally: 'UK', color: '#6f9bb8', capital: 'GRE' },
  DEN: { name: 'Denmark', color: '#a8977a', capital: 'DEN' },
  NRW: { name: 'Norway', color: '#8794a6', capital: 'NRW' },
  SWE: { name: 'Sweden', color: '#bfae58', capital: 'SWE' },
  FIN: { name: 'Finland', color: '#b5bdc0', capital: 'FIN' },
  BAL: { name: 'Baltic States', color: '#8f85a6', capital: 'BAL' },
  RUM: { name: 'Romania', color: '#b8a552', capital: 'RUM' },
  YUG: { name: 'Yugoslavia', color: '#7c80ad', capital: 'YUG' },
  TUR: { name: 'Turkey', color: '#a8746a', capital: 'TUR' },
  SPA: { name: 'Spain', color: '#bf9648', capital: 'MAD' },
  POR: { name: 'Portugal', color: '#5f917a', capital: 'POR' },
};

export const MAJORS = ['GER', 'SOV', 'UK', 'FRA', 'ITA'];

// Territories: [id, name, (unused), (unused), terrain, industry, owner, starting units {inf, arm, art}, fort]
// terrain: plain | forest | city | mountain | desert. Shapes and positions come from geo.js.
const T = [
  // United Kingdom
  ['SCO', 'Scotland', 300, 150, 'mountain', 2, 'UK', [2, 0, 0], 0],
  ['MID', 'Midlands', 310, 225, 'plain', 3, 'UK', [3, 0, 0], 0],
  ['ENG', 'London', 335, 295, 'city', 6, 'UK', [5, 0, 1], 2],
  ['EGY', 'Egypt', 770, 770, 'desert', 2, 'UK', [3, 1, 0], 0],
  // France
  ['PAR', 'Paris', 385, 385, 'city', 6, 'FRA', [11, 2, 2], 3],
  ['NOR', 'Normandy', 305, 375, 'plain', 3, 'FRA', [6, 0, 0], 2],
  ['LOR', 'Lorraine', 450, 400, 'forest', 3, 'FRA', [8, 0, 1], 3],
  ['LYO', 'Lyon', 420, 470, 'plain', 3, 'FRA', [6, 0, 1], 2],
  ['AQU', 'Aquitaine', 325, 470, 'plain', 3, 'FRA', [5, 0, 0], 1],
  ['MRS', 'Marseille', 425, 545, 'city', 3, 'FRA', [5, 0, 0], 2],
  ['ALG', 'Algeria', 380, 725, 'desert', 1, 'FRA', [2, 0, 0], 0],
  ['TUN', 'Tunisia', 490, 725, 'desert', 1, 'FRA', [2, 0, 0], 0],
  // Germany
  ['BER', 'Berlin', 560, 300, 'city', 6, 'GER', [7, 4, 1], 2],
  ['RUH', 'Ruhr', 472, 335, 'city', 5, 'GER', [6, 3, 1], 2],
  ['BAV', 'Bavaria', 520, 412, 'forest', 3, 'GER', [4, 2, 0], 1],
  ['HAM', 'Hamburg', 500, 262, 'plain', 3, 'GER', [3, 1, 0], 0],
  ['PRU', 'East Prussia', 662, 258, 'forest', 1, 'GER', [3, 1, 0], 0],
  ['SIL', 'Silesia', 606, 338, 'plain', 4, 'GER', [5, 2, 0], 0],
  ['AUS', 'Austria', 568, 452, 'mountain', 2, 'GER', [4, 0, 0], 2],
  // Italy
  ['RMA', 'Rome', 530, 585, 'city', 3, 'ITA', [5, 1, 1], 1],
  ['MIL', 'Milan', 490, 492, 'city', 4, 'ITA', [4, 0, 1], 1],
  ['NAP', 'Naples', 575, 632, 'plain', 2, 'ITA', [2, 0, 0], 0],
  ['SIC', 'Sicily', 550, 702, 'mountain', 1, 'ITA', [2, 0, 0], 0],
  ['LIB', 'Libya', 600, 772, 'desert', 1, 'ITA', [3, 1, 0], 0],
  ['ALB', 'Albania', 652, 592, 'mountain', 1, 'ITA', [1, 0, 0], 0],
  // USSR
  ['MOS', 'Moscow', 905, 222, 'city', 5, 'SOV', [6, 0, 1], 1],
  ['LEN', 'Leningrad', 792, 122, 'city', 3, 'SOV', [3, 0, 0], 0],
  ['BEL', 'Belarus', 772, 292, 'forest', 1, 'SOV', [2, 0, 0], 0],
  ['UKR', 'Ukraine', 802, 392, 'plain', 4, 'SOV', [3, 0, 0], 0],
  ['SMO', 'Smolensk', 842, 262, 'forest', 1, 'SOV', [2, 0, 0], 0],
  ['CRI', 'Crimea', 832, 482, 'plain', 2, 'SOV', [2, 0, 0], 0],
  ['STA', 'Stalingrad', 952, 402, 'city', 2, 'SOV', [2, 0, 0], 0],
  ['CAU', 'Caucasus', 962, 522, 'mountain', 2, 'SOV', [2, 0, 0], 0],
  // Minors
  ['BNL', 'Low Countries', 420, 322, 'plain', 3, 'BNL', [6, 0, 1], 2],
  ['WAR', 'Warsaw', 682, 322, 'plain', 3, 'POL', [7, 0, 1], 1],
  ['KRA', 'Krakow', 672, 382, 'plain', 2, 'POL', [4, 0, 0], 0],
  ['CZE', 'Bohemia', 612, 408, 'forest', 3, 'CZE', [4, 1, 0], 2],
  ['HUN', 'Hungary', 660, 458, 'plain', 2, 'HUN', [4, 0, 0], 0],
  ['BUL', 'Bulgaria', 742, 542, 'mountain', 1, 'BUL', [3, 0, 0], 0],
  ['GRE', 'Greece', 702, 622, 'mountain', 1, 'GRE', [5, 0, 0], 1],
  ['DEN', 'Denmark', 500, 202, 'plain', 1, 'DEN', [2, 0, 0], 0],
  ['NRW', 'Norway', 482, 92, 'mountain', 1, 'NRW', [3, 0, 0], 0],
  ['SWE', 'Sweden', 572, 112, 'forest', 3, 'SWE', [6, 0, 0], 1],
  ['FIN', 'Finland', 692, 82, 'forest', 1, 'FIN', [6, 0, 0], 2],
  ['BAL', 'Baltic States', 722, 202, 'plain', 1, 'BAL', [5, 0, 0], 1],
  ['RUM', 'Romania', 742, 472, 'plain', 3, 'RUM', [7, 0, 1], 1],
  ['YUG', 'Yugoslavia', 622, 522, 'mountain', 2, 'YUG', [6, 0, 1], 1],
  ['TUR', 'Turkey', 842, 612, 'mountain', 2, 'TUR', [8, 0, 1], 1],
  ['MAD', 'Madrid', 240, 562, 'plain', 2, 'SPA', [5, 0, 0], 0],
  ['BCN', 'Catalonia', 330, 562, 'plain', 2, 'SPA', [3, 0, 0], 0],
  ['POR', 'Portugal', 158, 562, 'plain', 1, 'POR', [3, 0, 0], 0],
];

export const TERRITORIES = {};
for (const [id, name, x, y, terrain, ind, owner, u, fort] of T) {
  if (!GEO[id]) throw new Error(`No shape for ${id}. Run: npm run build:map`);
  TERRITORIES[id] = { id, name, x: GEO[id].x, y: GEO[id].y, terrain, ind, owner, inf: u[0], arm: u[1], art: u[2], fort };
}
export const TERR_IDS = Object.keys(TERRITORIES);

// Edges. kind: land | sea (can be crossed, attacks across it are weaker) |
// convoy (carries supply only; no movement). Convoys are what navies will cut later.
// Land borders are not listed by hand: they come from the territory shapes in geo.js, so the
// rules and the picture always agree about who is next to whom.
const S = (a, b) => [a, b, 'sea'];
const C = (a, b) => [a, b, 'convoy'];
const SEA_EDGES = [
  // The Channel and the North Sea
  S('ENG', 'NOR'), S('ENG', 'BNL'), S('SCO', 'NRW'),
  // The Baltic: the approaches, and the sea road to East Prussia past the Polish corridor
  S('DEN', 'NRW'), S('DEN', 'SWE'), S('BER', 'PRU'),
  // The Mediterranean
  S('MRS', 'ALG'), S('TUN', 'SIC'), S('SIC', 'LIB'), S('NAP', 'SIC'), S('NAP', 'ALB'), S('GRE', 'EGY'), S('TUR', 'EGY'),
  // Britain's lifeline to Egypt
  C('ENG', 'EGY'),
];
export const EDGES = [...LAND_EDGES.map(([a, b]) => [a, b, 'land']), ...SEA_EDGES];

// neighbours[id] = [{ id, kind }]
export const NEIGHBOURS = {};
for (const id of TERR_IDS) NEIGHBOURS[id] = [];
for (const [a, b, kind] of EDGES) {
  if (!TERRITORIES[a] || !TERRITORIES[b]) throw new Error(`Bad edge ${a}-${b}`);
  NEIGHBOURS[a].push({ id: b, kind });
  NEIGHBOURS[b].push({ id: a, kind });
}

export function edgeKind(a, b) {
  const e = NEIGHBOURS[a].find((n) => n.id === b);
  return e ? e.kind : null;
}

// Can troops walk or sail between these two?
export function canMove(a, b) {
  const k = edgeKind(a, b);
  return k === 'land' || k === 'sea';
}
