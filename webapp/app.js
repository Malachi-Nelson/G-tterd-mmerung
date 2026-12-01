// Götterdämmerung game page. Plain JavaScript modules, no build step.
// Online: talks to the server, which keeps orders secret and runs the clock.
// Practice: runs the same rules in the browser against the AI, saved on this device.

import { CONFIG, UNIT_TYPES } from './shared/config.js';
import { NATIONS, MAJORS, TERRITORIES, TERR_IDS, EDGES, NEIGHBOURS, canMove, edgeKind } from './shared/map.js';
import { GEO, NEUTRAL_LAND, BOARD } from './shared/geo.js';
import {
  newGame, addPlayer, removePlayer, sanitizeOrders, ordersCost, unitCost, airStrikesOf, allied, upgradeState,
  unitCount, assessAttack, garrisonPower, strikePower, baseSlotsUsed,
} from './shared/engine.js';
import { advance } from './shared/ai.js';
import { viewFor } from './shared/view.js';

const tg = window.Telegram?.WebApp;
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  screen: 'loading', // loading | lobby | game
  backend: null, view: null, dev: false, practice: false,
  tab: 'map', sel: null, picking: false, draft: null, orders: [], autopilot: true,
  vb: { x: 0, y: 0, w: BOARD.w, h: BOARD.h }, aspect: 1.4, games: [], online: false,
};

// ---------- backends ----------

