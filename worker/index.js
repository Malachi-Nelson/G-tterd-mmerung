// Götterdämmerung on Cloudflare Workers.
//
// The same game as server/index.js, arranged for Cloudflare's free plan:
//   - the game page is served as static assets
//   - each war lives in its own Durable Object (class War), saved in its built-in storage
//   - the tick clock is a Durable Object alarm, so nothing has to stay running
//   - a tick is resolved in several small steps, each its own invocation, so no single
//     invocation needs more than a few milliseconds of CPU
//
// Settings (Cloudflare dashboard > the Worker > Settings > Variables and Secrets):
//   BOT_TOKEN   secret   the token from @BotFather
//   TICK_HOURS  text     optional, hours between ticks (default 8)
//   DEV_AUTH    text     optional, "1" lets browsers sign in as guests. Never on a real server.

import { DurableObject } from 'cloudflare:workers';
import { newGame, addPlayer, removePlayer, sanitizeOrders, upgradeState } from '../webapp/shared/engine.js';
import { beginTick, stepTick, finishTick } from '../webapp/shared/ai.js';
import { viewFor } from '../webapp/shared/view.js';
import { NATIONS, MAJORS } from '../webapp/shared/map.js';
import { CONFIG } from '../webapp/shared/config.js';
import { verifyInitData, sha256Hex } from './auth.js';

const HOUR = 3600 * 1000;
const NATIONS_PER_STEP = 3;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' },
});

async function telegram(env, method, body) {
  if (!env.BOT_TOKEN) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const out = await res.json();
    if (!out.ok) console.warn(`Telegram ${method} failed: ${out.description}`);
    return out.ok ? out.result : null;
  } catch (err) {
    console.warn(`Telegram ${method} failed: ${err.message}`);
    return null;
  }
}
const say = (env, chatId, text, extra = {}) => telegram(env, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });

const tickHoursOf = (env) => {
  const h = Number(env.TICK_HOURS);
  return h > 0 ? h : CONFIG.tickHours;
};

function clockText(g, now = Date.now()) {
  const ms = Math.max(0, (g.nextTickAt || 0) - now);
  const h = Math.floor(ms / HOUR);
  const m = Math.round((ms % HOUR) / 60000);
  return h ? `${h}h ${m}m` : `${m}m`;
}

// ---------- one war ----------

export class War extends DurableObject {
  async load() {
    if (this.game === undefined) this.game = upgradeState((await this.ctx.storage.get('game')) || null);
    return this.game;
  }

  async save() {
    await this.ctx.storage.put('game', this.game);
  }

  openButton(g) {
    return g.origin ? { reply_markup: { inline_keyboard: [[{ text: 'Open the war room', web_app: { url: `${g.origin}/?game=${g.id}` } }]] } } : {};
  }

  async schedule() {
    const g = this.game;
    if (!g) return;
    const now = Date.now();
    if (g.outbox && g.outbox.length) { await this.ctx.storage.setAlarm(now); return; } // messages still to send
    if (g.over) { await this.ctx.storage.deleteAlarm(); return; }
    if (g.pending) { await this.ctx.storage.setAlarm(now); return; }
    if (!g.nextTickAt) return;
    const remindAt = g.nextTickAt - HOUR;
    await this.ctx.storage.setAlarm(!g.reminded && remindAt > now ? remindAt : g.nextTickAt);
  }

  // The clock. Each call does one small piece of work and sets the next alarm.
  async alarm() {
    const g = await this.load();
    if (!g) return;
    try {
      await this.work(g);
    } catch (err) {
      // Never leave the war without an alarm: note the problem and try again shortly.
      console.error(`War ${g.id}: ${err.stack || err}`);
      await this.ctx.storage.setAlarm(Date.now() + 60000);
      return;
    }
    await this.schedule();
  }

  async work(g) {
    const now = Date.now();
    // 1. Messages left over from the last tick go out first, one alarm at a time.
    if (g.outbox && g.outbox.length) {
      const batch = g.outbox.splice(0, 8);
      await this.save();
      await Promise.all(batch.map((m) => say(this.env, m.chatId, m.text, m.extra || {})));
      return;
    }
    if (g.over) return;
    // 2. A tick in progress, or one that is due.
    if (g.pending || (g.nextTickAt && now >= g.nextTickAt)) {
      if (!g.pending) g.pending = beginTick(g);
      if (g.pending.todo.length) {
        stepTick(g, g.pending, NATIONS_PER_STEP);
        await this.save();
        return;
      }
      this.finish(g, now);
      await this.save();
      return;
    }
    // 3. An hour to go: remind anyone with no orders in.
    if (!g.reminded && g.nextTickAt && g.nextTickAt - now <= HOUR) {
      g.reminded = true;
      g.outbox = g.outbox || [];
      for (const p of Object.values(g.players)) {
        if (p.nation && p.chatId && !Array.isArray(p.orders)) {
          g.outbox.push({ chatId: p.chatId, text: `The tick resolves in ${clockText(g, now)} and you have no orders in. Your staff will follow your "${p.doctrine}" doctrine unless you act.`, extra: this.openButton(g) });
        }
      }
      await this.save();
    }
  }

