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
│   ├── migration_features.sql  # RUN ON LIVE DB AFTER schema.sql: feature settings, bd_allowed, vpn_block OFF, mission_claims, offerwall_rewards
│   └── migration_revoke.sql    # RUN AFTER the above: task_completions status/revoked_at + transactions ledger (channel leave-deduction)
├── bot/server/          # Node + Express backend
│   ├── server.js        # /verify-channel, /task-complete, /task-revoke-check, /ad-reward, /withdraw-request, /me, /missions/*, /leaderboard, /offerwall-reward, /admin/*
│   ├── package.json
│   └── .env.example     # copy to .env — never commit real values
├── admin/               # Static admin panel (red theme, 4-theme toggle)
│   ├── index.html       # Dashboard, Users, Withdrawals, History, Settings, Notice & Tasks + Telegram login gate
│   └── admin.js         # Demo data until server is connected (set API_BASE); live mode uses Telegram initData login
└── README.md            # this file
└── DEPLOY_CHECKLIST.md  # live-deploy checklist (Render steps, env vars, who provides what)
```

## Step-by-step setup
### 1. What is already done (2026-12-11)
| Item | Status |
|---|---|
| Bot **@ProfitWayBD_Bot** created, verified live (id 9134686155) | ✅ DONE — token in Secure Vault only |
| Supabase project **ProfitWayBD** (`hbsejoxsooridboplkoz`), schema + features migration applied | ✅ DONE |
| Gigapub **Project ID 6309** in `mini-app/config.js`, real ads load | ✅ DONE |
| GitHub repo **jrkamrul85/profitway**, Pages live at https://jrkamrul85.github.io/profitway/, Telegram menu button "Open ProfitWay" attached | ✅ DONE |
| Admin Telegram ID | ✅ DONE — **5058201527** (Kamrul, confirmed 2026-12-11) |
| TG channel ID + bot as **admin** in the channel | ⏳ NEEDED from Kamrul |
| OfferWall Project ID (separate project in partner.giga.pub) | ⏳ NEEDED from Kamrul (OfferWall stays OFF until then) |
| Server deployment + HTTPS (Render free tier) | ⏳ NEEDED — see DEPLOY_CHECKLIST.md |
| `/setdomain` in BotFather for the admin page domain (Telegram Login Widget) | ⏳ NEEDED from Kamrul (only if he opens admin in a browser; inside Telegram it is not needed) |

### 2. Supabase
1. Project already exists (ProfitWayBD). If starting fresh: create a project at supabase.com (free tier is enough for the first 100 users).
2. SQL Editor → paste `supabase/schema.sql` → Run.
3. **Also run `supabase/migration_features.sql`** (adds `bd_allowed`, mission/OfferWall/leaderboard/level settings, forces `vpn_block` OFF, creates `mission_claims` + `offerwall_rewards`).
4. **Also run `supabase/migration_revoke.sql`** (adds `task_completions.status` / `revoked_at` + `transactions` ledger — needed for the channel leave-deduction). Safe to re-run.
5. Copy Project URL + **service key** (service key is server-only, never in the repo).

### 2b. Profit math (why the new features stay profitable)
At $1.00 eCPM, one ad earns ৳0.12 (at ৳120/$) and pays ৳0.06 (50%). A max user (200 ads/day) earns the project ৳24.00/day and is paid at most: ads ৳12.00 + missions ৳3.50 + check-in ~৳1.14/day + referral ~৳0.60 ≈ **৳17.24 → ~28% margin**. At $0.80 eCPM revenue is ৳19.20/day → margin ~10%: if eCPM falls below $0.80, the admin must lower mission bonuses (Admin → Daily Missions) before enabling more payouts. At $1.50 eCPM margin is ~52%. Levels pay nothing; leaderboard prize is OFF by default; OfferWall is capped per action and pays only on completed actions.

### 3. Server (bot/server) — see DEPLOY_CHECKLIST.md for the full list
```bash
cd profitway/bot/server
cp .env.example .env   # fill in TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY, TG_CHANNEL_ID (ADMIN_TELEGRAM_ID + GIGAPUB_PROJECT_ID are prefilled)
npm install
npm start              # listens on :3000 (Render sets PORT itself)
```
Free hosting: **Render free tier** (Web Service, Node). The server must be HTTPS. `DEMO_MODE` must stay `0` in production — `1` skips ALL initData checks.

**Live-server prep done 2026-12-11 (was missing before):**
1. **Admin auth is real now** — every `/admin/*` endpoint verifies Telegram initData HMAC and requires the user id to equal `ADMIN_TELEGRAM_ID` (5058201527). The spoofable `x-admin-id` header check is gone. The admin panel sends initData from Telegram WebApp or the Telegram Login Widget and shows a "শুধু অ্যাডমিন ঢুকতে পারবে" denied state otherwise.
2. **Double-credit bug fixed** — the Mini App used to credit locally AND call `/ad-reward` (and deduct locally AND on the server for withdrawals). Now the server is the only one that credits/deducts in connected mode; the client syncs to the server's returned balance, and `/me` reconciles balance on launch. Demo mode (no `apiBase`) still credits locally.
3. **Verify-channel fixed** — the client sent no initData, so the server always rejected it with 400. It now uses `apiPost()` (telegram_id + initData) and `/task-complete` verifies membership server-side and credits ৳1.00 once (recorded in `task_completions`).
4. **Idempotency race fixed** — concurrent duplicate `/ad-reward` / `/offerwall-reward` requests now return `{duplicate:true}` via the DB unique constraint instead of a 500.
5. **New endpoints:** `POST /task-complete`, `POST /task-revoke-check`, `GET /admin/users`, `POST /admin/users/:id/ban`, `GET /admin/withdrawals`, `GET /admin/history`, `GET/POST /admin/notices`, `GET/POST /admin/tasks`. The admin panel now reads/writes live data through them (was demo-only).
6. OfferWall hash verification still needs the OfferWall secret from partner.giga.pub — wire it into `/offerwall-reward` before trusting large amounts; until then the per-action cap + idempotency + initData gate are the protections.

### 4. Mini App
1. In `mini-app/config.js` set `apiBase` to your server URL (Gigapub ID 6309 is already set).
2. Host the `mini-app/` folder on free static hosting: **GitHub Pages** or **Cloudflare Pages** (HTTPS required by Telegram). Already live at https://jrkamrul85.github.io/profitway/.
3. In BotFather: `/mybots` → @ProfitWayBD_Bot → Bot Settings → Menu Button → set the Mini App URL to your hosted `index.html`. (Already done.)
4. Test inside Telegram (Android + iOS): login auto-fills from Telegram. Until `apiBase` is set the app runs in **demo mode** (simulated ad, local-only balance).

### 5. Admin panel
1. Host `admin/` the same way (static hosting). Live at https://jrkamrul85.github.io/profitway/admin/ (same repo).
2. In `admin/admin.js` set `API_BASE` to your server URL to switch from demo data to live data.
3. **Login:** Telegram only — open the panel inside Telegram (WebApp initData) or in a browser via the Telegram Login Widget (needs `/setdomain` in BotFather for the admin page's domain). Only Telegram ID 5058201527 gets in; anyone else sees "শুধু অ্যাডমিন ঢুকতে পারবে".

## What is ready vs. what is missing
**Ready:** Mini App UI + logic (all screens, limits, fail states, 4 themes), Supabase schema + migrations, server endpoints (channel verify, server-verified task completion + leave-deduction, idempotent ad reward, referral 5%-after-100, withdraw approve/reject with refund, full admin APIs), admin panel with Telegram login (dashboard, users, withdrawals, history, settings, notices/tasks), no-double-ads (client lock + server idempotency + server-authoritative credit).
**Still missing before going live:** TG channel ID + bot-as-admin in the channel, server deployment + HTTPS (Render), `apiBase` in `mini-app/config.js` + `API_BASE` in `admin/admin.js` (both need the deployed server URL), run `migration_revoke.sql` on the live DB, `/setdomain` for browser admin login (optional). **Still client-side only (no server record):** daily check-in rewards and web-visit rewards — the admin cannot see or verify them yet; a `/checkin` + `/web-visit` server endpoint is the remaining sync gap. No live credentials exist anywhere in this repo — every secret is a placeholder.