function onlineBackend(cred, gameId) {
  const post = async (route, body = {}) => {
    const res = await fetch(`${window.GD_SERVER || ''}/api/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...cred, game: gameId, ...body }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'The server refused that.');
    if (json.dev !== undefined) S.dev = json.dev;
    return json.view;
  };
  return {
    state: () => post('state'),
    claim: (nation) => post('claim', { nation }),
    orders: (orders) => post('orders', { orders }),
    settings: (s) => post('settings', s),
    leave: () => post('leave'),
    tick: () => post('dev/tick'),
  };
}

const PRACTICE_KEY = 'gd-practice-v1';
function practiceBackend(fresh) {
  let g = null;
  if (!fresh) {
    try { g = JSON.parse(localStorage.getItem(PRACTICE_KEY) || 'null'); } catch { g = null; }
  }
  if (!g || g.v !== 1) g = newGame({ id: 'PRACTICE', seed: Math.floor(Math.random() * 2 ** 31) });
  upgradeState(g);
  const save = () => { try { localStorage.setItem(PRACTICE_KEY, JSON.stringify(g)); } catch { /* storage unavailable: the war lasts until the page closes */ } };
  const me = 'me';
  const out = () => { save(); return viewFor(g, me); };
  const fail = (err) => { if (err) throw new Error(err); };
  return {
    state: async () => out(),
    claim: async (nation) => { fail(addPlayer(g, me, 'Commander', nation)); return out(); },
    orders: async (orders) => { g.players[me].orders = orders === null ? null : sanitizeOrders(g, g.players[me].nation, orders); return out(); },
    settings: async (s) => {
      const p = g.players[me];
      if (CONFIG.doctrines[s.doctrine]) p.doctrine = s.doctrine;
      if (Array.isArray(s.noAttack)) p.noAttack = s.noAttack;
      if (typeof s.peace === 'boolean') p.peace = s.peace;
      return out();
    },
    leave: async () => { fail(removePlayer(g, me)); return out(); },
    tick: async () => { advance(g); return out(); },
  };
}
const hasPractice = () => { try { return Boolean(localStorage.getItem(PRACTICE_KEY)); } catch { return false; } };

// ---------- boot ----------

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 3500);
}

async function run(fn) {
  try { await fn(); } catch (err) { toast(err.message || 'Something went wrong.'); }
  render();
}

function applyView(view) {
  const tickChanged = S.view && view.tick !== S.view.tick;
  S.view = view;
  if (view.you) {
    S.autopilot = !Array.isArray(view.you.orders);
    S.orders = view.you.orders ? view.you.orders.map((o) => ({ ...o })) : [];
  }
  if (tickChanged) { S.sel = null; S.draft = null; S.picking = false; S.tab = 'report'; toast(`Tick ${view.tick} resolved.`); }
}

let cred = null;
async function boot() {
  if (tg) { try { tg.ready(); tg.expand(); } catch { /* not inside Telegram */ } }
  if (tg?.initData) cred = { auth: tg.initData };
  else if (params.get('guest')) cred = { guest: params.get('guest') };
  const gameId = (params.get('game') || tg?.initDataUnsafe?.start_param || '').toUpperCase();

  if (cred) {
    try {
      const res = await fetch(`${window.GD_SERVER || ''}/api/games`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cred) });
      if (res.ok) {
        const json = await res.json();
        S.online = true; S.dev = json.dev; S.games = json.games;
        if (gameId) { await openOnline(gameId); return; }
      }
    } catch { /* no server reachable: practice only */ }
  }
  S.screen = 'lobby';
  render();
}

async function openOnline(gameId) {
  S.backend = onlineBackend(cred, gameId);
  S.practice = false;
  try {
    applyView(await S.backend.state());
    S.screen = 'game';
    centreOnHome();
  } catch (err) {
    toast(err.message);
    S.screen = 'lobby';
  }
  render();
}

async function openPractice(fresh) {
  S.backend = practiceBackend(fresh);
  S.practice = true;
  S.view = null;
  applyView(await S.backend.state());
  S.screen = 'game';
  S.tab = 'map';
  centreOnHome();
  render();
}

function centreOnHome() {
  const nid = S.view?.you?.nation;
  const c = nid ? TERRITORIES[NATIONS[nid].capital] : { x: BOARD.w / 2, y: BOARD.h / 2 };
  const w = nid ? 620 : BOARD.w;
  S.vb = { x: c.x - w / 2, y: c.y - (w * S.aspect) / 2, w, h: w * S.aspect };
  clampView();
}

setInterval(() => {
  if (S.screen === 'game' && !S.practice && !document.hidden && !S.draft) {
    S.backend.state().then((v) => { if (v.tick !== S.view.tick || v.over !== S.view.over) { applyView(v); render(); } else { S.view.nextTickAt = v.nextTickAt; S.view.nations = v.nations; S.view.log = v.log; renderTop(); } }).catch(() => {});
  }
}, 45000);
setInterval(() => { if (S.screen === 'game') renderTop(); }, 30000);

// ---------- helpers over the view ----------

const you = () => S.view.you;
const terr = (tid) => S.view.terr[tid];
// A stand-in game state built from what this player can see, so the shared rules can price a
// battle on the phone. Great powers' equipment tiers and turrets are public.
function pseudo() {
  const nations = {};
  for (const [nid, n] of Object.entries(S.view.nations)) nations[nid] = { tier: n.tier, base: { reactor: 2, turret: n.turret, pad: 0 } };
  return { terr: S.view.terr, tick: S.view.tick, nations };
}
const mySupplied = () => new Set(TERR_IDS.filter((t) => terr(t).owner === you().nation && terr(t).supplied));

function free(tid) {
  const t = terr(tid);
  const u = { inf: t.inf || 0, arm: t.arm || 0, art: t.art || 0 };
  for (const o of S.orders) if (o.type === 'move' && o.from === tid) for (const k of UNIT_TYPES) u[k] -= o[k] || 0;
  return u;
}
const moneyLeft = () => you().treasury - ordersCost(you().nation, S.orders);
const airLeft = () => airStrikesOf(you().nation) - S.orders.filter((o) => o.type === 'air').length;

async function commitOrders() {
  applyView(await S.backend.orders(S.orders));
}

function clock() {
  const v = S.view;
  if (S.practice) return `Tick ${v.tick}`;
  if (!v.nextTickAt) return `Tick ${v.tick} · clock not started`;
  const ms = Math.max(0, v.nextTickAt - Date.now());
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return `Tick ${v.tick} · ${h}h ${String(m).padStart(2, '0')}m`;
}

function describeOrder(o) {
  const n = (t) => TERRITORIES[t].name;
  if (o.type === 'move') {
    const parts = [];
    if (o.inf) parts.push(`${o.inf} infantry`);
    if (o.arm) parts.push(`${o.arm} armor`);
    if (o.art) parts.push(`${o.art} artillery`);
    const attack = terr(o.to).owner !== you().nation;
    return { icon: attack ? '⚔' : '➜', kind: attack ? 'attack' : 'move', text: `${attack ? 'Attack' : 'Move to'} ${n(o.to)} from ${n(o.from)}`, sub: parts.join(', ') };
  }
  if (o.type === 'build') return { icon: '＋', kind: 'build', text: `Raise ${o.n} ${CONFIG.units[o.unit].name.toLowerCase()} in ${n(o.terr)}`, sub: `${unitCost(you().nation, o.unit) * o.n} Industry` };
  if (o.type === 'fort') return { icon: '▣', kind: 'build', text: `Fortify ${n(o.terr)}`, sub: `${CONFIG.fortCost} Industry` };
  if (o.type === 'aa') return { icon: '✦', kind: 'build', text: `Anti-air in ${n(o.terr)}`, sub: `${CONFIG.aaCost} Industry` };
  if (o.type === 'base') return { icon: '⌂', kind: 'build', text: `Base: build a ${CONFIG.base.buildings[o.build].name.toLowerCase()}`, sub: `${CONFIG.base.buildings[o.build].cost} Industry` };
  if (o.type === 'upgrade') return { icon: '▲', kind: 'build', text: `Upgrade ${CONFIG.units[o.unit].name.toLowerCase()} to ${CONFIG.tierNames[o.unit][you().tier[o.unit]].toLowerCase()}`, sub: `${o.cost} Industry` };
  return { icon: '✈', kind: 'air', text: `Air strike over ${n(o.terr)}`, sub: '' };
}

// ---------- rendering ----------

function render() {
  renderTop();
  renderTabs();
  const main = $('main');
  if (S.screen === 'loading') { main.innerHTML = '<div class="scroll"><p class="dim">Loading…</p></div>'; return; }
  if (S.screen === 'lobby') { main.innerHTML = lobbyHtml(); return; }
  if (!S.view.you) { main.innerHTML = pickHtml(); return; }
  if (S.tab === 'map') { renderMap(); return; }
  const page = { base: baseHtml, orders: ordersHtml, report: reportHtml, staff: staffHtml }[S.tab] || staffHtml;
  main.innerHTML = `<div class="scroll">${page()}</div>`;
}

function renderTop() {
  const top = $('top');
  if (S.screen !== 'game' || !S.view?.you) {
    top.innerHTML = '<div class="who"><b>Götterdämmerung</b><span class="dim small">Europe 1938</span></div>';
    return;
  }
  const y = you();
  const n = NATIONS[y.nation];
  const status = S.view.over ? '<span class="chip">War over</span>'
    : S.autopilot ? '<span class="chip warnchip">No orders yet</span>' : '<span class="chip okchip">Orders in</span>';
  top.innerHTML = `<div class="flag" style="background:${n.color}"></div>
    <div class="who"><b>${esc(n.name)}${y.exile ? ' (in exile)' : ''}</b><span class="dim small">${esc(clock())}${S.practice ? ' · practice' : ''}</span></div>
    ${status}
    <div class="stat"><b>${moneyLeft()}</b><span class="dim small"> Industry</span><br><span class="dim small">+${y.income} a tick</span></div>`;
}

function renderTabs() {
  const tabs = $('tabs');
  if (S.screen !== 'game' || !S.view?.you) { tabs.innerHTML = ''; return; }
  const items = [['map', 'Map'], ['base', 'Base'], ['orders', `Orders${S.orders.length ? ` ${S.orders.length}` : ''}`], ['report', 'Intel'], ['staff', 'HQ']];
  tabs.innerHTML = items.map(([id, label]) => `<button data-tab="${id}" class="${S.tab === id ? 'on' : ''}">${label}</button>`).join('');
}

function lobbyHtml() {
  const games = S.games.map((g) => `<button class="nation-card card" data-open="${esc(g.id)}"><div class="flag" style="background:${NATIONS[g.nation].color}"></div><div><b>War ${esc(g.id)}</b><br><span class="dim small">${esc(NATIONS[g.nation].name)}, tick ${g.tick}</span></div></button>`).join('');
  return `<div class="scroll stack">
    <h1>Götterdämmerung</h1>
    <p class="dim">Europe, 1938. A reactor has melted down and every nation is at war. Give your orders in two minutes; the map resolves on the tick.</p>
    ${S.online ? `<div class="card stack"><h3>Your wars</h3>${games || '<p class="dim small">You are not in a war yet. In Telegram, add the bot to a group and send /newwar, or enter a war code.</p>'}
      <div class="row"><input type="text" id="code" placeholder="War code" maxlength="6" style="flex:1"><button data-act="join-code">Open</button></div>
      ${S.dev ? '<button data-act="dev-new">Dev: create a test war</button>' : ''}</div>` : ''}
    <div class="card stack"><h3>Practice against the AI</h3>
      <p class="dim small">Same rules, played on this device. You resolve each tick yourself.</p>
      <div class="row">${hasPractice() ? '<button class="primary" data-act="practice-continue">Continue</button>' : ''}<button class="${hasPractice() ? '' : 'primary'}" data-act="practice-new">New practice war</button></div>
    </div>
    ${!S.online ? '<p class="dim small">Online play with friends runs through the Telegram bot.</p>' : ''}
  </div>`;
}

function pickHtml() {
  const v = S.view;
  const cards = MAJORS.map((nid) => {
    const n = NATIONS[nid];
    const taken = v.nations[nid].leader;
    return `<button class="nation-card card" data-claim="${nid}" ${taken || v.over ? 'disabled' : ''}>
      <div class="flag" style="background:${n.color}"></div>
      <div><b>${esc(n.name)}</b> <span class="dim small">${taken ? `led by ${esc(taken)}` : 'AI'}${v.nations[nid].exile ? ', in exile' : ''}</span><br>
      <span class="small">${esc(CONFIG.traits[nid].text)}</span></div></button>`;
  }).join('');
  return `<div class="scroll stack"><h2>${v.over ? 'This war is over' : 'Choose your nation'}</h2>
    ${v.over ? `<p>${esc(v.result || '')}</p>` : `<p class="dim small">Tick ${v.tick}. Every nation is at war with every other. Nations nobody picks are run by the AI.</p>`}
    ${cards}<button data-act="to-lobby">Back</button></div>`;
}

// --- map ---
// A staff map: real coastlines, territories tinted by who holds them, and a unit counter on each.

const CH = 34; // height of a force marker on the board, for placing the name under it

// Unit silhouettes, drawn in a 20 x 13 box.
const ARM_ICON = {
  // steel helmet, side on
  inf: 'M2.5,9.5 C2.5,3.8 6,1.2 10,1.2 C14.2,1.2 17,4 17.2,8 L19.2,10.6 L19,11.8 L1.2,11.8 L1,10.6 Z',
  // tank: gun, turret, hull, track
  arm: 'M11.5,2.6 H19.5 V4 H11.5 Z M6,1.6 H12.2 L13,5 H5.2 Z M2.2,5.4 H16.2 L18.6,8 H0.8 Z M2.6,8.4 H16.8 A2,2 0 0 1 16.8,12.4 H2.6 A2,2 0 0 1 2.6,8.4 Z',
  // field gun: barrel, shield, wheel, trail
  art: 'M7,5.2 L19.4,1.4 L19.9,3 L7.6,6.9 Z M6.4,3 L8.4,2.6 L9.4,8.6 L7.4,9 Z M7.6,6 A3.4,3.4 0 1 1 7.5,6 Z M4.6,9.6 L0.6,12.4 L0.2,11.4 L4,8.6 Z',
};
// Each unit type has its own badge shape and colour, so a force reads at a glance.
const BADGE = { inf: '#d8cf9f', arm: '#9db4cc', art: '#e0996a' };
const badgeShape = (type, r) => (type === 'inf' ? `<circle r="${r}"/>`
  : type === 'arm' ? `<path d="M${-r},0L${-r / 2},${-r * 0.9}H${r / 2}L${r},0L${r / 2},${r * 0.9}H${-r / 2}Z"/>`
    : `<path d="M0,${-r * 1.1}L${r * 1.1},0L0,${r * 1.1}L${-r * 1.1},0Z"/>`);

// How big a force is, by what it is worth in a fight rather than by head count.
const FORMATIONS = [[0, 'Detachment', 0.8], [14, 'Division', 0.86], [32, 'Corps', 0.93], [70, 'Army', 1.02], [140, 'Army Group', 1.12]];
function formation(power) {
  let f = FORMATIONS[0];
  for (const row of FORMATIONS) if (power >= row[0]) f = row;
  return { name: f[1], scale: f[2], rank: FORMATIONS.indexOf(f) };
}
const tierOf = (owner, type) => S.view.nations[owner]?.tier?.[type] || 1;

// One unit-type badge: shape, silhouette, count, and chevrons for its upgrade tier.
function badgeSvg(type, count, tier, r = 9) {
  let chev = '';
  for (let i = 1; i < tier; i++) chev += `<path class="chev" d="M${-4},${-r - 2 - i * 3}l4,-3l4,3"/>`;
  return `<g class="badge b-${type}" fill="${BADGE[type]}">${badgeShape(type, r)}
    <path class="glyph" transform="translate(-6.8,-4.7) scale(0.68)" d="${ARM_ICON[type]}"/>${chev}
    <text class="count" x="${r - 1}" y="${r + 1}">${count}</text></g>`;
}

function counterSvg(T, t) {
  const total = unitCount(t);
  if (total === 0) return `<rect class="counter empty" x="${T.x - 9}" y="${T.y - 6}" width="18" height="12"/>`;
  const power = Math.round(garrisonPower(pseudo(), T.id, { supplied: new Set(t.owner === you().nation && !t.supplied ? [] : [T.id]) }));
  const f = formation(power);
  const types = UNIT_TYPES.filter((k) => t[k] > 0);
  const gap = 20, w = Math.max(34, types.length * gap + 4);
  let badges = '';
  types.forEach((k, i) => { badges += `<g transform="translate(${(i - (types.length - 1) / 2) * gap},6)">${badgeSvg(k, t[k], tierOf(t.owner, k))}</g>`; });
  let pips = '';
  for (let i = 0; i < t.fort; i++) pips += `<rect class="fortpip" x="${-w / 2 + 3 + i * 7}" y="-23" width="5" height="5"/>`;
  for (let i = 0; i < (t.dug || 0); i++) pips += `<path class="dugpip" d="M${w / 2 - 9 - i * 7},-18l3,-5l3,5z"/>`;
  return `<g class="force rank${f.rank}" transform="translate(${T.x},${T.y}) scale(${f.scale})">${pips}
    <rect class="plate" x="${-w / 2}" y="-17" width="${w}" height="35" rx="4" fill="${NATIONS[t.owner].color}"/>
    <text class="power" x="0" y="-6">${power}</text>${badges}</g>`;
}

function mapSvg() {
  const nid = you().nation;
  const targets = S.picking && S.sel ? new Set(NEIGHBOURS[S.sel].filter((n) => canMove(S.sel, n.id) && (terr(n.id).owner === nid || !allied(terr(n.id).owner, nid))).map((n) => n.id)) : new Set();
  let land = '', hatch = '', lanes = '', arrows = '', units = '';

  for (const tid of TERR_IDS) {
    const t = terr(tid);
    const cls = ['land', t.vis ? '' : 'fog', S.sel === tid ? 'sel' : '', targets.has(tid) ? 'target' : ''].join(' ');
    const fill = t.owner ? NATIONS[t.owner].color : '#565a4e';
    land += `<path class="${cls}" data-id="${tid}" d="${GEO[tid].d}" fill="${fill}"/>`;
    if (!t.vis) hatch += `<path class="hatch" d="${GEO[tid].d}"/>`;
  }
  // Selection outlines go on top so neighbours cannot cover them.
  let marks = '';
  for (const tid of targets) marks += `<path class="mark target" d="${GEO[tid].d}"/>`;
  if (S.sel) marks += `<path class="mark sel" d="${GEO[S.sel].d}"/>`;
  if (S.draft?.type === 'move') marks += `<path class="mark target" d="${GEO[S.draft.to].d}"/>`;
  for (const [a, b, kind] of EDGES) {
    if (kind === 'land') continue;
    const A = TERRITORIES[a], B = TERRITORIES[b];
    lanes += `<line class="lane ${kind}" x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}"/>`;
  }
  for (const o of S.orders) {
    if (o.type !== 'move') continue;
    const A = TERRITORIES[o.from], B = TERRITORIES[o.to];
    const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
    const x1 = A.x + (dx / len) * 26, y1 = A.y + (dy / len) * 26, x2 = B.x - (dx / len) * 36, y2 = B.y - (dy / len) * 36;
    const cls = terr(o.to).owner === nid ? 'move' : 'attack';
    arrows += `<line class="arrow ${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#head-${cls})"/>`;
  }
  for (const tid of TERR_IDS) {
    const T = TERRITORIES[tid];
    const t = terr(tid);
    const isCap = MAJORS.some((m) => NATIONS[m].capital === tid);
    const air = S.orders.some((o) => o.type === 'air' && o.terr === tid) ? `<circle class="airmark" cx="${T.x}" cy="${T.y}" r="40"/>` : '';
    units += `<g class="unit" data-id="${tid}">${air}${t.vis ? counterSvg(T, t) : ''}
      <text class="name${isCap ? ' cap' : ''}" x="${T.x}" y="${T.y + (t.vis && unitCount(t) ? CH / 2 + 15 : t.vis ? 20 : 4)}">${isCap ? '★ ' : ''}${esc(T.name.toUpperCase())}</text></g>`;
  }
  let grid = '';
  for (let x = 0; x <= BOARD.w; x += 100) grid += `M${x},-200V${BOARD.h + 200}`;
  for (let y = 0; y <= BOARD.h; y += 100) grid += `M-300,${y}H${BOARD.w + 300}`;
  const { x, y, w, h } = S.vb;
  return `<svg id="map" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="head-move" markerWidth="4" markerHeight="4" refX="1.6" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#f1ead2"/></marker>
      <marker id="head-attack" markerWidth="4" markerHeight="4" refX="1.6" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#c23b2a"/></marker>
      <pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="#14160f" stroke-width="2.4" opacity="0.55"/></pattern>
    </defs>
    <rect class="sea" x="-600" y="-600" width="${BOARD.w + 1200}" height="${BOARD.h + 1200}"/>
    <path class="grid" d="${grid}"/>
    <path class="neutral" d="${NEUTRAL_LAND}"/>
    ${land}${hatch}${marks}${lanes}${arrows}${units}</svg>`;
}