  finish(g, now) {
    const result = finishTick(g, g.pending);
    delete g.pending;
    g.reminded = false;
    const tickMs = g.tickHours * HOUR;
    g.nextTickAt = (g.nextTickAt || now) + tickMs;
    while (g.nextTickAt <= now) g.nextTickAt += tickMs; // a late clock skips ticks, it does not replay them
    g.outbox = g.outbox || [];
    if (g.chatId) {
      const lines = [`Tick ${g.tick} of the war is resolved.`, ...result.events];
      if (!result.events.length) lines.push('No capital changed hands.');
      if (!g.over) lines.push(`Next tick in ${clockText(g, now)}.`);
      g.outbox.push({ chatId: g.chatId, text: lines.join('\n') });
    }
    for (const p of Object.values(g.players)) {
      if (!p.nation || !p.chatId) continue;
      const report = (result.reports[p.nation] || []).slice(0, 12);
      g.outbox.push({ chatId: p.chatId, text: [`${NATIONS[p.nation].name}, tick ${g.tick}.`, ...(report.length ? report : ['A quiet tick on your fronts.'])].join('\n'), extra: this.openButton(g) });
    }
  }

  // ----- called by the Worker -----

  async create({ id, chatId, origin, tickHours }) {
    if (await this.load()) return { error: 'That war already exists.' };
    const seed = crypto.getRandomValues(new Uint32Array(1))[0] >>> 1 || 1;
    this.game = newGame({ id, seed, tickHours });
    this.game.chatId = chatId ?? null;
    this.game.origin = origin;
    this.game.createdAt = Date.now();
    await this.save();
    return { id };
  }

  async summary(uid) {
    const g = await this.load();
    if (!g) return null;
    const powers = MAJORS.map((nid) => ({ nid, leader: g.nations[nid].controller ? g.players[g.nations[nid].controller].name : null, exile: g.nations[nid].exile }));
    return { id: g.id, tick: g.tick, over: g.over, nation: uid ? g.players[uid]?.nation || null : null, clock: g.nextTickAt ? clockText(g) : null, powers, isPlayer: Boolean(uid && g.players[uid]?.nation) };
  }

  async act(route, user, body, dev) {
    const g = await this.load();
    if (!g) return { status: 404, error: 'No war with that code.' };
    const reply = () => ({ view: viewFor(g, user.id), serverTime: Date.now(), dev });
    if (route === 'state') return reply();
    if (g.over) return { status: 400, error: 'This war is over.' };
    if (g.pending) return { status: 409, error: 'The tick is resolving right now. Try again in a few seconds.' };
    const p = g.players[user.id];
    let announce = null;
    let joined = false;

    if (route === 'claim') {
      const err = addPlayer(g, user.id, user.name, body.nation);
      if (err) return { status: 400, error: err };
      g.players[user.id].chatId = user.chatId;
      if (body.origin) g.origin = body.origin;
      if (!g.nextTickAt) g.nextTickAt = Date.now() + g.tickHours * HOUR;
      announce = `${user.name} takes command of ${NATIONS[body.nation].name}.`;
      joined = true;
    } else if (!p || !p.nation) {
      return { status: 400, error: 'Pick a nation first.' };
    } else if (route === 'leave') {
      const nation = p.nation;
      removePlayer(g, user.id);
      announce = `${user.name} has left. ${NATIONS[nation].name} is now run by the AI.`;
    } else if (route === 'orders') {
      p.orders = body.orders === null ? null : sanitizeOrders(g, p.nation, body.orders);
    } else if (route === 'settings') {
      if (CONFIG.doctrines[body.doctrine]) p.doctrine = body.doctrine;
      if (Array.isArray(body.noAttack)) p.noAttack = body.noAttack.filter((n) => NATIONS[n] && n !== p.nation).slice(0, 30);
      if (typeof body.peace === 'boolean') p.peace = body.peace;
    } else if (route === 'dev/tick' && dev) {
      g.pending = beginTick(g);
      stepTick(g, g.pending);
      if (!g.nextTickAt) g.nextTickAt = Date.now();
      this.finish(g, Date.now());
    } else {
      return { status: 404, error: 'Unknown request.' };
    }
    if (announce && g.chatId) (g.outbox ||= []).push({ chatId: g.chatId, text: announce });
    await this.save();
    await this.schedule();
    return { ...reply(), joined };
  }

