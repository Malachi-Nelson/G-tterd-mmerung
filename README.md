# Götterdämmerung: Europe 1938

A slow, Risk-like war for 2-5 friends, built as a Telegram Mini App. A reactor has melted down
in the heart of Europe and every nation is at war. Each player runs a great power, queues hidden
orders whenever they have two minutes, and the whole map resolves at once on a fixed tick.

This is **build 1: the core war**. See "What is in, what is next" below.

## Try it on your computer

Needs [Node.js](https://nodejs.org) 20 or newer. Nothing to install for this part.

```
npm run dev
```

Open http://localhost:8080 and choose **New practice war**. Practice runs entirely in the browser
against the AI, and you resolve each tick yourself.

To try an online war on one machine, open http://localhost:8080/?guest=sam, press
**Dev: create a test war**, note the war code, then open http://localhost:8080/?guest=james in
another window and enter the code. In dev mode a **Resolve tick** button stands in for the clock.

## Put it on Telegram, free, with Cloudflare Workers

No server to run and no card needed. Each war is saved in Cloudflare's storage, and the tick
clock is a Cloudflare alarm, so ticks fire on time with nothing left running.

1. **Create the bot.** In Telegram, message @BotFather, send `/newbot`, and follow the prompts.
   It gives you a token. Treat it like a password: never paste it into a chat or commit it.
2. **Let the bot hear group commands.** In @BotFather: `/setprivacy`, pick the bot, choose
   **Disable**.
3. **Create the Worker from this repo.** In the [Cloudflare dashboard](https://dash.cloudflare.com):
   **Workers & Pages** > **Create application** > **GitHub**. Sign in to GitHub, pick this repo,
   and name the project exactly `gotterdammerung` (it must match `name` in `wrangler.jsonc`).
   Leave the build command empty and the deploy command as `npx wrangler deploy`.
   **Save and Deploy**. You get an address like `https://gotterdammerung.<you>.workers.dev`.
4. **Add the token.** Open the Worker > **Settings** > **Variables and Secrets** > **Add**.
   Type **Secret**, name `BOT_TOKEN`, value the token from step 1. Deploy.
5. **Connect the bot.** Open `https://<your worker address>/setup` in a browser once. It tells
   Telegram where to send messages and answers with `"ok": true` and your bot's name.
6. **Play.** Add the bot to a group chat with your friends and send `/newwar`.

From then on, every push to `main` redeploys by itself. Wars in progress are kept.

Optional settings in the same place as the token: `TICK_HOURS` (text, default 8).
Never set `DEV_AUTH` on the real Worker: it lets anyone sign in as a guest.

Prefer the command line? `npx wrangler login`, `npx wrangler deploy`, then
`npx wrangler secret put BOT_TOKEN`.

Bot commands: `/newwar`, `/status`, `/endwar`. After each tick the bot posts public news to the
group (capitals falling, governments in exile) and sends each player a private battle report. An
hour before the tick it reminds anyone who has no orders in.

### How it fits the free plan

Cloudflare's free plan caps CPU time for each invocation, so a tick is not resolved in one go.
The alarm works out orders for three nations, saves, and fires again; the last step resolves
the battles; messages go out in a step of their own. Measured on a development machine with a
cold start, the heaviest step used about 4 to 7 ms of CPU. `npm test` proves the stepped tick
gives exactly the same war as the one-go tick.

**To confirm on your account:** after the first real tick, open the Worker > **Logs**. A healthy
tick shows a short run of alarm invocations with no `exceededCpu` outcome. If that outcome ever
appears, lower `NATIONS_PER_STEP` in `worker/index.js`.

### Trying the Cloudflare version on your computer

```
npm install
npm run cf:dev
```

Open http://localhost:8787/?guest=sam. This runs Cloudflare's own runtime locally, with guest
sign-in on.

## Or run it as an ordinary Node server

`server/` is the same game as one always-on Node process that saves wars to a file. Use it on
any host with a persistent disk (a VPS, Railway, Fly.io, a Google Cloud free VM), or on your own
PC behind a tunnel. Set `BOT_TOKEN`, `PUBLIC_URL` (the server's `https://` address) and `DATA_DIR`
(a folder on the persistent disk), then `npm start`. A `Dockerfile` is included.

A host that sleeps will still resolve ticks, because a server that wakes up late resolves one
overdue tick and carries on, but the tick and its messages arrive late. A host that wipes its
disk on sleep loses the war.

## The rules as built

| | |
|---|---|
| Players | 2-5, each a great power: Germany, USSR, United Kingdom, France, Italy. The AI runs every nation nobody picks. Players can join or resign mid-war. |
| Start | Every nation is at war with every other, except a great power and its minor allies. |
| A tick | Everyone's orders are hidden, then resolve at once every 8 hours. |
| Orders | Move or attack, raise units, fortify, build anti-air, one air strike (UK: two). |
| Units | Infantry (cost 3, attack 2, defence 3), armor (7, 6, 4), artillery (5, 3, 4). |
| Counters | Armor crushes infantry, infantry storm the guns, guns kill armor: a unit type fights up to 60% harder against the share of the enemy force it counters. |
| Combat | Pure numbers, no dice. The stronger side wins; a tie goes to the defender. The order screen shows the odds and every modifier before you commit. |
| Flanking | Attack one territory from two sides for +15%, from three or more for +30%. |
| Digging in | Troops that stay put gain +10% defence a tick, up to +30%. Moving anyone out gives it up. |
| Losses | The loser loses half and retreats to friendly ground. Beaten 3:1, it is destroyed. The winner loses in proportion. |
| Terrain | Cities and forests favour defending infantry, mountains favour every defender, open ground favours armor. |
| Forts | +20% defence a level, up to 3. Each attacking artillery piece cancels a level. |
| Air | An air strike adds 30% to your side of one battle. Each anti-air level takes 10 points off an attacker's bonus. Planes cannot be intercepted. |
| Sea | Sea lanes can be crossed, but an attack across one fights at half strength (Italy: 85%). |
| Supply | Land cut off from your capital fights at half strength and pays nothing. |
| Industry | One resource. Your homeland pays in full, conquered land pays half. Units are raised in supplied territories with Industry 3 or more. |
| The base | Your capital has six building slots. Supply pads add 3 Industry a tick, reactors raise your War Level (up to 2), turrets add 15% to the capital's defence. If the capital falls the base is destroyed. |
| Upgrades | Each unit type has three tiers; a tier adds 25% strength to every unit of that type. Tier 2 needs War Level 1, tier 3 needs War Level 2. Without reactors the tiers go dark. |
| Capitals | A nation defending its own capital fights 50% harder. Lose it and your government is in exile: no Industry until you take it back. |
| The map | Territories have their real shape, and a land border in the picture is a land border in the rules. Dashed lines are sea lanes; the dotted line is Britain's convoy route to Egypt. Each force shows its fighting strength (not a head count) and a badge per unit type: round for infantry, six-sided for armor, diamond for artillery, with chevrons for upgrade tiers. Squares above a force are fort levels, triangles are dug-in levels. Bigger, gold-edged markers are armies. |
| Fog of war | You see your own and your allies' land and everything next to it. Who holds each capital is public. |
| Missed ticks | Your staff (the AI) plays for you in the doctrine you set: aggressive, opportunist or defensive, with a never-attack list. |
| Winning | Every AI great power must lose its capital. Then the war ends when every player still holding their own capital votes for peace on the same tick, or only one is left. No more than half the starting players can share the win. Exiles cannot win. |

Nation traits and every number above live in `webapp/shared/config.js` and `webapp/shared/map.js`.
The browser and the server read the same files, so one edit changes practice and online play alike.

## What is in, what is next

Build 1 is the core war: the map of Europe and North Africa (51 territories, real coastlines), hidden simultaneous
orders, the tick clock, combat, supply, capitals and exile status, fog of war, AI nations, the
doctrine AI for missed ticks, the Telegram bot and its recaps.

Not built yet, from the design doc:

- **The Zone**: the drifting contaminated area, wind forecast, salvage tech.
- **Exile play**: partisan actions, uprisings, the exile debuff when holding a foreign capital.
  For now an exile keeps whatever armies it has left, at half strength, and can retake its capital.
- **Navy**: fleets, sea-zone control, blockades. For now sea lanes and convoys are fixed lines.
- **Leader powers** and more base buildings.
- **Commandos**.
- **Replay viewer**: the map history of every tick is already saved with each war.

One change from the design doc: only AI **great powers** must be beaten before anyone can win,
not every minor nation. Hunting down Portugal to end a war is not fun.

## What has been checked

```
npm test       # 23 tests: rules, counters, flanking, the base, AI, fog of war, Telegram sign-in, the tick clock, saving, bot commands
npm run sim    # 100 wars with every nation run by the AI, to see the effect of a rules change
```

The page was also driven in a phone-sized browser: a practice war, an attack, raising units, an
air strike, eleven ticks, a reload, and an online dev war.

The Cloudflare version was run in Cloudflare's local runtime: sign-in refusals, joining, secret
orders, fog of war, three ticks fired by the real alarm clock, settings, resigning, and the bot's
command handling. It has not yet been deployed to a real Cloudflare account.

Balance was tuned with AI-against-AI wars only, and it is uneven. In 200 of those, every great
power usually keeps its capital through the first week, but the USSR is the strongest power at
the end of about two wars in three, Germany about one in four, and France almost never. Real
players and real diplomacy will shift that.

Not yet checked, because it needs your accounts and devices: running inside Telegram with a real
bot token, and feel on a real phone.

## Known limits

- **Scale.** Built for friends: one Durable Object per war on Cloudflare, or one process and one
  JSON file on Node.
- **Two servers.** `worker/` and `server/` share the rules but each has its own copy of the
  sign-in, API and bot code. A change to one needs making in the other.
- **Armor redeployment.** The rules let armor move two territories through its own land; the page
  only offers one-step moves so far.
- **Balance.** Tuned with bots only (see above).
- **Borders.** Every territory is built from real modern provinces (Natural Earth, public
  domain), so its borders follow real lines. A list of exceptions in `tools/build-map.mjs` moves
  provinces to their 1938 side: German Silesia, Pomerania and East Prussia, the Polish corridor,
  Poland's eastern lands, Czechoslovak Ruthenia, Romanian Bessarabia and Bukovina. Where a 1938
  frontier cut through a modern province (the Sudetenland, Karelia, Istria), the modern province
  line is used instead.

## Where things are

```
webapp/            the game page (plain HTML, CSS and JavaScript modules; no build step)
  shared/          rules, map, AI and fog of war, used by the browser AND the server
worker/            the Cloudflare Workers server (wrangler.jsonc configures it)
server/            the Node server: sign-in, secret orders, tick clock, Telegram bot, saving
tests/             npm test
tools/sim.mjs      AI-against-AI wars
tools/build-map.mjs  rebuilds webapp/shared/geo.js (shapes and land borders): npm install, npm run build:map
```