function renderMap() {
  $('main').innerHTML = `<div id="mapwrap"><div id="zoom"><button data-zoom="in">+</button><button data-zoom="out">−</button><button data-zoom="home">⌂</button></div></div><div id="sheet">${sheetHtml()}</div>`;
  const wrap = $('mapwrap');
  const aspect = wrap.clientHeight / Math.max(1, wrap.clientWidth);
  if (aspect > 0.2 && Math.abs(aspect - S.aspect) > 0.01) {
    const cx = S.vb.x + S.vb.w / 2, cy = S.vb.y + S.vb.h / 2;
    S.aspect = aspect;
    S.vb.h = S.vb.w * aspect; S.vb.x = cx - S.vb.w / 2; S.vb.y = cy - S.vb.h / 2;
    clampView();
  }
  wrap.insertAdjacentHTML('afterbegin', mapSvg());
  bindMap();
}

function stepper(type, label, value, max, note = '') {
  return `<div class="stepper"><div class="row" style="gap:10px"><svg class="mini" viewBox="-13 -13 26 26">${badgeSvg(type, '', 1)}</svg><div>${label}${note ? `<br><span class="dim small">${note}</span>` : ''}</div></div>
    <div class="ctl"><button data-step="${type}" data-d="-1" ${value <= 0 ? 'disabled' : ''}>−</button><span>${value}<span class="dim small">/${max}</span></span><button data-step="${type}" data-d="1" ${value >= max ? 'disabled' : ''}>+</button></div></div>`;
}

