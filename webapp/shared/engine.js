// Rules of Götterdämmerung. Pure functions over a plain game-state object: no clock, no network,
// no randomness in combat. The browser (practice) and the server (online) run this same file.

import { CONFIG, UNIT_TYPES } from './config.js';
import { NATIONS, MAJORS, TERRITORIES, TERR_IDS, NEIGHBOURS, edgeKind, canMove } from './map.js';

// ---------- setup ----------

export function newGame({ id = 'local', seed = 1, tickHours = CONFIG.tickHours } = {}) {
  const state = {
    v: 1, id, seed, tick: 0, tickHours, over: false, winners: [], result: null,
    startPlayers: 0, nations: {}, terr: {}, players: {}, log: [], history: [],
  };
  for (const nid of Object.keys(NATIONS)) {
    state.nations[nid] = { treasury: CONFIG.startTreasury, exile: false, controller: null };
  }
  for (const tid of TERR_IDS) {
    const t = TERRITORIES[tid];
    state.terr[tid] = { owner: t.owner, inf: t.inf, arm: t.arm, art: t.art, fort: t.fort, aa: 0 };
  }
  state.history.push(snapshotOwners(state));
  return state;
}

export function addPlayer(state, uid, name, nid) {
  if (state.over) return 'The war is over.';
  if (!MAJORS.includes(nid)) return 'Pick one of the five major nations.';
  if (state.nations[nid].controller) return `${NATIONS[nid].name} is taken.`;
  const existing = state.players[uid];
  if (existing && existing.nation) return 'You already lead a nation.';
  state.players[uid] = {
    name, nation: nid, doctrine: 'opportunist', noAttack: [], peace: false, orders: null,
  };
  state.nations[nid].controller = uid;
  state.startPlayers = Math.max(state.startPlayers, activePlayerIds(state, true).length);
  pushLog(state, [`${name} takes command of ${NATIONS[nid].name}.`]);
  return null;
}

export function removePlayer(state, uid) {
  const p = state.players[uid];
  if (!p || !p.nation) return 'You do not lead a nation.';
  state.nations[p.nation].controller = null;
  pushLog(state, [`${p.name} has left. ${NATIONS[p.nation].name} is now run by the AI.`]);
  p.nation = null;
  p.orders = null;
  p.peace = false;
  return null;
}

function activePlayerIds(state, includeExiles) {
  return Object.keys(state.players).filter((uid) => {
    const p = state.players[uid];
    return p.nation && (includeExiles || !state.nations[p.nation].exile);
  });
}

// ---------- relations, supply, income ----------

export function patronOf(nid) {
  return NATIONS[nid].ally || nid;
}

// Allied nations: a major and its minors (and those minors with each other).
export function allied(a, b) {
  return a === b || patronOf(a) === patronOf(b);
}

// Set of territory ids owned by nid that trace a line to its capital through friendly land,
// sea lanes or convoys. A nation that has lost its capital has no supply at all.
export function suppliedSet(state, nid) {
  const cap = NATIONS[nid].capital;
  const out = new Set();
  if (state.terr[cap].owner !== nid) return out;
  const seen = new Set([cap]);
  const queue = [cap];
  while (queue.length) {
    const cur = queue.shift();
    if (state.terr[cur].owner === nid) out.add(cur);
    for (const n of NEIGHBOURS[cur]) {
      if (seen.has(n.id)) continue;
      if (!allied(state.terr[n.id].owner, nid)) continue;
      seen.add(n.id);
      queue.push(n.id);
    }
  }
  return out;
}

export function industryMultiplier(state, nid) {
  const ramp = CONFIG.traits[nid]?.ramp;
  if (!ramp) return 1;
  return Math.min(ramp.max, ramp.start + ramp.step * Math.floor(state.tick / ramp.everyTicks));
}

// Industry a nation draws from a territory: full from its homeland, a share from conquests.
export function territoryYield(nid, tid) {
  const t = TERRITORIES[tid];
  return t.owner === nid ? t.ind : t.ind * CONFIG.occupiedIndustry;
}

export function incomeOf(state, nid, supplied = suppliedSet(state, nid)) {
  let sum = 0;
  for (const tid of supplied) sum += territoryYield(nid, tid);
  return Math.floor(sum * industryMultiplier(state, nid));
}

export function unitCost(nid, type) {
  return CONFIG.traits[nid]?.unitCost?.[type] ?? CONFIG.units[type].cost;
}

