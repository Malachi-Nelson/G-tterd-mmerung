// Götterdämmerung server: serves the game page, keeps every player's orders secret until the
// tick, resolves ticks on the clock, and runs the Telegram bot.
//
//   npm start        real play: only people coming from Telegram can sign in
//   npm run dev      local testing: browsers sign in as guests with ?guest=name

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { newGame, addPlayer, removePlayer, sanitizeOrders, upgradeState } from '../webapp/shared/engine.js';
import { advance } from '../webapp/shared/ai.js';
import { viewFor } from '../webapp/shared/view.js';
import { NATIONS, MAJORS } from '../webapp/shared/map.js';
import { CONFIG } from '../webapp/shared/config.js';
import { makeBot, verifyInitData } from './telegram.js';
import { makeStore } from './store.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Minimal .env reader, so there is nothing to install.
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export function createServer({
  token = process.env.BOT_TOKEN || '',
  publicUrl = (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  dataDir = process.env.DATA_DIR || path.join(root, 'data'),
  dev = process.argv.includes('--dev') || process.env.DEV_AUTH === '1',
  tickHours = Number(process.env.TICK_HOURS || CONFIG.tickHours),
  now = () => Date.now(),
  log = (...a) => console.log(...a),
} = {}) {
  const bot = makeBot(token);
  const store = makeStore(dataDir);
  const games = store.games;
  for (const g of Object.values(games)) upgradeState(g);
  let botName = null;
  const tickMs = tickHours * 3600 * 1000;

  // ---------- games ----------

  const newCode = () => {
    for (;;) {
      const code = crypto.randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
      if (!games[code]) return code;
    }
  };

  function createGame(chatId) {
    const id = newCode();
    const g = newGame({ id, seed: crypto.randomInt(1, 2 ** 31), tickHours });
    g.chatId = chatId ?? null;
    g.createdAt = now();
    games[id] = g;
    store.save();
    return g;
  }

  const gameForChat = (chatId) => Object.values(games).find((g) => g.chatId === chatId && !g.over);
  const playLink = (g) => (botName ? `https://t.me/${botName}?start=${g.id}` : `${publicUrl}/?game=${g.id}`);

  const clock = (g) => {
    const ms = Math.max(0, (g.nextTickAt || 0) - now());
    const h = Math.floor(ms / 3600000);
    const m = Math.round((ms % 3600000) / 60000);
    return h ? `${h}h ${m}m` : `${m}m`;
  };

  function runTick(g) {
    const result = advance(g);
    g.reminded = false;
    const base = g.nextTickAt || now();
    g.nextTickAt = base + tickMs;
    while (g.nextTickAt <= now()) g.nextTickAt += tickMs; // server was asleep: skip, do not replay
    store.save();

    if (g.chatId) {
      const lines = [`Tick ${g.tick} of the war is resolved.`, ...result.events];
      if (!result.events.length) lines.push('No capital changed hands.');
      if (!g.over) lines.push(`Next tick in ${clock(g)}.`);
      bot.send(g.chatId, lines.join('\n'));
    }
    for (const p of Object.values(g.players)) {
      if (!p.nation || !p.chatId) continue;
      const report = (result.reports[p.nation] || []).slice(0, 12);
      const head = `${NATIONS[p.nation].name}, tick ${g.tick}.`;
      bot.send(p.chatId, [head, ...(report.length ? report : ['A quiet tick on your fronts.'])].join('\n'), openButton(g));
    }
    return result;
  }

  function checkClock() {
    for (const g of Object.values(games)) {
      if (g.over || !g.nextTickAt) continue;
      if (g.nextTickAt <= now()) {
        try { runTick(g); } catch (err) { console.error(`Tick failed for ${g.id}:`, err); g.nextTickAt = now() + tickMs; }
      } else if (!g.reminded && g.nextTickAt - now() < 3600 * 1000) {
        g.reminded = true;
        for (const p of Object.values(g.players)) {
          if (p.nation && p.chatId && !Array.isArray(p.orders)) {
            bot.send(p.chatId, `The tick resolves in ${clock(g)} and you have no orders in. Your staff will follow your "${p.doctrine}" doctrine unless you act.`, openButton(g));
          }
        }
        store.save();
      }
    }
  }

  const openButton = (g) => (publicUrl ? {
    reply_markup: { inline_keyboard: [[{ text: 'Open the war room', web_app: { url: `${publicUrl}/?game=${g.id}` } }]] },
  } : {});

  // ---------- bot ----------

  async function onUpdate(update) {
    const msg = update.message;
    if (!msg || typeof msg.text !== 'string') return;
    const chat = msg.chat;
    const [rawCmd, arg] = msg.text.trim().split(/\s+/);
    const cmd = rawCmd.split('@')[0].toLowerCase();
    const isGroup = chat.type === 'group' || chat.type === 'supergroup';

    if (cmd === '/start' && !isGroup) {
      const g = arg ? games[arg.toUpperCase()] : null;
      if (g) {
        await bot.send(chat.id, `War ${g.id}. Pick a nation and give your orders.`, openButton(g));
      } else {
        await bot.send(chat.id, 'Götterdämmerung: Europe 1938.\n\nAdd me to a group chat with your friends and send /newwar there. I will post the link to join.');
      }
    } else if (cmd === '/newwar') {
      if (!isGroup) { await bot.send(chat.id, 'Send /newwar in the group chat you want to play in.'); return; }
      const existing = gameForChat(chat.id);
      if (existing) { await bot.send(chat.id, `This chat already has a war running (tick ${existing.tick}). Send /endwar to abandon it first.`, joinButton(existing)); return; }
      const g = createGame(chat.id);
      await bot.send(chat.id, [
        'A reactor has melted down in the heart of Europe. Every nation is now at war.',
        '',
        'Pick one of five powers: Germany, USSR, United Kingdom, France or Italy. The AI runs the rest.',
        `The clock starts when the first player joins. Ticks resolve every ${tickHours} hours.`,
      ].join('\n'), joinButton(g));
    } else if (cmd === '/status' || cmd === '/war') {
      const g = isGroup ? gameForChat(chat.id) : null;
      if (!g) { await bot.send(chat.id, isGroup ? 'No war is running here. Send /newwar to start one.' : 'Send /status in your group chat.'); return; }
      const lines = [`Tick ${g.tick}. ${g.nextTickAt ? `Next tick in ${clock(g)}.` : 'Waiting for the first player.'}`];
      for (const nid of MAJORS) {
        const n = g.nations[nid];
        const who = n.controller ? g.players[n.controller].name : 'AI';
        lines.push(`${NATIONS[nid].name}: ${who}${n.exile ? ' (in exile)' : ''}`);
      }
      await bot.send(chat.id, lines.join('\n'), joinButton(g));
    } else if (cmd === '/endwar') {
      const g = isGroup ? gameForChat(chat.id) : null;
      if (!g) return;
      const member = await bot.call('getChatMember', { chat_id: chat.id, user_id: msg.from.id });
      const isPlayer = Boolean(g.players[`tg${msg.from.id}`]?.nation);
      if (!isPlayer && !['creator', 'administrator'].includes(member?.status)) {
        await bot.send(chat.id, 'Only a player in this war or a group admin can end it.');
        return;
      }
      g.over = true;
      g.result = 'The war was abandoned.';
      store.save();
      await bot.send(chat.id, 'The war is abandoned. Send /newwar to start another.');
    } else if (cmd === '/help') {
      await bot.send(chat.id, '/newwar starts a war in this group\n/status shows who leads what and the tick clock\n/endwar abandons the current war');
    }
  }

  const joinButton = (g) => ({
    reply_markup: { inline_keyboard: [[{ text: 'Open the war room', url: playLink(g) }]] },
  });

  // ---------- http ----------

  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
  const webroot = path.join(root, 'webapp');

  function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(webroot, rel));
    if (!file.startsWith(webroot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 200000) { reject(new Error('too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }

  function signIn(body) {
    if (dev && typeof body.guest === 'string' && /^[a-z0-9_-]{1,20}$/i.test(body.guest)) {
      return { id: `guest-${body.guest.toLowerCase()}`, chatId: null, name: body.guest };
    }
    return verifyInitData(body.auth, token, 86400, now());
  }

  const send = (res, code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' });
    res.end(JSON.stringify(obj));
  };

  async function api(req, res, route) {
    let body;
    try { body = await readJson(req); } catch { return send(res, 400, { error: 'Bad request.' }); }
    const user = signIn(body);
    if (!user) return send(res, 401, { error: 'Open the game from Telegram to sign in.' });

    if (route === 'games') {
      const mine = Object.values(games).filter((g) => g.players[user.id]?.nation && !g.over)
        .map((g) => ({ id: g.id, tick: g.tick, nation: g.players[user.id].nation }));
      return send(res, 200, { games: mine, dev });
    }
    if (route === 'new' && dev) {
      return send(res, 200, { game: createGame(null).id });
    }

    const g = games[String(body.game || '').toUpperCase()];
    if (!g) return send(res, 404, { error: 'No war with that code.' });
    const p = g.players[user.id];
    const reply = () => send(res, 200, { view: viewFor(g, user.id), serverTime: now(), dev });

    if (route === 'state') return reply();
    if (g.over) return send(res, 400, { error: 'This war is over.' });

    if (route === 'claim') {
      const err = addPlayer(g, user.id, user.name, body.nation);
      if (err) return send(res, 400, { error: err });
      g.players[user.id].chatId = user.chatId;
      if (!g.nextTickAt) g.nextTickAt = now() + tickMs;
      if (g.chatId) bot.send(g.chatId, `${user.name} takes command of ${NATIONS[body.nation].name}.`);
      store.save();
      return reply();
    }
    if (!p || !p.nation) return send(res, 400, { error: 'Pick a nation first.' });

    if (route === 'leave') {
      const nation = p.nation;
      removePlayer(g, user.id);
      if (g.chatId) bot.send(g.chatId, `${user.name} has left. ${NATIONS[nation].name} is now run by the AI.`);
    } else if (route === 'orders') {
      p.orders = body.orders === null ? null : sanitizeOrders(g, p.nation, body.orders);
    } else if (route === 'settings') {
      if (CONFIG.doctrines[body.doctrine]) p.doctrine = body.doctrine;
      if (Array.isArray(body.noAttack)) p.noAttack = body.noAttack.filter((n) => NATIONS[n] && n !== p.nation).slice(0, 30);
      if (typeof body.peace === 'boolean') p.peace = body.peace;
    } else if (route === 'dev/tick' && dev) {
      runTick(g);
    } else {
      return send(res, 404, { error: 'Unknown request.' });
    }
    store.save();
    return reply();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'OPTIONS') return send(res, 204, {});
      if (req.method === 'POST' && bot.webhookPath && url.pathname === bot.webhookPath) {
        const update = await readJson(req);
        res.writeHead(200); res.end('ok');
        onUpdate(update).catch((err) => console.error('Bot update failed:', err));
        return;
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) return await api(req, res, url.pathname.slice(5));
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, wars: Object.keys(games).length });
      if (req.method === 'GET') return serveStatic(req, res, url.pathname);
      res.writeHead(405); res.end();
    } catch (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'Server error.' });
    }
  });

  let interval = null;
  return {
    server, games, store, runTick, checkClock, onUpdate, createGame,
    async start(port = Number(process.env.PORT || 8080)) {
      await new Promise((resolve) => server.listen(port, resolve));
      interval = setInterval(checkClock, 20000);
      checkClock();
      log(`Götterdämmerung is listening on port ${server.address().port}${dev ? ' (dev: guest sign-in is ON)' : ''}`);
      if (bot.enabled) {
        const me = await bot.call('getMe');
        botName = me?.username || null;
        if (publicUrl) {
          await bot.call('setWebhook', { url: publicUrl + bot.webhookPath, allowed_updates: ['message'] });
          await bot.call('setMyCommands', { commands: [
            { command: 'newwar', description: 'Start a war in this group' },
            { command: 'status', description: 'Who leads what, and the tick clock' },
            { command: 'endwar', description: 'Abandon the current war' },
          ] });
          log(`Bot @${botName} is connected. Add it to a group and send /newwar.`);
        } else {
          log('BOT_TOKEN is set but PUBLIC_URL is not, so the bot cannot receive messages yet.');
        }
      } else if (!dev) {
        log('No BOT_TOKEN set. Nobody can sign in. Use "npm run dev" for local testing.');
      }
      return server.address().port;
    },
    async stop() {
      clearInterval(interval);
      store.flush();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createServer();
  app.start();
  const quit = () => app.stop().then(() => process.exit(0));
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}