// Everything already ordered against `to`, plus the draft, as one battle.
function previewAttack(d) {
  const nid = you().nation;
  const groups = S.orders.filter((o) => o.type === 'move' && o.to === d.to).map((o) => ({ from: o.from, units: { inf: o.inf, arm: o.arm, art: o.art } }));
  if (unitCount(d)) groups.push({ from: d.from, units: { inf: d.inf, arm: d.arm, art: d.art } });
  if (!groups.length) return { summary: '', details: '' };
  const air = S.orders.some((o) => o.type === 'air' && o.terr === d.to);
  const f = assessAttack(pseudo(), nid, groups, d.to, { air, supplied: mySupplied(), defSupplied: new Set([d.to]) });
  const share = f.A + f.D > 0 ? Math.round((f.A / (f.A + f.D)) * 100) : 100;
  const overrun = f.D > 0 && f.A / f.D >= CONFIG.overrun;
  const verdict = f.A > f.D ? (overrun || f.D === 0 ? 'Overrun: none of them escape' : f.A >= f.D * 1.5 ? 'Decisive victory expected' : 'Victory expected, narrowly') : (f.D >= f.A * CONFIG.overrun ? 'Suicide: your force would be wiped out' : 'Not enough: a tie goes to the defender');
  const list = (side) => f.notes.filter((n) => n.side === side).map((n) => `<li>${esc(n.text)}</li>`).join('');
  return {
    summary: `<div class="odds"><div class="oddsbar"><div class="atk" style="width:${share}%"></div></div>
      <div class="row spread"><b>You ${f.A.toFixed(0)}</b><b>${f.D.toFixed(0)} Them</b></div>
      <p class="${f.A > f.D ? 'good' : 'warn'} verdict">${verdict}</p></div>`,
    details: `<div class="why"><ul class="plus">${list('atk')}</ul><ul class="minus">${list('def')}</ul></div>
      <p class="dim small">As things stand now. Their orders are hidden until the tick.</p>`,
  };
}

function forceLine(tid, t) {
  const owner = t.owner;
  const chips = UNIT_TYPES.filter((k) => t[k] > 0).map((k) => `<span class="uchip"><svg class="mini" viewBox="-13 -16 26 30">${badgeSvg(k, '', tierOf(owner, k))}</svg>${t[k]} ${CONFIG.tierNames[k][tierOf(owner, k) - 1].toLowerCase()}</span>`).join('');
  if (!chips) return '<p class="dim small">No troops here.</p>';
  const P = pseudo();
  const def = garrisonPower(P, tid, { supplied: new Set(owner === you().nation && !t.supplied ? [] : [tid]) });
  const atk = strikePower(P, owner, t);
  return `<div class="force-line"><div class="chips">${chips}</div>
    <div class="row" style="margin-top:8px"><span class="stat-pill">${formation(Math.round(def)).name}</span><span class="stat-pill">⚔ Attack ${atk.toFixed(0)}</span><span class="stat-pill">⛨ Defence ${def.toFixed(0)}</span></div></div>`;
}

