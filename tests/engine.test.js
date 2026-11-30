import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, addPlayer, removePlayer, resolveTick, sanitizeOrders, suppliedSet, incomeOf,
  attackStrength, defenceStrength, allied,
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
  assert.ok(r.reports.GER[0].startsWith('Victory at Krakow'));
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

test('beaten defenders retreat to friendly ground', () => {
  const s = newGame();
  s.terr.SIL.arm = 6; // enough to win, not enough to overrun
  const before = s.terr.WAR.inf;
  resolveTick(s, { GER: [{ type: 'move', from: 'SIL', to: 'KRA', inf: 4, arm: 2 }] });
  assert.equal(s.terr.KRA.owner, 'GER');
  assert.ok(s.terr.WAR.inf > before, 'Krakow survivors fell back to Warsaw');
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
