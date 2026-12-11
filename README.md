# ProfitWay — Telegram Mini App (Phase 1)

**Name:** ProfitWay — bot **@ProfitWayBD_Bot** (display name ProfitWay)
**Phase 1:** Telegram Mini App ONLY. No Android app now; Android later only if CPM is good.
**Theme:** RED primary. One-click theme switch cycles **Red → Green → Blue → Pink** (Mini App + Admin).
**Backend:** Supabase first (database, auth, storage). Firebase only if a server-side need forces it.
**Login:** BOTH — Telegram (primary, auto via Telegram ID, no password/OTP) + phone OTP (backup).
**Email everywhere:** jrkamrul85@gmail.com
**Ads:** Gigapub ONLY in Phase 1 (`window.showGiga()`). **No reward if the ad fails / is not completed.**

## Final rules (do not change without Kamrul)
- Reward per ad: **৳0.05–৳0.08** (default ৳0.06, admin-adjustable)
- Limits: **50 ads/hour, 200 ads/day** per user; 15-second wait between ads
- Withdraw: minimum **৳100**, presets **৳100 / ৳200 / ৳500**
- Withdraw methods: bKash, Nagad, Rocket, mobile recharge, Binance (admin can toggle each)
- Referral: referrer gets **5%** of referred user's income, **only after the referred user watches 100 ads**
- TG channel join task: Verify is checked **server-side** via Telegram Bot API `getChatMember`. Bot must be an **admin** in the channel. Only `member` / `administrator` / `creator` passes; `left` / `kicked` / `restricted` fails. Verify without joining = fail, no reward.
- User normally works **7–10 days** then withdraws (target max wait 7 days at ৳0.08/ad).
- **COUNTRY GATE (2026-12-11): target users are FOREIGN ONLY. VPN is ALLOWED — `vpn_block` is OFF everywhere.** Admin toggle `bd_allowed` (default OFF): while OFF, users detected in Bangladesh get `bd_not_allowed` from ad-reward, mission claim, OfferWall reward and withdraw. When the admin turns it ON, BD users can use the app. Detection is best-effort (CDN country headers, then stored `users.country`); unknown country is not blocked. A BD user on a VPN appears as the VPN exit country — accepted by design.
- **Daily Missions:** watch 10 / 50 / 100 ads in a day → bonus ৳0.50 / ৳1.00 / ৳2.00 (admin-adjustable, once per mission per day, server-verified from `ad_events`).
- **Leaderboard:** weekly top 10 by ads, read-only, badge only by default. Cash prize is OFF by default and is NOT paid automatically — admin pays it manually if enabled.
- **Levels:** Level 1 Newcomer (0 ads) → 2 Bronze (100) → 3 Silver (500) → 4 Gold (1500) → 5 Diamond (5000). Badge + name only, **no extra payout**.
- **Gigapub OfferWall:** OFF by default. Button appears only when the SDK reports offers. Reward is credited once per `rewardId` and capped at `offerwall_max_reward` (default ৳5). Pays per completed action, not per view.
- Bottom banner slot: **RESERVED placeholder only** in Phase 1. Gigapub has no banner; do NOT embed Adsterra/Monetag banner code inside the Mini App.

## What is in this folder
```
profitway/
├── mini-app/            # Telegram Mini App (static HTML/CSS/JS)
│   ├── index.html       # Home, Earn, Check-in, Tasks, Refer, Withdraw, History, Profile, Settings
│   ├── config.js        # EDIT ME: Gigapub Project ID, API base, channel, limits
│   ├── app.js           # showGiga() + in-flight lock, limits, fail states, theme cycle
│   └── styles.css       # Red/Green/Blue/Pink themes
├── supabase/
│   ├── schema.sql       # users, ad_events, referrals, withdrawals, tasks, checkins, notices, settings (+ mission_claims, offerwall_rewards)
│   └── migration_features.sql  # RUN ON LIVE DB AFTER schema.sql: feature settings, bd_allowed, vpn_block OFF, mission_claims, offerwall_rewards
├── bot/server/          # Node + Express backend
│   ├── server.js        # /verify-channel, /ad-reward, /withdraw-request, /me, /missions/*, /leaderboard, /offerwall-reward, /admin/*
│   ├── package.json
│   └── .env.example     # copy to .env — never commit real values
├── admin/               # Static admin panel (red theme, 4-theme toggle)
│   ├── index.html       # Dashboard, Users, Withdrawals, Settings, Notice & Tasks
│   └── admin.js         # Demo data until server is connected (set API_BASE)
└── README.md            # this file
```