function sheetHtml() {
  const v = S.view;
  const nid = you().nation;
  if (v.over) return `<h3>The war is over</h3><p>${esc(v.result || '')}</p>`;
  if (!S.sel) {
    const tip = v.tick === 0 && !S.orders.length
      ? '<ol class="steps"><li>Tap one of your territories.</li><li>Tap a glowing neighbour to move or attack.</li><li>Confirm. Orders stay secret until the tick.</li></ol>'
      : `<span class="dim small">Tap a territory. Drag to move the map, pinch to zoom.${S.autopilot ? ' With no orders in, your staff plays this tick for you.' : ''}</span>`;
    return `<div class="row spread">${tip}${S.practice || S.dev ? '<button class="primary" data-act="tick">Resolve tick</button>' : ''}</div>`;
  }
  const tid = S.sel;
  const T = TERRITORIES[tid];
  const t = terr(tid);
  const mine = t.owner === nid;
  const head = (title) => `<div class="title"><h3>${title}</h3><button class="link" data-act="deselect">Close</button></div>`;

  if (S.draft?.type === 'move') {
    const d = S.draft;
    const f = free(d.from);
    const attack = terr(d.to).owner !== nid;
    const sea = edgeKind(d.from, d.to) === 'sea';
    const pv = attack ? previewAttack(d) : { summary: '', details: '' };
    return `${head(`${attack ? 'Attack' : 'Move to'} ${esc(TERRITORIES[d.to].name)}`)}
      <p class="dim small">From ${esc(TERRITORIES[d.from].name)}${sea ? ' <span class="warn">across the sea</span>' : ''}. Choose who goes.</p>
      <div class="row presets"><button data-preset="all">All</button><button data-preset="half">Half</button><button data-preset="none">None</button></div>
      ${stepper('inf', 'Infantry', d.inf, f.inf)}${stepper('arm', 'Armor', d.arm, f.arm)}${stepper('art', 'Artillery', d.art, f.art, attack ? 'each gun cancels a fort level' : '')}
      ${pv.summary}
      <div class="row"><button class="primary grow" data-act="confirm-move" ${unitCount(d) ? '' : 'disabled'}>${attack ? 'Order the attack' : 'Order the move'}</button><button data-act="cancel-draft">Cancel</button></div>
      ${pv.details}
      ${attack ? '' : `<button class="link" data-act="select-target">Select ${esc(TERRITORIES[d.to].name)} instead</button>`}`;
  }
  if (S.draft?.type === 'build') {
    const d = S.draft;
    const cost = UNIT_TYPES.reduce((sum, k) => sum + d[k] * unitCost(nid, k), 0);
    const left = moneyLeft() - cost;
    const beats = { inf: 'beats artillery', arm: 'beats infantry', art: 'beats armor' };
    const row = (k) => stepper(k, `${CONFIG.tierNames[k][you().tier[k] - 1]} <span class="dim small">${unitCost(nid, k)} each</span>`, d[k], d[k] + Math.floor(left / unitCost(nid, k)), beats[k]);
    return `${head(`Raise units in ${esc(T.name)}`)}<p class="dim small">They arrive at the tick. ${left} Industry left.</p>
      ${row('inf')}${row('arm')}${row('art')}
      <div class="row"><button class="primary grow" data-act="confirm-build" ${cost ? '' : 'disabled'}>Raise them (${cost})</button><button data-act="cancel-draft">Cancel</button></div>`;
  }

  if (!t.vis) {
    return `${head(esc(T.name))}<p class="dim">Hidden by fog of war.${t.owner ? ` Capital held by ${esc(NATIONS[t.owner].name)}.` : ''} You only see your own land and its neighbours.</p>`;
  }
  const tags = [`<b style="color:${NATIONS[t.owner].color}">■</b> ${esc(NATIONS[t.owner].name)}`, T.terrain, `Industry ${T.ind}`];
  if (t.fort) tags.push(`fort ${t.fort}`);
  if (t.dug) tags.push(`dug in +${t.dug * CONFIG.dugPerTick * 100}%`);
  if (t.aa) tags.push(`anti-air ${t.aa}`);
  const info = `<p class="small dim">${tags.join(' · ')}</p>${forceLine(tid, t)}${mine && !t.supplied ? '<p class="warn small">Cut off from your capital: half strength, no Industry.</p>' : ''}`;
  const canAir = airLeft() > 0 && !S.orders.some((o) => o.type === 'air' && o.terr === tid);
  const airBtn = mine || !allied(t.owner, nid) ? `<button data-act="air" ${canAir ? '' : 'disabled'}>✈ Air strike${mine ? ' (defend)' : ''}</button>` : '';
  if (!mine) {
    const hint = allied(t.owner, nid) ? 'Your ally. You cannot enter or attack.' : 'To attack, tap one of your territories next to it, then tap here.';
    return `${head(esc(T.name))}${info}<p class="small dim">${hint}</p><div class="row">${airBtn}</div>`;
  }
  const f = free(tid);
  const canBuild = t.supplied && T.ind >= CONFIG.buildMinIndustry;
  const can = (extra, max, cost, key) => t.supplied && extra + S.orders.filter((o) => o.type === key && o.terr === tid).length < max && moneyLeft() >= cost;
  return `${head(esc(T.name))}${info}
    ${unitCount(f) ? '<p class="hint">Tap a glowing neighbour to move or attack.</p>' : '<p class="dim small">Everyone here already has orders.</p>'}
    <div class="row actions">
      <button data-act="build" ${canBuild ? '' : 'disabled'}>＋ Raise units</button>
      <button data-act="fort" ${can(t.fort, CONFIG.fortMax, CONFIG.fortCost, 'fort') ? '' : 'disabled'}>▣ Fortify ${CONFIG.fortCost}</button>
      <button data-act="aa" ${can(t.aa, CONFIG.aaMax, CONFIG.aaCost, 'aa') ? '' : 'disabled'}>✦ Anti-air ${CONFIG.aaCost}</button>
      ${airBtn}</div>${canBuild ? '' : `<p class="dim small">Units are raised in supplied territories with Industry ${CONFIG.buildMinIndustry} or more.</p>`}`;
}

