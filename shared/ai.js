// The computer general. Runs every nation nobody picked, and plays a tick for any player who
// queued nothing, in the doctrine that player chose. It only looks at territories next to its
// own, so it knows nothing a player under fog of war would not.

import { CONFIG, UNIT_TYPES } from './config.js';
import { NATIONS, TERRITORIES, TERR_IDS, NEIGHBOURS, canMove } from './map.js';
import {
  allied, suppliedSet, attackStrength, defenceStrength, unitCost, airStrikesOf, unitCount, resolveTick, assessAttack, garrisonPower, warLevel, baseSlotsUsed,
} from './engine.js';

function rngFor(state, nid) {
  let h = (state.seed ^ (state.tick * 2654435761)) >>> 0;
  for (const ch of nid) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CAPITALS = new Set(Object.values(NATIONS).map((n) => n.capital));

export function aiOrders(state, nid, doctrineName = 'opportunist', noAttack = []) {
  const doctrine = CONFIG.doctrines[doctrineName] || CONFIG.doctrines.opportunist;
  const rng = rngFor(state, nid);
  const orders = [];
  const supplied = suppliedSet(state, nid);
  const mine = TERR_IDS.filter((tid) => state.terr[tid].owner === nid);
  if (mine.length === 0) return orders;
  const capital = NATIONS[nid].capital;
  const avail = {};
  for (const tid of mine) avail[tid] = { inf: state.terr[tid].inf, arm: state.terr[tid].arm, art: state.terr[tid].art };

  const enemiesNear = (tid) => NEIGHBOURS[tid].filter((n) => canMove(tid, n.id) && !allied(state.terr[n.id].owner, nid));
  const threat = {};
  for (const tid of mine) {
    threat[tid] = enemiesNear(tid).reduce((s, n) => {
      const e = state.terr[n.id];
      return s + attackStrength(state, e.owner, e, n.id, tid);
    }, 0);
  }

  // What each territory keeps at home when the army marches: enough to stand against the
  // other enemies next door, and never less than one infantry.
  const caution = { aggressive: 0.5, opportunist: 0.85, defensive: 1.15 }[doctrineName] ?? 0.85;
  const reserve = (tid, target) => {
    const u = avail[tid];
    const keep = { inf: 0, arm: 0, art: 0 };
    const others = enemiesNear(tid).filter((n) => n.id !== target);
    const danger = others.reduce((s, n) => {
      const e = state.terr[n.id];
      return s + attackStrength(state, e.owner, e, n.id, tid);
    }, 0);
    const need = danger * (caution + (tid === capital ? 0.35 : 0));
    const terrain = CONFIG.terrain[TERRITORIES[tid].terrain];
    const fort = 1 + CONFIG.fortBonus * state.terr[tid].fort;
    const held = () => (keep.inf * CONFIG.units.inf.def * terrain.infDef + keep.arm * CONFIG.units.arm.def + keep.art * CONFIG.units.art.def) * terrain.def * fort;
    for (const k of ['inf', 'art', 'arm']) {
      while (keep[k] < u[k] && held() < need) keep[k] += 1;
    }
    if (keep.inf === 0 && u.inf > 0) keep.inf = 1;
    if (tid === capital) keep.inf = Math.max(keep.inf, Math.min(u.inf, 3));
    return keep;
  };

  // --- attacks ---
  const targets = new Set();
  for (const tid of mine) {
    if (unitCount(avail[tid]) === 0) continue;
    for (const n of enemiesNear(tid)) {
      if (!noAttack.includes(state.terr[n.id].owner)) targets.add(n.id);
    }
  }
  let airLeft = airStrikesOf(nid);
  const scored = [...targets].map((tid) => {
    const value = TERRITORIES[tid].ind * 2 + (CAPITALS.has(tid) ? 8 : 0) + 1;
    const d = garrisonPower(state, tid);
    return { tid, score: (value / (d + 4)) * (0.85 + rng() * 0.3) };
  }).sort((a, b) => b.score - a.score);

  for (const { tid } of scored) {
    const groups = [];
    for (const n of NEIGHBOURS[tid]) {
      if (!canMove(n.id, tid) || !avail[n.id]) continue;
      const keep = reserve(n.id, tid);
      const send = {};
      for (const k of UNIT_TYPES) send[k] = Math.max(0, avail[n.id][k] - keep[k]);
      if (unitCount(send) > 0) groups.push({ from: n.id, units: send });
    }
    if (!groups.length) continue;
    const useAir = airLeft > 0;
    const { A, D } = assessAttack(state, nid, groups, tid, { air: useAir, supplied });
    if (A <= 0 || A < D * doctrine.threshold * (1 + rng() * 0.15)) continue;
    for (const g of groups) {
      orders.push({ type: 'move', from: g.from, to: tid, ...g.units });
      for (const k of UNIT_TYPES) avail[g.from][k] -= g.units[k];
    }
    if (useAir) { orders.push({ type: 'air', terr: tid }); airLeft -= 1; }
  }
  if (airLeft > 0 && threat[capital] > 0 && state.terr[capital].owner === nid) {
    orders.push({ type: 'air', terr: capital });
  }

  // --- bring rear-area troops up to the front ---
  const isFront = (tid) => enemiesNear(tid).length > 0;
  const stepToFront = (start) => {
    const prev = { [start]: null };
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift();
      if (cur !== start && isFront(cur)) {
        let step = cur;
        while (prev[step] !== start) step = prev[step];
        return step;
      }
      for (const n of NEIGHBOURS[cur]) {
        if (prev[n.id] !== undefined || !canMove(cur, n.id) || state.terr[n.id].owner !== nid) continue;
        prev[n.id] = cur;
        queue.push(n.id);
      }
    }
    return null;
  };
  for (const tid of mine) {
    if (isFront(tid)) continue;
    const u = { ...avail[tid] };
    if (tid === capital) u.inf = Math.max(0, u.inf - 2);
    if (unitCount(u) === 0) continue;
    const step = stepToFront(tid);
    if (step) orders.push({ type: 'move', from: tid, to: step, ...u });
  }

  // --- spend Industry ---
  let money = state.nations[nid].treasury;

  // The base first, one project a tick, when the capital is not about to be stormed.
  const me = state.nations[nid];
  if (state.terr[capital].owner === nid && me.base && threat[capital] < defenceStrength(state, capital) * 0.8) {
    const counts = { inf: 0, arm: 0, art: 0 };
    for (const tid of mine) for (const k of UNIT_TYPES) counts[k] += state.terr[tid][k];
    const byCount = UNIT_TYPES.slice().sort((a, b) => counts[b] - counts[a]);
    const free = CONFIG.base.slots - baseSlotsUsed(me.base);
    const B = CONFIG.base.buildings;
    const wl = warLevel(state, nid);
    const wants = [];
    if (free > 0 && me.base.pad < 2) wants.push({ type: 'base', build: 'pad', cost: B.pad.cost });
    if (free > 0 && me.base.reactor < 1) wants.push({ type: 'base', build: 'reactor', cost: B.reactor.cost });
    for (const unit of byCount) {
      const next = me.tier[unit] + 1;
      if (counts[unit] > 0 && CONFIG.tierCost[next] && wl >= next - 1) wants.push({ type: 'upgrade', unit, cost: CONFIG.tierCost[next] });
    }
    if (free > 0 && me.base.pad < 3) wants.push({ type: 'base', build: 'pad', cost: B.pad.cost });
    if (free > 0 && me.base.reactor < 2) wants.push({ type: 'base', build: 'reactor', cost: B.reactor.cost });
    if (free > 0 && threat[capital] > 0 && me.base.turret < 1) wants.push({ type: 'base', build: 'turret', cost: B.turret.cost });
    const pick = wants[0];
    // Keep enough back to raise a few units as well.
    if (pick && money >= pick.cost + (doctrineName === 'aggressive' ? 9 : 6)) {
      orders.push(pick.type === 'base' ? { type: 'base', build: pick.build } : { type: 'upgrade', unit: pick.unit });
      money -= pick.cost;
    }
  }

  const sites = mine.filter((tid) => supplied.has(tid) && TERRITORIES[tid].ind >= CONFIG.buildMinIndustry);
  if (sites.length) {
    sites.sort((a, b) => threat[b] - threat[a] || TERRITORIES[b].ind - TERRITORIES[a].ind || (a < b ? -1 : 1));
    const site = sites[0];
    const hot = sites.filter((tid) => threat[tid] > 0);
    if (doctrine.fortify) {
      for (const tid of hot) {
        if (state.terr[tid].fort < CONFIG.fortMax && money >= CONFIG.fortCost + unitCost(nid, 'inf') && rng() < 0.5) {
          orders.push({ type: 'fort', terr: tid });
          money -= CONFIG.fortCost;
        }
      }
    }
    const built = { inf: 0, arm: 0, art: 0 };
    for (let guard = 0; guard < 40; guard++) {
      const roll = rng();
      let type = roll < doctrine.armorShare ? 'arm' : roll < doctrine.armorShare + 0.12 ? 'art' : 'inf';
      if (unitCost(nid, type) > money) type = 'inf';
      if (unitCost(nid, type) > money) break;
      built[type] += 1;
      money -= unitCost(nid, type);
    }
    for (const k of UNIT_TYPES) if (built[k]) orders.push({ type: 'build', terr: site, unit: k, n: built[k] });
  }
  return orders;
}