export function airStrikesOf(nid) {
  return CONFIG.traits[nid]?.airStrikes ?? CONFIG.defaultAirStrikes;
}

export function unitCount(u) {
  return (u.inf || 0) + (u.arm || 0) + (u.art || 0);
}

// ---------- strength ----------

// Strength of `units` of nation nid attacking from `from` into `to`.
export function attackStrength(state, nid, units, from, to, { supplied, air = false } = {}) {
  const tr = CONFIG.traits[nid] || {};
  const terrain = CONFIG.terrain[TERRITORIES[to].terrain];
  let s = (units.inf || 0) * CONFIG.units.inf.atk
    + (units.arm || 0) * CONFIG.units.arm.atk * terrain.armAtk * (tr.armAtk || 1)
    + (units.art || 0) * CONFIG.units.art.atk;
  s *= tr.atk || 1;
  if (edgeKind(from, to) === 'sea') s *= tr.seaAttack ?? CONFIG.seaAttack;
  const sup = supplied || suppliedSet(state, nid);
  if (!sup.has(from)) s *= CONFIG.unsupplied;
  if (air) s *= 1 + Math.max(CONFIG.airMin, CONFIG.airBonus - CONFIG.aaPerLevel * state.terr[to].aa);
  return s;
}

// Strength of whoever holds `tid` defending it. attackerArt = artillery pieces in the attack;
// each one cancels a fort level for that battle.
export function defenceStrength(state, tid, { attackerArt = 0, air = false, supplied } = {}) {
  const t = state.terr[tid];
  const nid = t.owner;
  const tr = CONFIG.traits[nid] || {};
  const terrain = CONFIG.terrain[TERRITORIES[tid].terrain];
  let s = t.inf * CONFIG.units.inf.def * terrain.infDef * (tr.infDef || 1)
    + t.arm * CONFIG.units.arm.def
    + t.art * CONFIG.units.art.def;
  s *= terrain.def;
  s *= 1 + CONFIG.fortBonus * Math.max(0, t.fort - attackerArt);
  if (NATIONS[nid].capital === tid) s *= CONFIG.capitalDefence;
  const sup = supplied || suppliedSet(state, nid);
  if (!sup.has(tid)) s *= CONFIG.unsupplied;
  if (air) s *= 1 + CONFIG.airBonus;
  return s;
}

// ---------- orders ----------

// Returns only the orders that are legal, in the order given, stopping a nation from spending
// units or Industry it does not have. Never throws on bad input.
export function sanitizeOrders(state, nid, orders) {
  const clean = [];
  if (!Array.isArray(orders)) return clean;
  const avail = {};
  for (const tid of TERR_IDS) {
    const t = state.terr[tid];
    if (t.owner === nid) avail[tid] = { inf: t.inf, arm: t.arm, art: t.art };
  }
  const supplied = suppliedSet(state, nid);
  let money = state.nations[nid].treasury;
  let air = airStrikesOf(nid);
  const fortPlanned = {};
  const aaPlanned = {};
  const int = (v) => (Number.isInteger(v) && v > 0 ? v : 0);

  for (const o of orders.slice(0, CONFIG.maxOrders)) {
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'move') {
      const { from, to } = o;
      if (!avail[from] || !TERRITORIES[to] || from === to) continue;
      const u = { inf: int(o.inf), arm: int(o.arm), art: int(o.art) };
      if (unitCount(u) === 0) continue;
      if (u.inf > avail[from].inf || u.arm > avail[from].arm || u.art > avail[from].art) continue;
      const target = state.terr[to].owner;
      if (canMove(from, to)) {
        if (target !== nid && allied(target, nid)) continue; // cannot enter an ally's land
      } else {
        // Armor may redeploy two territories through its own land. Never an attack.
        if (u.inf || u.art || target !== nid) continue;
        const via = NEIGHBOURS[from].some((n) => n.kind !== 'convoy' && state.terr[n.id].owner === nid && canMove(n.id, to));
        if (!via) continue;
      }
      for (const k of UNIT_TYPES) avail[from][k] -= u[k];
      clean.push({ type: 'move', from, to, ...u });
    } else if (o.type === 'build') {
      const n = int(o.n);
      if (!n || !UNIT_TYPES.includes(o.unit) || !avail[o.terr]) continue;
      if (!supplied.has(o.terr) || TERRITORIES[o.terr].ind < CONFIG.buildMinIndustry) continue;
      const cost = unitCost(nid, o.unit) * n;
      if (cost > money) continue;
      money -= cost;
      clean.push({ type: 'build', terr: o.terr, unit: o.unit, n });
    } else if (o.type === 'fort' || o.type === 'aa') {
      if (!avail[o.terr] || !supplied.has(o.terr)) continue;
      const isFort = o.type === 'fort';
      const planned = isFort ? fortPlanned : aaPlanned;
      const level = (isFort ? state.terr[o.terr].fort : state.terr[o.terr].aa) + (planned[o.terr] || 0);
      const cost = isFort ? CONFIG.fortCost : CONFIG.aaCost;
      if (level >= (isFort ? CONFIG.fortMax : CONFIG.aaMax) || cost > money) continue;
      money -= cost;
      planned[o.terr] = (planned[o.terr] || 0) + 1;
      clean.push({ type: o.type, terr: o.terr });
    } else if (o.type === 'air') {
      if (!TERRITORIES[o.terr] || air <= 0) continue;
      if (clean.some((c) => c.type === 'air' && c.terr === o.terr)) continue;
      air -= 1;
      clean.push({ type: 'air', terr: o.terr });
    }
  }
  return clean;
}