// pan and zoom by moving the SVG viewBox
function clampView() {
  const vb = S.vb;
  const cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2;
  // Never zoom out past the whole board, whichever way the screen is turned.
  const maxW = Math.min(BOARD.w, BOARD.h / S.aspect);
  vb.w = Math.min(maxW, Math.max(260, vb.w));
  vb.h = vb.w * S.aspect;
  vb.x = Math.min(BOARD.w - vb.w, Math.max(0, cx - vb.w / 2));
  vb.y = Math.min(BOARD.h - vb.h, Math.max(0, cy - vb.h / 2));
}
function setViewBox() {
  const svg = $('map');
  if (svg) svg.setAttribute('viewBox', `${S.vb.x} ${S.vb.y} ${S.vb.w} ${S.vb.h}`);
}
function zoomBy(factor, cx, cy) {
  const vb = S.vb;
  const px = cx ?? vb.x + vb.w / 2, py = cy ?? vb.y + vb.h / 2;
  const w = Math.min(BOARD.w, BOARD.h / S.aspect, Math.max(260, vb.w * factor));
  const k = w / vb.w;
  vb.x = px - (px - vb.x) * k; vb.y = py - (py - vb.y) * k; vb.w = w;
  clampView(); setViewBox();
}

function bindMap() {
  const wrap = $('mapwrap');
  const svg = $('map');
  const pointers = new Map();
  let moved = 0, pinch = 0;
  const scale = () => S.vb.w / svg.clientWidth;
  svg.addEventListener('pointerdown', (e) => { pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pointers.size === 1) moved = 0; pinch = 0; });
  svg.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (pointers.size === 1) {
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 8) { S.vb.x -= dx * scale(); S.vb.y -= dy * scale(); clampView(); setViewBox(); }
    }
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) zoomBy(pinch / dist);
      pinch = dist; moved = 99;
    }
  });
  const up = (e) => { pointers.delete(e.pointerId); pinch = 0; };
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', up);
  svg.addEventListener('pointerleave', up);
  wrap.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(e.deltaY > 0 ? 1.15 : 0.87); }, { passive: false });
  svg.addEventListener('click', (e) => {
    if (moved > 8) return;
    const g = e.target.closest('[data-id]');
    if (!g) { S.sel = null; S.picking = false; S.draft = null; render(); return; }
    tapTerritory(g.dataset.id);
  });
}

function tapTerritory(tid) {
  const nid = you().nation;
  // With one of your territories selected, tapping a neighbour you can reach starts an order.
  if (S.sel && tid !== S.sel && terr(S.sel).owner === nid && unitCount(free(S.sel)) > 0
    && canMove(S.sel, tid) && (terr(tid).owner === nid || !allied(terr(tid).owner, nid))) {
    const f = free(S.sel);
    const attack = terr(tid).owner !== nid;
    // By default an attack leaves one infantry behind so the ground is not left empty.
    S.draft = { type: 'move', from: S.sel, to: tid, inf: attack && f.inf > 1 ? f.inf - 1 : f.inf, arm: f.arm, art: f.art };
    S.picking = false;
    render();
    return;
  }
  S.sel = tid; S.draft = null;
  S.picking = terr(tid).vis && terr(tid).owner === nid && unitCount(free(tid)) > 0;
  render();
}

// --- other tabs ---

function baseHtml() {
  const v = S.view;
  const y = you();
  const nid = y.nation;
  if (v.over) return `<h2>The war is over</h2><p>${esc(v.result || '')}</p>`;
  const capital = TERRITORIES[NATIONS[nid].capital].name;
  if (y.exile) return `<h2>Base at ${esc(capital)}</h2><div class="banner">Your capital has fallen and your base was destroyed with it. Retake ${esc(capital)} to rebuild.</div>`;
  const B = CONFIG.base.buildings;
  const planned = S.orders.filter((o) => o.type === 'base').map((o) => o.build);
  const slots = [];
  for (const k of Object.keys(B)) for (let i = 0; i < (y.base[k] || 0); i++) slots.push(`<div class="slot built s-${k}"><b>${B[k].name}</b></div>`);
  for (const k of planned) slots.push(`<div class="slot planned s-${k}"><b>${B[k].name}</b><span class="dim small">building</span></div>`);
  const freeSlots = CONFIG.base.slots - slots.length;
  for (let i = 0; i < freeSlots; i++) slots.push('<div class="slot empty"><span class="dim small">empty slot</span></div>');
  const build = Object.entries(B).map(([k, b]) => {
    const have = (y.base[k] || 0) + planned.filter((x) => x === k).length;
    const ok = freeSlots > 0 && have < b.max && moneyLeft() >= b.cost;
    return `<div class="order"><span><b>${b.name}</b> <span class="dim small">${have}/${b.max}</span><br><span class="dim small">${esc(b.text)}</span></span><button data-base="${k}" ${ok ? '' : 'disabled'}>Build ${b.cost}</button></div>`;
  }).join('');
  const upgrades = UNIT_TYPES.map((k) => {
    const tier = y.tier[k];
    const queued = S.orders.some((o) => o.type === 'upgrade' && o.unit === k);
    const next = tier + 1;
    const cost = CONFIG.tierCost[next];
    const dark = tier > 1 + y.warLevel;
    let action;
    if (queued) action = '<span class="good small">upgrading</span>';
    else if (!cost) action = '<span class="dim small">top tier</span>';
    else if (y.warLevel < next - 1) action = `<span class="dim small">needs War Level ${next - 1}</span>`;
    else action = `<button data-upgrade="${k}" ${moneyLeft() >= cost ? '' : 'disabled'}>Upgrade ${cost}</button>`;
    const pips = [1, 2, 3].map((i) => `<i class="${i <= tier ? 'on' : ''}"></i>`).join('');
    return `<div class="order"><span class="row nowrap" style="gap:10px"><svg class="mini" viewBox="-13 -16 26 30">${badgeSvg(k, '', Math.min(tier, 1 + y.warLevel))}</svg><span><b>${CONFIG.tierNames[k][tier - 1]}</b><span class="tier">${pips}</span><br>
      <span class="dim small">${cost ? `Next: ${CONFIG.tierNames[k][tier]}, +${CONFIG.tierBonus * 100}% strength` : `+${(tier - 1) * CONFIG.tierBonus * 100}% strength`}${dark ? ' · <span class="warn">dark: rebuild reactors</span>' : ''}</span></span></span>${action}</div>`;
  }).join('');
  return `<h2>Base at ${esc(capital)}</h2>
    <p class="dim small">Six slots. Supply pads grow your economy, reactors unlock upgrades, turrets guard the capital. Lose the capital and the base is destroyed.</p>
    <div class="slots">${slots.join('')}</div>
    <div class="row" style="margin:10px 0"><span class="stat-pill">War Level ${y.warLevel}</span><span class="stat-pill">${moneyLeft()} Industry to spend</span></div>
    <div class="card">${build}</div>
    <h2 style="margin-top:16px">Unit upgrades</h2>
    <p class="dim small">An upgrade strengthens every unit of that type you own, now and later.</p>
    <div class="card">${upgrades}</div>`;
}

