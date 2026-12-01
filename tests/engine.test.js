import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, addPlayer, removePlayer, resolveTick, sanitizeOrders, suppliedSet, incomeOf,
  attackStrength, defenceStrength, allied, assessAttack, effTier, warLevel,
} from '../webapp/shared/engine.js';
import { aiOrders, advance } from '../webapp/shared/ai.js';
import { viewFor } from '../webapp/shared/view.js';
import { NATIONS, TERR_IDS, NEIGHBOURS, TERRITORIES } from '../webapp/shared/map.js';
import { CONFIG } from '../webapp/shared/config.js';

const totalUnits = (s, nid) => TERR_IDS.filter((t) => s.terr[t].owner === nid)
  .reduce((n, t) => n + s.terr[t].inf + s.terr[t].arm + s.terr[t].art, 0);

test('map: every territory is reachable and every capital exists', () => {
  const seen = new Set(['BER']);
  const queue = ['BER'];
  while (queue.length) for (const n of NEIGHBOURS[queue.shift()]) if (!seen.has(n.id)) { seen.add(n.id); queue.push(n.id); }
  assert.equal(seen.size, TERR_IDS.length);
  for (const [nid, n] of Object.entries(NATIONS)) assert.equal(TERRITORIES[n.capital].owner, nid);
});

test('every nation starts fully supplied', () => {
  const s = newGame();
  for (const nid of Object.keys(NATIONS)) {
    const owned = TERR_IDS.filter((t) => s.terr[t].owner === nid);
    assert.equal(suppliedSet(s, nid).size, owned.length, nid);
  }
});

test('illegal orders are dropped', () => {
  const s = newGame();
  const clean = sanitizeOrders(s, 'GER', [
    { type: 'move', from: 'BER', to: 'MOS', inf: 1 }, // not adjacent
    { type: 'move', from: 'PAR', to: 'LOR', inf: 1 }, // not ours
    { type: 'move', from: 'BER', to: 'SIL', inf: 99 }, // too many
    { type: 'build', terr: 'BER', unit: 'arm', n: 50 }, // cannot afford
    { type: 'build', terr: 'PRU', unit: 'inf', n: 1 }, // too little Industry there
    { type: 'air', terr: 'WAR' }, { type: 'air', terr: 'CZE' }, // only one strike
    { type: 'move', from: 'BER', to: 'SIL', inf: 2 }, // fine
    'junk', null, { type: 'move' },
  ]);
  assert.deepEqual(clean, [{ type: 'air', terr: 'WAR' }, { type: 'move', from: 'BER', to: 'SIL', inf: 2, arm: 0, art: 0 }]);
});

test('allies cannot attack each other', () => {
  const s = newGame();
  assert.ok(allied('FRA', 'POL'));
  assert.ok(allied('POL', 'CZE'));
  assert.ok(!allied('FRA', 'GER'));
  assert.deepEqual(sanitizeOrders(s, 'FRA', [{ type: 'move', from: 'PAR', to: 'BNL', inf: 1 }]), []);
});

test('the stronger side takes the territory; a tie holds', () => {
  const s = newGame();
  const before = totalUnits(s, 'GER');
  const A = attackStrength(s, 'GER', { inf: 5, arm: 3, art: 1 }, 'SIL', 'KRA');
  const D = defenceStrength(s, 'KRA', { attackerArt: 1 });
  assert.ok(A > D);
  const r = resolveTick(s, { GER: [{ type: 'move', from: 'SIL', to: 'KRA', inf: 5, arm: 2, art: 0 }] });
  assert.equal(s.terr.KRA.owner, 'GER');
  assert.ok(totalUnits(s, 'GER') <= before);
  assert.match(r.reports.GER[0], /^(Victory|Decisive victory|Overrun) at Krakow/);
  assert.ok(r.reports.POL[0].startsWith('Krakow has fallen'));

  const t = newGame();
  t.terr.SIL = { owner: 'GER', inf: 3, arm: 0, art: 0, fort: 0, aa: 0 };
  t.terr.KRA = { owner: 'POL', inf: 2, arm: 0, art: 0, fort: 0, aa: 0 }; // 3x2 atk = 6 against 2x3 def = 6
  resolveTick(t, { GER: [{ type: 'move', from: 'SIL', to: 'KRA', inf: 3 }] });
  assert.equal(t.terr.KRA.owner, 'POL');
});