// A tick can be run in one go (advance) or in small steps (beginTick, stepTick, finishTick).
// The steps exist for hosts that cap CPU time per invocation: each step does a little work
// and the result is identical either way.

function ordersFor(state, nid) {
  const uid = state.nations[nid].controller;
  const p = uid ? state.players[uid] : null;
  if (p && Array.isArray(p.orders)) return p.orders;
  if (p) return aiOrders(state, nid, p.doctrine, p.noAttack);
  return aiOrders(state, nid, 'opportunist');
}

// Start a tick. Returns a plain object that can be saved between steps.
export function beginTick(state) {
  const autopilot = Object.keys(NATIONS).filter((nid) => {
    const uid = state.nations[nid].controller;
    return uid && !Array.isArray(state.players[uid].orders);
  });
  return { orders: {}, todo: Object.keys(NATIONS), autopilot };
}

// Work out orders for up to `count` more nations. Returns true when every nation has orders.
export function stepTick(state, pending, count = Infinity) {
  for (let i = 0; i < count && pending.todo.length; i++) {
    const nid = pending.todo.shift();
    pending.orders[nid] = ordersFor(state, nid);
  }
  return pending.todo.length === 0;
}

// Resolve the tick. Returns { events, reports, autopilot } where autopilot lists the player
// nations the AI played for.
export function finishTick(state, pending) {
  const autopilot = pending.autopilot;
  const doctrineOf = {};
  for (const nid of autopilot) doctrineOf[nid] = state.players[state.nations[nid].controller]?.doctrine;
  const result = resolveTick(state, pending.orders);
  for (const nid of autopilot) {
    (result.reports[nid] ||= []).unshift(`You queued no orders, so your staff acted on your "${doctrineOf[nid]}" doctrine.`);
  }
  for (const p of Object.values(state.players)) {
    if (p.nation) p.report = result.reports[p.nation] || [];
  }
  return { ...result, autopilot };
}

export function advance(state) {
  const pending = beginTick(state);
  stepTick(state, pending);
  return finishTick(state, pending);
}