  async end() {
    const g = await this.load();
    if (!g || g.over) return false;
    g.over = true;
    g.result = 'The war was abandoned.';
    delete g.pending;
    await this.save();
    await this.schedule();
    return true;
  }
}

// ---------- the index: which chat has which war, and which wars a player is in ----------

export class Registry extends DurableObject {
  async newCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(6));
      const code = [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
      if (!(await this.ctx.storage.get(`war:${code}`))) {
        await this.ctx.storage.put(`war:${code}`, Date.now());
        return code;
      }
    }
  }
  async exists(code) { return Boolean(await this.ctx.storage.get(`war:${code}`)); }
  async chatWar(chatId) { return (await this.ctx.storage.get(`chat:${chatId}`)) || null; }
  async setChatWar(chatId, code) {
    if (code) await this.ctx.storage.put(`chat:${chatId}`, code); else await this.ctx.storage.delete(`chat:${chatId}`);
  }
  async userWars(uid) { return (await this.ctx.storage.get(`user:${uid}`)) || []; }
  async addUserWar(uid, code) {
    const list = (await this.ctx.storage.get(`user:${uid}`)) || [];
    if (!list.includes(code)) { list.push(code); await this.ctx.storage.put(`user:${uid}`, list.slice(-20)); }
  }
  async botName(value) {
    if (value) await this.ctx.storage.put('botName', value);
    return (await this.ctx.storage.get('botName')) || null;
  }
}

// ---------- the Worker: page, API, bot ----------

const registryOf = (env) => env.REGISTRY.get(env.REGISTRY.idFromName('registry'));
const warOf = (env, code) => env.WAR.get(env.WAR.idFromName(code));
const cleanCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

async function botNameOf(env) {
  const registry = registryOf(env);
  let name = await registry.botName();
  if (!name) {
    const me = await telegram(env, 'getMe');
    if (me?.username) name = await registry.botName(me.username);
  }
  return name;
}

async function createWar(env, origin, chatId) {
  const registry = registryOf(env);
  const id = await registry.newCode();
  await warOf(env, id).create({ id, chatId, origin, tickHours: tickHoursOf(env) });
  if (chatId != null) await registry.setChatWar(chatId, id);
  return id;
}

async function onUpdate(env, origin, update) {
  const msg = update.message;
  if (!msg || typeof msg.text !== 'string' || !msg.chat) return;
  const chat = msg.chat;
  const [rawCmd, arg] = msg.text.trim().split(/\s+/);
  const cmd = rawCmd.split('@')[0].toLowerCase();
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const registry = registryOf(env);
  const joinButton = async (id) => {
    const name = await botNameOf(env);
    return { reply_markup: { inline_keyboard: [[{ text: 'Open the war room', url: name ? `https://t.me/${name}?start=${id}` : `${origin}/?game=${id}` }]] } };
  };
  const currentWar = async () => {
    const id = await registry.chatWar(chat.id);
    if (!id) return null;
    const s = await warOf(env, id).summary(`tg${msg.from?.id}`);
    return s && !s.over ? s : null;
  };

  if (cmd === '/start' && !isGroup) {
    const id = cleanCode(arg);
    if (id && await registry.exists(id)) {
      await say(env, chat.id, `War ${id}. Pick a nation and give your orders.`, { reply_markup: { inline_keyboard: [[{ text: 'Open the war room', web_app: { url: `${origin}/?game=${id}` } }]] } });
    } else {
      await say(env, chat.id, 'Götterdämmerung: Europe 1938.\n\nAdd me to a group chat with your friends and send /newwar there. I will post the link to join.');
    }
  } else if (cmd === '/newwar') {
    if (!isGroup) { await say(env, chat.id, 'Send /newwar in the group chat you want to play in.'); return; }
    const existing = await currentWar();
    if (existing) { await say(env, chat.id, `This chat already has a war running (tick ${existing.tick}). Send /endwar to abandon it first.`, await joinButton(existing.id)); return; }
    const id = await createWar(env, origin, chat.id);
    await say(env, chat.id, [
      'A reactor has melted down in the heart of Europe. Every nation is now at war.',
      '',
      'Pick one of five powers: Germany, USSR, United Kingdom, France or Italy. The AI runs the rest.',
      `The clock starts when the first player joins. Ticks resolve every ${tickHoursOf(env)} hours.`,
    ].join('\n'), await joinButton(id));
  } else if (cmd === '/status' || cmd === '/war') {
    const s = isGroup ? await currentWar() : null;
    if (!s) { await say(env, chat.id, isGroup ? 'No war is running here. Send /newwar to start one.' : 'Send /status in your group chat.'); return; }
    const lines = [`Tick ${s.tick}. ${s.clock ? `Next tick in ${s.clock}.` : 'Waiting for the first player.'}`];
    for (const p of s.powers) lines.push(`${NATIONS[p.nid].name}: ${p.leader || 'AI'}${p.exile ? ' (in exile)' : ''}`);
    await say(env, chat.id, lines.join('\n'), await joinButton(s.id));
  } else if (cmd === '/endwar') {
    const s = isGroup ? await currentWar() : null;
    if (!s) return;
    if (!s.isPlayer) {
      const member = await telegram(env, 'getChatMember', { chat_id: chat.id, user_id: msg.from.id });
      if (!['creator', 'administrator'].includes(member?.status)) { await say(env, chat.id, 'Only a player in this war or a group admin can end it.'); return; }
    }
    await warOf(env, s.id).end();
    await registry.setChatWar(chat.id, null);
    await say(env, chat.id, 'The war is abandoned. Send /newwar to start another.');
  } else if (cmd === '/help') {
    await say(env, chat.id, '/newwar starts a war in this group\n/status shows who leads what and the tick clock\n/endwar abandons the current war');
  }
}