export function ordersCost(nid, orders) {
  let c = 0;
  for (const o of orders) {
    if (o.type === 'build') c += unitCost(nid, o.unit) * o.n;
    else if (o.type === 'fort') c += CONFIG.fortCost;
    else if (o.type === 'aa') c += CONFIG.aaCost;
  }
  return c;
}

// ---------- tick resolution ----------

// Remove a share of a force. Losses are spread across unit types in proportion.
function takeLosses(u, frac, atLeastOne) {
  const total = unitCount(u);
  if (total === 0 || frac <= 0) return 0;
  let k = Math.round(total * frac);
  if (atLeastOne) k = Math.max(1, k);
  k = Math.min(k, total);
  const order = ['inf', 'art', 'arm'];
  const exact = order.map((t) => (u[t] * k) / total);
  const take = exact.map(Math.floor);
  let left = k - take.reduce((a, b) => a + b, 0);
  const byRemainder = order.map((t, i) => i).sort((a, b) => (exact[b] - take[b]) - (exact[a] - take[a]) || a - b);
  for (const i of byRemainder) {
    if (left <= 0) break;
    if (take[i] < u[order[i]]) { take[i] += 1; left -= 1; }
  }
  order.forEach((t, i) => { u[t] -= take[i]; });
  return k;
}

const units = (n) => `${n} unit${n === 1 ? '' : 's'}`;

function describe(u) {
  const parts = [];
  if (u.inf) parts.push(`${u.inf} infantry`);
  if (u.arm) parts.push(`${u.arm} armor`);
  if (u.art) parts.push(`${u.art} artillery`);
  return parts.join(', ') || 'nothing';
}

function distanceToCapital(nid) {
  const dist = { [NATIONS[nid].capital]: 0 };
  const queue = [NATIONS[nid].capital];
  while (queue.length) {
    const cur = queue.shift();
    for (const n of NEIGHBOURS[cur]) {
      if (dist[n.id] === undefined) { dist[n.id] = dist[cur] + 1; queue.push(n.id); }
    }
  }
  return dist;
}

function snapshotOwners(state) {
  return TERR_IDS.map((tid) => state.terr[tid].owner).join(',');
}

function pushLog(state, lines) {
  if (!lines.length) return;
  state.log.push({ tick: state.tick, lines });
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
}

