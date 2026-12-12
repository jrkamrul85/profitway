# ProfitWay — Live Deploy Checklist

Design phase is complete. This is the ordered list for going live on the
server, testing everything live, and switching the Mini App + admin from
demo data to Supabase. **Do NOT deploy from this file alone** — the parent
agent (KIRO) runs the deploy with Kamrul present, because Render + Supabase
need his accounts and clicks.

## 0. What is already live (no action needed)
- [x] Bot @ProfitWayBD_Bot created + verified (id 9134686155) — token in Secure Vault only
- [x] Supabase project ProfitWayBD (`hbsejoxsooridboplkoz`, ap-south-1) — schema + features migration applied
- [x] Gigapub Project ID 6309 in `mini-app/config.js` — real ads load
- [x] GitHub repo jrkamrul85/profitway + Pages live — https://jrkamrul85.github.io/profitway/
- [x] Telegram menu button "Open ProfitWay" attached to the bot
- [x] Admin Telegram ID confirmed: **5058201527** (already in `.env.example`)

## 1. Kamrul must provide (before deploy)
| # | Item | Where it comes from | Status |
|---|---|---|---|
| 1 | TG channel ID + bot made **admin** in the channel | Telegram channel → Administrators → add @ProfitWayBD_Bot | ⏳ NEEDED |
| 2 | OfferWall Project ID | partner.giga.pub → separate OfferWall project (his account; KIRO must NOT log in) | ⏳ NEEDED — OfferWall stays OFF until then |
| 3 | `/setdomain` for the admin page domain | BotFather → `/mybots` → @ProfitWayBD_Bot → Bot Settings → Domain → `jrkamrul85.github.io` | ⏳ NEEDED — only for opening admin in a **browser**; inside Telegram it is not needed |

## 2. Supabase — run the new migration (KIRO, live browser, ~2 min)
- [ ] Supabase SQL Editor → paste `supabase/migration_revoke.sql` → Run
  (adds `task_completions.status` / `revoked_at` + `transactions` ledger —
  required for the channel leave-deduction; safe to re-run)
- [ ] Copy the **service key** (Settings → API) into the server env only —
  never into chat, files, or git

## 3. Deploy the server — Render free tier (KIRO, live browser, ~15 min)
1. [ ] Render.com → New → Web Service → connect GitHub repo `jrkamrul85/profitway`
   - Root directory: `bot/server` (or deploy the repo and set start command `node bot/server/server.js`)
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance: **Free**
2. [ ] Environment variables (Render → Environment) — exact names:
   | Variable | Value / source | Who provides it |
   |---|---|---|
   | `TELEGRAM_BOT_TOKEN` | bot token | **Secure Vault** (stored; never paste in chat/files) |
   | `SUPABASE_URL` | `https://hbsejoxsooridboplkoz.supabase.co` | KIRO (known) |
   | `SUPABASE_SERVICE_KEY` | from Supabase dashboard | **Kamrul** (copies it) / KIRO pastes into Render only |
   | `GIGAPUB_PROJECT_ID` | `6309` | KIRO (known) |
   | `TG_CHANNEL_ID` | numeric channel id, e.g. `-1001234567890` | **Kamrul** (step 1) |
   | `TG_CHANNEL_USERNAME` | `@ProfitWayBD` | KIRO (default) |
   | `ADMIN_TELEGRAM_ID` | `5058201527` | KIRO (confirmed) |
   | `DEMO_MODE` | `0` (NEVER 1 in production) | KIRO |
   | `GIGAPUB_OFFERWALL_SECRET` | from partner.giga.pub | **Kamrul** — only when OfferWall is enabled |
3. [ ] Deploy → copy the HTTPS URL, e.g. `https://profitway-server.onrender.com`
4. [ ] `GET <url>/health` must return `{"ok":true,"app":"ProfitWay",...}`

## 4. Point the Mini App + admin at the server (KIRO, code + push)
- [ ] `mini-app/config.js`: set `apiBase: '<Render URL>'` (leave `''` = demo mode)
- [ ] `admin/admin.js`: set `API_BASE = '<Render URL>'`
- [ ] Bump cache-bust `?v=` in `mini-app/index.html` and `admin/index.html`, push to GitHub, verify live

## 5. Live tests (KIRO + Kamrul, inside Telegram — all must pass)
- [ ] Open @ProfitWayBD_Bot → Mini App loads, balance comes from `/me` (server)
- [ ] Watch an ad → exactly **one** credit of ৳0.06 (check balance before/after; server `ad_events` has exactly one row for that `reward_id`)
- [ ] Double-tap Watch fast / reload mid-ad → no second credit (in-flight lock + `duplicate:true`)
- [ ] Close the ad early / ad fails → **no** reward
- [ ] 50/hour + 200/day limits enforced by the server (429 after the limit)
- [ ] TG task: Verify **without** joining → fails. Join → Verify → ৳1.00 once. Verify again → "Already verified", no second credit
- [ ] Join-request only (request sent, not approved) → Verify fails (status `left`)
- [ ] Leave the channel → admin runs "চ্যানেল লিভ চেক" → ৳1.00 deducted, history shows "− Revoked"
- [ ] Withdraw ৳100 → balance drops once, request appears in admin as Pending; admin Approve → Paid; admin Reject → balance refunded
- [ ] Missions: watch 10 ads → claim ৳0.50 once; claim again same day → "already claimed"
- [ ] Leaderboard shows real weekly ads
- [ ] Admin panel: open as Kamrul (Telegram ID 5058201527) → live users/withdrawals/history load. Open as anyone else → "শুধু অ্যাডমিন ঢুকতে পারবে"
- [ ] Admin changes reward/limits/settings → Mini App reflects them (settings are the single source of truth in Supabase)
- [ ] BD gate: `bd_allowed` OFF → a BD-detected user gets `bd_not_allowed` on ad/withdraw; ON → allowed. VPN use still allowed

## 6. Known remaining gaps (honest list — not blockers for launch)
- **Check-in + web-visit rewards are still client-side only.** There is no
  `/checkin` or `/web-visit` server endpoint yet, so the admin cannot see
  or verify them and a user could grant them to themselves in connected
  mode. Add server endpoints for these before treating the economy as
  fully server-verified.
- **Leave-deduction is best-effort.** Telegram sends no "user left" push,
  so a leave is only caught when the user presses Verify again or the
  admin runs "চ্যানেল লিভ চেক". There is no automatic timer/cron yet.
- **Ad completion is client-reported.** `/ad-reward` trusts the Mini App's
  report that `showGiga()` resolved. For full proof, also verify with
  Gigapub's server-side stats/callback when available.
- **OfferWall hash verification is not wired.** Needs `GIGAPUB_OFFERWALL_SECRET`
  from partner.giga.pub; until then the cap (৳5/action) + idempotency +
  initData gate are the protections. OfferWall stays OFF by default.
- **Country detection is best-effort.** CDN headers first, then stored
  `users.country`; unknown country is not blocked. A BD user on a VPN
  appears as the VPN exit country — accepted by design.
- **No rate limiting on the server itself** (beyond the per-user ad
  limits). Add a reverse-proxy / middleware limit if abuse appears.
- **Phone-OTP login is not implemented** (backup login shows a "coming
  soon" message). Telegram login is the primary path.

## 7. After launch
- [ ] Watch Render logs for the first real users (errors, 401s, duplicates)
- [ ] First withdrawal: Kamrul pays it by hand, marks Paid in admin
- [ ] When OfferWall ID arrives: set it in Admin → OfferWall, enable, test
  one completed action end-to-end before telling users about it