test('combat has no luck: the same orders give the same war', () => {
  const run = () => {
    const s = newGame({ seed: 7 });
    for (let i = 0; i < 20; i++) advance(s);
    return JSON.stringify(s.terr);
  };
  assert.equal(run(), run());
});

test('a cut-off territory fights at half strength and pays nothing', () => {
  const s = newGame();
  const full = defenceStrength(s, 'PRU');
  const income = incomeOf(s, 'GER');
  s.terr.BER.owner = 'POL';
  assert.equal(suppliedSet(s, 'GER').size, 0);
  assert.equal(defenceStrength(s, 'PRU'), full * CONFIG.unsupplied);
  assert.equal(incomeOf(s, 'GER'), 0);
  assert.ok(income > 0);
});

test('losing the capital means exile; retaking it ends exile', () => {
  const s = newGame();
  s.terr.WAR.inf = 0; s.terr.WAR.art = 0;
  let r = resolveTick(s, { GER: [{ type: 'move', from: 'SIL', to: 'WAR', inf: 2 }] });
  assert.ok(s.nations.POL.exile);
  assert.ok(r.events.includes('Warsaw has fallen to Germany.'));
  s.terr.WAR.inf = 0; s.terr.WAR.arm = 0; s.terr.WAR.art = 0;
  r = resolveTick(s, { POL: [{ type: 'move', from: 'KRA', to: 'WAR', inf: 2 }] });
  assert.ok(!s.nations.POL.exile);
});

test('beaten defenders retreat to friendly ground; overrun ones do not escape', () => {
  const s = newGame();
  s.terr.SIL = { owner: 'GER', inf: 6, arm: 0, art: 0, fort: 0, aa: 0, dug: 0 };
  s.terr.KRA = { owner: 'POL', inf: 3, arm: 0, art: 0, fort: 0, aa: 0, dug: 0 }; // 12 against 9: a win, no overrun
  const before = s.terr.WAR.inf;
  const r = resolveTick(s, { GER: [{ type: 'move', from: 'SIL', to: 'KRA', inf: 6 }] });
  assert.equal(s.terr.KRA.owner, 'GER');
  assert.match(r.reports.GER[0], /^Victory at Krakow/);
  assert.ok(s.terr.WAR.inf > before, 'Krakow survivors fell back to Warsaw');

  const o = newGame();
  o.terr.SIL.inf = 30;
  const warBefore = o.terr.WAR.inf;
  const r2 = resolveTick(o, { GER: [{ type: 'move', from: 'SIL', to: 'KRA', inf: 30 }] });
  assert.match(r2.reports.GER[0], /^Overrun at Krakow/);
  assert.equal(o.terr.WAR.inf, warBefore, 'nobody escaped');
});

test('fog of war hides distant armies but not who holds a capital', () => {
  const s = newGame();
  addPlayer(s, 'u1', 'Sam', 'GER');
  const v = viewFor(s, 'u1');
  assert.equal(v.terr.BER.inf, s.terr.BER.inf);
  assert.equal(v.terr.WAR.vis, true); // next door
  assert.equal(v.terr.MOS.vis, false);
  assert.equal(v.terr.MOS.inf, undefined);
  assert.equal(v.terr.MOS.owner, 'SOV'); // capital
  assert.equal(v.terr.UKR.owner, null);
});

test('players join and leave; the AI covers a missed tick', () => {
  const s = newGame();
  assert.equal(addPlayer(s, 'u1', 'Sam', 'GER'), null);
  assert.ok(addPlayer(s, 'u2', 'James', 'GER'));
  assert.ok(addPlayer(s, 'u2', 'James', 'POL'));
  assert.equal(addPlayer(s, 'u2', 'James', 'ITA'), null);
  s.players.u1.orders = [];
  const r = advance(s);
  assert.deepEqual(r.autopilot, ['ITA']);
  assert.equal(s.players.u1.orders, null);
  assert.equal(removePlayer(s, 'u2'), null);
  assert.equal(s.nations.ITA.controller, null);
});