function ordersHtml() {
  const v = S.view;
  if (v.over) return `<h2>The war is over</h2><p>${esc(v.result || '')}</p>`;
  const list = S.orders.map((o, i) => {
    const d = describeOrder(o);
    return `<div class="order o-${d.kind}"><span class="oicon">${d.icon}</span><span class="grow"><b>${esc(d.text)}</b>${d.sub ? `<br><span class="dim small">${esc(d.sub)}</span>` : ''}</span><button data-remove="${i}">✕</button></div>`;
  }).join('');
  const state = S.autopilot
    ? `<div class="banner">No orders in. At the tick your staff will act on your <b>${esc(you().doctrine)}</b> doctrine.</div>`
    : '<div class="banner okbanner">Orders are in. They stay secret until the tick, and you can change them until then.</div>';
  return `<h2>Orders for tick ${v.tick + 1}</h2>${state}
    <div class="card">${list || '<p class="dim small">Nothing yet. Tap one of your territories on the map, or build at your base.</p>'}</div>
    <div class="row" style="margin-top:12px">
      ${S.autopilot ? '<button data-act="hold">Hold everywhere this tick</button>' : '<button data-act="autopilot">Clear and hand to my staff</button>'}
      ${S.practice || S.dev ? '<button class="primary" data-act="tick">Resolve tick</button>' : ''}
    </div>
    <p class="dim small" style="margin-top:12px">${moneyLeft()} Industry unspent (it carries over). ${airLeft()} air strike${airLeft() === 1 ? '' : 's'} left.</p>`;
}

// Battle reports begin with their outcome; turn that into a badge.
function reportCard(line) {
  const kinds = [[/^(Overrun|Decisive victory|Victory) at /, 'win'], [/^Held /, 'win'], [/^Repelled at /, 'loss'], [/ has fallen to /, 'loss'], [/^(Base:|Upgrade complete)/, 'info']];
  const kind = (kinds.find(([re]) => re.test(line)) || [null, 'info'])[1];
  const m = line.match(/^(.*?)(\[.*\])?(\. You lost.*)?$/s);
  const [main, why] = [line.replace(/ \[[^\]]*\]/, ''), (line.match(/\[([^\]]*)\]/) || [])[1]];
  return `<div class="rcard r-${kind}"><span>${esc(m ? main : line)}</span>${why ? `<span class="dim small">${esc(why)}</span>` : ''}</div>`;
}

function reportHtml() {
  const v = S.view;
  const mine = you().report.length ? you().report.map(reportCard).join('') : '<p class="dim small">Nothing to report from your fronts.</p>';
  const log = v.log.slice().reverse().map((e) => `<p class="small"><b>Tick ${e.tick}</b><br>${e.lines.map(esc).join('<br>')}</p>`).join('') || '<p class="dim small">No public news yet.</p>';
  const powers = MAJORS.map((nid) => {
    const n = v.nations[nid];
    const bars = [1, 2, 3, 4, 5].map((i) => `<i class="${i <= n.might ? 'on' : ''}"></i>`).join('');
    const kit = UNIT_TYPES.filter((k) => n.tier[k] > 1).map((k) => CONFIG.tierNames[k][n.tier[k] - 1].toLowerCase()).join(', ');
    return `<div class="power-row"><div class="flag" style="background:${NATIONS[nid].color}"></div>
      <div class="grow"><b>${esc(NATIONS[nid].name)}</b> <span class="dim small">${n.leader ? esc(n.leader) : 'AI'}${nid === you().nation ? ' (you)' : ''}</span><br>
      <span class="small ${n.exile ? 'warn' : 'dim'}">${n.exile ? 'In exile' : 'Holds its capital'}${n.peace ? ' · votes peace' : ''}${kit ? ` · fields ${esc(kit)}` : ''}</span></div>
      <div class="might" title="Estimated strength">${bars}</div></div>`;
  }).join('');
  return `${v.over ? `<div class="banner"><b>${esc(v.result || 'The war is over.')}</b></div>` : ''}
    <h2>Your battle reports</h2><div class="stack">${mine}</div>
    <h2 style="margin-top:16px">The great powers</h2><p class="dim small">Bars are an intelligence estimate of each army's fighting strength, not a head count.</p><div class="card">${powers}</div>
    <h2 style="margin-top:16px">Public news</h2><div class="card">${log}</div>`;
}

function staffHtml() {
  const v = S.view;
  const y = you();
  const doctrines = Object.entries(CONFIG.doctrines).map(([id, d]) => `<label class="opt"><input type="radio" name="doctrine" value="${id}" ${y.doctrine === id ? 'checked' : ''}><span><b>${id[0].toUpperCase() + id.slice(1)}</b><br><span class="dim small">${esc(d.text)}</span></span></label>`).join('');
  const others = Object.keys(NATIONS).filter((nid) => !allied(nid, y.nation));
  const chips = others.map((nid) => `<label class="${y.noAttack.includes(nid) ? 'on' : ''}"><input type="checkbox" data-noattack="${nid}" ${y.noAttack.includes(nid) ? 'checked' : ''}>${esc(NATIONS[nid].name)}</label>`).join('');
  const ai = v.aiMajorsStanding.map((n) => NATIONS[n].name).join(', ');
  const tri = [['arm', 'inf', 'Armor crushes infantry'], ['inf', 'art', 'Infantry storm the guns'], ['art', 'arm', 'Guns kill armor']]
    .map(([a, b, text]) => `<div class="tri"><svg class="mini" viewBox="-13 -13 26 26">${badgeSvg(a, '', 1)}</svg><span class="beats">beats</span><svg class="mini" viewBox="-13 -13 26 26">${badgeSvg(b, '', 1)}</svg><span class="small">${text}</span></div>`).join('');
  return `<h2>How battles are won</h2>
    <div class="card">${tri}
      <ul class="lines small" style="margin-top:10px">
        <li><b>No dice.</b> The stronger side wins; a tie holds. Beaten ${CONFIG.overrun} to 1, a force is wiped out; otherwise half of it retreats.</li>
        <li><b>Counters:</b> a unit type fights up to ${CONFIG.counterBonus * 100}% harder against the type it beats.</li>
        <li><b>Flank:</b> attack from two sides for +${CONFIG.flank * 100}%, three or more for +${CONFIG.flankMax * 100}%.</li>
        <li><b>Dig in:</b> troops that stay put gain +${CONFIG.dugPerTick * 100}% defence a tick, up to +${CONFIG.dugMax * CONFIG.dugPerTick * 100}%. Moving out gives it up.</li>
        <li><b>Ground:</b> cities and forests favour defending infantry, open ground favours armor, mountains favour every defender.</li>
        <li><b>Forts</b> add ${CONFIG.fortBonus * 100}% a level; each attacking gun cancels a level.</li>
        <li><b>Supply:</b> troops cut off from your capital fight at half strength. Sea landings fight at half strength too.</li>
        <li><b>Upgrades</b> at your base add ${CONFIG.tierBonus * 100}% a tier to every unit of that type.</li>
      </ul>
      <p class="small" style="margin-top:8px"><b>${esc(NATIONS[y.nation].name)}:</b> ${esc(CONFIG.traits[y.nation].text)}</p></div>
    <h2 style="margin-top:16px">When you are away</h2>
    <div class="card"><p class="dim small">If you queue nothing before a tick, your staff plays it for you in this style.</p>${doctrines}</div>
    <div class="card"><h3>Never attack</h3><p class="dim small">Your staff will leave these nations alone. This binds only your staff, not you.</p><div class="chips">${chips}</div></div>
    <h2 style="margin-top:16px">Peace</h2>
    <div class="card"><p class="dim small">The war ends when every player who still holds their own capital votes for peace on the same tick, and every AI great power has lost its capital. At most ${v.maxWinners} player${v.maxWinners === 1 ? '' : 's'} can share the win. ${ai ? `Still standing: ${esc(ai)}.` : 'No AI great power is left standing.'}</p>
      <label class="opt"><input type="checkbox" id="peace" ${y.peace ? 'checked' : ''}><span>I vote for peace</span></label></div>
    <div class="card row">${S.practice ? '<button data-act="practice-new">Start a new practice war</button>' : ''}<button data-act="to-lobby">Leave the war room</button>
      ${v.over ? '' : `<button class="danger" data-act="leave">Resign (AI takes ${esc(NATIONS[y.nation].name)})</button>`}</div>`;
}