## Step-by-step setup
### 1. What Kamrul must provide (nothing here is done yet)
| Item | Where it comes from | Status |
|---|---|---|
| BotFather token for **@ProfitWayBD_Bot** | BotFather in Telegram (`/newbot`) | ⏳ NEEDED |
| Supabase project URL + anon key + service key | supabase.com → New project | ⏳ NEEDED |
| Gigapub **Project ID** | partner.giga.pub (his account — $65 balance already there; KIRO must NOT log in) | ⏳ NEEDED |
| TG channel ID + make the bot an **admin** in the channel | Telegram channel settings | ⏳ NEEDED |
| Support / channel links | Kamrul | ⏳ NEEDED (defaults: @ProfitWayBD_Bot / @ProfitWayBD) |
| Admin Telegram ID | Kamrul's own Telegram ID | ⏳ NEEDED |

### 2. Supabase
1. Create a project at supabase.com (free tier is enough for the first 100 users).
2. SQL Editor → paste `supabase/schema.sql` → Run.
3. **On a project where schema.sql was already run, also run `supabase/migration_features.sql`** (adds `bd_allowed`, mission/OfferWall/leaderboard/level settings, forces `vpn_block` OFF, and creates `mission_claims` + `offerwall_rewards`). Safe to re-run.
4. Copy Project URL + anon key + **service key** (service key is server-only).

### 2b. Profit math (why the new features stay profitable)
At $1.00 eCPM, one ad earns ৳0.12 (at ৳120/$) and pays ৳0.06 (50%). A max user (200 ads/day) earns the project ৳24.00/day and is paid at most: ads ৳12.00 + missions ৳3.50 + check-in ~৳1.14/day + referral ~৳0.60 ≈ **৳17.24 → ~28% margin**. At $0.80 eCPM revenue is ৳19.20/day → margin ~10%: if eCPM falls below $0.80, the admin must lower mission bonuses (Admin → Daily Missions) before enabling more payouts. At $1.50 eCPM margin is ~52%. Levels pay nothing; leaderboard prize is OFF by default; OfferWall is capped per action and pays only on completed actions.

### 3. Server (bot/server)
```bash
cd profitway/bot/server
cp .env.example .env   # fill in TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY, GIGAPUB_PROJECT_ID, TG_CHANNEL_ID, ADMIN_TELEGRAM_ID
npm install
npm start              # listens on :3000
```
Free hosting options: Render free tier, Railway, or a VPS. The server must be HTTPS.

**Before going live, fix this stub in `server.js`:**
1. Admin auth — replace the `x-admin-id` placeholder check with Supabase Auth / a real admin login.
2. `verifyInitData()` (Telegram initData HMAC-SHA256) is **already implemented** and wired into all user endpoints; `DEMO_MODE` must stay OFF in production.
3. OfferWall hash verification needs the OfferWall secret from partner.giga.pub — wire it into `/offerwall-reward` before trusting large amounts; until then the per-action cap + idempotency + initData gate are the protections.

### 4. Mini App
1. In `mini-app/config.js` set `gigapubProjectId` (from Kamrul) and `apiBase` (your server URL).
2. Host the `mini-app/` folder on free static hosting: **GitHub Pages** or **Cloudflare Pages** (HTTPS required by Telegram).
3. In BotFather: `/mybots` → @ProfitWayBD_Bot → Bot Settings → Menu Button → set the Mini App URL to your hosted `index.html`.
4. Test inside Telegram (Android + iOS): login auto-fills from Telegram, Watch Ad works only after the Gigapub ID is set — until then the app runs in **demo mode** (simulated ad, local-only balance).

### 5. Admin panel
1. Host `admin/` the same way (static hosting) or open `index.html` locally for testing.
2. In `admin/admin.js` set `API_BASE` to your server URL and `ADMIN_ID` to your Telegram ID to switch from demo data to live data.

## What is ready vs. what is missing
**Ready:** Mini App UI + logic (all screens, limits, fail states, 4 themes), Supabase schema, server endpoints (channel verify, idempotent ad reward, referral 5%-after-100, withdraw approve/reject with refund), admin panel (dashboard, users, withdrawals, settings, notices/tasks).
**Still missing before going live:** BotFather token, Supabase project + keys, Gigapub Project ID, channel ID + bot-as-admin, server deployment + HTTPS, initData HMAC validation, real admin login. No live credentials exist anywhere in this repo — every secret is a placeholder.
