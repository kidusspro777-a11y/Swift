# Swift Invite Earn

## Setup (do in order)
1. **New token:** @BotFather → /mybots → your bot → API Token → **Revoke**. The old one was inside index.html, so treat it as leaked.
2. **Admin:** add the bot as admin in @swift_ET, @swift_GC, @swift_Proof and @swiftpaymentLog.
3. **Database:** upstash.com → create a free Redis database → copy the REST URL and REST token.
4. **GitHub:** upload `index.html`, `server.js`, `package.json`, `test.js`, `README.md` (replace the old ones).
5. **Render:** New → Web Service → your repo. Build command: `npm install`. Start command: `npm start`.
   Environment: `BOT_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`.
   GitHub Pages alone will NOT work (it cannot run the server).
6. **In-app referral:** @BotFather → /mybots → bot → Bot Settings → Configure Mini App → Enable Mini App → paste your Render URL.
7. **Keep awake (free plan sleeps):** uptimerobot.com → HTTP monitor → `https://YOUR-APP.onrender.com/health` every 10 minutes.

Run only ONE copy of the bot per token.

## Test with a second Telegram account on another phone
Open your invite link → lock screen → join the 3 channels → Verify → you get +2 Birr and a bot message.
Same phone as the inviter does not count (anti-cheat). An account that already opened the app does not count either.

## Tasks
Admin tab → title, description, link/command, amount → Add Task. Users get a popup.
- With an **auto-check channel**: paid instantly after joining (bot must be admin there).
- Without it: user sends proof → you approve in Admin → paid.

## Note
This version starts with an empty database. Old balances are not copied over.