test('the AI respects the do-not-attack list and only gives legal orders', () => {
  const s = newGame({ seed: 3 });
  for (let i = 0; i < 15; i++) {
    for (const nid of Object.keys(NATIONS)) {
      const o = aiOrders(s, nid, 'aggressive', ['POL']);
      assert.equal(sanitizeOrders(s, nid, o).length, o.length, `${nid} gave an illegal order`);
      for (const m of o) if (m.type === 'move') assert.notEqual(s.terr[m.to].owner === 'POL' && nid !== 'POL', true);
    }
    advance(s);
  }
});

test('victory needs every AI great power beaten, then peace or a last one standing', () => {
  const s = newGame();
  addPlayer(s, 'u1', 'Sam', 'GER');
  addPlayer(s, 'u2', 'James', 'FRA');
  for (const cap of ['MOS', 'ENG', 'RMA']) s.terr[cap].owner = 'GER';
  resolveTick(s, {});
  assert.equal(s.over, false); // two players stand, cap is one winner, nobody voted
  s.players.u1.peace = true; s.players.u2.peace = true;
  resolveTick(s, {});
  assert.equal(s.over, false); // 2 players started, so only 1 may win
  s.terr.PAR.owner = 'GER';
  resolveTick(s, {});
  assert.equal(s.over, true);
  assert.deepEqual(s.winners, ['GER']);
});

test('a tick run in small steps gives exactly the same war as one run in one go', async () => {
  const { beginTick, stepTick, finishTick } = await import('../webapp/shared/ai.js');
  const a = newGame({ seed: 11 });
  const b = newGame({ seed: 11 });
  for (const s of [a, b]) { addPlayer(s, 'u1', 'Sam', 'GER'); addPlayer(s, 'u2', 'James', 'ITA'); }
  for (let t = 0; t < 25; t++) {
    if (t % 3 === 0) for (const s of [a, b]) s.players.u1.orders = [{ type: 'build', terr: 'BER', unit: 'inf', n: 1 }];
    advance(a);
    let pending = beginTick(b);
    while (!stepTick(b, pending, 4)) pending = JSON.parse(JSON.stringify(pending)); // survives being saved
    finishTick(b, JSON.parse(JSON.stringify(pending)));
    assert.equal(JSON.stringify(a), JSON.stringify(b), `tick ${t + 1}`);
  }
});

const bare = (owner, inf = 0, arm = 0, art = 0) => ({ owner, inf, arm, art, fort: 0, aa: 0, dug: 0 });

test('the counter triangle: tanks beat infantry, infantry beat guns, guns beat tanks', () => {
  const s = newGame();
  // Poland attacks Silesia: plain ground, and neither side has a national bonus in play.
  const fight = (atk, def) => {
    s.terr.KRA = bare('POL', ...atk);
    s.terr.SIL = bare('GER', ...def);
    return assessAttack(s, 'POL', [{ from: 'KRA', units: { inf: atk[0], arm: atk[1], art: atk[2] } }], 'SIL');
  };
  // Equal Industry on each side (21): 3 armor, 7 infantry.
  const tanksOnInfantry = fight([0, 3, 0], [7, 0, 0]);
  assert.ok(tanksOnInfantry.A > tanksOnInfantry.D, 'armor breaks infantry in the open');
  assert.ok(tanksOnInfantry.notes.some((n) => n.side === 'atk' && /armor counter their infantry/.test(n.text)));
  // 35 Industry each: 5 armor against 7 guns.
  const tanksOnGuns = fight([0, 5, 0], [0, 0, 7]);
  assert.ok(tanksOnGuns.A < tanksOnGuns.D, 'guns stop armor');
  // 15 Industry each: 5 infantry against 3 guns.
  const infantryOnGuns = fight([5, 0, 0], [0, 0, 3]);
  assert.ok(infantryOnGuns.A > infantryOnGuns.D, 'infantry storm the guns');
});

