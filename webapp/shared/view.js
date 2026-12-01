// Fog of war. Builds what one nation is allowed to see. The server sends only this to a player,
// so hidden armies never reach the phone at all.

import { NATIONS, MAJORS, TERRITORIES, TERR_IDS, NEIGHBOURS } from './map.js';
import { allied, suppliedSet, incomeOf, industryMultiplier, maxWinners, standingAiMajors, effTier, warLevel, strikePower, garrisonPower, unitCount } from './engine.js';

const CAPITALS = new Set(Object.values(NATIONS).map((n) => n.capital));

export function visibleSet(state, nid) {
  const vis = new Set();
  for (const tid of TERR_IDS) {
    if (!allied(state.terr[tid].owner, nid)) continue;
    vis.add(tid);
    for (const n of NEIGHBOURS[tid]) if (n.kind !== 'convoy') vis.add(n.id);
  }
  return vis;
}

// uid may be null (a spectator who has not picked a nation sees owners of capitals only).
export function viewFor(state, uid) {
  const p = uid ? state.players[uid] : null;
  const nid = p?.nation || null;
  const vis = nid ? visibleSet(state, nid) : new Set();
  const supplied = nid ? suppliedSet(state, nid) : new Set();
  const terr = {};
  for (const tid of TERR_IDS) {
    const t = state.terr[tid];
    if (state.over || vis.has(tid)) {
      terr[tid] = { vis: true, owner: t.owner, inf: t.inf, arm: t.arm, art: t.art, fort: t.fort, aa: t.aa, dug: t.dug || 0 };
      if (t.owner === nid) terr[tid].supplied = supplied.has(tid);
    } else {
      // Who holds a capital is public knowledge; everything else is fog.
      terr[tid] = { vis: false, owner: CAPITALS.has(tid) ? t.owner : null };
    }
  }
  // Public picture of the great powers: who leads them, their equipment tier (seen on every
  // battlefield), their capital's turrets, and a rough intelligence estimate of their strength.
  const nations = {};
  const might = {};
  for (const id of MAJORS) {
    might[id] = 0;
    for (const tid of TERR_IDS) {
      const t = state.terr[tid];
      if (t.owner === id && unitCount(t)) might[id] += (strikePower(state, id, t) + garrisonPower(state, tid)) / 2;
    }
  }
  const top = Math.max(1, ...Object.values(might));
  for (const id of MAJORS) {
    const n = state.nations[id];
    const c = n.controller ? state.players[n.controller] : null;
    nations[id] = {
      leader: c ? c.name : null, exile: n.exile, peace: c ? c.peace : false,
      tier: { inf: effTier(state, id, 'inf'), arm: effTier(state, id, 'arm'), art: effTier(state, id, 'art') },
      turret: n.base?.turret || 0,
      // 0 to 5 bars: an estimate, not a count.
      might: might[id] > 0 ? Math.max(1, Math.round((might[id] / top) * 5)) : 0,
    };
  }
  return {
    id: state.id, tick: state.tick, tickHours: state.tickHours, nextTickAt: state.nextTickAt || null,
    over: state.over, result: state.result, winners: state.winners,
    maxWinners: maxWinners(state), aiMajorsStanding: standingAiMajors(state),
    you: nid ? {
      nation: nid, treasury: state.nations[nid].treasury, income: incomeOf(state, nid, supplied),
      multiplier: industryMultiplier(state, nid), exile: state.nations[nid].exile,
      doctrine: p.doctrine, noAttack: p.noAttack, peace: p.peace, orders: p.orders,
      base: state.nations[nid].base, tier: state.nations[nid].tier, warLevel: warLevel(state, nid),
      report: p.report || [],
    } : null,
    terr, nations,
    log: state.log.slice(-12),
  };
}

export { TERRITORIES };