async function signIn(env, body) {
  if (env.DEV_AUTH === '1' && typeof body.guest === 'string' && /^[a-z0-9_-]{1,20}$/i.test(body.guest)) {
    return { id: `guest-${body.guest.toLowerCase()}`, chatId: null, name: body.guest };
  }
  return verifyInitData(body.auth, env.BOT_TOKEN);
}

async function api(request, env, route, origin) {
  let body;
  try {
    const text = await request.text();
    if (text.length > 200000) return json({ error: 'Bad request.' }, 400);
    body = JSON.parse(text || '{}');
  } catch { return json({ error: 'Bad request.' }, 400); }
  const dev = env.DEV_AUTH === '1';
  const user = await signIn(env, body);
  if (!user) return json({ error: 'Open the game from Telegram to sign in.' }, 401);
  const registry = registryOf(env);

  if (route === 'games') {
    const codes = await registry.userWars(user.id);
    const all = await Promise.all(codes.map((c) => warOf(env, c).summary(user.id)));
    const games = all.filter((s) => s && !s.over && s.nation).map((s) => ({ id: s.id, tick: s.tick, nation: s.nation }));
    return json({ games, dev });
  }
  if (route === 'new' && dev) return json({ game: await createWar(env, origin, null) });

  const code = cleanCode(body.game);
  if (!code || !(await registry.exists(code))) return json({ error: 'No war with that code.' }, 404);
  const out = await warOf(env, code).act(route, user, { ...body, origin }, dev);
  if (out.error) return json({ error: out.error }, out.status || 400);
  if (out.joined) await registry.addUserWar(user.id, code);
  return json({ view: out.view, serverTime: out.serverTime, dev: out.dev });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = url.origin;
    try {
      if (request.method === 'OPTIONS') return json({}, 204);
      if (url.pathname === '/health') return json({ ok: true, bot: Boolean(env.BOT_TOKEN) });

      // One-time setup after adding BOT_TOKEN: open https://<your worker>/setup in a browser.
      // It tells Telegram where to send messages. Safe to open again.
      if (url.pathname === '/setup') {
        if (!env.BOT_TOKEN) return json({ ok: false, problem: 'BOT_TOKEN is not set. Add it as a secret in the Worker settings, then open this page again.' }, 400);
        const me = await telegram(env, 'getMe');
        if (!me) return json({ ok: false, problem: 'Telegram rejected the token. Check BOT_TOKEN.' }, 400);
        await registryOf(env).botName(me.username);
        const path = `/tg/${(await sha256Hex(env.BOT_TOKEN)).slice(0, 32)}`;
        const hook = await telegram(env, 'setWebhook', { url: origin + path, allowed_updates: ['message'] });
        await telegram(env, 'setMyCommands', { commands: [
          { command: 'newwar', description: 'Start a war in this group' },
          { command: 'status', description: 'Who leads what, and the tick clock' },
          { command: 'endwar', description: 'Abandon the current war' },
        ] });
        return json({ ok: Boolean(hook), bot: `@${me.username}`, next: hook ? 'Add the bot to a group chat and send /newwar.' : 'Telegram refused the webhook. Try again in a minute.' }, hook ? 200 : 502);
      }

      if (request.method === 'POST' && url.pathname.startsWith('/tg/')) {
        if (!env.BOT_TOKEN || url.pathname !== `/tg/${(await sha256Hex(env.BOT_TOKEN)).slice(0, 32)}`) return new Response('Not found', { status: 404 });
        const update = await request.json().catch(() => null);
        if (update) ctx.waitUntil(onUpdate(env, origin, update).catch((err) => console.error('Bot update failed:', err.stack || err)));
        return new Response('ok');
      }
      if (request.method === 'POST' && url.pathname.startsWith('/api/')) return await api(request, env, url.pathname.slice(5), origin);
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err.stack || err);
      return json({ error: 'Server error.' }, 500);
    }
  },
};