// Resolve one tick. ordersByNation: { nid: [orders] } for every nation that acts.
// Mutates state. Returns { events: [public lines], reports: { nid: [private lines] } }.
export function resolveTick(state, ordersByNation) {
  const events = [];
  const reports = {};
  const report = (nid, line) => { (reports[nid] ||= []).push(line); };
  const name = (tid) => TERRITORIES[tid].name;
  const nat = (nid) => NATIONS[nid].name;

  // 1. Clean every nation's orders against the state at the start of the tick.
  const clean = {};
  const suppliedAtStart = {};
  for (const nid of Object.keys(NATIONS)) {
    suppliedAtStart[nid] = suppliedSet(state, nid);
    clean[nid] = sanitizeOrders(state, nid, ordersByNation[nid] || []);
    state.nations[nid].treasury -= ordersCost(nid, clean[nid]);
  }

  // 2. Everyone marches at once. Units that leave do not defend where they were.
  const friendly = [];
  const attacks = {}; // target -> nid -> [{ from, units }]
  const air = {}; // nid -> Set(terr)
  for (const nid of Object.keys(NATIONS)) {
    air[nid] = new Set();
    for (const o of clean[nid]) {
      if (o.type === 'air') air[nid].add(o.terr);
      if (o.type !== 'move') continue;
      const src = state.terr[o.from];
      const units = { inf: o.inf, arm: o.arm, art: o.art };
      for (const k of UNIT_TYPES) src[k] -= units[k];
      if (state.terr[o.to].owner === nid) friendly.push({ to: o.to, units });
      else ((attacks[o.to] ||= {})[nid] ||= []).push({ from: o.from, units });
    }
  }
  for (const m of friendly) for (const k of UNIT_TYPES) state.terr[m.to][k] += m.units[k];

  // 3. Battles. Pure numbers: the stronger side wins, a tie goes to the defender.
  const homecoming = []; // repelled attackers going back where they came from
  const retreats = []; // beaten defenders looking for friendly ground
  for (const tid of Object.keys(attacks).sort()) {
    const sides = Object.entries(attacks[tid]).map(([nid, groups]) => {
      const usesAir = air[nid].has(tid);
      const strength = groups.reduce((s, g) => s + attackStrength(state, nid, g.units, g.from, tid, { supplied: suppliedAtStart[nid], air: usesAir }), 0);
      const art = groups.reduce((s, g) => s + g.units.art, 0);
      return { nid, groups, strength, art, usesAir };
    }).sort((a, b) => b.strength - a.strength || (a.nid < b.nid ? -1 : 1));

    for (const side of sides) {
      const t = state.terr[tid];
      const holder = t.owner;
      if (allied(holder, side.nid)) { // an ally got there first
        for (const g of side.groups) homecoming.push({ nid: side.nid, from: g.from, target: tid, units: g.units });
        continue;
      }
      const A = side.strength;
      const D = defenceStrength(state, tid, {
        attackerArt: side.art, air: air[holder].has(tid),
        supplied: suppliedAtStart[holder],
      });
      const defenders = { inf: t.inf, arm: t.arm, art: t.art };
      const sent = side.groups.reduce((u, g) => ({ inf: u.inf + g.units.inf, arm: u.arm + g.units.arm, art: u.art + g.units.art }), { inf: 0, arm: 0, art: 0 });
      const airNote = side.usesAir ? ' with air support' : '';

      if (A > D) {
        const frac = D > 0 ? CONFIG.winnerLossFactor * (D / A) : 0;
        let lost = 0;
        for (const g of side.groups) lost += takeLosses(g.units, frac, false);
        let defLost;
        if (D === 0 || A / D >= CONFIG.overrun) {
          defLost = unitCount(defenders);
        } else {
          defLost = takeLosses(defenders, CONFIG.loserLoss, true);
          if (unitCount(defenders) > 0) retreats.push({ nid: holder, target: tid, units: defenders });
        }
        t.owner = side.nid;
        t.inf = 0; t.arm = 0; t.art = 0;
        for (const g of side.groups) for (const k of UNIT_TYPES) t[k] += g.units[k];
        t.fort = Math.max(0, t.fort - 1);
        t.aa = 0;
        report(side.nid, `Victory at ${name(tid)}: your ${describe(sent)}${airNote} beat ${nat(holder)} (${A.toFixed(0)} against ${D.toFixed(0)}). You lost ${units(lost)}, they lost ${defLost}.`);
        report(holder, `${name(tid)} has fallen to ${nat(side.nid)} (${A.toFixed(0)} against your ${D.toFixed(0)}). You lost ${units(defLost)}${unitCount(defenders) > 0 && defLost < unitCount(defenders) + defLost && !(D === 0 || A / D >= CONFIG.overrun) ? '; the rest are retreating' : ''}.`);
        if (Object.values(NATIONS).some((n) => n.capital === tid)) {
          events.push(`${name(tid)} has fallen to ${nat(side.nid)}.`);
        }
      } else {
        const frac = A > 0 ? CONFIG.winnerLossFactor * (A / D) : 0;
        const defLost = takeLosses(t, frac, false);
        let lost = 0;
        const routed = A === 0 || D / A >= CONFIG.overrun;
        for (const g of side.groups) {
          if (routed) { lost += unitCount(g.units); continue; }
          lost += takeLosses(g.units, CONFIG.loserLoss, true);
          if (unitCount(g.units) > 0) homecoming.push({ nid: side.nid, from: g.from, target: tid, units: g.units });
        }
        report(side.nid, `Repelled at ${name(tid)}: your ${describe(sent)}${airNote} failed against ${nat(holder)} (${A.toFixed(0)} against ${D.toFixed(0)}). You lost ${units(lost)}${routed ? ', the whole force' : ''}.`);
        report(holder, `Held ${name(tid)} against ${nat(side.nid)} (${D.toFixed(0)} against ${A.toFixed(0)}). You lost ${units(defLost)}, they lost ${lost}.`);
      }
    }
  }

  // 4. Survivors find their way home.
  const settle = (nid, preferred, around, units, what) => {
    let dest = preferred && state.terr[preferred].owner === nid ? preferred : null;
    if (!dest) {
      const dist = distanceToCapital(nid);
      const options = NEIGHBOURS[around]
        .filter((n) => n.kind !== 'convoy' && state.terr[n.id].owner === nid)
        .sort((a, b) => dist[a.id] - dist[b.id] || (a.id < b.id ? -1 : 1));
      dest = options[0]?.id || null;
    }
    if (!dest) {
      report(nid, `${describe(units)} ${what} ${name(around)} had nowhere to go and were lost.`);
      return;
    }
    for (const k of UNIT_TYPES) state.terr[dest][k] += units[k];
    if (dest !== preferred) report(nid, `${describe(units)} fell back to ${name(dest)}.`);
  };
  for (const h of homecoming) settle(h.nid, h.from, h.from, h.units, 'returning from');
  for (const r of retreats) settle(r.nid, null, r.target, r.units, 'retreating from');

  // 5. Construction. Anything ordered for ground that was lost this tick is refunded.
  for (const nid of Object.keys(NATIONS)) {
    for (const o of clean[nid]) {
      if (o.type === 'move' || o.type === 'air') continue;
      const t = state.terr[o.terr];
      if (t.owner !== nid) {
        const refund = o.type === 'build' ? unitCost(nid, o.unit) * o.n : (o.type === 'fort' ? CONFIG.fortCost : CONFIG.aaCost);
        state.nations[nid].treasury += refund;
        report(nid, `${name(o.terr)} was lost before construction finished. ${refund} Industry refunded.`);
      } else if (o.type === 'build') t[o.unit] += o.n;
      else if (o.type === 'fort') t.fort = Math.min(CONFIG.fortMax, t.fort + 1);
      else t.aa = Math.min(CONFIG.aaMax, t.aa + 1);
    }
  }

  // 6. Capitals, exile, income.
  state.tick += 1;
  for (const nid of Object.keys(NATIONS)) {
    const n = state.nations[nid];
    const holds = state.terr[NATIONS[nid].capital].owner === nid;
    if (!holds && !n.exile) {
      n.exile = true;
      if (NATIONS[nid].major) events.push(`The government of ${nat(nid)} has fled into exile.`);
    } else if (holds && n.exile) {
      n.exile = false;
      events.push(`${nat(nid)} has retaken its capital. Its exile is over.`);
    }
    n.treasury += incomeOf(state, nid);
  }

  // 7. Peace and victory.
  checkVictory(state, events);

  state.history.push(snapshotOwners(state));
  if (state.history.length > CONFIG.historyLimit) state.history.shift();
  for (const p of Object.values(state.players)) p.orders = null;
  pushLog(state, events);
  return { events, reports };
}

export function maxWinners(state) {
  return Math.max(1, Math.floor(state.startPlayers / 2));
}

// AI-run major powers that still hold their capital. They must fall before anyone can win.
export function standingAiMajors(state) {
  return MAJORS.filter((nid) => !state.nations[nid].controller && !state.nations[nid].exile);
}

function checkVictory(state, events) {
  const everyone = activePlayerIds(state, true);
  if (everyone.length === 0) return; // AI-only simulation
  const standing = activePlayerIds(state, false);
  if (standing.length === 0) {
    state.over = true;
    state.result = 'Every player government is in exile. The war ends with no victor.';
    events.push(state.result);
    return;
  }
  if (standingAiMajors(state).length > 0) return;
  const allVoted = standing.every((uid) => state.players[uid].peace);
  if (standing.length === 1 || (allVoted && standing.length <= maxWinners(state))) {
    state.over = true;
    state.winners = standing.map((uid) => state.players[uid].nation);
    const names = state.winners.map((nid) => NATIONS[nid].name).join(' and ');
    state.result = standing.length === 1 ? `Total victory for ${names}.` : `Peace is signed. ${names} share the victory.`;
    events.push(state.result);
  }
}
