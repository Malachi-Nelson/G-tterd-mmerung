# Götterdämmerung: Europe 1938

A slow, Risk-like war for 2-5 friends, built as a Telegram Mini App. A reactor has melted down
in the heart of Europe and every nation is at war. Each player runs a great power, queues hidden
orders whenever they have two minutes, and the whole map resolves at once on a fixed tick.

This is **build 1: the core war**. See "What is in, what is next" below.

## Try it on your computer

Needs [Node.js](https://nodejs.org) 20 or newer. Nothing to install.

```
npm run dev
```

Open http://localhost:8080 and choose **New practice war**. Practice runs entirely in the browser
against the AI, and you resolve each tick yourself.

To try an online war on one machine, open http://localhost:8080/?guest=sam, press
**Dev: create a test war**, note the war code, then open http://localhost:8080/?guest=james in
another window and enter the code. In dev mode a **Resolve tick** button stands in for the clock.

## Put it on Telegram

1. **Create the bot.** In Telegram, message @BotFather, send `/newbot`, and follow the prompts.
   It gives you a token. Treat it like a password.
2. **Let the bot hear group commands.** In @BotFather: `/setprivacy`, pick the bot, choose
   **Disable**. (Otherwise it only sees commands addressed as `/newwar@YourBot`, which also works.)
3. **Run the server somewhere public.** It needs an `https://` address, one process that stays
   running, and a disk that survives restarts (wars are saved to one file). Set:
   - `BOT_TOKEN`: the token from step 1
   - `PUBLIC_URL`: the server's `https://` address
   - `DATA_DIR`: a folder on the persistent disk

   Then `npm start`. A `Dockerfile` is included for hosts that want one.
4. **Play.** Add the bot to a group chat with your friends and send `/newwar`. The bot posts an
   **Open the war room** button. Each player taps it, presses Start in the bot's private chat, and
   picks a nation. The clock starts when the first player joins.

Bot commands: `/newwar`, `/status`, `/endwar`.

After each tick the bot posts public news to the group (capitals falling, governments in exile)
and sends each player a private battle report. An hour before the tick it reminds anyone who has
no orders in.

### Choosing a host

- **Testing from your own PC:** `npm start` in one terminal and
  `cloudflared tunnel --url http://localhost:8080` in another gives a temporary `https://` address
  with no account. Put it in `.env` as `PUBLIC_URL` and restart. The address changes every time.
- **Leaving it up:** any small always-on host with a persistent disk (Railway, Fly.io, a VPS).
  It is one tiny process and one small file.
- **Free hosts that sleep** (Render's free tier, for example) will still resolve ticks, because a
  server that wakes up late resolves one overdue tick and carries on. But the tick, the recap and
  the reminders arrive late, and a host that wipes its disk on sleep loses the war.

## The rules as built

| | |
|---|---|
| Players | 2-5, each a great power: Germany, USSR, United Kingdom, France, Italy. The AI runs every nation nobody picks. Players can join or resign mid-war. |
| Start | Every nation is at war with every other, except a great power and its minor allies. |
| A tick | Everyone's orders are hidden, then resolve at once every 8 hours. |
| Orders | Move or attack, raise units, fortify, build anti-air, one air strike (UK: two). |
| Units | Infantry (cost 3, attack 2, defence 3), armor (7, 6, 4), artillery (5, 3, 1). |
| Combat | Pure numbers, no dice. The stronger side wins; a tie goes to the defender. |
| Losses | The loser loses half and retreats to friendly ground. Beaten 3:1, it is destroyed. The winner loses in proportion. |
| Terrain | Cities and forests favour defending infantry, mountains favour every defender, open ground favours armor. |
| Forts | +20% defence a level, up to 3. Each attacking artillery piece cancels a level. |
| Air | An air strike adds 30% to your side of one battle. Each anti-air level takes 10 points off an attacker's bonus. Planes cannot be intercepted. |
| Sea | Sea lanes can be crossed, but an attack across one fights at half strength (Italy: 85%). |
| Supply | Land cut off from your capital fights at half strength and pays nothing. |
| Industry | One resource. Your homeland pays in full, conquered land pays half. Units are raised in supplied territories with Industry 3 or more. |
| Capitals | A nation defending its own capital fights 50% harder. Lose it and your government is in exile: no Industry until you take it back. |
| Fog of war | You see your own and your allies' land and everything next to it. Who holds each capital is public. |
| Missed ticks | Your staff (the AI) plays for you in the doctrine you set: aggressive, opportunist or defensive, with a never-attack list. |
| Winning | Every AI great power must lose its capital. Then the war ends when every player still holding their own capital votes for peace on the same tick, or only one is left. No more than half the starting players can share the win. Exiles cannot win. |

Nation traits and every number above live in `webapp/shared/config.js` and `webapp/shared/map.js`.
The browser and the server read the same files, so one edit changes practice and online play alike.

## What is in, what is next

Build 1 is the core war: the map of Europe and North Africa (52 territories), hidden simultaneous
orders, the tick clock, combat, supply, capitals and exile status, fog of war, AI nations, the
doctrine AI for missed ticks, the Telegram bot and its recaps.

Not built yet, from the design doc:

- **The Zone**: the drifting contaminated area, wind forecast, salvage tech.
- **Exile play**: partisan actions, uprisings, the exile debuff when holding a foreign capital.
  For now an exile keeps whatever armies it has left, at half strength, and can retake its capital.
- **Navy**: fleets, sea-zone control, blockades. For now sea lanes and convoys are fixed lines.
- **Research**: War Level and unit tiers.
- **Commandos**.
- **Replay viewer**: the map history of every tick is already saved with each war.

One change from the design doc: only AI **great powers** must be beaten before anyone can win,
not every minor nation. Hunting down Portugal to end a war is not fun.

## What has been checked

```
npm test       # 17 tests: rules, AI, fog of war, Telegram sign-in, the tick clock, saving, bot commands
npm run sim    # 100 wars with every nation run by the AI, to see the effect of a rules change
```

The page was also driven in a phone-sized browser: a practice war, an attack, raising units, an
air strike, eleven ticks, a reload, and an online dev war.

Balance was tuned with AI-against-AI wars only. In those, every great power usually keeps its
capital through the first week, Germany and France (in the middle, with the most neighbours) are
the ones most often knocked out by week four, and the USSR is the strongest power at the end of
about two wars in three. Real players and real diplomacy will shift that.

Not yet checked, because it needs your accounts and devices: running inside Telegram with a real
bot token, and feel on a real phone.

## Known limits

- **Scale.** One server process, every war in one JSON file. Fine for friends.
- **Armor redeployment.** The rules let armor move two territories through its own land; the page
  only offers one-step moves so far.
- **Balance.** Tuned with bots only (see above).

## Where things are

```
webapp/            the game page (plain HTML, CSS and JavaScript modules; no build step)
  shared/          rules, map, AI and fog of war, used by the browser AND the server
server/            the server: sign-in, secret orders, tick clock, Telegram bot, saving
tests/             npm test
tools/sim.mjs      AI-against-AI wars
```