// ---------- actions ----------

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-tab],[data-act],[data-claim],[data-open],[data-remove],[data-step],[data-zoom],[data-preset],[data-base],[data-upgrade]');
  if (!el) return;
  const d = el.dataset;
  if (d.tab) { S.tab = d.tab; S.draft = null; S.picking = false; render(); return; }
  if (d.zoom) { if (d.zoom === 'home') { centreOnHome(); setViewBox(); } else zoomBy(d.zoom === 'in' ? 0.75 : 1.33); return; }
  if (d.claim) { run(async () => { applyView(await S.backend.claim(d.claim)); centreOnHome(); S.tab = 'map'; }); return; }
  if (d.open) { openOnline(d.open); return; }
  if (d.remove) { S.orders.splice(Number(d.remove), 1); run(commitOrders); return; }
  if (d.preset) {
    const f = free(S.draft.from);
    for (const k of UNIT_TYPES) S.draft[k] = d.preset === 'all' ? f[k] : d.preset === 'half' ? Math.ceil(f[k] / 2) : 0;
    render();
    return;
  }
  if (d.base) { S.orders.push({ type: 'base', build: d.base }); run(commitOrders); return; }
  if (d.upgrade) { S.orders.push({ type: 'upgrade', unit: d.upgrade }); run(commitOrders); return; }
  if (d.step) {
    const dr = S.draft;
    const max = dr.type === 'move' ? free(dr.from)[d.step] : dr[d.step] + Math.floor((moneyLeft() - UNIT_TYPES.reduce((s, k) => s + dr[k] * unitCost(you().nation, k), 0)) / unitCost(you().nation, d.step));
    dr[d.step] = Math.min(max, Math.max(0, dr[d.step] + Number(d.d)));
    render();
    return;
  }
  const act = d.act;
  const add = (o) => { S.orders.push(o); S.draft = null; S.picking = false; if (o.type === 'move') S.sel = null; return run(commitOrders); };
  if (act === 'select-target') { const to = S.draft.to; S.draft = null; S.sel = to; S.picking = unitCount(free(to)) > 0; render(); }
  else if (act === 'deselect') { S.sel = null; S.draft = null; S.picking = false; render(); }
  else if (act === 'cancel-draft') { S.draft = null; S.picking = Boolean(S.sel && terr(S.sel).owner === you().nation && unitCount(free(S.sel)) > 0); render(); }
  else if (act === 'build') { S.draft = { type: 'build', terr: S.sel, inf: 0, arm: 0, art: 0 }; render(); }
  else if (act === 'confirm-move') { const { from, to, inf, arm, art } = S.draft; add({ type: 'move', from, to, inf, arm, art }); }
  else if (act === 'confirm-build') {
    const dr = S.draft;
    for (const k of UNIT_TYPES) if (dr[k]) S.orders.push({ type: 'build', terr: dr.terr, unit: k, n: dr[k] });
    S.draft = null;
    run(commitOrders);
  }
  else if (act === 'fort' || act === 'aa' || act === 'air') add({ type: act, terr: S.sel });
  else if (act === 'hold') run(commitOrders);
  else if (act === 'autopilot') run(async () => { applyView(await S.backend.orders(null)); });
  else if (act === 'tick') run(async () => { applyView(await S.backend.tick()); });
  else if (act === 'leave') {
    const go = () => run(async () => { applyView(await S.backend.leave()); });
    const msg = `Resign as ${NATIONS[you().nation].name}? The AI takes over and you cannot take it back unless it is still free.`;
    if (tg?.showConfirm && tg.initData) tg.showConfirm(msg, (ok) => { if (ok) go(); }); else if (window.confirm(msg)) go();
  }
  else if (act === 'to-lobby') { S.screen = 'lobby'; S.view = null; S.sel = null; render(); if (S.online) refreshGames(); }
  else if (act === 'practice-new') openPractice(true);
  else if (act === 'practice-continue') openPractice(false);
  else if (act === 'join-code') { const code = $('code').value.trim().toUpperCase(); if (code) openOnline(code); }
  else if (act === 'dev-new') {
    run(async () => {
      const res = await fetch(`${window.GD_SERVER || ''}/api/new`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cred) });
      const json = await res.json();
      await openOnline(json.game);
    });
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.name === 'doctrine') run(async () => { applyView(await S.backend.settings({ doctrine: el.value })); });
  else if (el.id === 'peace') run(async () => { applyView(await S.backend.settings({ peace: el.checked })); });
  else if (el.dataset.noattack) {
    const set = new Set(you().noAttack);
    if (el.checked) set.add(el.dataset.noattack); else set.delete(el.dataset.noattack);
    run(async () => { applyView(await S.backend.settings({ noAttack: [...set] })); });
  }
});

async function refreshGames() {
  try {
    const res = await fetch(`${window.GD_SERVER || ''}/api/games`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cred) });
    if (res.ok) { S.games = (await res.json()).games; render(); }
  } catch { /* offline */ }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.screen === 'game' && !S.practice && !S.draft) {
    S.backend.state().then((v) => { applyView(v); render(); }).catch(() => {});
  }
});

render();
boot();
