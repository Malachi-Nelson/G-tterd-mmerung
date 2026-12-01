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
    state.nations[nid] = { treasury: CONFIG.startTreasury, exile: false, controller: null, base: { pad: 0, reactor: 0, turret: 0 }, tier: { inf: 1, arm: 1, art: 1 } };
  }
  for (const tid of TERR_IDS) {
    const t = TERRITORIES[tid];
    state.terr[tid] = { owner: t.owner, inf: t.inf, arm: t.arm, art: t.art, fort: t.fort, aa: 0, dug: 0 };
  }
  state.history.push(snapshotOwners(state));
  return state;
}

// Bring a war saved by an older build up to date. Safe to call on any state, any number of times.
export function upgradeState(state) {
  if (!state || !state.nations || !state.terr) return state;
  for (const n of Object.values(state.nations)) {
    n.base ||= { pad: 0, reactor: 0, turret: 0 };
    n.tier ||= { inf: 1, arm: 1, art: 1 };
  }
  for (const t of Object.values(state.terr)) if (t.dug === undefined) t.dug = 0;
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
  if (supplied.size) sum += (state.nations[nid]?.base?.pad || 0) * CONFIG.base.buildings.pad.industry;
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
// --- base and upgrades ---

export function warLevel(state, nid) {
  return state.nations[nid]?.base?.reactor || 0;
}

// The tier a unit type actually fights at: what was bought, held back by the War Level.
export function effTier(state, nid, type) {
  const bought = state.nations[nid]?.tier?.[type] || 1;
  return Math.min(bought, 1 + warLevel(state, nid));
}

export function baseSlotsUsed(base) {
  return (base?.pad || 0) + (base?.reactor || 0) + (base?.turret || 0);
}

const tierMult = (state, nid, type) => 1 + CONFIG.tierBonus * (effTier(state, nid, type) - 1);

// How much harder `type` fights against an enemy force `versus`, from the counter triangle.
function counterMult(type, versus) {
  const n = versus ? unitCount(versus) : 0;
  if (!n) return 1;
  return 1 + CONFIG.counterBonus * ((versus[CONFIG.beats[type]] || 0) / n);
}

// Strength of `units` of nation nid attacking from `from` into `to`.
// versus: the defending force, for the counter triangle (defaults to whoever is there).
export function attackStrength(state, nid, units, from, to, { supplied, air = false, versus } = {}) {
  const tr = CONFIG.traits[nid] || {};
  const terrain = CONFIG.terrain[TERRITORIES[to].terrain];
  const foe = versus === undefined ? state.terr[to] : versus;
  const part = (type, extra = 1) => (units[type] || 0) * CONFIG.units[type].atk * extra * tierMult(state, nid, type) * counterMult(type, foe);
  let s = part('inf') + part('arm', terrain.armAtk * (tr.armAtk || 1)) + part('art');
  s *= tr.atk || 1;
  if (edgeKind(from, to) === 'sea') s *= tr.seaAttack ?? CONFIG.seaAttack;
  const sup = supplied || suppliedSet(state, nid);
  if (!sup.has(from)) s *= CONFIG.unsupplied;
  if (air) s *= 1 + Math.max(CONFIG.airMin, CONFIG.airBonus - CONFIG.aaPerLevel * state.terr[to].aa);
  return s;
}

// Strength of whoever holds `tid` defending it. attackerArt = artillery pieces in the attack;
// each one cancels a fort level for that battle. versus: the attacking force, for the triangle.
export function defenceStrength(state, tid, { attackerArt = 0, air = false, supplied, versus } = {}) {
  const t = state.terr[tid];
  const nid = t.owner;
  const tr = CONFIG.traits[nid] || {};
  const terrain = CONFIG.terrain[TERRITORIES[tid].terrain];
  const part = (type, extra = 1) => (t[type] || 0) * CONFIG.units[type].def * extra * tierMult(state, nid, type) * counterMult(type, versus);
  let s = part('inf', terrain.infDef * (tr.infDef || 1)) + part('arm') + part('art');
  s *= terrain.def;
  s *= 1 + CONFIG.fortBonus * Math.max(0, t.fort - attackerArt);
  if (NATIONS[nid].capital === tid) s *= CONFIG.capitalDefence * (1 + CONFIG.base.buildings.turret.defence * (state.nations[nid]?.base?.turret || 0));
  s *= 1 + CONFIG.dugPerTick * (t.dug || 0);
  const sup = supplied || suppliedSet(state, nid);
  if (!sup.has(tid)) s *= CONFIG.unsupplied;
  if (air) s *= 1 + CONFIG.airBonus;
  return s;
}

const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;
const TYPE_WORD = { inf: 'infantry', arm: 'armor', art: 'guns' };

// The whole sum for one nation's attack on one territory, with every modifier named, so the
// rules, the AI and the battle preview on the phone all read the same numbers.
// groups: [{ from, units }]. Returns { A, D, notes: [{ side: 'atk' | 'def', text }], sent }.
export function assessAttack(state, nid, groups, to, { air = false, defAir = false, supplied, defSupplied } = {}) {
  const t = state.terr[to];
  const notes = [];
  const sup = supplied || suppliedSet(state, nid);
  const sent = { inf: 0, arm: 0, art: 0 };
  for (const g of groups) for (const k of UNIT_TYPES) sent[k] += g.units[k] || 0;
  let A = 0;
  for (const g of groups) A += attackStrength(state, nid, g.units, g.from, to, { supplied: sup, versus: t });

  // Name the counters that matter, both ways.
  const defN = unitCount(t), atkN = unitCount(sent);
  for (const type of UNIT_TYPES) {
    const prey = CONFIG.beats[type];
    if (sent[type] && defN && t[prey]) notes.push({ side: 'atk', text: `Your ${TYPE_WORD[type]} counter their ${TYPE_WORD[prey]} ${pct(CONFIG.counterBonus * t[prey] / defN)}` });
    if (t[type] && atkN && sent[prey]) notes.push({ side: 'def', text: `Their ${TYPE_WORD[type]} counter your ${TYPE_WORD[prey]} ${pct(CONFIG.counterBonus * sent[prey] / atkN)}` });
  }
  const terrainName = TERRITORIES[to].terrain;
  const terrain = CONFIG.terrain[terrainName];
  if (sent.arm && terrain.armAtk !== 1) notes.push({ side: 'atk', text: `Armor on ${terrainName} ground ${pct(terrain.armAtk - 1)}` });
  if (t.inf && terrain.infDef !== 1) notes.push({ side: 'def', text: `Infantry holding ${terrainName} ${pct(terrain.infDef - 1)}` });
  if (terrain.def !== 1) notes.push({ side: 'def', text: `Mountain ground ${pct(terrain.def - 1)}` });
  if (groups.some((g) => edgeKind(g.from, to) === 'sea')) notes.push({ side: 'atk', text: 'Landing from the sea: that column fights well below strength' });
  if (groups.some((g) => !sup.has(g.from))) notes.push({ side: 'atk', text: 'A column is cut off from supply: half strength' });
  const directions = new Set(groups.map((g) => g.from)).size;
  if (directions > 1) {
    const bonus = Math.min(CONFIG.flankMax, CONFIG.flank * (directions - 1));
    A *= 1 + bonus;
    notes.push({ side: 'atk', text: `Flanking from ${directions} sides ${pct(bonus)}` });
  }
  if (air) {
    const bonus = Math.max(CONFIG.airMin, CONFIG.airBonus - CONFIG.aaPerLevel * t.aa);
    A *= 1 + bonus;
    notes.push({ side: 'atk', text: `Air strike ${pct(bonus)}${t.aa ? ' (cut by anti-air)' : ''}` });
  }

  const D = defenceStrength(state, to, { attackerArt: sent.art, air: defAir, supplied: defSupplied, versus: sent });
  const effFort = Math.max(0, t.fort - sent.art);
  if (t.fort) notes.push({ side: 'def', text: effFort ? `Fortified ${pct(CONFIG.fortBonus * effFort)}${effFort < t.fort ? ' (your guns cancel part)' : ''}` : 'Forts cancelled by your guns' });
  if (NATIONS[t.owner].capital === to) {
    const turrets = state.nations[t.owner]?.base?.turret || 0;
    notes.push({ side: 'def', text: `Defending their capital ${pct(CONFIG.capitalDefence * (1 + CONFIG.base.buildings.turret.defence * turrets) - 1)}${turrets ? ' (with turrets)' : ''}` });
  }
  if (t.dug) notes.push({ side: 'def', text: `Dug in ${pct(CONFIG.dugPerTick * t.dug)}` });
  if (defAir) notes.push({ side: 'def', text: `Their air cover ${pct(CONFIG.airBonus)}` });
  return { A, D, notes, sent };
}

// What a garrison is worth standing where it is, against no force in particular.
export function garrisonPower(state, tid, opts = {}) {
  return defenceStrength(state, tid, opts);
}

// What a force is worth on the attack, against no force in particular, on plain ground.
export function strikePower(state, nid, u) {
  const tr = CONFIG.traits[nid] || {};
  return UNIT_TYPES.reduce((s, type) => s + (u[type] || 0) * CONFIG.units[type].atk * tierMult(state, nid, type) * (type === 'arm' ? tr.armAtk || 1 : 1), 0) * (tr.atk || 1);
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
  const basePlanned = [];
  const tierPlanned = {};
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
    } else if (o.type === 'base' || o.type === 'upgrade') {
      // The base only works while you hold your capital.
      if (state.terr[NATIONS[nid].capital].owner !== nid) continue;
      const n = state.nations[nid];
      if (o.type === 'base') {
        const def = CONFIG.base.buildings[o.build];
        if (!def) continue;
        const have = (n.base[o.build] || 0) + basePlanned.filter((b) => b === o.build).length;
        if (have >= def.max || baseSlotsUsed(n.base) + basePlanned.length >= CONFIG.base.slots || def.cost > money) continue;
        money -= def.cost;
        basePlanned.push(o.build);
        clean.push({ type: 'base', build: o.build });
      } else {
        if (!UNIT_TYPES.includes(o.unit) || tierPlanned[o.unit]) continue;
        const next = (n.tier[o.unit] || 1) + 1;
        const cost = CONFIG.tierCost[next];
        if (!cost || warLevel(state, nid) < next - 1 || cost > money) continue;
        money -= cost;
        tierPlanned[o.unit] = true;
        clean.push({ type: 'upgrade', unit: o.unit, cost });
      }
    } else if (o.type === 'air') {
      if (!TERRITORIES[o.terr] || air <= 0) continue;
      if (clean.some((c) => c.type === 'air' && c.terr === o.terr)) continue;
      air -= 1;
      clean.push({ type: 'air', terr: o.terr });
    }
  }
  return clean;
}