test('flanking from two sides beats the same force from one', () => {
  const s = newGame();
  s.terr.SIL = bare('GER', 6); s.terr.BER = bare('GER', 6); s.terr.WAR = bare('POL', 6);
  const one = assessAttack(s, 'GER', [{ from: 'SIL', units: { inf: 6, arm: 0, art: 0 } }], 'WAR');
  const two = assessAttack(s, 'GER', [{ from: 'SIL', units: { inf: 3, arm: 0, art: 0 } }, { from: 'BER', units: { inf: 3, arm: 0, art: 0 } }], 'WAR');
  assert.ok(Math.abs(two.A / one.A - (1 + CONFIG.flank)) < 1e-9);
  assert.ok(two.notes.some((n) => /Flanking from 2 sides/.test(n.text)));
});

test('a garrison that stays put digs in; moving out gives it up', () => {
  const s = newGame();
  const fresh = defenceStrength(s, 'BAV');
  resolveTick(s, {}); resolveTick(s, {});
  assert.equal(s.terr.BAV.dug, 2);
  assert.ok(Math.abs(defenceStrength(s, 'BAV') / fresh - (1 + 2 * CONFIG.dugPerTick)) < 1e-9);
  for (let i = 0; i < 5; i++) resolveTick(s, {});
  assert.equal(s.terr.BAV.dug, CONFIG.dugMax);
  resolveTick(s, { GER: [{ type: 'move', from: 'BAV', to: 'BER', inf: 1 }] });
  assert.equal(s.terr.BAV.dug, 0);
});

test('the base: slots, supply pads, reactors gate upgrades, and it all burns with the capital', () => {
  const s = newGame();
  s.nations.GER.treasury = 200;
  const income = incomeOf(s, 'GER');
  // No reactor yet: the upgrade is refused. Seven buildings into six slots: the seventh is refused.
  let clean = sanitizeOrders(s, 'GER', [
    { type: 'upgrade', unit: 'arm' },
    { type: 'base', build: 'pad' }, { type: 'base', build: 'pad' }, { type: 'base', build: 'reactor' },
    { type: 'base', build: 'reactor' }, { type: 'base', build: 'reactor' }, // third reactor: over the limit of 2
    { type: 'base', build: 'turret' }, { type: 'base', build: 'turret' }, { type: 'base', build: 'pad' },
    { type: 'base', build: 'bunker' },
  ]);
  assert.deepEqual(clean.map((o) => o.build), ['pad', 'pad', 'reactor', 'reactor', 'turret', 'turret']);
  resolveTick(s, { GER: clean });
  assert.deepEqual(s.nations.GER.base, { pad: 2, reactor: 2, turret: 2 });
  assert.equal(incomeOf(s, 'GER'), income + 2 * CONFIG.base.buildings.pad.industry);
  assert.equal(warLevel(s, 'GER'), 2);

  const before = attackStrength(s, 'GER', { arm: 2 }, 'SIL', 'KRA', { versus: null });
  clean = sanitizeOrders(s, 'GER', [{ type: 'upgrade', unit: 'arm' }, { type: 'upgrade', unit: 'arm' }]);
  assert.equal(clean.length, 1, 'one tier per unit type per tick');
  const money = s.nations.GER.treasury;
  resolveTick(s, { GER: clean });
  assert.equal(s.nations.GER.tier.arm, 2);
  assert.equal(s.nations.GER.treasury, money - CONFIG.tierCost[2] + incomeOf(s, 'GER'));
  assert.ok(Math.abs(attackStrength(s, 'GER', { arm: 2 }, 'SIL', 'KRA', { versus: null }) / before - (1 + CONFIG.tierBonus)) < 1e-9);

  // Berlin falls: the base is gone and the upgrade goes dark.
  s.terr.BER.owner = 'POL';
  resolveTick(s, {});
  assert.deepEqual(s.nations.GER.base, { pad: 0, reactor: 0, turret: 0 });
  assert.equal(effTier(s, 'GER', 'arm'), 1);
  assert.deepEqual(sanitizeOrders(s, 'GER', [{ type: 'base', build: 'pad' }]), []);
});
