import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/index.js';
import { verifyInitData } from '../server/telegram.js';
import { verifyInitData as verifyOnWorker } from '../worker/auth.js';

const TOKEN = '123456:TEST-TOKEN';
function signed(user, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams({ auth_date: String(authDate), user: JSON.stringify(user), query_id: 'q' });
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

test('Telegram sign-in: genuine data passes, forged or stale data fails', () => {
  const good = signed({ id: 42, first_name: 'Sam' });
  assert.deepEqual(verifyInitData(good, TOKEN), { id: 'tg42', chatId: 42, name: 'Sam' });
  assert.equal(verifyInitData(good.replace('Sam', 'Eve'), TOKEN), null);
  assert.equal(verifyInitData(good, 'other:token'), null);
  assert.equal(verifyInitData(signed({ id: 42, first_name: 'Sam' }, 1000), TOKEN), null);
  assert.equal(verifyInitData('', TOKEN), null);
});

async function withServer(opts, fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-'));
  let clock = Date.now();
  const app = createServer({ token: '', publicUrl: '', dataDir, dev: true, tickHours: 8, now: () => clock, log: () => {}, ...opts });
  const port = await app.start(0);
  const post = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  try { await fn({ app, post, port, dataDir, advanceClock: (ms) => { clock += ms; } }); } finally { await app.stop(); }
}

test('online war: join, secret orders, fog, tick on the clock, save and reload', async () => {
  let savedDir;
  let code;
  await withServer({}, async ({ app, post, port, dataDir, advanceClock }) => {
    savedDir = dataDir;
    code = (await post('new', { guest: 'sam' })).json.game;
    assert.equal((await post('state', { guest: 'sam', game: 'NOPE' })).status, 404);
    assert.equal((await post('state', { game: code })).status, 401);

    let r = await post('claim', { guest: 'sam', game: code, nation: 'GER' });
    assert.equal(r.json.view.you.nation, 'GER');
    assert.equal((await post('claim', { guest: 'james', game: code, nation: 'GER' })).status, 400);
    r = await post('claim', { guest: 'james', game: code, nation: 'FRA' });
    assert.equal(r.json.view.you.nation, 'FRA');

    // Sam orders an attack on Krakow. James must not be able to see it or Sam's distant armies.
    r = await post('orders', { guest: 'sam', game: code, orders: [{ type: 'move', from: 'SIL', to: 'KRA', inf: 4, arm: 2, art: 0 }, { type: 'move', from: 'BER', to: 'MOS', inf: 1 }] });
    assert.equal(r.json.view.you.orders.length, 1, 'illegal order dropped');
    const james = (await post('state', { guest: 'james', game: code })).json.view;
    assert.equal(james.you.orders, null);
    assert.equal(JSON.stringify(james).includes('KRA","inf":4'), false);
    assert.equal(james.terr.DEN.vis, false);
    assert.equal(james.terr.DEN.inf, undefined);
    assert.equal(james.terr.RUH.vis, true);

    // Nothing happens before the clock runs out; then exactly one tick resolves.
    app.checkClock();
    assert.equal(app.games[code].tick, 0);
    advanceClock(8 * 3600 * 1000 + 1000);
    app.checkClock();
    assert.equal(app.games[code].tick, 1);
    assert.equal(app.games[code].terr.KRA.owner, 'GER');
    const sam = (await post('state', { guest: 'sam', game: code })).json.view;
    assert.match(sam.you.report[0], /^(Victory|Decisive victory|Overrun) at Krakow/);
    assert.equal(sam.you.orders, null);
    const james2 = (await post('state', { guest: 'james', game: code })).json.view;
    assert.ok(james2.you.report[0].includes('doctrine'), 'the AI played for James');

    // A server that slept through several ticks resolves one and moves on.
    advanceClock(30 * 3600 * 1000);
    app.checkClock();
    assert.equal(app.games[code].tick, 2);
    app.checkClock();
    assert.equal(app.games[code].tick, 2);

    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/../server/index.js`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/%2e%2e/package.json`)).status, 404);
  });
  // A fresh server on the same data folder picks the war back up.
  await withServer({ dataDir: savedDir }, async ({ app }) => {
    assert.equal(app.games[code].tick, 2);
    assert.equal(app.games[code].nations.GER.controller, 'guest-sam');
  });
});

test('guest sign-in is refused outside dev mode', async () => {
  await withServer({ dev: false }, async ({ post }) => {
    assert.equal((await post('games', { guest: 'sam' })).status, 401);
  });
});

test('bot commands: /newwar makes one war per group', async () => {
  await withServer({}, async ({ app }) => {
    const say = (text, chat = { id: -100, type: 'group' }) => app.onUpdate({ message: { text, chat, from: { id: 1 } } });
    await say('/newwar');
    await say('/newwar@SomeBot');
    assert.equal(Object.values(app.games).filter((g) => g.chatId === -100).length, 1);
    await say('/newwar', { id: 5, type: 'private' });
    assert.equal(Object.keys(app.games).length, 1);
  });
});

test('the Cloudflare sign-in check agrees with the Node one', async () => {
  const good = signed({ id: 42, first_name: 'Sam' });
  assert.deepEqual(await verifyOnWorker(good, TOKEN), verifyInitData(good, TOKEN));
  assert.equal(await verifyOnWorker(good.replace('Sam', 'Eve'), TOKEN), null);
  assert.equal(await verifyOnWorker(good, 'other:token'), null);
  assert.equal(await verifyOnWorker(signed({ id: 42, first_name: 'Sam' }, 1000), TOKEN), null);
  assert.equal(await verifyOnWorker('hash=zz', TOKEN), null);
  assert.equal(await verifyOnWorker('', TOKEN), null);
});