// An upgrade order carries its price, stamped when the order was accepted.
const upgradeCost = (o) => o.cost || 0;

export function ordersCost(nid, orders) {
  let c = 0;
  for (const o of orders) {
    if (o.type === 'build') c += unitCost(nid, o.unit) * o.n;
    else if (o.type === 'fort') c += CONFIG.fortCost;
    else if (o.type === 'aa') c += CONFIG.aaCost;
    else if (o.type === 'base') c += CONFIG.base.buildings[o.build].cost;
    else if (o.type === 'upgrade') c += upgradeCost(o);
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

  // 2. Everyone marches at once. Units that leave do not defend where they were, and a
  // garrison that sends anyone away gives up its dug-in positions.
  const friendly = [];
  const attacks = {}; // target -> nid -> [{ from, units }]
  const air = {}; // nid -> Set(terr)
  const disturbed = new Set(); // territories that will not dig in further this tick
  for (const nid of Object.keys(NATIONS)) {
    air[nid] = new Set();
    for (const o of clean[nid]) {
      if (o.type === 'air') air[nid].add(o.terr);
      if (o.type !== 'move') continue;
      const src = state.terr[o.from];
      const moving = { inf: o.inf, arm: o.arm, art: o.art };
      for (const k of UNIT_TYPES) src[k] -= moving[k];
      src.dug = 0;
      disturbed.add(o.from);
      if (state.terr[o.to].owner === nid) friendly.push({ to: o.to, units: moving });
      else ((attacks[o.to] ||= {})[nid] ||= []).push({ from: o.from, units: moving });
    }
  }
  for (const m of friendly) for (const k of UNIT_TYPES) state.terr[m.to][k] += m.units[k];

  // 3. Battles. Pure numbers: the stronger side wins, a tie goes to the defender.
  const homecoming = []; // repelled attackers going back where they came from
  const retreats = []; // beaten defenders looking for friendly ground
  const startOwner = Object.fromEntries(TERR_IDS.map((tid) => [tid, state.terr[tid].owner]));
  const because = (notes, side) => {
    const list = notes.filter((n) => n.side === side).map((n) => n.text);
    return list.length ? ` [${list.join('; ')}]` : '';
  };
  for (const tid of Object.keys(attacks).sort()) {
    const sides = Object.entries(attacks[tid]).map(([nid, groups]) => {
      const first = assessAttack(state, nid, groups, tid, { air: air[nid].has(tid), supplied: suppliedAtStart[nid], defSupplied: suppliedAtStart[state.terr[tid].owner] });
      return { nid, groups, strength: first.A };
    }).sort((x, y) => y.strength - x.strength || (x.nid < y.nid ? -1 : 1));

    for (const side of sides) {
      const t = state.terr[tid];
      const holder = t.owner;
      if (allied(holder, side.nid)) { // an ally got there first
        for (const g of side.groups) homecoming.push({ nid: side.nid, from: g.from, target: tid, units: g.units });
        continue;
      }
      const fight = assessAttack(state, side.nid, side.groups, tid, {
        air: air[side.nid].has(tid), defAir: air[holder].has(tid),
        supplied: suppliedAtStart[side.nid], defSupplied: suppliedAtStart[holder],
      });
      const { A, D } = fight;
      const defenders = { inf: t.inf, arm: t.arm, art: t.art };
      const sent = fight.sent;
      const odds = `${A.toFixed(0)} against ${D.toFixed(0)}`;
      disturbed.add(tid);

      if (A > D) {
        const frac = D > 0 ? CONFIG.winnerLossFactor * (D / A) : 0;
        let lost = 0;
        for (const g of side.groups) lost += takeLosses(g.units, frac, false);
        const overrun = D === 0 || A / D >= CONFIG.overrun;
        let defLost;
        if (overrun) {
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
        t.dug = 0;
        const grade = overrun && D > 0 ? 'Overrun' : A >= D * 1.5 ? 'Decisive victory' : 'Victory';
        report(side.nid, `${grade} at ${name(tid)}: your ${describe(sent)} beat ${nat(holder)}, ${odds}${because(fight.notes, 'atk')}. You lost ${units(lost)}, they lost ${defLost}${overrun && D > 0 ? ' and none escaped' : ''}.`);
        report(holder, `${name(tid)} has fallen to ${nat(side.nid)}, ${A.toFixed(0)} against your ${D.toFixed(0)}${because(fight.notes, 'atk')}. You lost ${units(defLost)}${!overrun && unitCount(defenders) > 0 ? '; the rest are retreating' : ''}.`);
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
        report(side.nid, `Repelled at ${name(tid)}: your ${describe(sent)} failed against ${nat(holder)}, ${odds}${because(fight.notes, 'def')}. You lost ${units(lost)}${routed ? ', the whole force' : ''}.`);
        report(holder, `Held ${name(tid)} against ${nat(side.nid)}, ${D.toFixed(0)} against ${A.toFixed(0)}. You lost ${units(defLost)}, they lost ${lost}.`);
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
      if (o.type === 'base' || o.type === 'upgrade') {
        const n = state.nations[nid];
        const cost = o.type === 'base' ? CONFIG.base.buildings[o.build].cost : o.cost;
        if (state.terr[NATIONS[nid].capital].owner !== nid) {
          n.treasury += cost;
          report(nid, `Your capital fell before work at the base finished. ${cost} Industry refunded.`);
        } else if (o.type === 'base') {
          n.base[o.build] = (n.base[o.build] || 0) + 1;
          report(nid, `Base: ${CONFIG.base.buildings[o.build].name.toLowerCase()} built.`);
        } else {
          n.tier[o.unit] = (n.tier[o.unit] || 1) + 1;
          report(nid, `Upgrade complete: your ${CONFIG.units[o.unit].name.toLowerCase()} are now ${CONFIG.tierNames[o.unit][n.tier[o.unit] - 1].toLowerCase()}.`);
        }
        continue;
      }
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

  // 5b. Garrisons that stayed put and were left alone dig in.
  for (const tid of TERR_IDS) {
    const t = state.terr[tid];
    if (t.owner !== startOwner[tid]) t.dug = 0;
    else if (!disturbed.has(tid) && unitCount(t) > 0) t.dug = Math.min(CONFIG.dugMax, (t.dug || 0) + 1);
    else if (unitCount(t) === 0) t.dug = 0;
  }

  // 6. Capitals, exile, income.
  state.tick += 1;
  for (const nid of Object.keys(NATIONS)) {
    const n = state.nations[nid];
    const holds = state.terr[NATIONS[nid].capital].owner === nid;
    if (!holds && !n.exile) {
      n.exile = true;
      if (baseSlotsUsed(n.base)) report(nid, 'Your base was destroyed with your capital. Its buildings are gone and your upgrades are dark until you rebuild reactors.');
      n.base = { pad: 0, reactor: 0, turret: 0 };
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
