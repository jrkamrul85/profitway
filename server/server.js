/* ProfitWay server — Node + Express + Supabase
 * Endpoints:
 *   GET  /health
 *   POST /verify-channel   — server-side getChatMember check (TG join task)
 *   POST /task-complete    — server-verified TG channel task: getChatMember
 *                            + record task_completions + credit ৳1.00 once
 *   POST /task-revoke-check — re-check channel membership; if a user left
 *                            after completing the task, deduct the reward
 *                            (best-effort: only catches leaves when run)
 *   POST /ad-reward        — credit ONLY on verified completion, idempotent
 *   POST /withdraw-request — create a pending withdrawal
 *   POST /me               — profile incl. level + country-gate status
 *   POST /missions/status  — today's ads + mission states
 *   POST /missions/claim   — claim a mission bonus once (server-verified)
 *   GET  /leaderboard      — weekly top 10 by ads (read-only)
 *   POST /offerwall-reward — Gigapub OfferWall reward, idempotent + capped
 *   GET|POST /postback     — Gigapub Bot Offerwall (9708) postback,
 *                            sha1-hash verified, idempotent + capped
 *   GET /gigapub/miniapp-postback — Gigapub Mini App (6309) rewarded-ad
 *                            S2S postback, shared-token verified,
 *                            transaction_id dedupe, never double-credits
 *   GET /admin/gigapub-stats — Publisher Statistics API (eCPM/income),
 *                            admin-only, graceful when key not set
 *   GET /admin/analysis — read-only admin analysis JSON (health/users/
 *                            ads/balance/withdrawals/OfferWall/referrals/
 *                            Gigapub/p95/errors), adminAuth only
 *   Bot /admin | /stats | /analysis — same summary in Bangla, ONLY
 *                            ADMIN_TELEGRAM_ID in private chat, else silent
 *   ADMIN (all initData-verified, only ADMIN_TELEGRAM_ID):
 *   GET  /admin/dashboard, /admin/users, /admin/withdrawals, /admin/history,
 *        /admin/notices, /admin/tasks
 *   POST /admin/withdrawals/:id/decide — approve / reject (reject = refund)
 *   POST /admin/users/:id/ban — ban / unban
 *   GET/POST /admin/settings — admin controls
 *   POST /admin/notices, /admin/tasks — create notice / task
 *
 * SECURITY NOTES (read before going live):
 * 1. Never expose SUPABASE_SERVICE_KEY or TELEGRAM_BOT_TOKEN to the client.
 * 2. /ad-reward: Gigapub Mini App has no server callback, so the server
 *    bounds fake claims instead — idempotency key, minimum interval
 *    between credits, hourly/daily limits, and a single-use server-issued
 *    ad-session token aged >= AD_MIN_WATCH_MS (AD_REQUIRE_SESSION_TOKEN=1
 *    after the client sends it). Amount always from admin settings.
 * 3. Validate Telegram initData (HMAC-SHA256 with bot token) on every
 *    user endpoint before trusting telegram_id. verifyInitData() below
 *    implements the HMAC check; user endpoints reject missing/invalid
 *    initData (400/401). * 4. ADMIN AUTH (2026-12-11, live-server prep): every /admin/* endpoint
 *    now verifies Telegram initData with the SAME HMAC as user endpoints
 *    (verifyInitData) and requires the initData user id to equal
 *    ADMIN_TELEGRAM_ID (5058201527). The old spoofable `x-admin-id`
 *    header check is GONE. The admin panel sends initData from either
 *    Telegram WebApp (opened inside Telegram) or the Telegram Login
 *    Widget (opened in a browser — requires /setdomain in BotFather for
 *    the admin page's domain). Anyone else gets 403 + a "only admin"
 *    denied state in the panel. The Telegram ID alone is not a secret;
 *    the HMAC signature is what proves identity, and only Telegram can
 *    produce a valid signature for that user id.
 * 5. COUNTRY GATE (2026-12-11): target users are FOREIGN ONLY. VPN is
 *    ALLOWED (vpn_block is OFF everywhere). bd_allowed (default false)
 *    is the admin toggle: while OFF, users detected in Bangladesh get
 *    'bd_not_allowed' from /ad-reward, /missions/claim,
 *    /offerwall-reward and /withdraw-request. Detection is best-effort
 *    (CDN country headers, then stored user.country); unknown country
 *    is not blocked. A BD user on a VPN appears as the VPN exit country.
 */
'use strict';
const express = require('express');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHANNEL_ID = process.env.TG_CHANNEL_ID || '';
const ADMIN_ID = process.env.ADMIN_TELEGRAM_ID || '';
// Gigapub Bot placement, separate from Mini App project 6309.
// Approved 2026-12-16 as Offerwall-only (Bot ID 9708). Gigapub's Bot
// Integration Guide (screenshot from Kamrul, 2026-12-16) gives the
// Offerwall URL below and an "Open Offers" web_app button; /offers sends
// that button and the /start welcome carries it too. Postback crediting
// (guide tab "3. Postback", provided by Kamrul 2026-12-16) is wired at
// GET|POST /postback below: sha1(userId:projectId:rewardId:amount:SECRET).
// Gigapub panel (2026-12-16) sends GET with macros {userId} {amount}
// {rewardId} {hash} — no {projectId} macro — so projectId defaults to
// 9708 when absent; a present-but-different projectId is still rejected.
// It credits ONLY when GIGAPUB_SECRET_KEY is set on the server (Render
// env, entered by Kamrul himself — never in chat/repo) and the hash
// verifies. Mini App OfferWall 6309 is untouched.
const GIGAPUB_BOT_ID = process.env.GIGAPUB_BOT_ID || '9708';
// AUDIT FIX 2026-12-28: bot (9708) and Mini App (6309) secrets are SEPARATE
// placements. GIGAPUB_OFFERWALL_SECRET is the Mini App 6309 secret (per
// .env.example) and must never double as the bot postback secret, or vice
// versa. If the 9708 secret was stored under GIGAPUB_OFFERWALL_SECRET in
// Render, rename it to GIGAPUB_SECRET_KEY or /postback will answer 503.
const GIGAPUB_SECRET_KEY = process.env.GIGAPUB_SECRET_KEY || '';
const GIGAPUB_MINIAPP_SECRET = process.env.GIGAPUB_MINIAPP_SECRET_KEY || process.env.GIGAPUB_OFFERWALL_SECRET || '';
const GIGAPUB_MINIAPP_PROJECT_ID = process.env.GIGAPUB_PROJECT_ID || '6309';
// GIGAPUB TOOLS (2026-12-29, Kamrul screenshots): Developer -> Tools in the
// Publisher cabinet. (a) Mini Apps Postback (S2S) for Pikzo #6309 sends a
// GET with {user_id} {transaction_id} {show_tag} when a rewarded ad
// finishes — NO hash/signature macro exists, so the URL Kamrul pastes
// carries our own shared token (?key=...) and the server requires the
// same value in GIGAPUB_POSTBACK_TOKEN (Render env, Kamrul sets both —
// the token never travels through chat/repo). (b) Publisher Statistics
// API: Bearer key + x-partner-id headers; key lives ONLY in Render env
// GIGAPUB_STATS_API_KEY (Kamrul pastes it there from the panel).
const GIGAPUB_POSTBACK_TOKEN = process.env.GIGAPUB_POSTBACK_TOKEN || '';
const GIGAPUB_STATS_API_KEY = process.env.GIGAPUB_STATS_API_KEY || '';
const GIGAPUB_PARTNER_ID = process.env.GIGAPUB_PARTNER_ID || '1216';
// Telegram webhook secret (setWebhook secret_token). When set, every
// /telegram-webhook call must carry it in x-telegram-bot-api-secret-token.
const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';
// Ad anti-fake tuning (env-overridable, safe defaults).
const AD_MIN_INTERVAL_MS = Math.max(1000, Number(process.env.AD_REWARD_MIN_INTERVAL_MS || 3000));
const AD_MIN_WATCH_MS = Math.max(1000, Number(process.env.AD_MIN_WATCH_MS || 3000));
const AD_REQUIRE_SESSION_TOKEN = process.env.AD_REQUIRE_SESSION_TOKEN === '1';
const GIGAPUB_BOT_OFFERWALL_URL = process.env.GIGAPUB_BOT_OFFERWALL_URL || ('https://wall.giga.pub/app/' + GIGAPUB_BOT_ID);

// PRODUCTION-32 (2026-12-29) #16: every outbound call gets a timeout so a
// hung Telegram/Supabase request can never hang a user request forever.
function fetchWithTimeout(url, opts, ms) {
  const o = Object.assign({}, opts || {});
  if (!o.signal && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
    o.signal = AbortSignal.timeout(ms || 8000);
  }
  return fetch(url, o);
}
const supabase = createClient(
  process.env.SUPABASE_URL || 'https://placeholder.supabase.co',
  process.env.SUPABASE_SERVICE_KEY || 'placeholder-service-key',
  { global: { fetch: (url, opts) => fetchWithTimeout(url, opts, 10000) } }
);

const app = express();
// 8mb so a broadcast image (max 5MB binary ≈ 6.7MB base64) fits in JSON.
app.use(express.json({ limit: '8mb' }));
// CORS — the Mini App (jrkamrul85.github.io) and admin panel call this API
// cross-origin from the browser; without these headers every fetch fails
// with "Server unreachable" in the client.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-telegram-init-data, x-admin-session');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
// AUDIT FIX 2026-12-28: trust exactly ONE proxy hop (Render). `true` trusted
// the whole x-forwarded-for chain, so any client could spoof its IP/country
// by sending its own x-forwarded-for header.
app.set('trust proxy', 1);
app.disable('x-powered-by');
// PRODUCTION-32 (2026-12-29) #9/#15/#20: generous per-IP rate limit (carrier
// NAT means many real users share one IP, so the ceiling is high; it only
// stops abuse loops), structured JSON logs for slow/failed requests, and an
// in-memory p95 ring buffer surfaced on /health. Zero-cost, no Redis.
const pwRate = new Map(); // ip -> { start, count }
const pwDurations = []; // last 500 request durations (ms)
const pwErrors = []; // last 50 5xx {t,method,path,status} — admin analysis only, no bodies/secrets
let pwErrorTotal = 0;
function pwLog(lvl, msg, fields) {
  console.log(JSON.stringify(Object.assign({ t: new Date().toISOString(), lvl, msg }, fields || {})));
}
function pwP95() {
  if (!pwDurations.length) return null;
  const sorted = pwDurations.slice().sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]);
}
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  const started = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - started;
    pwDurations.push(ms);
    if (pwDurations.length > 500) pwDurations.shift();
    if (res.statusCode >= 500) { pwErrorTotal++; pwErrors.push({ t: new Date().toISOString(), method: req.method, path: req.path, status: res.statusCode }); if (pwErrors.length > 50) pwErrors.shift(); }
    if (res.statusCode >= 500 || ms >= 1500) {
      console.log(JSON.stringify({ t: new Date().toISOString(), lvl: res.statusCode >= 500 ? 'error' : 'warn', msg: 'http', method: req.method, path: req.path, status: res.statusCode, ms }));
    }
  });
  if (req.path === '/ping' || req.path === '/health') return next();
  const ip = String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
  const now = Date.now();
  let bucket = pwRate.get(ip);
  if (!bucket || now - bucket.start >= 60000) { bucket = { start: now, count: 0 }; pwRate.set(ip, bucket); }
  bucket.count++;
  if (pwRate.size > 10000) pwRate.clear();
  res.setHeader('X-RateLimit-Limit', '900');
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, 900 - bucket.count)));
  if (bucket.count > 900) return res.status(429).json({ ok: false, error: 'too many requests — slow down' });
  next();
});

// ---- Telegram initData validation (HMAC-SHA256, per Telegram docs) ----
// No demo/bypass mode: auth checks always run (removed 2026-12-16 audit).

// Validate Telegram Web App initData (query-string format, e.g.
// "auth_date=...&query_id=...&user={...}&hash=...").
// secret key = SHA256(bot token); data_check_string = all params except
// hash, sorted by key, joined with "\n" as "key=value" lines; the HMAC-
// SHA256 hex of that string (with the secret key) must equal the hash param.
// Comparison is timing-safe. Returns false when initData or BOT_TOKEN is
// missing, the hash is absent/malformed, or the HMAC does not match.
function verifyInitData(initData) {
  if (!initData || typeof initData !== 'string' || !BOT_TOKEN) return false;
  let params;
  try {
    params = new URLSearchParams(initData);
  } catch (e) {
    return false;
  }
  const hash = params.get('hash');
  if (!hash) return false;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 7 * 24 * 3600) return false;
  params.delete('hash');
  // NOTE: the `signature` field STAYS in the data-check string — verified
  // live 2026-12-12 (match_with_signature=true, without=false).
  const pairs = [];
  for (const [key, value] of params) pairs.push(key + '=' + value);
  pairs.sort();
  const dataCheckString = pairs.join('\n');
  // Mini App initData: secret = HMAC_SHA256(key="WebAppData", msg=bot token).
  // Login Widget data: secret = SHA256(bot token). Try both so the Mini App
  // and the browser admin login both verify.
  const secrets = [
    crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest(),
    crypto.createHash('sha256').update(BOT_TOKEN).digest()
  ];
  const b = Buffer.from(hash.toLowerCase(), 'utf8');
  for (const secretKey of secrets) {
    const hmac = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    const a = Buffer.from(hmac, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

// Parse the Telegram user id embedded in a validated initData string.
// Returns the numeric id, or null if absent/unparseable.
function initDataUserId(initData) {
  try {
    const params = new URLSearchParams(initData);
    // Mini App initData carries a `user` JSON field; the Telegram Login
    // Widget (browser admin login) carries a flat `id` field instead.
    const user = JSON.parse(params.get('user') || 'null');
    if (user && typeof user.id === 'number') return user.id;
    const flatId = params.get('id');
    return flatId && /^\d+$/.test(flatId) ? Number(flatId) : null;
  } catch (e) {
    return null;
  }
}

// Gate for user endpoints. Returns null when the request is authorised,
// otherwise { status, error } describing the rejection. Also rejects when
// the initData user id does not match the telegram_id in the body, so one
// user's initData cannot be replayed for another user.
function initDataError(req, telegramId) {
  const initData = req.body && req.body.initData;
  if (!initData) return { status: 400, error: 'initData required' };
  if (!verifyInitData(initData)) return { status: 401, error: 'invalid initData' };
  const initUserId = initDataUserId(initData);
  if (initUserId !== null && telegramId !== undefined && String(initUserId) !== String(telegramId)) {
    return { status: 401, error: 'initData user does not match telegram_id' };
  }
  return null;
}
function isUniqueViolation(err) {
  return !!err && (err.code === '23505' || /duplicate key/i.test(String(err.message || '')));
}
// ---- AUDIT FIX 2026-12-28: atomic balance changes ----
// Every balance change goes through adjustBalance(): first the Postgres RPC
// pw_adjust_balance (supabase/migration_atomic_balance.sql — one atomic
// UPDATE ... SET balance = balance + delta, optional total_ads /
// referral_earned deltas, optional minimum-result guard). Until that
// migration runs, falls back to compare-and-swap: conditional UPDATE on the
// exact old balance with retry, so concurrent credits/deducts can never
// lose or double-apply a change. Returns { ok, balance, total_ads,
// referral_earned } or { ok:false, error:'insufficient balance'|'...' }.
// opts: { decimals=2, floorZero, requireSufficient, totalAdsDelta,
//         referralDelta, touchLastSeen }
let pwRpcAvailable = null; // null=untried, true/false cached after first try
function roundTo(v, d) { const f = Math.pow(10, d); return Math.round(v * f) / f; }
async function adjustBalance(telegramId, delta, opts) {
  opts = opts || {};
  const decimals = opts.decimals != null ? opts.decimals : 2;
  delta = roundTo(Number(delta) || 0, Math.max(decimals, 4));
  if (pwRpcAvailable !== false && !opts.floorZero) {
    try {
      const r = await supabase.rpc('pw_adjust_balance', {
        p_telegram_id: telegramId, p_delta: delta,
        p_total_ads_delta: opts.totalAdsDelta || 0,
        p_referral_delta: opts.referralDelta || 0,
        p_min_result: opts.requireSufficient ? 0 : null
      });
      if (!r.error) {
        pwRpcAvailable = true;
        const row = Array.isArray(r.data) ? r.data[0] : r.data;
        if (!row) return { ok: false, error: opts.requireSufficient ? 'insufficient balance' : 'user not found' };
        if (opts.touchLastSeen) supabase.from('users').update({ last_seen_at: new Date().toISOString() }).eq('telegram_id', telegramId).then(function(){}, function(){});
        return { ok: true, balance: roundTo(Number(row.balance), decimals), total_ads: row.total_ads, referral_earned: Number(row.referral_earned || 0) };
      }
      if (/function|schema cache|does not exist/i.test(r.error.message || '')) pwRpcAvailable = false;
      else return { ok: false, error: r.error.message };
    } catch (e) { pwRpcAvailable = false; }
  }
  // CAS fallback (also used for floorZero, where delta depends on balance).
  for (let attempt = 0; attempt < 10; attempt++) {
    const q = await supabase.from('users')
      .select('balance, total_ads, referral_earned').eq('telegram_id', telegramId).single();
    if (!q.data) return { ok: false, error: 'user not found' };
    const oldBal = Number(q.data.balance || 0);
    let applied = delta;
    if (opts.floorZero && oldBal + applied < 0) applied = -oldBal;
    const newBal = roundTo(oldBal + applied, decimals);
    if (opts.requireSufficient && newBal < 0) return { ok: false, error: 'insufficient balance', balance: oldBal };
    const patch = { balance: newBal };
    if (opts.totalAdsDelta) patch.total_ads = (q.data.total_ads || 0) + opts.totalAdsDelta;
    if (opts.referralDelta) patch.referral_earned = roundTo(Number(q.data.referral_earned || 0) + opts.referralDelta, 4);
    if (opts.touchLastSeen) patch.last_seen_at = new Date().toISOString();
    const upd = await supabase.from('users').update(patch)
      .eq('telegram_id', telegramId).eq('balance', q.data.balance)
      .select('balance, total_ads, referral_earned');
    if (upd.error) return { ok: false, error: upd.error.message };
    if (upd.data && upd.data.length) {
      return { ok: true, balance: Number(upd.data[0].balance), total_ads: upd.data[0].total_ads, referral_earned: Number(upd.data[0].referral_earned || 0) };
    }
    // Balance changed under us — re-read and retry (never overwrite blindly).
  }
  return { ok: false, error: 'balance update conflict — retry' };
}

// ---- AUDIT FIX 2026-12-28: one-device-one-account enforcement ----
// users.device_id exists in the schema. The client must send a persistent
// device_id (body.device_id or x-device-id header); until it does, this is
// dormant (no device_id = nothing to enforce, never blocks). When sent and
// the toggle is ON: first account binds the device; a DIFFERENT account on
// the same device is refused earning; the same account on a new device
// re-binds (phone change must not lock the owner out).
function requestDeviceId(req) {
  const raw = (req.body && req.body.device_id) || req.headers['x-device-id'] || '';
  const d = String(raw).trim();
  return /^[A-Za-z0-9._-]{8,128}$/.test(d) ? d : null;
}
async function deviceBlocked(req, user, settings) {
  if (!settings || !settings.one_device_one_account || !user) return false;
  const deviceId = requestDeviceId(req);
  if (!deviceId) return false;
  if (user.device_id === deviceId) return false;
  const other = await supabase.from('users').select('telegram_id')
    .eq('device_id', deviceId).neq('telegram_id', user.telegram_id).limit(1);
  if (other.data && other.data.length) return true;
  // Bind / re-bind this account to the device (best-effort).
  const upd = await supabase.from('users').update({ device_id: deviceId })
    .eq('telegram_id', user.telegram_id);
  if (!upd.error) user.device_id = deviceId;
  return false;
}

// ---- AUDIT FIX 2026-12-28: server-issued ad session tokens ----
// POST /ad-session (initData-verified) issues an HMAC token when the ad
// STARTS; /ad-reward verifies signature, user, minimum watch time, expiry
// and single use. An API-only script can no longer claim instantly in a
// loop: each credit needs a fresh token aged >= AD_MIN_WATCH_MS, plus the
// server-side minimum interval between credits. Legacy clients that send
// no token still work (interval + limits enforced) until
// AD_REQUIRE_SESSION_TOKEN=1 is set after the client update ships.
const usedAdNonces = new Map(); // nonce -> exp
function adTokenSecret() { return crypto.createHash('sha256').update('pw-ad-session:' + BOT_TOKEN).digest(); }
function makeAdToken(telegramId) {
  const payload = Buffer.from(JSON.stringify({
    sub: String(telegramId), iat: Date.now(), nonce: crypto.randomBytes(12).toString('hex')
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', adTokenSecret()).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyAdToken(token, telegramId) {
  if (!token || typeof token !== 'string' || !BOT_TOKEN) return { ok: false, error: 'ad_token required' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, error: 'invalid ad_token' };
  const expect = crypto.createHmac('sha256', adTokenSecret()).update(parts[0]).digest('base64url');
  const a = Buffer.from(parts[1]), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, error: 'invalid ad_token' };
  let j;
  try { j = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); } catch (e) { return { ok: false, error: 'invalid ad_token' }; }
  if (String(j.sub) !== String(telegramId)) return { ok: false, error: 'ad_token user mismatch' };
  const age = Date.now() - Number(j.iat || 0);
  if (age < AD_MIN_WATCH_MS) return { ok: false, error: 'ad not watched long enough', retry_after_ms: AD_MIN_WATCH_MS - age };
  if (age > 10 * 60 * 1000) return { ok: false, error: 'ad_token expired' };
  if (usedAdNonces.has(j.nonce)) return { ok: false, error: 'ad_token already used' };
  usedAdNonces.set(j.nonce, Date.now() + 10 * 60 * 1000);
  if (usedAdNonces.size > 10000) {
    const now = Date.now();
    for (const [k, exp] of usedAdNonces) if (exp < now) usedAdNonces.delete(k);
  }
  return { ok: true, iat: Number(j.iat || 0) };
}


// ---- Admin auth: Telegram initData HMAC + user id must equal ADMIN_ID ----
// initData arrives as req.body.initData (POST) or the
// `x-telegram-init-data` header (GET, or POST from the admin panel).
// The same verifyInitData() HMAC check is used as for user endpoints, so
// only Telegram can produce a valid signature for that user id. The old
// `x-admin-id` header check was spoofable by anyone who knew the id and
// is deliberately NOT accepted anymore.
// ---- Admin login code (bot-delivered one-time code) ----
// Telegram OAuth remembers the last browser account, which locked the
// admin out when a wrong account was picked. Instead: the server sends
// a 6-digit code ONLY to ADMIN_ID's Telegram chat via the bot; entering
// it here proves admin identity. Code: 5 min expiry, max 5 attempts,
// stored hashed, request rate-limited. The last few codes stay valid
// until expiry (fix 2026-12-28): a single active code meant any
// overlapping/retried request silently invalidated the code the admin
// was about to enter, so fresh codes were rejected as "ভুল কোড".
let adminLoginCodes = []; // [{ hash, exp, attempts, lastRequest }]
let adminLoginLastRequest = 0;
function adminSessionSecret() { return crypto.createHash('sha256').update('pw-admin-session:' + BOT_TOKEN).digest(); }
function makeAdminSession() {
  const payload = Buffer.from(JSON.stringify({ sub: String(ADMIN_ID), exp: Math.floor(Date.now()/1000) + 7*24*3600 })).toString('base64url');
  const sig = crypto.createHmac('sha256', adminSessionSecret()).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyAdminSession(token) {
  if (!token || typeof token !== 'string' || !BOT_TOKEN || !ADMIN_ID) return false;
  const parts = token.split('.'); if (parts.length !== 2) return false;
  const expect = crypto.createHmac('sha256', adminSessionSecret()).update(parts[0]).digest('base64url');
  const a = Buffer.from(parts[1]), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const j = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    return String(j.sub) === String(ADMIN_ID) && j.exp > Math.floor(Date.now()/1000);
  } catch (e) { return false; }
}
function adminAuth(req) {
  if (verifyAdminSession(req.headers['x-admin-session'] || '')) return null;
  const initData = (req.body && req.body.initData) || req.headers['x-telegram-init-data'] || '';
  if (!initData) return { status: 401, error: 'admin login required' };
  if (!verifyInitData(initData)) return { status: 401, error: 'invalid initData' };
  const adminUserId = initDataUserId(initData);
  if (!ADMIN_ID || adminUserId === null || String(adminUserId) !== String(ADMIN_ID)) {
    return { status: 403, error: 'admin only' };
  }
  return null;
}
app.post('/admin/login/request', async (req, res) => {
  if (!BOT_TOKEN || !ADMIN_ID) return res.status(500).json({ error: 'server not configured' });
  const now = Date.now();
  if (now - adminLoginLastRequest < 30000) return res.status(429).json({ error: 'একটু অপেক্ষা করুন' });
  const code = String(crypto.randomInt(100000, 1000000));
  adminLoginLastRequest = now;
  adminLoginCodes = adminLoginCodes.filter(c => c.exp > now).slice(-2);
  adminLoginCodes.push({ hash: crypto.createHash('sha256').update(code + ':' + BOT_TOKEN).digest('hex'), exp: now + 5*60*1000, attempts: 0, lastRequest: now });
  try {
    const r = await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: ADMIN_ID, text: '🔐 ProfitWay Admin লগইন কোড: ' + code + '\n\n৫ মিনিটের মধ্যে অ্যাডমিন পেজে বসান। আপনি না চাইলে ignore করুন।' })
    });
    const j = await r.json();
    if (!j.ok) return res.status(502).json({ error: 'কোড পাঠানো যায়নি' });
  } catch (e) { return res.status(502).json({ error: 'কোড পাঠানো যায়নি' }); }
  res.json({ ok: true });
});
app.post('/admin/login/verify', (req, res) => {
  const code = String((req.body && req.body.code) || '').trim();
  const now = Date.now();
  adminLoginCodes = adminLoginCodes.filter(c => c.exp > now);
  if (!adminLoginCodes.length) return res.status(401).json({ error: 'কোডের মেয়াদ শেষ — নতুন কোড নিন' });
  const hash = crypto.createHash('sha256').update(code + ':' + BOT_TOKEN).digest('hex');
  const a = Buffer.from(hash);
  const match = adminLoginCodes.find(c => { const b = Buffer.from(c.hash); return a.length === b.length && crypto.timingSafeEqual(a, b); });
  if (!match) {
    for (const c of adminLoginCodes) c.attempts++;
    adminLoginCodes = adminLoginCodes.filter(c => c.attempts < 5);
    return res.status(401).json({ error: 'ভুল কোড' });
  }
  adminLoginCodes = []; // one successful login consumes every active code
  res.json({ ok: true, session: makeAdminSession() });
});
// ---- Telegram Bot API: getChatMember ----
// Returns { ok, status } where status is one of member/administrator/
// creator/left/kicked/restricted. A user who only SENT a join request to
// a private channel is NOT a member: getChatMember reports them as
// "left", so they fail the member/administrator/creator check below.
async function tgGetChatMember(chatId, userId) {
  if (!BOT_TOKEN) return { ok: false, status: 'error', detail: 'BOT_TOKEN not configured' };
  try {
    const url = 'https://api.telegram.org/bot' + BOT_TOKEN + '/getChatMember?chat_id=' + encodeURIComponent(chatId) + '&user_id=' + encodeURIComponent(userId);
    const r = await fetchWithTimeout(url, {}, 8000);
    const j = await r.json();
    if (!j.ok) return { ok: false, status: 'error', detail: j.description || 'getChatMember failed' };
    return { ok: true, status: j.result && j.result.status };
  } catch (e) {
    return { ok: false, status: 'error', detail: String(e && e.message || e) };
  }
}
function isMemberStatus(status) {
  return ['member', 'administrator', 'creator'].includes(status);
}

// ---- Levels (badge + name only, NO extra payout) ----
// Thresholds are total ads watched (lifetime). Level is derived, never stored.
const LEVEL_THRESHOLDS = [
  { level: 1, minAds: 0, name: 'Newcomer' },
  { level: 2, minAds: 100, name: 'Bronze' },
  { level: 3, minAds: 500, name: 'Silver' },
  { level: 4, minAds: 1500, name: 'Gold' },
  { level: 5, minAds: 5000, name: 'Diamond' }
];
function levelFor(totalAds) {
  let cur = LEVEL_THRESHOLDS[0];
  for (const t of LEVEL_THRESHOLDS) if ((totalAds || 0) >= t.minAds) cur = t;
  return cur;
}

// ---- Country gate (foreign-only by default; VPN allowed) ----
// Target users are FOREIGN ONLY. bd_allowed (admin toggle, default false):
// while OFF, users detected in Bangladesh cannot earn/withdraw; when the
// admin turns it ON, they can. vpn_block is OFF — VPN use is allowed.
// Detection is best-effort: CDN/proxy country headers first, then the
// stored user.country. If the country is unknown we do NOT block (fail
// open); the admin can ban individual accounts instead. NOTE: because VPN
// is allowed, a BD user on a VPN appears as their VPN exit country and
// passes the gate — that is accepted by design, not a bug.
function detectCountry(req) {
  // AUDIT FIX 2026-12-28: cf-ipcountry / x-vercel-ip-country / x-country are
  // plain request headers on Render (nothing strips them), so trusting them
  // let any client claim any country. Only trust cf-ipcountry when the
  // operator confirms Cloudflare is really in front (TRUST_CF_COUNTRY=1).
  if (process.env.TRUST_CF_COUNTRY !== '1') return null;
  const c = (req.headers || {})['cf-ipcountry'] || '';
  return (typeof c === 'string' && /^[A-Za-z]{2}$/.test(c) && c.toUpperCase() !== 'XX')
    ? c.toUpperCase() : null;
}
function clientIp(req) {
  // With trust proxy = 1, Express resolves req.ip from the rightmost
  // x-forwarded-for hop added by Render; client-supplied hops are ignored.
  let ip = (req && req.ip) || (req && req.socket && req.socket.remoteAddress) || '';
  ip = String(ip).replace(/^::ffff:/, '').trim();
  if (!ip || ip === '::1' || /^127\./.test(ip) || /^10\./.test(ip) ||
      /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return null;
  return ip;
}
// Render sends no country header, so resolve the CURRENT request IP via a
// free lookup (cached). VPN users must pass: gate on where they are NOW,
// never on a stale stored country from an earlier session.
const countryCache = new Map(); // ip -> { c, exp }
async function currentCountry(req) {
  const fromHeader = detectCountry(req);
  if (fromHeader) return fromHeader;
  const ip = clientIp(req);
  if (!ip) return null;
  const hit = countryCache.get(ip);
  if (hit && hit.exp > Date.now()) return hit.c;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(function () { ctrl.abort(); }, 2500);
    // AUDIT FIX 2026-12-28: HTTPS lookup (was plain-HTTP ip-api, MITM-able).
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip) + '?fields=success,country_code', { signal: ctrl.signal });
    clearTimeout(t);
    const j = await r.json();
    const c = j && j.success !== false && j.country_code ? String(j.country_code).toUpperCase() : null;
    countryCache.set(ip, { c, exp: Date.now() + (c ? 6 * 3600e3 : 5 * 60e3) });
    if (countryCache.size > 5000) countryCache.clear();
    return c;
  } catch (e) {
    return null;
  }
}
// Per-event country (2026-12-14): stamp the country resolved from THIS
// credit request onto the reward/ledger row, so admin History shows where
// each reward was earned (fine/refund per country later) instead of only
// users.country (last visit). country_source: 'event' | 'user_fallback'
// (stored user country, approximate) | 'unknown'. If migration_event_country
// has not run yet, retry without the columns so credits never break.
async function eventCountry(req, user) {
  const c = req ? await currentCountry(req) : null;
  if (c) return { country: c, country_source: 'event' };
  if (user && user.country) return { country: user.country, country_source: 'user_fallback' };
  return { country: null, country_source: 'unknown' };
}
async function insertEvent(table, row, req, user, opts) {
  const ec = (opts && opts.country) ? opts.country : await eventCountry(req, user);
  async function run(r) {
    let q = supabase.from(table).insert(r);
    if (opts && opts.select) q = q.select();
    if (opts && opts.single) q = q.single();
    return q;
  }
  let res = await run({ ...row, ...ec });
  if (res.error && /country/.test(res.error.message || '')) res = await run(row);
  return res;
}
async function countryBlocked(user, settings, req) {
  // Inside the 10:00-18:00 window bd_allowed is effectively true (BD users
  // work directly, no VPN/IP needed) and this returns false immediately.
  if (settings && settings.bd_allowed) return false;
  const country = await currentCountry(req);
  if (country) {
    if (user && user.country !== country) {
      supabase.from('users').update({ country }).eq('telegram_id', user.telegram_id).then(function () {}, function () {});
    }
    return country === 'BD';
  }
  if (user && user.country) return user.country === 'BD';
  // AUDIT FIX 2026-12-28: unknown country is NOT allowed to earn while the
  // BD gate is on (fail closed). This only bites when bd_allowed is false;
  // in the normal work window BD is allowed anyway.
  return true;
}
// All daily/hourly buckets use Asia/Dhaka calendar time (UTC+6, no DST),
// matching what the Mini App shows ("আজ বাকি" resets at Dhaka midnight).
// Previously /ad-reward used a rolling 24h window while the app showed a
// calendar day, so a user who hit 200 yesterday saw "0 today / 200 left"
// yet was refused with "daily limit reached" until 24h had passed.
const DHAKA_OFFSET_MS = 6 * 3600 * 1000;
function dhakaDayStart(now = Date.now()) {
  const d = new Date(now + DHAKA_OFFSET_MS);
  d.setUTCHours(0, 0, 0, 0);
  return new Date(d.getTime() - DHAKA_OFFSET_MS).toISOString();
}
function dhakaHourStart(now = Date.now()) {
  const d = new Date(now + DHAKA_OFFSET_MS);
  d.setUTCMinutes(0, 0, 0);
  return new Date(d.getTime() - DHAKA_OFFSET_MS).toISOString();
}
function dhakaDateString(now = Date.now()) {
  return new Date(now + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}
function utcDayStart() { return dhakaDayStart(); }

// Daily missions — defined once, shared by status + claim. Bonus values
// come from settings so the admin can lower them without a code change.
function missionDefs(settings) {
  return [
    { key: 'm10', ads: 10, bonus: Number(settings.mission_bonus_10 ?? 0.50), label: 'Watch 10 ads' },
    { key: 'm50', ads: 50, bonus: Number(settings.mission_bonus_50 ?? 1.00), label: 'Watch 50 ads' },
    { key: 'm100', ads: 100, bonus: Number(settings.mission_bonus_100 ?? 2.00), label: 'Watch 100 ads' }
  ];
}

app.get('/ping', (req, res) => res.json({ ok: true }));
app.get('/health', (req, res) => res.json({ ok: true, app: 'ProfitWay', version: 'work-hours-setting-2026-12-30-1', time: new Date().toISOString(), uptime_s: Math.round(process.uptime()), p95_ms: pwP95(), p95_samples: pwDurations.length }));
// Diagnostic: does the configured bot token actually work with Telegram?
// Reports only ok + bot username, never the token.
app.get('/health/bot', async (req, res) => {
  try {
    const r = await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/getMe', {}, 8000);
    const j = await r.json();
    res.json({ ok: !!j.ok, username: j.ok ? j.result.username : null, error: j.ok ? null : (j.description || 'unknown') });
  } catch (e) {
    res.json({ ok: false, username: null, error: String(e && e.message || e) });
  }
});

// ---- helpers ----
// 30s in-memory cache for public reads (settings/tasks/notice); admin
// saves invalidate it so changes still sync immediately.
const pubCache = {};
function pubCached(k){const c=pubCache[k];return c&&Date.now()-c.at<30000?c.val:null;}
function pubStore(k,v){pubCache[k]={val:v,at:Date.now()};}
function pubInvalidate(){for(const k in pubCache)delete pubCache[k];settingsCache=null;}
// ---- Maintenance mode (Kamrul, 2026-12-22) ----
// Turned OFF late 2026-12-22, ON again by Kamrul 2026-12-23 15:36
// Dhaka (auto-resume 2026-12-24 11:00 Dhaka). Default ON in code;
// DB columns still pending (supabase/migration_maintenance.sql, run
// only with Kamrul's approval). Once migrated, the DB value wins and
// the admin panel toggle controls it.
const MAINTENANCE_MESSAGE = '🛠️ ProfitWay এখন Maintenance Mode-এ আছে। সকাল ১০টা থেকে সন্ধ্যা ৬টা পর্যন্ত কাজ চালু থাকে — এই সময়ের বাইরে সবার জন্য কাজ বন্ধ। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে। সকাল ১০টায় আবার কাজ চালু হবে ইনশাআল্লাহ। ধৈর্য ধরার জন্য ধন্যবাদ।';
// ---- Regular work window (Kamrul, 2026-12-27 19:20 Dhaka) ----
// Every day 10:00-18:00 Asia/Dhaka work is OPEN for everyone; outside
// that window FULL maintenance blocks everybody (BD, VPN, any IP).
// Server enforces it itself, so no daily admin action/code is needed.
// Extension only on Kamrul's word: admin sets work_override_until
// (ISO timestamp) to keep work open past 18:00 until that moment.
// Manual maintenance_mode=true in DB still closes work at any hour.
function dhakaHourNow(nowMs) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', hour12: false }).formatToParts(new Date(nowMs || Date.now()));
  const h = parts.find(x => x.type === 'hour');
  return h ? Number(h.value) % 24 : 0;
}
// ---- Admin-set work hours (Kamrul, 2026-12-30) ----
// settings.work_start_time / work_end_time ('HH:MM', Asia/Dhaka).
// Both empty/null = work runs 24 hours. Columns absent (migration not
// run yet) = defaults 10:00-18:00, exactly the previous behaviour.
// Start after end (e.g. 20:00-02:00) means an overnight window.
function parseWorkTime(v) {
  if (typeof v !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function workWindow(settings) {
  const s = settings || {};
  const startRaw = s.work_start_time === undefined ? '10:00' : s.work_start_time;
  const endRaw = s.work_end_time === undefined ? '18:00' : s.work_end_time;
  const start = parseWorkTime(startRaw), end = parseWorkTime(endRaw);
  if (start === null || end === null || start === end) return { allDay: true, start: null, end: null, label: '24 ঘণ্টা' };
  return { allDay: false, start, end, label: String(startRaw).trim() + '-' + String(endRaw).trim() + ' Asia/Dhaka' };
}
function dhakaMinutesNow(nowMs) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(nowMs || Date.now()));
  const g = t => Number(parts.find(x => x.type === t).value);
  return (g('hour') % 24) * 60 + g('minute');
}
function workWindowOpen(settings, nowMs) {
  const now = nowMs || Date.now();
  const until = settings && settings.work_override_until ? Date.parse(settings.work_override_until) : NaN;
  if (isFinite(until) && until > now) return true;
  const w = workWindow(settings);
  if (w.allDay) return true;
  const m = dhakaMinutesNow(now);
  return w.start < w.end ? (m >= w.start && m < w.end) : (m >= w.start || m < w.end);
}
function nextWorkStart(settings, nowMs) {
  // Next moment the configured window opens (Dhaka). Null if 24 hours.
  const w = workWindow(settings);
  if (w.allDay) return null;
  const now = nowMs || Date.now();
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(new Date(now));
  const g = t => Number(parts.find(x => x.type === t).value);
  // Dhaka = UTC+6, so Dhaka HH:MM = UTC (HH-6):MM same Dhaka calendar day.
  let t = Date.UTC(g('year'), g('month') - 1, g('day'), Math.floor(w.start / 60) - 6, w.start % 60, 0);
  if (t <= now) t += 24 * 60 * 60 * 1000;
  return new Date(t).toISOString();
}
function nextDhaka10am(nowMs) { return nextWorkStart({ work_start_time: '10:00', work_end_time: '18:00' }, nowMs); }
function maintenanceMessageFor(settings) {
  const w = workWindow(settings);
  if (w.allDay) return '🛠️ ProfitWay এখন Maintenance Mode-এ আছে। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে। শীঘ্রই আবার কাজ চালু হবে ইনশাআল্লাহ। ধৈর্য ধরার জন্য ধন্যবাদ।';
  return '🛠️ ProfitWay এখন Maintenance Mode-এ আছে। প্রতিদিন ' + w.label.replace(' Asia/Dhaka', '') + ' পর্যন্ত কাজ চালু থাকে — এই সময়ের বাইরে সবার জন্য কাজ বন্ধ। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে। ধৈর্য ধরার জন্য ধন্যবাদ।';
}
function effectiveSettings(raw) {
  const st = Object.assign({}, raw);
  // AUDIT FIX 2026-12-28: vpn_block has no enforcement source (no VPN/IP
  // intel provider; VPN use is allowed by rule) — report it OFF with an
  // explicit enforced flag instead of a toggle that silently does nothing.
  st.vpn_block = false;
  st.vpn_block_enforced = false;
  st.one_device_enforced = !!raw.one_device_one_account;
  st.maintenance_manual = !!raw.maintenance_mode;
  const open = workWindowOpen(st);
  st.work_window_open = open;
  st.work_hours = workWindow(st).label;
  if (open && !st.maintenance_mode) {
    // Inside the window BD users work directly, no VPN/IP needed.
    st.bd_allowed = true;
  }
  if (!open) {
    st.maintenance_mode = true;
    st.maintenance_message = maintenanceMessageFor(st);
  } else if (st.maintenance_mode && !st.maintenance_message) {
    st.maintenance_message = maintenanceMessageFor(st);
  }
  st.maintenance_effective = !!st.maintenance_mode;
  return st;
}
function maintenanceBlock(settings, res) {
  if (settings && settings.maintenance_mode) {
    res.status(503).json({ ok: false, credited: false, maintenance: true, error: settings.maintenance_message || MAINTENANCE_MESSAGE });
    return true;
  }
  return false;
}
const SETTINGS_DEFAULTS = {
  maintenance_mode: false, maintenance_message: MAINTENANCE_MESSAGE,
  work_start_time: '10:00', work_end_time: '18:00',
  offerwall_user_share_percent: 100, offerwall_unit_verified: true, offerwall_manual_approval: false,
  web_visit_reward: 0.30, channel_task_reward: 1.00,
  checkin_rewards: '0.5,0.5,0.5,1,1,1.5,2',
  withdraw_fee_percent: 0, withdraw_presets: '100,200,500',
  earn_notice: '📌 গুরুত্বপূর্ণ নোটিশ:\n১) প্রতি ১০টি অ্যাড দেখার পর অবশ্যই একটি অ্যাডে ক্লিক করে রেজিস্ট্রেশন সম্পন্ন করবেন।\n২) অ্যাপ ইনস্টল করতে বললে অ্যাপটি ইনস্টল করবেন।\n৩) রেজিস্ট্রেশন/ইনস্টল শেষে স্ক্রিনশটটি অ্যাডমিনের ইনবক্সে পাঠিয়ে দেবেন।\n৪) প্রতি ৫০টি অ্যাড দেখার পর ফোনের Settings থেকে Google Advertising ID রিসেট করে নেবেন।',
  ref_milestone_enabled: true, ref_tier1_count: 10, ref_tier1_bonus: 20,
  ref_tier2_count: 20, ref_tier2_bonus: 50, ref_tier3_count: 50, ref_tier3_bonus: 200
};
let settingsCache = null, settingsCacheAt = 0;
async function getRawSettings() {
  if (settingsCache && Date.now() - settingsCacheAt < 30000) return Object.assign({}, settingsCache);
  const { data } = await supabase.from('settings').select('*').eq('id', 1).single();
  if (data) { settingsCache = Object.assign({}, SETTINGS_DEFAULTS, data); settingsCacheAt = Date.now(); return Object.assign({}, settingsCache); }
  return Object.assign({}, SETTINGS_DEFAULTS);
}
function adminSettingsView(raw) {
  const eff = effectiveSettings(raw);
  return Object.assign({}, raw, {
    maintenance_manual: !!raw.maintenance_mode,
    maintenance_effective: eff.maintenance_effective,
    work_window_open: eff.work_window_open,
    work_hours: eff.work_hours,
    vpn_block: false, vpn_block_enforced: false,
    one_device_enforced: !!raw.one_device_one_account,
    _effective: { maintenance_mode: eff.maintenance_mode, bd_allowed: eff.bd_allowed, work_window_open: eff.work_window_open, work_override_until: raw.work_override_until || null }
  });
}
async function getSettings() {
  if (settingsCache && Date.now() - settingsCacheAt < 30000) return effectiveSettings(settingsCache);
  const { data } = await supabase.from('settings').select('*').eq('id', 1).single();
  if (data) { settingsCache = Object.assign({}, SETTINGS_DEFAULTS, data); settingsCacheAt = Date.now(); return effectiveSettings(settingsCache); }
  return effectiveSettings(Object.assign({}, SETTINGS_DEFAULTS, {
    reward_per_ad: 0.06, hourly_limit: 50, daily_limit: 200, min_withdraw: 100,
    referral_percent: 5, referral_verify_ads: 100,
    vpn_block: false, bd_allowed: false,
    missions_enabled: true, mission_bonus_10: 0.50, mission_bonus_50: 1.00, mission_bonus_100: 2.00,
    leaderboard_enabled: true, leaderboard_prize_enabled: false, leaderboard_prize_amount: 0,
    offerwall_enabled: false, offerwall_project_id: '', offerwall_max_reward: 5.00,
    offerwall_user_share_percent: 100, offerwall_unit_verified: true, offerwall_manual_approval: false,
    levels_enabled: true, banner_enabled: false, banner_code: ''
  }));
}
async function getOrCreateUser(telegramId, extra, req) {
  let { data } = await supabase.from('users').select('*').eq('telegram_id', telegramId).single();
  if (!data) {
    const row = Object.assign({ telegram_id: telegramId, referral_code: String(telegramId) }, extra || {});
    // Remember the detected country on first sight (best-effort; see detectCountry).
    const c = req ? detectCountry(req) : null;
    if (c) row.country = c;
    const ins = await supabase.from('users').insert(row).select().single();
    data = ins.data;
  } else if (!data.country && req) {
    const c = detectCountry(req);
    if (c) await supabase.from('users').update({ country: c }).eq('telegram_id', telegramId);
  }
  return data;
}

// ---- 1. TG channel join verify ----
// POST { telegram_id, channel } -> { joined: true/false, status }
// Only member/administrator/creator counts. left/kicked/restricted = fail.
app.post('/verify-channel', async (req, res) => {
  const { telegram_id, channel } = req.body || {};
  if (!telegram_id) return res.status(400).json({ joined: false, error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ joined: false, error: authErr.error });
  if (!BOT_TOKEN) return res.status(500).json({ joined: false, error: 'BOT_TOKEN not configured' });
  const chatId = CHANNEL_ID || channel;
  if (!chatId) return res.status(500).json({ joined: false, error: 'channel not configured' });
  const m = await tgGetChatMember(chatId, telegram_id);
  if (!m.ok) return res.json({ joined: false, status: 'error', detail: m.detail });
  // ONLY member/administrator/creator passes. A join request alone is
  // NOT membership (Telegram reports such a user as "left"), so Verify
  // without actually joining always fails here — by design.
  return res.json({ joined: isMemberStatus(m.status), status: m.status });
});

// ---- 1b. TG channel task — server-verified completion + credit ----
// POST { telegram_id, channel, initData } -> { ok, credited, balance, joined, status }
// The client must NEVER credit this task itself (it used to). The server:
//  1. checks getChatMember (same rule as /verify-channel),
//  2. finds (or auto-provisions) the active tg_channel task for the channel,
//  3. inserts task_completions once — unique (telegram_id, task_id) makes a
//     second completion a duplicate, never a second ৳1.00,
//  4. credits the task reward to the user's balance.
// A user who only sent a join request fails step 1 (status "left").
app.post('/task-complete', async (req, res) => {
  const { telegram_id, channel, task_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ ok: false, error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
  if (maintenanceBlock(await getSettings(), res)) return;
  // Admin-added task: verify against THAT task's channel, not the default.
  let requestedTask = null;
  if (task_id) {
    const foundTask = await supabase.from('tasks').select('*')
      .eq('id', Number(task_id)).eq('kind', 'tg_channel').eq('active', true).single();
    if (!foundTask.data) return res.status(404).json({ ok: false, error: 'task not found' });
    requestedTask = foundTask.data;
  }
  const taskChannelName = requestedTask && requestedTask.channel_username
    ? String(requestedTask.channel_username).replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '').replace(/^@/, '').split(/[/?#]/)[0]
    : null;
  const taskChannel = requestedTask
    ? (requestedTask.channel_id || (taskChannelName ? '@' + taskChannelName : null))
    : null;
  const chatId = taskChannel || CHANNEL_ID || channel;
  if (!chatId) return res.status(500).json({ ok: false, error: 'channel not configured' });
  const m = await tgGetChatMember(chatId, telegram_id);
  if (!m.ok) return res.json({ ok: false, joined: false, status: 'error', detail: m.detail });
  if (!isMemberStatus(m.status)) return res.json({ ok: false, joined: false, status: m.status, error: 'not a channel member yet — join the channel first' });
  const settings = await getSettings();
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ ok: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ ok: false, error: 'account banned' });
  if (await countryBlocked(user, settings, req)) return res.status(403).json({ ok: false, error: 'bd_not_allowed' });
  if (await deviceBlocked(req, user, settings)) return res.status(403).json({ ok: false, error: 'device_already_used' });
  // Find the active tg_channel task for this channel; auto-provision the
  // canonical one (৳1.00) if the admin has not created it yet.
  let task = requestedTask;
  const found = task ? { data: [] } : await supabase.from('tasks').select('*').eq('kind', 'tg_channel').eq('active', true).order('id', { ascending: true }).limit(10);
  for (const t of found.data || []) {
    if (String(t.channel_id || '') === String(chatId) || (t.channel_username && channel && String(t.channel_username).replace('@', '') === String(channel).replace('@', ''))) { task = t; break; }
  }
  if (!task && found.data && found.data.length) task = found.data[0];
  if (!task) {
    const created = await supabase.from('tasks').insert({
      kind: 'tg_channel', title: 'Join Telegram Channel',
      channel_username: channel || null, channel_id: String(chatId),
      reward: Number(settings.channel_task_reward || 1.00), active: true
    }).select().single();
    if (created.error) return res.status(500).json({ ok: false, error: created.error.message });
    task = created.data;
  }
  const ins = await insertEvent('task_completions', {
    telegram_id, task_id: task.id, reward: Number(task.reward || 1.00), status: 'credited'
  }, req, user, { select: true, single: true });
  if (ins.error) {
    if (isUniqueViolation(ins.error)) return res.json({ ok: true, credited: false, duplicate: true, task_id: task.id, joined: true, status: m.status, balance: Number(user.balance || 0) });
    return res.status(500).json({ ok: false, error: ins.error.message });
  }
  const adj = await adjustBalance(telegram_id, Number(task.reward || 1.00), { touchLastSeen: true });
  if (!adj.ok) return res.status(500).json({ ok: false, error: adj.error });
  return res.json({ ok: true, credited: true, task_id: task.id, reward: Number(task.reward || 1.00), balance: adj.balance, joined: true, status: m.status });
});

// ---- 1c. Channel LEAVE check — deduct the task reward if they left ----
// POST { telegram_id?, initData } -> { checked, revoked: [{telegram_id, task_id, amount}] }
// BEST-EFFORT by design: Telegram sends no "user left" push to this server,
// so a leave is only caught when this check runs — the user pressing Verify
// again, or the admin running the check from the admin panel (Tasks tab).
// It never runs by itself on a timer (no cron exists yet — see README).
// Modes: (a) a user calls it with their own telegram_id (self-check);
// (b) the admin calls it with NO telegram_id -> it checks every user with
// a credited tg_channel completion (max 100 completions per run).
// For each completion whose getChatMember status is now left/kicked: the
// ৳1.00 reward is deducted (balance never below ৳0), the completion is
// marked revoked, and a negative ledger row is written to `transactions`
// (see supabase/migration_revoke.sql).
app.post('/task-revoke-check', async (req, res) => {
  const { telegram_id } = req.body || {};
  let ids = null;
  if (telegram_id) {
    const authErr = initDataError(req, telegram_id);
    if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
    ids = [telegram_id];
  } else {
    const aErr = adminAuth(req);
    if (aErr) return res.status(aErr.status).json({ ok: false, error: aErr.error });
  }
  let q = supabase.from('task_completions').select('telegram_id, task_id, reward, status').eq('status', 'credited').limit(100);
  if (ids) q = q.eq('telegram_id', ids[0]);
  const { data: completions, error } = await q;
  if (error) return res.status(500).json({ ok: false, error: error.message });
  // Only tg_channel tasks can be revoked by leaving; join with tasks.
  const taskIds = [...new Set((completions || []).map(c => c.task_id))];
  let tgTasks = {}; // task_id -> { channel_id }
  if (taskIds.length) {
    const { data: tasks } = await supabase.from('tasks').select('id, kind, channel_id, channel_username').in('id', taskIds);
    for (const t of tasks || []) if (t.kind === 'tg_channel') tgTasks[t.id] = t;
  }
  const revoked = [];
  for (const c of completions || []) {
    if (!tgTasks[c.task_id]) continue;
    const m = await tgGetChatMember(tgTasks[c.task_id].channel_id || CHANNEL_ID || '', c.telegram_id);
    if (!m.ok) continue; // API error: skip, do not punish the user.
    if (m.status === 'left' || m.status === 'kicked') {
      const amount = Number(c.reward || 1.00);
      const u = await supabase.from('users').select('balance, country').eq('telegram_id', c.telegram_id).single();
      if (!u.data) continue;
      await adjustBalance(c.telegram_id, -amount, { floorZero: true });
      await supabase.from('task_completions').update({ status: 'revoked', revoked_at: new Date().toISOString() }).eq('telegram_id', c.telegram_id).eq('task_id', c.task_id);
      await insertEvent('transactions', {
        telegram_id: c.telegram_id, kind: 'task_revoke', amount: -amount,
        label: 'Channel leave — task reward revoked', status: 'revoked', ref_id: c.task_id
      }, null, u.data);
      revoked.push({ telegram_id: c.telegram_id, task_id: c.task_id, amount });
    }
  }
  return res.json({ ok: true, checked: (completions || []).length, revoked });
});

// ---- 1d. Completed tasks disappear forever (user decision 2026-12-12) ----
// POST { telegram_id, initData } -> { completed: ['tg_channel','web_visit'] }
// Only credited completions count; a 'started' web visit is not completed.
app.post('/tasks/status', async (req, res) => {
  const { telegram_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ error: authErr.error });
  const { data: comps } = await supabase.from('task_completions')
    .select('task_id, status').eq('telegram_id', telegram_id).eq('status', 'credited');
  const ids = [...new Set((comps || []).map(c => c.task_id))];
  let kinds = [];
  if (ids.length) {
    const { data: tasks } = await supabase.from('tasks').select('id, kind').in('id', ids);
    kinds = [...new Set((tasks || []).map(t => t.kind))];
  }
  return res.json({ completed: kinds, completed_ids: ids });
});

// Public task list (no auth) — admin-added tasks sync to the user app.
app.get('/tasks', async (req, res) => {
  const hit = pubCached('tasks');
  if (hit) { res.setHeader('Cache-Control', 'public, max-age=30'); return res.json(hit); }
  const { data, error } = await supabase.from('tasks')
    .select('*')
    .eq('active', true).order('id', { ascending: true }).limit(100);
  if (error) return res.status(500).json({ error: error.message });
  const payload = { tasks: (data || []).map(t => ({
    id: t.id, kind: t.kind, title: t.title,
    channel_username: t.channel_username ? '@' + String(t.channel_username).replace(/^https?:\/\/t\.me\//, '').replace(/^@/, '') : null,
    url: t.url ? (/^https?:\/\//.test(t.url) ? t.url : 'https://' + t.url) : null,
    reward: Number(t.reward || 0),
    visit_seconds: Number(t.visit_seconds) || null
  })) };
  pubStore('tasks', payload);
  res.setHeader('Cache-Control', 'public, max-age=30');
  return res.json(payload);
});

// ---- 1e. Web visit with BACKEND timer (user decision 2026-12-12) ----
// Start records a task_completions row status='started' (created_at = start
// time, unique per user+task). Verify credits only if >=30s elapsed since
// that server timestamp, then flips the row to 'credited' — once, forever.
const WEB_VISIT_SECONDS = 60; // default; per-task visit_seconds wins, then settings fallback
function taskWaitSeconds(task, settings) {
  return Number(task && task.visit_seconds) || Number(settings && settings.web_visit_seconds) || WEB_VISIT_SECONDS;
}
const WEB_VISIT_REWARD = 0.30; // default only; per-task reward (admin) wins
const WEB_VISIT_DEFAULT_URL = 'https://jrkamrul85.github.io/profitway/';
async function getOrProvisionWebTask(taskId) {
  if (taskId) {
    const byId = await supabase.from('tasks').select('*')
      .eq('id', Number(taskId)).eq('kind', 'web_visit').eq('active', true).single();
    return byId.data || null;
  }
  const found = await supabase.from('tasks').select('*').eq('kind', 'web_visit').eq('active', true).order('id', { ascending: true }).limit(1);
  if (found.data && found.data.length) return found.data[0];
  const created = await supabase.from('tasks').insert({
    kind: 'web_visit', title: 'Web Visit', url: WEB_VISIT_DEFAULT_URL,
    reward: WEB_VISIT_REWARD, active: true
  }).select().single();
  return created.error ? null : created.data;
}
app.post('/web-visit/start', async (req, res) => {
  const { telegram_id, task_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ ok: false, error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ ok: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ ok: false, error: 'account banned' });
  if (await countryBlocked(user, settings, req)) return res.status(403).json({ ok: false, error: 'bd_not_allowed' });
  if (await deviceBlocked(req, user, settings)) return res.status(403).json({ ok: false, error: 'device_already_used' });
  const task = await getOrProvisionWebTask(task_id);
  if (!task) return res.status(500).json({ ok: false, error: 'task lookup failed' });
  const url = task.url || WEB_VISIT_DEFAULT_URL;
  const existing = await supabase.from('task_completions').select('*')
    .eq('telegram_id', telegram_id).eq('task_id', task.id).single();
  if (existing.data) {
    if (existing.data.status === 'credited') return res.json({ ok: true, already_completed: true, task_id: task.id, url });
    // Restart the backend timer on each fresh visit tap.
    await supabase.from('task_completions')
      .update({ created_at: new Date().toISOString() }).eq('id', existing.data.id);
    return res.json({ ok: true, started: true, task_id: task.id, url, wait_seconds: taskWaitSeconds(task, settings) });
  }
  const ins = await insertEvent('task_completions', {
    telegram_id, task_id: task.id, reward: Number(task.reward || WEB_VISIT_REWARD), status: 'started'
  }, req, user);
  if (ins.error && !isUniqueViolation(ins.error)) return res.status(500).json({ ok: false, error: ins.error.message });
  return res.json({ ok: true, started: true, task_id: task.id, url, wait_seconds: taskWaitSeconds(task, settings) });
});
app.post('/web-visit/verify', async (req, res) => {
  const { telegram_id, task_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ ok: false, error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ ok: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ ok: false, error: 'account banned' });
  if (await countryBlocked(user, settings, req)) return res.status(403).json({ ok: false, error: 'bd_not_allowed' });
  if (await deviceBlocked(req, user, settings)) return res.status(403).json({ ok: false, error: 'device_already_used' });
  const task = await getOrProvisionWebTask(task_id);
  if (!task) return res.status(500).json({ ok: false, error: 'task lookup failed' });
  const { data: comp } = await supabase.from('task_completions').select('*')
    .eq('telegram_id', telegram_id).eq('task_id', task.id).single();
  if (!comp) return res.json({ ok: false, error: 'not_started' });
  if (comp.status === 'credited') return res.json({ ok: true, credited: false, duplicate: true, balance: Number(user.balance || 0) });
  const waitSeconds = taskWaitSeconds(task, settings);
  const elapsed = Math.floor((Date.now() - new Date(comp.created_at).getTime()) / 1000);
  if (elapsed < waitSeconds) {
    return res.json({ ok: false, error: 'too_early', remaining_seconds: waitSeconds - elapsed });
  }
  // Flip started -> credited exactly once (status guard prevents double credit).
  const ecWv = await eventCountry(req, user);
  let upd = await supabase.from('task_completions')
    .update({ status: 'credited', ...ecWv }).eq('id', comp.id).eq('status', 'started').select().single();
  if (upd.error && /country/.test(upd.error.message || '')) {
    upd = await supabase.from('task_completions')
      .update({ status: 'credited' }).eq('id', comp.id).eq('status', 'started').select().single();
  }
  if (upd.error || !upd.data) return res.json({ ok: true, credited: false, duplicate: true, balance: Number(user.balance || 0) });
  const reward = Number(task.reward || WEB_VISIT_REWARD);
  const adj = await adjustBalance(telegram_id, reward, { touchLastSeen: true });
  if (!adj.ok) return res.status(500).json({ ok: false, error: adj.error });
  return res.json({ ok: true, credited: true, task_id: task.id, reward, balance: adj.balance });
});

// Public latest notice (no auth) — admin changes sync to the user app.
app.get('/notices/latest', async (req, res) => {
  const hit = pubCached('notice');
  if (hit) { res.setHeader('Cache-Control', 'public, max-age=30'); return res.json(hit); }
  const { data } = await supabase.from('notices').select('title, body, created_at')
    .eq('active', true).order('created_at', { ascending: false }).limit(1);
  const n = data && data.length ? data[0] : null;
  const payload = { notice: n ? { title: n.title || '', body: n.body || '' } : null };
  pubStore('notice', payload);
  res.setHeader('Cache-Control', 'public, max-age=30');
  return res.json(payload);
});

// Public settings the Mini App displays/uses — admin changes sync here.
app.get('/settings', async (req, res) => {
  const st = await getSettings();
  const pick = ['reward_per_ad','hourly_limit','daily_limit','min_withdraw','referral_percent','referral_verify_ads','ad_cooldown_seconds','gigapub_enabled','bd_allowed','missions_enabled','mission_bonus_10','mission_bonus_50','mission_bonus_100','leaderboard_enabled','leaderboard_prize_enabled','leaderboard_prize_amount','offerwall_enabled','offerwall_project_id','offerwall_max_reward','offerwall_user_share_percent','offerwall_unit_verified','offerwall_manual_approval','levels_enabled','withdraw_bkash','withdraw_nagad','withdraw_rocket','withdraw_recharge','withdraw_binance','support_username','channel_username','web_visit_reward','channel_task_reward','checkin_rewards','withdraw_fee_percent','withdraw_presets','web_visit_seconds','banner_enabled','banner_code','earn_notice','ref_milestone_enabled','ref_tier1_count','ref_tier1_bonus','ref_tier2_count','ref_tier2_bonus','ref_tier3_count','ref_tier3_bonus','maintenance_mode','maintenance_message','work_window_open','work_hours','work_start_time','work_end_time','vpn_block','vpn_block_enforced','one_device_one_account','one_device_enforced'];
  const out = {};
  for (const k of pick) out[k] = st[k];
  res.setHeader('Cache-Control', 'public, max-age=30');
  return res.json({ settings: out });
});

// Referral commission on a credited ad — ONE implementation shared by
// the client claim (/ad-reward) and the Gigapub S2S postback credit, so
// the two paths can never drift. 5% to referrer ONLY after this user
// reaches referral_verify_ads total ads.
async function payReferralCommission(user, credit, newTotal, settings) {
  const wantRef = !!(user.referred_by && newTotal >= settings.referral_verify_ads);
  if (!wantRef) return;
  const ref = await supabase.from('referrals').select('*').eq('referred_id', user.telegram_id).single();
  if (ref.data) {
    const commission = Math.round(credit * Number(settings.referral_percent) / 100 * 10000) / 10000;
    await adjustBalance(user.referred_by, commission, { decimals: 4, referralDelta: commission });
    for (let i = 0; i < 5; i++) {
      const cur = await supabase.from('referrals').select('commission_earned').eq('id', ref.data.id).single();
      if (!cur.data) break;
      const upd = await supabase.from('referrals')
        .update({ verified: true, referred_ads: newTotal, commission_earned: Math.round((Number(cur.data.commission_earned || 0) + commission) * 10000) / 10000 })
        .eq('id', ref.data.id).eq('commission_earned', cur.data.commission_earned).select('id');
      if (upd.data && upd.data.length) break;
    }
  }
  try { await checkRefMilestones(user.referred_by, settings); } catch (e) {}
}

// ---- 2. Ad reward (idempotent, limits enforced) ----
// POST /ad-session { telegram_id, initData } -> { ad_token } issued when
// the ad STARTS (see verifyAdToken). Client sends it back on /ad-reward.
app.post('/ad-session', async (req, res) => {
  const { telegram_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ ok: false, error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  if (settings.gigapub_enabled === false) return res.status(403).json({ ok: false, error: 'ads disabled by admin' });
  return res.json({ ok: true, ad_token: makeAdToken(telegram_id), min_watch_ms: AD_MIN_WATCH_MS });
});
// POST { telegram_id, reward_id, ad_token?, initData } -> { credited, balance }
// Amount is NEVER taken from the client. Anti-fake: idempotency key
// required + format-checked, server minimum interval between credits,
// hourly/daily limits, and (when sent) a single-use server ad-session
// token aged >= AD_MIN_WATCH_MS. Gigapub has no server callback for the
// Mini App placement, so this bounds fake-claim speed to a real watch
// cadence instead of trusting the client's completion flag alone.
app.post('/ad-reward', async (req, res) => {
  const { telegram_id, reward_id, ad_token } = req.body || {};
  if (!telegram_id || !reward_id) return res.status(400).json({ credited: false, error: 'telegram_id and reward_id required' });
  if (typeof reward_id !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(reward_id)) {
    return res.status(400).json({ credited: false, error: 'invalid reward_id' });
  }
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ credited: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  if (settings.gigapub_enabled === false) return res.status(403).json({ credited: false, error: 'ads disabled by admin' });
  // Fast path: all independent reads in parallel (was 6 serial round trips).
  const hourAgo = dhakaHourStart();
  const dayAgo = dhakaDayStart();
  const [existing, user, h, d, lastAd, pbCredit] = await Promise.all([
    supabase.from('ad_events').select('id').eq('reward_id', reward_id).single(),
    getOrCreateUser(telegram_id, null, req),
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', hourAgo),
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dayAgo),
    supabase.from('ad_events').select('created_at').eq('telegram_id', telegram_id).eq('status', 'credited').order('created_at', { ascending: false }).limit(1),
    supabase.from('ad_events').select('created_at').eq('telegram_id', telegram_id).eq('status', 'credited').like('reward_id', 'giga6309:%').order('created_at', { ascending: false }).limit(1)
  ]);
  // Idempotency: same reward_id twice = no double credit.
  if (existing.data) return res.json({ credited: false, duplicate: true });
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  // Country gate: foreign-only while bd_allowed is OFF.
  const [cBlocked, dBlocked] = await Promise.all([countryBlocked(user, settings, req), deviceBlocked(req, user, settings)]);
  if (cBlocked) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  if (dBlocked) return res.status(403).json({ credited: false, error: 'device_already_used' });
  let adTokenIat = 0;
  if (ad_token || AD_REQUIRE_SESSION_TOKEN) {
    const tok = verifyAdToken(ad_token, telegram_id);
    if (!tok.ok) return res.status(429).json({ credited: false, error: tok.error, retry_after_ms: tok.retry_after_ms || null });
    adTokenIat = tok.iat || 0;
  }
  // GIGAPUB TOOLS (2026-12-29): if the S2S postback already credited THIS
  // ad (postback row created after this ad-session token was issued, or
  // within 90s for tokenless legacy claims), the client claim is a
  // duplicate — never pay the same ad twice across the two paths.
  if (pbCredit.data && pbCredit.data.length) {
    const pbAt = new Date(pbCredit.data[0].created_at).getTime();
    if ((adTokenIat && pbAt >= adTokenIat) || (!adTokenIat && Date.now() - pbAt < 90000)) {
      return res.json({ credited: false, duplicate: true, verified_by_postback: true });
    }
  }
  // Server-side minimum elapsed between credited ads (was 1s — an API
  // script could claim the hourly limit in under a minute).
  const minInterval = Math.max(AD_MIN_INTERVAL_MS, Number(settings.ad_cooldown_seconds || 0) * 1000);
  if (lastAd.data && lastAd.data.length && Date.now() - new Date(lastAd.data[0].created_at).getTime() < minInterval) {
    return res.status(429).json({ credited: false, error: 'too fast — wait between ads', retry_after_ms: minInterval - (Date.now() - new Date(lastAd.data[0].created_at).getTime()) });
  }
  if ((h.count || 0) >= settings.hourly_limit) return res.status(429).json({ credited: false, error: 'hourly limit reached' });
  if ((d.count || 0) >= settings.daily_limit) return res.status(429).json({ credited: false, error: 'daily limit reached' });

  // NEVER trust a client-sent amount — admin settings decide the reward.
  const credit = Math.round(Number(settings.reward_per_ad) * 100) / 100;
  const ev = await insertEvent('ad_events', { telegram_id, reward_id, amount: credit, provider: 'gigapub', status: 'credited' }, req, user, { country: { country: user.country || null, country_source: user.country ? 'user_fallback' : 'unknown' } });
  // Race safety: two identical requests in flight can both pass the
  // pre-check above; the DB unique constraint on reward_id then rejects
  // the second insert — that is a DUPLICATE, not a 500.
  if (ev.error) {
    if (isUniqueViolation(ev.error)) return res.json({ credited: false, duplicate: true });
    return res.status(500).json({ credited: false, error: ev.error.message });
  }
  const adj = await adjustBalance(telegram_id, credit, { totalAdsDelta: 1, touchLastSeen: true });
  if (!adj.ok) { console.error('ad-reward balance failed', telegram_id, reward_id, adj.error); return res.status(500).json({ credited: false, error: adj.error }); }
  const newTotal = adj.total_ads != null ? adj.total_ads : (user.total_ads || 0) + 1;
  res.json({ credited: true, balance: adj.balance, total_ads: newTotal });
  // Referral commission after the response: user balance already credited,
  // claim->balance never waits on referrer bookkeeping.
  payReferralCommission(user, credit, newTotal, settings).catch(function (e) { console.error('referral commission failed', telegram_id, e && e.message); });
  return;
});


// Referral milestone bonus: tiered one-time bonus on VERIFIED referrals.
function refTiers(s){return [1,2,3].map(i=>({tier:i,count:Number(s['ref_tier'+i+'_count']||0),bonus:Number(s['ref_tier'+i+'_bonus']||0)})).filter(t=>t.count>0&&t.bonus>0);}
async function checkRefMilestones(referrerId, settings){
  if(settings.ref_milestone_enabled===false) return [];
  const tiers=refTiers(settings); if(!tiers.length) return [];
  const v=await supabase.from('referrals').select('id',{count:'exact',head:true}).eq('referrer_id',referrerId).eq('verified',true);
  if(v.error) return [];
  const verified=v.count||0, credited=[];
  for(const t of tiers){
    if(verified<t.count) continue;
    const ins=await supabase.from('referral_milestone_claims').insert({telegram_id:referrerId,tier:t.tier,verified_count:t.count,amount:t.bonus});
    if(ins.error) continue; // unique = already claimed / table missing
    const u=await supabase.from('users').select('balance,referral_earned,country').eq('telegram_id',referrerId).single();
    if(u.data){
      await adjustBalance(referrerId, t.bonus, { referralDelta: t.bonus });
      await insertEvent('transactions',{telegram_id:referrerId,kind:'referral_milestone',amount:t.bonus,label:'Referral milestone bonus ('+t.count+' verified)',status:'credited'},null,u.data);
      credited.push(t);
    }
  }
  return credited;
}

// ---- 3. Withdraw request ----
app.post('/withdraw-request', async (req, res) => {
  const { telegram_id, amount, method, account, account_name } = req.body || {};
  if (!telegram_id || !amount || !method || !account) return res.status(400).json({ ok: false, error: 'telegram_id, amount, method, account required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  if (Number(amount) < Number(settings.min_withdraw)) return res.status(400).json({ ok: false, error: 'below minimum withdraw' });
  const methodKey = 'withdraw_' + String(method).toLowerCase();
  if (!['bkash','nagad','rocket','recharge','binance'].includes(String(method).toLowerCase()) || settings[methodKey] === false) {
    return res.status(400).json({ ok: false, error: 'withdraw method not available' });
  }
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ ok: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ ok: false, error: 'account banned' });
  if (await countryBlocked(user, settings, req)) return res.status(403).json({ ok: false, error: 'bd_not_allowed' });
  if (await deviceBlocked(req, user, settings)) return res.status(403).json({ ok: false, error: 'device_already_used' });
  const feePct = Number(settings.withdraw_fee_percent || 0);
  const feeNote = feePct > 0 ? ('Fee ' + feePct + '% = ৳' + (Number(amount) * feePct / 100).toFixed(2) + ', payout ৳' + (Number(amount) * (100 - feePct) / 100).toFixed(2)) : null;
  const nameNote = account_name ? ('Withdrawal name: ' + String(account_name).slice(0, 80)) : null;
  // AUDIT FIX 2026-12-28: deduct ATOMICALLY first (requireSufficient), so
  // two parallel requests can never both pass a balance check and
  // double-withdraw. If the row insert then fails, refund immediately.
  const amt = Math.round(Number(amount) * 100) / 100;
  const adj = await adjustBalance(telegram_id, -amt, { requireSufficient: true });
  if (!adj.ok) return res.status(400).json({ ok: false, error: adj.error === 'insufficient balance' ? 'insufficient balance' : adj.error });
  const ins = await insertEvent('withdrawals', { telegram_id, amount: amt, method: String(method).toLowerCase(), account, status: 'pending', admin_note: [nameNote, feeNote].filter(Boolean).join(' · ') || null }, req, user, { select: true, single: true });
  if (ins.error) {
    await adjustBalance(telegram_id, amt, {});
    return res.status(500).json({ ok: false, error: ins.error.message });
  }
  // Return the new balance so the Mini App can sync to it instead of
  // deducting locally a second time (that was a double-deduct bug).
  return res.json({ ok: true, withdrawal: ins.data, balance: adj.balance });
});

// ---- 4. Profile / level / country gate status ----
// POST { telegram_id, initData } -> profile incl. level + whether BD gate blocks this user
app.post('/me', async (req, res) => {
  const { telegram_id, referred_by } = req.body || {};
  if (!telegram_id) return res.status(400).json({ error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ error: authErr.error });
  const settings = await getSettings();
  // Referral: only on first creation, never self-referral, referrer must exist.
  let extra = null;
  const refId = Number(referred_by);
  if (refId && refId !== Number(telegram_id)) {
    const { data: existing } = await supabase.from('users').select('telegram_id,referred_by').eq('telegram_id', telegram_id).single();
    if (!existing || !existing.referred_by) {
      const { data: referrer } = await supabase.from('users').select('telegram_id').eq('telegram_id', refId).single();
      if (referrer) extra = { referred_by: refId };
    }
  }
  const user = await getOrCreateUser(telegram_id, extra, req);
  if (user && extra && Number(user.referred_by) !== refId) { await supabase.from('users').update({referred_by:refId}).eq('telegram_id',telegram_id); user.referred_by=refId; }
  if (user && extra && Number(user.referred_by) === refId) {
    await supabase.from('referrals').insert({ referrer_id: refId, referred_id: telegram_id }).then(function () {}, function () {});
  }
  if (!user) return res.status(500).json({ error: 'user lookup failed' });
  // Keep name/username fresh from Telegram so admin/leaderboard show real names.
  try {
    const tgUser = JSON.parse(new URLSearchParams(req.body.initData || '').get('user') || 'null');
    if (tgUser) {
      const nm = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || null;
      if ((nm && nm !== user.name) || (tgUser.username && tgUser.username !== user.username)) {
        await supabase.from('users').update({ name: nm, username: tgUser.username || null, last_seen_at: new Date().toISOString() }).eq('telegram_id', telegram_id);
        user.name = nm; user.username = tgUser.username || user.username;
      }
    }
  } catch (e) { /* non-fatal */ }
  const deviceConflict = await deviceBlocked(req, user, settings);
  if (!settings.maintenance_mode) { try { await checkRefMilestones(telegram_id, settings); } catch(e){} }
  const claims = await supabase.from('referral_milestone_claims').select('tier,amount').eq('telegram_id', telegram_id);
  const claimedTiers = (claims.data||[]).map(c=>c.tier);
  const refs = await supabase.from('referrals').select('verified, commission_earned').eq('referrer_id', telegram_id);
  const refRows = refs.data || [];
  const checkinRows = await supabase.from('checkins').select('checkin_date, day_number').eq('telegram_id', telegram_id).order('checkin_date', { ascending: false }).limit(7);
  const level = settings.levels_enabled ? levelFor(user.total_ads || 0) : LEVEL_THRESHOLDS[0];
  const [adsTodayQ, adsHourQ] = await Promise.all([
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dhakaDayStart()),
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dhakaHourStart())
  ]);
  return res.json({
    telegram_id: user.telegram_id, name: user.name, username: user.username,
    country: user.country || detectCountry(req) || 'unknown',
    balance: Number(user.balance || 0), total_ads: user.total_ads || 0, ads_today: adsTodayQ.count || 0, ads_hour: adsHourQ.count || 0,
    level, banned: !!user.banned,
    allowed: !(await countryBlocked(user, settings, req)) && !deviceConflict,
    device_conflict: deviceConflict,
    bd_allowed: !!settings.bd_allowed,
    referral_count: refRows.length,
    referral_verified: refRows.filter(r => r.verified).length,
    referral_earned: Number(user.referral_earned || 0),
    ref_milestones: refTiers(settings).map(t=>({tier:t.tier,count:t.count,bonus:t.bonus,claimed:claimedTiers.includes(t.tier)})),
    checkins: (checkinRows.data || []).map(r => r.checkin_date),
    checkin_streak: checkinRows.data && checkinRows.data.length ? checkinRows.data[0].day_number : 0
  });
});

// ---- 4b. Daily check-in (server-credited, once per UTC day) ----
app.post('/checkin', async (req, res) => {
  const { telegram_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ credited: false, error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ credited: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  const [cBlocked, dBlocked] = await Promise.all([countryBlocked(user, settings, req), deviceBlocked(req, user, settings)]);
  if (cBlocked) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  if (dBlocked) return res.status(403).json({ credited: false, error: 'device_already_used' });
  const rewards = String(settings.checkin_rewards || '0.5,0.5,0.5,1,1,1.5,2').split(',').map(Number);
  const today = dhakaDateString();
  const yesterday = dhakaDateString(Date.now() - 86400000);
  const prev = await supabase.from('checkins').select('checkin_date, day_number').eq('telegram_id', telegram_id).order('checkin_date', { ascending: false }).limit(1);
  const last = prev.data && prev.data.length ? prev.data[0] : null;
  if (last && last.checkin_date === today) return res.json({ credited: false, duplicate: true, balance: Number(user.balance || 0), streak: last.day_number });
  const streak = last && last.checkin_date === yesterday ? Math.min(7, (last.day_number || 0) + 1) : 1;
  const reward = rewards[Math.min(streak - 1, rewards.length - 1)] || 0;
  const ins = await insertEvent('checkins', { telegram_id, checkin_date: today, day_number: streak, reward }, req, user);
  if (ins.error) {
    if (isUniqueViolation(ins.error)) return res.json({ credited: false, duplicate: true, balance: Number(user.balance || 0) });
    return res.status(500).json({ credited: false, error: ins.error.message });
  }
  const adj = await adjustBalance(telegram_id, reward, { touchLastSeen: true });
  if (!adj.ok) return res.status(500).json({ credited: false, error: adj.error });
  return res.json({ credited: true, reward, streak, balance: adj.balance });
});

// ---- 5. Daily Missions (server-verified from ad_events, once per day) ----
// POST { telegram_id, initData } -> today's ad count + each mission's state
app.post('/missions/status', async (req, res) => {
  const { telegram_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ error: authErr.error });
  const settings = await getSettings();
  if (!settings.missions_enabled) return res.json({ enabled: false, missions: [] });
  const dayStart = utcDayStart();
  const { count } = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dayStart);
  const adsToday = count || 0;
  const today = dhakaDateString();
  const claimed = await supabase.from('mission_claims').select('mission_key').eq('telegram_id', telegram_id).eq('claim_date', today);
  const claimedKeys = new Set((claimed.data || []).map(r => r.mission_key));
  return res.json({
    enabled: true, ads_today: adsToday,
    missions: missionDefs(settings).map(m => ({
      key: m.key, ads: m.ads, bonus: m.bonus, label: m.label,
      done: adsToday >= m.ads, claimed: claimedKeys.has(m.key)
    }))
  });
});

// POST { telegram_id, mission_key, initData } -> credits the mission bonus once
app.post('/missions/claim', async (req, res) => {
  const { telegram_id, mission_key } = req.body || {};
  if (!telegram_id || !mission_key) return res.status(400).json({ credited: false, error: 'telegram_id and mission_key required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ credited: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  if (!settings.missions_enabled) return res.status(400).json({ credited: false, error: 'missions disabled' });
  const mission = missionDefs(settings).find(m => m.key === mission_key);
  if (!mission) return res.status(400).json({ credited: false, error: 'unknown mission' });
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  const [cBlocked, dBlocked] = await Promise.all([countryBlocked(user, settings, req), deviceBlocked(req, user, settings)]);
  if (cBlocked) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  if (dBlocked) return res.status(403).json({ credited: false, error: 'device_already_used' });
  // Server-verified: count THIS user's completed ads today from ad_events.
  const dayStart = utcDayStart();
  const { count } = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dayStart);
  if ((count || 0) < mission.ads) return res.status(400).json({ credited: false, error: 'mission not complete yet', ads_today: count || 0 });
  // Idempotency: unique (telegram_id, mission_key, claim_date) — a second
  // claim the same day fails on the constraint instead of double-paying.
  const today = dhakaDateString();
  const ins = await insertEvent('mission_claims', { telegram_id, mission_key, claim_date: today, reward: mission.bonus }, req, user, { select: true, single: true });
  if (ins.error) return res.json({ credited: false, duplicate: true, error: 'already claimed today' });
  const adj = await adjustBalance(telegram_id, mission.bonus, {});
  if (!adj.ok) return res.status(500).json({ credited: false, error: adj.error });
  return res.json({ credited: true, bonus: mission.bonus, balance: adj.balance });
});

// ---- 6. Leaderboard (weekly, read-only, badge only by default) ----
// GET /leaderboard -> top 10 users by ads in the last 7 days. No cash prize
// unless the admin enables leaderboard_prize_enabled (prize is NOT paid by
// this endpoint — admin pays it manually after reviewing the board).
app.get('/leaderboard', async (req, res) => {
  const settings = await getSettings();
  if (!settings.leaderboard_enabled) return res.json({ enabled: false, board: [] });
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const { data, error } = await supabase.from('ad_events').select('telegram_id').eq('status', 'credited').gte('created_at', weekAgo).limit(50000);
  if (error) return res.status(500).json({ error: error.message });
  const counts = {};
  for (const row of data || []) counts[row.telegram_id] = (counts[row.telegram_id] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const ids = top.map(([id]) => Number(id));
  let names = {};
  if (ids.length) {
    const { data: users } = await supabase.from('users').select('telegram_id, name, username, country, total_ads').in('telegram_id', ids);
    for (const u of users || []) names[u.telegram_id] = u;
  }
  // AUDIT FIX 2026-12-28: telegram_id is a private identifier — never in
  // the public leaderboard response (was exposed to anyone, no auth).
  const board = top.map(([id, ads], i) => ({
    rank: i + 1,
    name: (names[id] && names[id].name) || 'User',
    username: (names[id] && names[id].username) || '',
    country: (names[id] && names[id].country) || '',
    ads,
    level: levelFor(names[id] ? (names[id].total_ads || 0) : 0).name
  }));
  return res.json({
    enabled: true, period: 'last 7 days', board,
    prize_enabled: !!settings.leaderboard_prize_enabled,
    prize_amount: Number(settings.leaderboard_prize_amount || 0)
  });
});

// ---- 7. Gigapub OfferWall reward (idempotent per rewardId, capped) ----
// POST { telegram_id, reward_id, amount, hash, description, initData }
//   -> { credited, amount, balance } | { duplicate:true } | { error }
// Revenue is per COMPLETED action, not per view. The amount comes from the
// OfferWall SDK rewardClaim event (docs.giga.pub/integration-offerwall-
// guide.html). User credit = amount x offerwall_user_share_percent%
// (default 40, admin-editable), capped at offerwall_max_reward (default
// ৳5). GUARD: crediting stays OFF until the admin confirms in Settings
// what unit Gigapub reports `amount` in (offerwall_unit_verified) —
// crediting an unverified unit could pay 100x too much or too little.
// While the guard is on, nothing is inserted, so the claim stays pending
// in Gigapub and is recovered via sdk.pending() after verification.
// AUDIT FIX 2026-12-28: the amount here is CLIENT-supplied (SDK event in
// the user's browser) — never auto-credit it unverified. Auto-credit is
// allowed ONLY when the Mini App 6309 secret (GIGAPUB_MINIAPP_SECRET_KEY /
// GIGAPUB_OFFERWALL_SECRET — a DIFFERENT placement secret from bot 9708)
// is configured AND the claim hash verifies timing-safe against Gigapub's
// sha1(userId:projectId:rewardId:amount:secret) format. In every other
// case (no secret, no/bad hash) the claim is recorded PENDING for manual
// admin approval, whatever offerwall_manual_approval says. Cap +
// idempotency unchanged. NOTE: the 6309 hash format is not yet confirmed
// against a real Gigapub claim — until one verifies, everything simply
// stays pending (safe default), it never pays on a guessed format.
function verifyMiniAppOfferHash(telegramId, rewardId, amountRaw, hash, projectId) {
  if (!GIGAPUB_MINIAPP_SECRET || !hash || !/^[a-f0-9]{40}$/i.test(String(hash))) return false;
  const h = String(hash).toLowerCase();
  const forms = [...new Set([String(amountRaw), String(Number(amountRaw))])];
  return forms.some(function (a) {
    const expected = crypto.createHash('sha1')
      .update(`${telegramId}:${projectId}:${rewardId}:${a}:${GIGAPUB_MINIAPP_SECRET}`)
      .digest('hex');
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(h));
  });
}
app.post('/offerwall-reward', async (req, res) => {
  const { telegram_id, reward_id, amount, hash } = req.body || {};
  if (reward_id != null && (typeof reward_id !== 'string' && typeof reward_id !== 'number' || String(reward_id).length > 128)) {
    return res.status(400).json({ credited: false, error: 'invalid reward_id' });
  }
  if (!telegram_id || !reward_id) return res.status(400).json({ credited: false, error: 'telegram_id and reward_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ credited: false, error: authErr.error });
  const settings = await getSettings();
  if (maintenanceBlock(settings, res)) return;
  if (!settings.offerwall_enabled) return res.status(400).json({ credited: false, error: 'offerwall disabled' });
  // Unit not yet verified: still RECORD the claim as pending (manual
  // approval protects payout); never auto-credit until verified.
  const unitVerified = !!settings.offerwall_unit_verified;
  const raw = Number(amount);
  if (!isFinite(raw) || raw <= 0) return res.status(400).json({ credited: false, error: 'invalid amount' });
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  const [cBlocked, dBlocked] = await Promise.all([countryBlocked(user, settings, req), deviceBlocked(req, user, settings)]);
  if (cBlocked) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  if (dBlocked) return res.status(403).json({ credited: false, error: 'device_already_used' });
  const hashVerified = verifyMiniAppOfferHash(
    telegram_id, reward_id, amount, hash,
    String(settings.offerwall_project_id || GIGAPUB_MINIAPP_PROJECT_ID));
  const existing = await supabase.from('offerwall_rewards').select('id, status, amount, telegram_id').eq('reward_id', reward_id).single();
  if (existing.data && String(existing.data.telegram_id) !== String(telegram_id)) {
    return res.status(403).json({ credited: false, error: 'reward belongs to another user' });
  }
  if (existing.data) {
    if (existing.data.status === 'pending' && hashVerified && settings.offerwall_manual_approval === false && unitVerified) {
      const credit0 = Number(existing.data.amount || 0);
      const upd0 = await supabase.from('offerwall_rewards').update({ status: 'credited' }).eq('id', existing.data.id).eq('status', 'pending').select('id');
      if (!upd0.error && upd0.data && upd0.data.length && credit0 > 0) {
        const adj0 = await adjustBalance(telegram_id, credit0, { touchLastSeen: true });
        if (!adj0.ok) {
          await supabase.from('offerwall_rewards').update({ status: 'pending' }).eq('id', existing.data.id);
          return res.status(500).json({ credited: false, error: adj0.error });
        }
        await insertEvent('transactions', { telegram_id, kind: 'offerwall', amount: credit0, label: 'OfferWall task', status: 'credited' }, req, user);
        return res.json({ credited: true, amount: credit0, balance: adj0.balance });
      }
    }
    if (existing.data.status === 'pending') return res.json({ credited: false, pending: true, duplicate: true });
    return res.json({ credited: false, duplicate: true });
  }
  const share = Math.min(100, Math.max(0, Number(settings.offerwall_user_share_percent != null ? settings.offerwall_user_share_percent : 40)));
  const cap = Number(settings.offerwall_max_reward || 5);
  const credit = Math.min(cap, Math.round(raw * share) / 100);
  if (credit <= 0) return res.status(400).json({ credited: false, error: 'invalid amount' });
  // Manual approval (admin OfferWall section): record as pending, credit
  // only when the admin approves. Rows are never deleted. Unverified
  // client claims are ALWAYS pending (audit fix above).
  const manual = !hashVerified || settings.offerwall_manual_approval !== false || !unitVerified;
  const rowStatus = manual ? 'pending' : 'credited';
  const description = String((req.body || {}).description || '').slice(0, 200) || null;
  let ins = await insertEvent('offerwall_rewards', {
    telegram_id, reward_id, amount: credit, raw_amount: raw,
    user_share_percent: share, provider: 'gigapub', status: rowStatus, description
  }, req, user);
  if (ins.error && /column|schema cache/i.test(ins.error.message || '')) {
    // migration_offerwall.sql not run yet — old columns only.
    ins = await insertEvent('offerwall_rewards', { telegram_id, reward_id, amount: credit, provider: 'gigapub', status: rowStatus }, req, user);
  }
  if (ins.error) {
    if (isUniqueViolation(ins.error)) return res.json({ credited: false, duplicate: true });
    return res.status(500).json({ credited: false, error: ins.error.message });
  }
  if (manual) return res.json({ credited: false, pending: true, amount: credit, verified: hashVerified });
  const adj = await adjustBalance(telegram_id, credit, { touchLastSeen: true });
  if (!adj.ok) {
    await supabase.from('offerwall_rewards').update({ status: 'pending' }).eq('reward_id', reward_id);
    return res.status(500).json({ credited: false, error: adj.error });
  }
  // Append-only ledger row (admin History reads offerwall_rewards itself,
  // so this is the audit trail, not a second display entry).
  await insertEvent('transactions', {
    telegram_id, kind: 'offerwall', amount: credit,
    label: 'OfferWall task', status: 'credited'
  }, req, user);
  return res.json({ credited: true, amount: credit, balance: adj.balance });
});


// ---- 7b. Gigapub Bot Offerwall postback (Bot ID 9708) ----
// GET /postback?userId={userId}&amount={amount}&rewardId={rewardId}&hash={hash}
// POST /postback { userId, amount, projectId, rewardId, hash }
//   hash = sha1(`${userId}:${projectId}:${rewardId}:${amount}:${SECRET}`)
// (Gigapub Bot Integration Guide, "3. Postback" tab, 2026-12-16.)
// This is the server-to-server credit path for the BOT placement, fully
// separate from the Mini App OfferWall (6309, /offerwall-reward above):
// reward_id is namespaced `bot9708:<rewardId>` so ids from the two
// placements can never collide, and the row lands in the same
// offerwall_rewards table, so it shows in Admin -> OfferWall, admin
// History and the user's History/balance exactly like a 6309 reward.
// SECURITY: credit happens ONLY if GIGAPUB_SECRET_KEY is configured AND
// the sha1 hash verifies (timing-safe). With no secret set we cannot
// distinguish Gigapub from anyone else, so we log the attempt and
// answer 503 WITHOUT inserting or crediting — recording an unverified
// "pending" row would let strangers plant fake rows for admin approval.
// Gigapub can retry after the secret is set; nothing is lost silently
// because the 503 is visible in Gigapub's postback log + our server log.
// Amount unit: the bot Offerwall currency is Taka (exchange rate set by
// Kamrul in Gigapub), so `amount` is credited like the Mini App path:
// amount x offerwall_user_share_percent%, capped at offerwall_max_reward
// (admin-editable, single source of truth). Manual-approval / unit-
// verified / disabled / banned / BD-gate states record a PENDING row
// (admin can approve later) instead of dropping an earned reward.
// NOTE: req IP here is Gigapub's server, NOT the user — never use it for
// country detection; event country falls back to the stored user country.
function gigapubPostbackHash(userId, projectId, rewardId, amount, secret) {
  return crypto.createHash('sha1')
    .update(`${userId}:${projectId}:${rewardId}:${amount}:${secret}`)
    .digest('hex');
}
async function gigapubPostbackHandler(req, res) {
  const body = Object.assign({}, req.query || {}, req.body || {});
  const userId = body.userId != null ? String(body.userId) : '';
  const projectId = body.projectId != null && body.projectId !== '' ? String(body.projectId) : String(GIGAPUB_BOT_ID);
  const rewardId = body.rewardId != null ? String(body.rewardId) : '';
  const amountRaw = body.amount;
  const hash = body.hash != null ? String(body.hash).toLowerCase() : '';
  if (!/^\d{5,15}$/.test(userId) || !rewardId || rewardId.length > 128 ||
      !/^[A-Za-z0-9._:-]+$/.test(rewardId) || amountRaw == null || amountRaw === '') {
    return res.status(400).send('Bad Request');
  }
  if (projectId !== String(GIGAPUB_BOT_ID)) {
    console.error('postback: unexpected projectId', projectId, 'rewardId', rewardId);
    return res.status(400).send('Unknown project');
  }
  const raw = Number(amountRaw);
  if (!isFinite(raw) || raw <= 0) return res.status(400).send('Invalid amount');
  if (!GIGAPUB_SECRET_KEY) {
    console.error('postback PENDING (GIGAPUB_SECRET_KEY not set, not credited):',
      'userId', userId, 'projectId', projectId, 'rewardId', rewardId, 'amount', String(amountRaw));
    return res.status(503).send('Postback not configured');
  }
  if (!/^[a-f0-9]{40}$/.test(hash)) return res.status(403).send('Invalid hash');
  // Accept the amount exactly as sent, plus its plain-number form
  // ("31.20" vs 31.2) — every candidate still needs the secret.
  const amountForms = [...new Set([String(amountRaw), String(raw)])];
  const hashOk = amountForms.some(function (a) {
    const expected = gigapubPostbackHash(userId, projectId, rewardId, a, GIGAPUB_SECRET_KEY);
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(hash));
  });
  if (!hashOk) {
    console.error('postback: hash mismatch, userId', userId, 'rewardId', rewardId);
    return res.status(403).send('Invalid hash');
  }
  const telegram_id = Number(userId);
  const settings = await getSettings();
  const user = await getOrCreateUser(telegram_id, null, null);
  if (!user) return res.status(500).send('User lookup failed');
  const share = Math.min(100, Math.max(0, Number(settings.offerwall_user_share_percent != null ? settings.offerwall_user_share_percent : 40)));
  const cap = Number(settings.offerwall_max_reward || 5);
  const credit = Math.min(cap, Math.round(raw * share) / 100);
  if (credit <= 0) return res.status(400).send('Invalid amount');
  const dbRewardId = 'bot' + GIGAPUB_BOT_ID + ':' + rewardId;
  // BD gate uses the STORED user country only (req IP is Gigapub's).
  const bdBlocked = !settings.bd_allowed && user.country === 'BD';
  const manual = !!settings.maintenance_mode || !settings.offerwall_enabled || settings.offerwall_manual_approval !== false ||
    !settings.offerwall_unit_verified || !!user.banned || bdBlocked;
  const existing = await supabase.from('offerwall_rewards')
    .select('id, status, amount').eq('reward_id', dbRewardId).single();
  if (existing.data) {
    if (existing.data.status === 'pending' && !manual) {
      const credit0 = Number(existing.data.amount || 0);
      const upd0 = await supabase.from('offerwall_rewards')
        .update({ status: 'credited' }).eq('id', existing.data.id).eq('status', 'pending').select('id');
      if (!upd0.error && upd0.data && upd0.data.length && credit0 > 0) {
        const bal0 = await adjustBalance(telegram_id, credit0, { touchLastSeen: true });
        if (!bal0.ok) {
          await supabase.from('offerwall_rewards').update({ status: 'pending' }).eq('id', existing.data.id);
          return res.status(500).send('Credit failed');
        }
        await insertEvent('transactions', {
          telegram_id, kind: 'offerwall', amount: credit0,
          label: 'OfferWall task', status: 'credited'
        }, null, user);
      }
    }
    return res.send('OK'); // duplicate: already recorded/credited once
  }
  const rowStatus = manual ? 'pending' : 'credited';
  let ins = await insertEvent('offerwall_rewards', {
    telegram_id, reward_id: dbRewardId, amount: credit, raw_amount: raw,
    user_share_percent: share, provider: 'gigapub',
    status: rowStatus, description: 'Gigapub Bot OfferWall (' + GIGAPUB_BOT_ID + ')'
  }, null, user);
  if (ins.error && /column|schema cache/i.test(ins.error.message || '')) {
    ins = await insertEvent('offerwall_rewards', {
      telegram_id, reward_id: dbRewardId, amount: credit, provider: 'gigapub', status: rowStatus
    }, null, user);
  }
  if (ins.error) {
    if (isUniqueViolation(ins.error)) return res.send('OK'); // race: duplicate
    console.error('postback insert failed', ins.error.message);
    return res.status(500).send('Record failed');
  }
  if (manual) return res.send('OK'); // pending for admin approval
  const bal = await adjustBalance(telegram_id, credit, { touchLastSeen: true });
  if (!bal.ok) {
    // Roll the row back to pending so Gigapub's retry (or admin approve)
    // credits it — never leave a "credited" row with no balance change.
    await supabase.from('offerwall_rewards').update({ status: 'pending' }).eq('reward_id', dbRewardId);
    console.error('postback balance update failed', bal.error);
    return res.status(500).send('Credit failed');
  }
  await insertEvent('transactions', {
    telegram_id, kind: 'offerwall', amount: credit,
    label: 'OfferWall task', status: 'credited'
  }, null, user);
  return res.send('OK');
}
app.get('/postback', gigapubPostbackHandler);
app.post('/postback', gigapubPostbackHandler);

// ---- 7c. Gigapub Mini App rewarded-ad postback (Pikzo #6309, S2S) ----
// GET /gigapub/miniapp-postback?user_id={user_id}&transaction_id={transaction_id}&show_tag={show_tag}&key=<shared token>
// Developer -> Tools -> Mini Apps Postback (S2S), Kamrul screenshot
// 2026-12-29. Gigapub sends this GET when a rewarded ad finishes; the
// only macros are {user_id} {transaction_id} {show_tag} — there is NO
// hash/signature, so authenticity comes from our own shared token in
// the URL (key=...), checked timing-safe against GIGAPUB_POSTBACK_TOKEN
// (Render env). Kamrul sets the SAME token in Render and in the URL he
// pastes into Gigapub; it never travels through chat or the repo.
// Gigapub guidance from the panel: dedupe by {transaction_id}; config
// changes take up to 1h; error rate above 30% auto-pauses delivery for
// 10 minutes — so every well-formed authenticated call answers 200
// (credited, duplicate, pending and test alike); only malformed input
// (400) and a wrong token (403) are errors, which real Gigapub traffic
// with the correct URL never triggers.
// CREDIT RULES (same as /ad-reward, never double):
//  - amount always from admin settings (reward_per_ad), never the call;
//  - transaction_id dedupe via ad_events.reward_id 'giga6309:<tx>'
//    (unique constraint = race-safe);
//  - if the client claim already credited this ad (any client-path
//    credit in the last 10 minutes), the postback is recorded as
//    status 'verified' amount 0 — proof of completion, no second pay;
//  - otherwise (client claim missed/failed) the postback itself
//    credits, subject to maintenance, gigapub_enabled, ban, stored-
//    country BD gate, hourly/daily limits and the minimum interval;
//    blocked/limit cases are recorded 'verified_pending' for admin
//    review (visible in Admin History) instead of being dropped, and
//    a later Gigapub retry can still credit them once unblocked;
//  - unknown user (incl. the panel's test user) = 200, no row, no
//    user created, no balance touched.
// NOTE: req IP is Gigapub's server, never the user's — no country or
// device checks from it; stored user country only, like /postback.
function gigapubPostbackTokenOk(given) {
  if (!GIGAPUB_POSTBACK_TOKEN || !given) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(GIGAPUB_POSTBACK_TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
}
async function gigapubMiniAppPostbackHandler(req, res) {
  const q = req.query || {};
  const userId = q.user_id != null ? String(q.user_id) : '';
  const txId = q.transaction_id != null ? String(q.transaction_id) : '';
  const showTag = q.show_tag != null ? String(q.show_tag) : '';
  if (!/^\d{5,15}$/.test(userId) || !/^[A-Za-z0-9._:-]{1,128}$/.test(txId) ||
      (showTag && !/^[A-Za-z0-9._:-]{1,64}$/.test(showTag))) {
    pwLog('warn', 'gigapub_postback_malformed', { user_id: userId.slice(0, 20), tx: txId.slice(0, 40) });
    return res.status(400).json({ ok: false, error: 'bad request' });
  }
  if (!GIGAPUB_POSTBACK_TOKEN) {
    // Not configured yet: answer 200 so Gigapub's error rate never
    // pauses delivery; nothing is recorded or credited. Kamrul's
    // setup order (Render env first, then Gigapub Save + test) means
    // real traffic should never see this state.
    pwLog('warn', 'gigapub_postback_not_configured', { user_id: userId, tx: txId });
    return res.json({ ok: false, configured: false, credited: false });
  }
  if (!gigapubPostbackTokenOk(q.key)) {
    pwLog('warn', 'gigapub_postback_auth_failed', { user_id: userId, tx: txId });
    return res.status(403).json({ ok: false, error: 'forbidden' });
  }
  // Panel "Send Test Postback" values (user 123456789 / tx_test_001):
  // acknowledge, never create a user or touch a balance.
  if (userId === '123456789' || /^tx_test/i.test(txId)) {
    pwLog('info', 'gigapub_postback_test', { user_id: userId, tx: txId, show_tag: showTag });
    return res.json({ ok: true, test: true, credited: false });
  }
  const telegram_id = Number(userId);
  const settings = await getSettings();
  const userQ = await supabase.from('users').select('*').eq('telegram_id', telegram_id).single();
  const user = userQ.data;
  if (!user) {
    pwLog('warn', 'gigapub_postback_unknown_user', { user_id: userId, tx: txId });
    return res.json({ ok: true, credited: false, reason: 'unknown_user' });
  }
  const rewardId = 'giga6309:' + txId;
  const credit = Math.round(Number(settings.reward_per_ad) * 100) / 100;
  const existing = await supabase.from('ad_events')
    .select('id, status, amount').eq('reward_id', rewardId).single();
  if (existing.data && existing.data.status !== 'verified_pending') {
    pwLog('info', 'gigapub_postback_duplicate', { user_id: userId, tx: txId, status: existing.data.status });
    return res.json({ ok: true, credited: false, duplicate: true });
  }
  // Same gates as /ad-reward (stored country only — see NOTE above).
  let blocked = null;
  if (settings.maintenance_mode) blocked = 'maintenance';
  else if (settings.gigapub_enabled === false) blocked = 'ads_disabled';
  else if (user.banned) blocked = 'banned';
  else if (!settings.bd_allowed && user.country === 'BD') blocked = 'bd_not_allowed';
  const [h, d, lastAd, lastClient] = await Promise.all([
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dhakaHourStart()),
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).eq('status', 'credited').gte('created_at', dhakaDayStart()),
    supabase.from('ad_events').select('created_at').eq('telegram_id', telegram_id).eq('status', 'credited').order('created_at', { ascending: false }).limit(1),
    supabase.from('ad_events').select('created_at').eq('telegram_id', telegram_id).eq('status', 'credited')
      .not('reward_id', 'like', 'giga6309:%').order('created_at', { ascending: false }).limit(1)
  ]);
  if (!blocked && (h.count || 0) >= settings.hourly_limit) blocked = 'hourly_limit';
  if (!blocked && (d.count || 0) >= settings.daily_limit) blocked = 'daily_limit';
  const minInterval = Math.max(AD_MIN_INTERVAL_MS, Number(settings.ad_cooldown_seconds || 0) * 1000);
  const lastAt = lastAd.data && lastAd.data.length ? new Date(lastAd.data[0].created_at).getTime() : 0;
  if (!blocked && lastAt && Date.now() - lastAt < minInterval) blocked = 'too_fast';
  // Client claim already paid this ad -> verified proof, no second pay.
  const lastClientAt = lastClient.data && lastClient.data.length ? new Date(lastClient.data[0].created_at).getTime() : 0;
  const alreadyPaidByClient = !existing.data && lastClientAt && (Date.now() - lastClientAt < 10 * 60 * 1000);
  async function record(status, amount) {
    if (existing.data) {
      const upd = await supabase.from('ad_events')
        .update({ status, amount }).eq('id', existing.data.id).eq('status', 'verified_pending').select('id');
      if (upd.error) return { error: upd.error };
      if (!upd.data || !upd.data.length) return { duplicate: true };
      return {};
    }
    const ins = await insertEvent('ad_events',
      { telegram_id, reward_id: rewardId, amount, provider: 'gigapub_postback', status }, null, user);
    if (ins.error && isUniqueViolation(ins.error)) return { duplicate: true };
    return ins;
  }
  if (alreadyPaidByClient) {
    const r = await record('verified', 0);
    if (r.error) { pwLog('error', 'gigapub_postback_record_failed', { user_id: userId, tx: txId, error: r.error.message }); return res.status(500).json({ ok: false, error: 'record failed' }); }
    pwLog('info', 'gigapub_postback_verified_client_paid', { user_id: userId, tx: txId, show_tag: showTag });
    return res.json({ ok: true, credited: false, verified: true, duplicate: !!r.duplicate });
  }
  if (blocked) {
    const r = await record('verified_pending', credit);
    if (r.error) { pwLog('error', 'gigapub_postback_record_failed', { user_id: userId, tx: txId, error: r.error.message }); return res.status(500).json({ ok: false, error: 'record failed' }); }
    pwLog('info', 'gigapub_postback_pending', { user_id: userId, tx: txId, reason: blocked, show_tag: showTag });
    return res.json({ ok: true, credited: false, pending: true, reason: blocked });
  }
  const r = await record('credited', credit);
  if (r.duplicate) return res.json({ ok: true, credited: false, duplicate: true });
  if (r.error) { pwLog('error', 'gigapub_postback_record_failed', { user_id: userId, tx: txId, error: r.error.message }); return res.status(500).json({ ok: false, error: 'record failed' }); }
  const adj = await adjustBalance(telegram_id, credit, { totalAdsDelta: 1, touchLastSeen: true });
  if (!adj.ok) {
    // Roll back to pending + 500 so Gigapub retries and the retry path
    // above credits it — never a 'credited' row with no balance change.
    await supabase.from('ad_events').update({ status: 'verified_pending' }).eq('reward_id', rewardId);
    pwLog('error', 'gigapub_postback_balance_failed', { user_id: userId, tx: txId, error: adj.error });
    return res.status(500).json({ ok: false, error: 'credit failed' });
  }
  const newTotal = adj.total_ads != null ? adj.total_ads : (user.total_ads || 0) + 1;
  await payReferralCommission(user, credit, newTotal, settings);
  pwLog('info', 'gigapub_postback_credited', { user_id: userId, tx: txId, amount: credit, show_tag: showTag });
  return res.json({ ok: true, credited: true, amount: credit });
}
app.get('/gigapub/miniapp-postback', gigapubMiniAppPostbackHandler);

// ---- 7d. Gigapub Publisher Statistics API (Developer -> Tools) ----
// POST https://stat-api.gigapub.tech/v1/statistic with Bearer key +
// x-partner-id (docs.giga.pub/statistics-api.html, checked 2026-12-29).
// Mini App rows: impressions, clicks, income (USD), cpm (USD) — the
// Mini App API has NO requests/fill_rate (those exist only on the
// Website API), so fill rate is honestly reported as null here.
// Admin-only; key from Render env GIGAPUB_STATS_API_KEY (Kamrul pastes
// it there, never chat/repo). Absent key = graceful configured:false.
// 10-minute in-memory cache (rate limit is 60 req/min per partner).
let gigapubStatsCache = null; // { at, days, data }
function gigapubStatsConfigured() { return !!GIGAPUB_STATS_API_KEY; }
async function fetchGigapubStats(daysRaw) {
  if (!gigapubStatsConfigured()) {
    return { ok: false, configured: false, error: 'GIGAPUB_STATS_API_KEY not set in Render env' };
  }
  const days = Math.min(31, Math.max(1, parseInt(daysRaw, 10) || 7));
  if (gigapubStatsCache && gigapubStatsCache.days === days && Date.now() - gigapubStatsCache.at < 10 * 60 * 1000) {
    return Object.assign({ cached: true }, gigapubStatsCache.data);
  }
  const end = new Date();
  const start = new Date(Date.now() - (days - 1) * 86400000);
  const iso = d => d.toISOString().slice(0, 10); // UTC dates per docs
  try {
    const r = await fetchWithTimeout('https://stat-api.gigapub.tech/v1/statistic', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + GIGAPUB_STATS_API_KEY,
        'x-partner-id': String(GIGAPUB_PARTNER_ID),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        start_date: iso(start), end_date: iso(end), group_by: 'date',
        filters: { project_id: [Number(GIGAPUB_MINIAPP_PROJECT_ID) || 6309] }
      })
    }, 15000);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.status !== 'ok') {
      pwLog('error', 'gigapub_stats_failed', { status: r.status });
      return { ok: false, configured: true, error: 'Gigapub statistics request failed (' + r.status + ')' };
    }
    const rows = (j.data && j.data.rows) || [];
    const totals = rows.reduce((a, x) => ({
      impressions: a.impressions + Number(x.impressions || 0),
      clicks: a.clicks + Number(x.clicks || 0),
      income_usd: Math.round((a.income_usd + Number(x.income || 0)) * 1000) / 1000
    }), { impressions: 0, clicks: 0, income_usd: 0 });
    totals.cpm_usd = totals.impressions ? Math.round(totals.income_usd / totals.impressions * 1000 * 1000) / 1000 : 0;
    totals.fill_rate = null; // not provided by the Mini App Statistics API
    const data = { ok: true, configured: true, project_id: Number(GIGAPUB_MINIAPP_PROJECT_ID) || 6309,
      days, start_date: iso(start), end_date: iso(end), rows, totals };
    gigapubStatsCache = { at: Date.now(), days, data };
    return data;
  } catch (e) {
    pwLog('error', 'gigapub_stats_failed', { error: String(e && e.message || e) });
    return { ok: false, configured: true, error: 'Gigapub statistics unreachable' };
  }
}
app.get('/admin/gigapub-stats', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const data = await fetchGigapubStats(req.query.days);
  if (!data.ok && data.configured) return res.status(502).json(data);
  return res.json(data);
});


// ---- Admin analysis (Kamrul, 2026-12-29) — READ-ONLY ----
// One summary for Kamrul (bot /admin in Bangla) and KIRO (GET
// /admin/analysis JSON via existing adminAuth: 6-digit-code session or
// admin initData). No writes anywhere: no balance/settings/data change,
// maintenance untouched. A failed sub-query lands in `warnings`, the
// rest still answers. Gigapub absent key = configured:false, not error.
const PW_VERSION = 'work-hours-setting-2026-12-30-1';
function r2(n) { return Math.round(Number(n || 0) * 100) / 100; }
async function buildAnalysis() {
  const warnings = [];
  const dayStart = dhakaDayStart();
  const q = async (name, promise) => {
    try { const r = await promise; if (r && r.error) warnings.push(name + ': ' + r.error.message); return r || {}; }
    catch (e) { warnings.push(name + ': ' + String(e && e.message || e)); return {}; }
  };
  const [raw, usersC, activeC, newC, adsToday, balances, pendW, pendO, refs, gigapub] = await Promise.all([
    getRawSettings().catch(e => { warnings.push('settings: ' + String(e && e.message || e)); return Object.assign({}, SETTINGS_DEFAULTS); }),
    q('users_total', supabase.from('users').select('telegram_id', { count: 'exact', head: true })),
    q('active_today', supabase.from('users').select('telegram_id', { count: 'exact', head: true }).gte('last_seen_at', dayStart)),
    q('new_today', supabase.from('users').select('telegram_id', { count: 'exact', head: true }).gte('created_at', dayStart)),
    q('ads_today', supabase.from('ad_events').select('telegram_id, amount').eq('status', 'credited').gte('created_at', dayStart).limit(50000)),
    q('balances', supabase.from('users').select('balance, total_ads, referral_earned').limit(10000)),
    q('withdrawals_pending', supabase.from('withdrawals').select('amount').eq('status', 'pending').limit(10000)),
    q('offerwall_pending', supabase.from('offerwall_rewards').select('amount').eq('status', 'pending').limit(10000)),
    q('referrals', supabase.from('referrals').select('verified, commission_earned').limit(10000)),
    fetchGigapubStats(7).catch(e => ({ ok: false, configured: gigapubStatsConfigured(), error: String(e && e.message || e) }))
  ]);
  const eff = effectiveSettings(raw);
  const adRows = adsToday.data || [];
  const balRows = balances.data || [];
  const refRows = refs.data || [];
  const minWithdraw = Number(eff.min_withdraw || 100);
  return {
    ok: true, read_only: true, version: PW_VERSION,
    generated_at: new Date().toISOString(), dhaka_date: dhakaDateString(),
    health: { uptime_s: Math.round(process.uptime()), p95_ms: pwP95(), p95_samples: pwDurations.length,
      errors_5xx_total: pwErrorTotal, recent_errors: pwErrors.slice(-10) },
    status: { maintenance_effective: !!eff.maintenance_effective, maintenance_manual: !!eff.maintenance_manual,
      work_window_open: !!eff.work_window_open, work_hours: eff.work_hours || '10:00-18:00 Asia/Dhaka',
      work_override_until: raw.work_override_until || null, bd_allowed: !!eff.bd_allowed,
      reward_per_ad: Number(eff.reward_per_ad || 0), hourly_limit: Number(eff.hourly_limit || 0),
      daily_limit: Number(eff.daily_limit || 0), min_withdraw: minWithdraw,
      offerwall_enabled: !!eff.offerwall_enabled, offerwall_manual_approval: !!eff.offerwall_manual_approval,
      missions_enabled: !!eff.missions_enabled },
    users: { total: usersC.count || 0, active_today: activeC.count || 0, new_today: newC.count || 0,
      ad_active_today: new Set(adRows.map(r => r.telegram_id)).size },
    ads_today: { credited_count: adRows.length, credited_amount_bdt: r2(adRows.reduce((a, r) => a + Number(r.amount || 0), 0)),
      total_ads_all_time: balRows.reduce((a, u) => a + Number(u.total_ads || 0), 0) },
    balance_liability: { total_balance_bdt: r2(balRows.reduce((a, u) => a + Number(u.balance || 0), 0)),
      users_at_or_above_min_withdraw: balRows.filter(u => Number(u.balance || 0) >= minWithdraw).length },
    withdrawals: { pending_count: (pendW.data || []).length,
      pending_amount_bdt: r2((pendW.data || []).reduce((a, w) => a + Number(w.amount || 0), 0)) },
    offerwall: { pending_count: (pendO.data || []).length,
      pending_amount_bdt: r2((pendO.data || []).reduce((a, w) => a + Number(w.amount || 0), 0)) },
    referrals: { total: refRows.length, verified: refRows.filter(r => r.verified).length,
      commission_earned_bdt: r2(refRows.reduce((a, r) => a + Number(r.commission_earned || 0), 0)),
      referral_earned_total_bdt: r2(balRows.reduce((a, u) => a + Number(u.referral_earned || 0), 0)) },
    gigapub: gigapub && gigapub.ok
      ? { configured: true, ok: true, days: gigapub.days, cached: !!gigapub.cached, totals: gigapub.totals }
      : { configured: !!(gigapub && gigapub.configured), ok: false,
          note: gigapub && gigapub.configured ? (gigapub.error || 'Gigapub stats failed')
            : 'GIGAPUB_STATS_API_KEY Render env-এ নেই — Kamrul বসালে CPM/income আসবে' },
    warnings
  };
}
function formatAnalysisBangla(a) {
  const yn = b => b ? 'হ্যাঁ ✅' : 'না ❌';
  const g = a.gigapub || {};
  const gigapubLine = g.ok && g.totals
    ? '📡 Gigapub (' + g.days + ' দিন): impression ' + g.totals.impressions + ', click ' + g.totals.clicks +
      ', income $' + g.totals.income_usd + ', CPM $' + g.totals.cpm_usd
    : '📡 Gigapub: ' + (g.note || 'stats পাওয়া যায়নি');
  const lines = [
    '📊 ProfitWay Analysis — ' + a.dhaka_date + ' (ঢাকা)',
    '━━━━━━━━━━━━━━━',
    '🛠️ Maintenance: ' + yn(a.status.maintenance_effective) + ' (manual: ' + yn(a.status.maintenance_manual) + ')',
    '🕙 কাজের সময় (' + a.status.work_hours + '): ' + (a.status.work_window_open ? 'খোলা ✅' : 'বন্ধ ❌'),
    '🎬 প্রতি অ্যাড: ৳' + a.status.reward_per_ad + ' | limit ' + a.status.hourly_limit + '/ঘণ্টা, ' + a.status.daily_limit + '/দিন',
    '👥 User মোট: ' + a.users.total + ' | আজ active: ' + a.users.active_today + ' | আজ নতুন: ' + a.users.new_today,
    '🎯 আজ অ্যাড: ' + a.ads_today.credited_count + 'টি = ৳' + a.ads_today.credited_amount_bdt +
      ' (' + a.users.ad_active_today + ' জন user)',
    '💰 মোট balance দায়: ৳' + a.balance_liability.total_balance_bdt +
      ' | ৳' + a.status.min_withdraw + '+ পৌঁছেছে: ' + a.balance_liability.users_at_or_above_min_withdraw + ' জন',
    '💸 Withdrawal pending: ' + a.withdrawals.pending_count + 'টি = ৳' + a.withdrawals.pending_amount_bdt,
    '🧱 OfferWall pending: ' + a.offerwall.pending_count + 'টি = ৳' + a.offerwall.pending_amount_bdt +
      (a.status.offerwall_manual_approval ? ' (manual approval ON)' : ''),
    '👥 Referral: মোট ' + a.referrals.total + ', verified ' + a.referrals.verified +
      ', commission ৳' + a.referrals.commission_earned_bdt,
    gigapubLine,
    '⚡ Server: uptime ' + Math.floor(a.health.uptime_s / 60) + ' মিনিট, p95 ' +
      (a.health.p95_ms == null ? '—' : a.health.p95_ms + 'ms') + ', error(5xx) মোট ' + a.health.errors_5xx_total,
    '🔖 Version: ' + a.version
  ];
  if (a.warnings && a.warnings.length) lines.push('⚠️ কিছু তথ্য আসেনি: ' + a.warnings.join('; '));
  lines.push('', 'ℹ️ এটা শুধু দেখার জন্য — কোনো balance/settings বদলায়নি।');
  return lines.join('\n');
}
// Bot admin identity: ONLY Kamrul (ADMIN_TELEGRAM_ID), ONLY private chat
// with the bot. Groups/channels/other users get silence (no exposure).
function isAdminBotMessage(msg) {
  return !!(ADMIN_ID && msg && msg.from && String(msg.from.id) === String(ADMIN_ID) &&
    msg.chat && msg.chat.type === 'private' && String(msg.chat.id) === String(ADMIN_ID));
}
app.get('/admin/analysis', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  try { return res.json(await buildAnalysis()); }
  catch (e) { pwLog('error', 'admin_analysis_failed', { error: String(e && e.message || e) }); return res.status(500).json({ ok: false, error: 'analysis failed' }); }
});

// ---- Admin OfferWall approvals (manual approval section) ----
// GET /admin/offerwall -> conversions + stats. Approve credits the user
// balance exactly once (status guard pending->credited); reject only
// marks the row. Rows are never deleted (data-protection rule).
app.get('/admin/offerwall', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
  const offset = Math.min(100000, Math.max(0, parseInt(req.query.offset, 10) || 0));
  let q = await supabase.from('offerwall_rewards')
    .select('id, telegram_id, reward_id, amount, raw_amount, user_share_percent, provider, status, description, created_at')
    .order('created_at', { ascending: false }).range(offset, offset + limit - 1);
  if (q.error && /column|schema cache/i.test(q.error.message || '')) {
    q = await supabase.from('offerwall_rewards')
      .select('id, telegram_id, reward_id, amount, provider, status, created_at')
      .order('created_at', { ascending: false }).range(offset, offset + limit - 1);
  }
  if (q.error) return res.status(500).json({ error: q.error.message });
  const rows = q.data || [];
  const ids = [...new Set(rows.map(r => r.telegram_id))];
  const usersById = {};
  if (ids.length) {
    const uq = await supabase.from('users').select('telegram_id, name, username, country').in('telegram_id', ids);
    (uq.data || []).forEach(u => { usersById[u.telegram_id] = u; });
  }
  const conversions = rows.map(r => Object.assign({}, r, {
    name: (usersById[r.telegram_id] || {}).name || 'User',
    username: (usersById[r.telegram_id] || {}).username || '',
    country: (usersById[r.telegram_id] || {}).country || ''
  }));
  const stats = {
    total_revenue: Math.round(rows.reduce((a, r) => a + Number(r.raw_amount || 0), 0) * 100) / 100,
    user_rewards: Math.round(rows.filter(r => r.status === 'credited').reduce((a, r) => a + Number(r.amount || 0), 0) * 100) / 100,
    pending_count: rows.filter(r => r.status === 'pending').length,
    approved_count: rows.filter(r => r.status === 'credited').length,
    rejected_count: rows.filter(r => r.status === 'rejected').length
  };
  return res.json({ conversions, stats });
});
app.post('/admin/offerwall/:id/approve', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const id = Number(req.params.id);
  const rowQ = await supabase.from('offerwall_rewards').select('*').eq('id', id).single();
  if (!rowQ.data) return res.status(404).json({ error: 'conversion not found' });
  const row = rowQ.data;
  if (row.status === 'credited') return res.json({ ok: true, duplicate: true });
  if (row.status !== 'pending') return res.status(400).json({ error: 'already ' + row.status });
  // Status guard: only the first approve wins, credit happens once.
  const upd = await supabase.from('offerwall_rewards')
    .update({ status: 'credited' }).eq('id', id).eq('status', 'pending').select('id');
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  if (!upd.data || !upd.data.length) return res.json({ ok: true, duplicate: true });
  const credit = Number(row.amount || 0);
  const uq = await supabase.from('users').select('balance, country').eq('telegram_id', row.telegram_id).single();
  const adj = await adjustBalance(row.telegram_id, credit, { touchLastSeen: true });
  if (!adj.ok) {
    await supabase.from('offerwall_rewards').update({ status: 'pending' }).eq('id', id);
    return res.status(500).json({ error: adj.error });
  }
  const newBalance = adj.balance;
  await insertEvent('transactions', {
    telegram_id: row.telegram_id, kind: 'offerwall', amount: credit,
    label: 'OfferWall task', status: 'credited'
  }, null, uq.data, row.country ? { country: { country: row.country, country_source: row.country_source || 'event' } } : null);
  return res.json({ ok: true, credited: credit, balance: newBalance });
});
app.post('/admin/offerwall/:id/reject', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const id = Number(req.params.id);
  const upd = await supabase.from('offerwall_rewards')
    .update({ status: 'rejected' }).eq('id', id).eq('status', 'pending').select('id');
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  if (!upd.data || !upd.data.length) return res.status(400).json({ error: 'not pending' });
  return res.json({ ok: true });
});

// ---- 8. Admin (initData-verified, ADMIN_TELEGRAM_ID only — see adminAuth) ----
app.get('/admin/dashboard', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const [users, pending, ads, allUsers, pendRows, paidRows, refCount] = await Promise.all([
    supabase.from('users').select('telegram_id', { count: 'exact', head: true }),
    supabase.from('withdrawals').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('status', 'credited').gte('created_at', new Date(Date.now() - 24 * 3600 * 1000).toISOString()),
    supabase.from('users').select('balance, total_ads, country, referral_earned').limit(10000),
    supabase.from('withdrawals').select('amount').eq('status', 'pending').limit(10000),
    supabase.from('withdrawals').select('amount').in('status', ['approved', 'paid']).limit(10000),
    supabase.from('referrals').select('id', { count: 'exact', head: true })
  ]);
  const rows = allUsers.data || [];
  const byCountry = {};
  for (const u of rows) { const c = u.country || 'unknown'; byCountry[c] = byCountry[c] || { users: 0, ads: 0 }; byCountry[c].users++; byCountry[c].ads += u.total_ads || 0; }
  return res.json({
    total_users: users.count || 0, pending_withdrawals: pending.count || 0, ads_last_24h: ads.count || 0,
    total_ads: rows.reduce((a, u) => a + (u.total_ads || 0), 0),
    total_balance: Math.round(rows.reduce((a, u) => a + Number(u.balance || 0), 0) * 100) / 100,
    pending_amount: Math.round((pendRows.data || []).reduce((a, w) => a + Number(w.amount || 0), 0) * 100) / 100,
    paid_amount: Math.round((paidRows.data || []).reduce((a, w) => a + Number(w.amount || 0), 0) * 100) / 100,
    total_referrals: refCount.count || 0,
    referral_earned: Math.round(rows.reduce((a, u) => a + Number(u.referral_earned || 0), 0) * 100) / 100,
    by_country: byCountry
  });
});
app.get('/admin/referral', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const [refs, claims, users] = await Promise.all([
    supabase.from('referrals').select('referrer_id,referred_id,verified,commission_earned,created_at').order('created_at',{ascending:false}).limit(10000),
    supabase.from('referral_milestone_claims').select('telegram_id,tier,amount,created_at').limit(10000),
    supabase.from('users').select('telegram_id,name,username,referral_earned,referred_by,created_at').limit(10000)
  ]);
  const R=refs.data||[], C=claims.data||[], U={}; (users.data||[]).forEach(u=>U[u.telegram_id]=u);
  const seen=new Set(R.map(r=>r.referred_id));
  (users.data||[]).forEach(u=>{ if(u.referred_by && !seen.has(u.telegram_id)) R.push({referrer_id:u.referred_by,referred_id:u.telegram_id,verified:false,commission_earned:0,created_at:u.created_at}); });
  R.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  const by={};
  R.forEach(r=>{const b=by[r.referrer_id]=by[r.referrer_id]||{telegram_id:r.referrer_id,total:0,verified:0,commission:0};b.total++;if(r.verified)b.verified++;b.commission+=Number(r.commission_earned||0);});
  const top=Object.values(by).sort((a,b)=>b.verified-a.verified||b.total-a.total).slice(0,10).map(b=>({...b,name:(U[b.telegram_id]||{}).name||'',username:(U[b.telegram_id]||{}).username||'',commission:Math.round(b.commission*100)/100,earned:Number((U[b.telegram_id]||{}).referral_earned||0)}));
  const recent=R.slice(0,15).map(r=>({...r,referrer_name:(U[r.referrer_id]||{}).name||'',referred_name:(U[r.referred_id]||{}).name||''}));
  return res.json({total:R.length,verified:R.filter(r=>r.verified).length,pending:R.filter(r=>!r.verified).length,
    commission:Math.round(R.reduce((a,r)=>a+Number(r.commission_earned||0),0)*100)/100,
    milestone_claims:C.length,milestone_paid:Math.round(C.reduce((a,c)=>a+Number(c.amount||0),0)*100)/100,top,recent});
});
// Users list (search by Telegram ID / name / username). Was demo-only in
// the admin panel before this endpoint existed.
app.get('/admin/users', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const q = String(req.query.search || '').trim();
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.min(100000, Math.max(0, parseInt(req.query.offset, 10) || 0));
  let query = supabase.from('users').select('telegram_id, name, username, country, balance, total_ads, banned, created_at').order('created_at', { ascending: false }).range(offset, offset + limit - 1);
  if (q) {
    if (/^\d+$/.test(q)) query = query.eq('telegram_id', Number(q));
    // PRODUCTION-32 #12: strip PostgREST filter syntax from search text so it
    // can never break out of the ilike pattern.
    else { const safe = q.replace(/[,()*%\\]/g, ' ').trim(); if (safe) query = query.or('name.ilike.%' + safe + '%,username.ilike.%' + safe + '%'); }
  }
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ users: data || [] });
});
app.post('/admin/users/:id/ban', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const banned = !!(req.body && req.body.banned);
  const upd = await supabase.from('users').update({ banned }).eq('telegram_id', req.params.id).select('telegram_id, banned').single();
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  return res.json({ ok: true, user: upd.data });
});
// Admin manual balance adjustment (+/- amount, floored at 0, ledger row).
app.post('/admin/users/:id/balance', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const amount = Number(req.body && req.body.amount);
  if (!isFinite(amount) || amount === 0) return res.status(400).json({ error: 'non-zero amount required' });
  const { data: user } = await supabase.from('users').select('telegram_id, balance, country').eq('telegram_id', req.params.id).single();
  if (!user) return res.status(404).json({ error: 'user not found' });
  const adj = await adjustBalance(Number(req.params.id), amount, { floorZero: true });
  if (!adj.ok) return res.status(500).json({ error: adj.error });
  const newBalance = adj.balance;
  await insertEvent('transactions', {
    telegram_id: Number(req.params.id), kind: 'adjustment', amount,
    label: 'Admin adjustment', status: 'credited'
  }, null, user);
  return res.json({ ok: true, telegram_id: Number(req.params.id), amount, balance: newBalance });
});
// Withdrawals list (optional ?status=pending|approved|rejected|paid).
app.get('/admin/withdrawals', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const status = String(req.query.status || '');
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.min(100000, Math.max(0, parseInt(req.query.offset, 10) || 0));
  let query = supabase.from('withdrawals').select('*').order('created_at', { ascending: false }).range(offset, offset + limit - 1);
  if (status) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  const rows = data || [];
  // Attach user name/username so admin table shows who requested.
  const ids = [...new Set(rows.map(r => r.telegram_id).filter(Boolean))];
  if (ids.length) {
    const { data: us } = await supabase.from('users').select('telegram_id,name,username').in('telegram_id', ids);
    const byId = {}; (us || []).forEach(u => { byId[u.telegram_id] = u; });
    rows.forEach(r => { const u = byId[r.telegram_id] || {}; r.user_name = u.name || ''; r.username = u.username || ''; });
  }
  return res.json({ withdrawals: rows });
});
// Full transaction history for the admin History tab: ad rewards,
// check-ins, missions, OfferWall and withdrawals merged, newest first.
// Optional ?telegram_id= (per-user view) and ?type=ad|checkin|mission|
// offerwall|withdraw. Was demo-only in the panel before this endpoint.
// User history from the server (source of truth — local copies are replaced).
app.post('/history', async (req, res) => {
  const { telegram_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ error: authErr.error });
  const limit = Math.min(100, Math.max(1, parseInt((req.body || {}).limit, 10) || 50));
  const offset = Math.min(10000, Math.max(0, parseInt((req.body || {}).offset, 10) || 0));
  const rows = [];
  async function pull(table, map) {
    const { data } = await supabase.from(table).select('*').eq('telegram_id', telegram_id).order('created_at', { ascending: false }).limit(limit + offset);
    for (const r of data || []) { const m = map(r); if (m) rows.push(m); }
  }
  await pull('ad_events', r => (!r.status || r.status === 'credited') ? ({ type: 'Ad reward', amount: Number(r.amount || 0), status: 'Credited', date: r.created_at }) : null);
  await pull('checkins', r => ({ type: 'Check-in', amount: Number(r.reward || 0), status: 'Credited', date: r.created_at }));
  await pull('mission_claims', r => ({ type: 'Mission bonus', amount: Number(r.reward || 0), status: 'Credited', date: r.created_at }));
  await pull('withdrawals', r => ({ type: 'Withdraw ' + (r.method || ''), amount: -Math.abs(Number(r.amount || 0)), status: r.status || 'pending', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  await pull('task_completions', r => r.status === 'credited' ? ({ type: 'Telegram task reward', amount: Number(r.reward || 0), status: 'Credited', date: r.created_at }) : null);
  await pull('offerwall_rewards', r => ({ type: 'OfferWall task', amount: Number(r.amount || 0), status: r.status || 'pending', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  await pull('transactions', r => r.kind === 'offerwall' ? null : ({ type: r.label || 'Transaction', amount: Number(r.amount || 0), status: r.status || '', date: r.created_at }));
  rows.sort((a, b) => new Date(b.date) - new Date(a.date));
  return res.json({ history: rows.slice(offset, offset + limit), limit, offset });
});

app.get('/admin/history', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const tid = req.query.telegram_id ? Number(req.query.telegram_id) : null;
  const type = String(req.query.type || '');
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.min(10000, Math.max(0, parseInt(req.query.offset, 10) || 0));
  const rows = [];
  async function pull(table, map) {
    let q = supabase.from(table).select('*').order('created_at', { ascending: false }).limit(limit + offset);
    if (tid) q = q.eq('telegram_id', tid);
    const { data } = await q;
    for (const r of data || []) rows.push(map(r));
  }
  if (!type || type === 'ad') await pull('ad_events', r => ({ type: 'ad', label: 'অ্যাড রিওয়ার্ড', telegram_id: r.telegram_id, amount: Number(r.amount || 0), status: r.status || 'credited', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  if (!type || type === 'checkin') await pull('checkins', r => ({ type: 'checkin', label: 'ডেইলি চেক-ইন', telegram_id: r.telegram_id, amount: Number(r.reward || 0), status: 'credited', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  if (!type || type === 'mission') await pull('mission_claims', r => ({ type: 'mission', label: 'মিশন — ' + r.mission_key, telegram_id: r.telegram_id, amount: Number(r.reward || 0), status: 'credited', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  if (!type || type === 'offerwall') await pull('offerwall_rewards', r => ({ type: 'ad', label: 'OfferWall', telegram_id: r.telegram_id, amount: Number(r.amount || 0), status: r.status || 'credited', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  if (!type || type === 'withdraw') await pull('withdrawals', r => ({ type: 'withdraw', label: 'উইথড্র — ' + (r.method || ''), telegram_id: r.telegram_id, amount: -Math.abs(Number(r.amount || 0)), status: r.status || 'pending', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  if (!type || type === 'task') await pull('task_completions', r => ({ type: 'task', label: 'টাস্ক রিওয়ার্ড', telegram_id: r.telegram_id, amount: Number(r.reward || 0), status: r.status || 'credited', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  if (!type || type === 'revoke') await pull('transactions', r => ({ type: 'revoke', label: r.label || 'Revoked', telegram_id: r.telegram_id, amount: Number(r.amount || 0), status: r.status || 'revoked', date: r.created_at, country: r.country || null, country_source: r.country_source || null }));
  // Rows predating per-event country: fall back to the user's stored
  // country, marked 'user_fallback' so admin knows it is approximate.
  const needIds = [...new Set(rows.filter(r => !r.country).map(r => r.telegram_id).filter(Boolean))];
  if (needIds.length) {
    const { data: us } = await supabase.from('users').select('telegram_id, country').in('telegram_id', needIds);
    const byId = {}; (us || []).forEach(u => { byId[u.telegram_id] = u.country; });
    rows.forEach(r => { if (!r.country && byId[r.telegram_id]) { r.country = byId[r.telegram_id]; r.country_source = 'user_fallback'; } });
  }
  rows.sort((a, b) => new Date(b.date) - new Date(a.date));
  return res.json({ history: rows.slice(offset, offset + limit), limit, offset });
});
// Notices: list + create (the Mini App home notice reads the latest active one).
app.get('/admin/notices', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const { data, error } = await supabase.from('notices').select('*').order('created_at', { ascending: false }).limit(20);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ notices: data || [] });
});
app.post('/admin/notices', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const { title, body } = req.body || {};
  if (!body) return res.status(400).json({ error: 'body required' });
  const ins = await supabase.from('notices').insert({ title: title || null, body, active: true }).select().single();
  if (ins.error) return res.status(500).json({ error: ins.error.message });
  pubInvalidate(); return res.json({ ok: true, notice: ins.data });
});
// Tasks: list + create (kind tg_channel | web_visit).
app.get('/admin/tasks', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const { data, error } = await supabase.from('tasks').select('*').order('created_at', { ascending: false }).limit(50);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ tasks: data || [] });
});
app.post('/admin/tasks', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const { kind, title, channel_username, channel_id, url, reward, visit_seconds } = req.body || {};
  if (!kind || !title) return res.status(400).json({ error: 'kind and title required' });
  const row = {
    kind, title, channel_username: channel_username || null,
    channel_id: channel_id || null, url: url || null,
    reward: Number(reward) || 0, active: true,
    visit_seconds: parseInt(visit_seconds, 10) || 60
  };
  let ins = await supabase.from('tasks').insert(row).select().single();
  if (ins.error && /visit_seconds/.test(ins.error.message || '')) {
    // Pre-migration fallback: save without the new column.
    delete row.visit_seconds;
    ins = await supabase.from('tasks').insert(row).select().single();
    if (!ins.error) return res.json({ ok: true, task: ins.data, _migration_needed: ['migration_task_seconds.sql'] });
  }
  if (ins.error) return res.status(500).json({ error: ins.error.message });
  pubInvalidate(); return res.json({ ok: true, task: ins.data });
});
// Admin "delete" task = SOFT delete (user data-protection rule 2026-12-12):
// set active=false so users no longer see it, but the task row and every
// user's task_completions history stay intact. Never hard-delete tasks —
// the FK cascade would wipe completion history.
app.post('/admin/tasks/:id/delete', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'valid task id required' });
  const upd = await supabase.from('tasks').update({ active: false }).eq('id', id).select().single();
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  pubInvalidate(); return res.json({ ok: true, deactivated: upd.data });
});
// Reactivate a soft-deleted (inactive) task.
app.post('/admin/tasks/:id/reactivate', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'valid task id required' });
  const upd = await supabase.from('tasks').update({ active: true }).eq('id', id).select().single();
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  pubInvalidate(); return res.json({ ok: true, task: upd.data });
});
app.post('/admin/tasks/:id/update', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const { kind, title, channel_username, url, reward, active, visit_seconds } = req.body || {};
  const patch = {};
  if (kind) patch.kind = kind;
  if (title) patch.title = title;
  if (channel_username !== undefined) patch.channel_username = channel_username || null;
  if (url !== undefined) patch.url = url || null;
  if (reward !== undefined) patch.reward = Number(reward) || 0;
  if (active !== undefined) patch.active = !!active;
  if (visit_seconds !== undefined) patch.visit_seconds = parseInt(visit_seconds, 10) || 60;
  let upd = await supabase.from('tasks').update(patch).eq('id', Number(req.params.id)).select().single();
  if (upd.error && /visit_seconds/.test(upd.error.message || '')) {
    delete patch.visit_seconds;
    upd = await supabase.from('tasks').update(patch).eq('id', Number(req.params.id)).select().single();
    if (!upd.error) return res.json({ ok: true, task: upd.data, _migration_needed: ['migration_task_seconds.sql'] });
  }
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  pubInvalidate(); return res.json({ ok: true, task: upd.data });
});
app.post('/admin/withdrawals/:id/decide', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const { decision, note } = req.body || {};
  if (!['approved', 'rejected', 'paid'].includes(decision)) return res.status(400).json({ error: 'decision must be approved|rejected|paid' });
  const cur = await supabase.from('withdrawals').select('*').eq('id', req.params.id).single();
  if (!cur.data) return res.status(404).json({ error: 'withdrawal not found' });
  const allowedFrom = { approved: ['pending'], rejected: ['pending'], paid: ['approved', 'pending'] };
  if (!allowedFrom[decision].includes(cur.data.status)) {
    return res.status(409).json({ error: 'already ' + cur.data.status + ' — cannot change to ' + decision });
  }
  const upd = await supabase.from('withdrawals').update({ status: decision, admin_note: note || cur.data.admin_note || null, decided_at: new Date().toISOString() }).eq('id', req.params.id).eq('status', cur.data.status).select().single();
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  // Rejected = refund the amount to the user's balance.
  if (decision === 'rejected' && upd.data) {
    await adjustBalance(upd.data.telegram_id, Number(upd.data.amount), {});
  }
  return res.json({ ok: true, withdrawal: upd.data });
});
// ---- Broadcast: admin sends a Telegram message (text + optional photo +
// optional link button) to all users or one user, via the Bot API.
// Banned users are skipped. Sends run in batches of ~20/second to stay
// under Telegram's ~30/s limit; blocked/deleted users just count as failed.
const BROADCAST_MAX_IMAGE = 5 * 1024 * 1024; // 5MB binary
async function tgBroadcastOne(chatId, text, image, replyMarkup) {
  try {
    let r;
    if (image) {
      const form = new FormData();
      form.append('chat_id', String(chatId));
      if (text) form.append('caption', text.slice(0, 1024));
      if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup));
      form.append('photo', new Blob([image.buffer], { type: image.mime }), 'broadcast.' + image.ext);
      r = await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendPhoto', { method: 'POST', body: form }, 20000);
    } else {
      r = await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4096), reply_markup: replyMarkup || undefined })
      });
    }
    const j = await r.json().catch(() => ({}));
    return !!j.ok;
  } catch (e) {
    return false;
  }
}
app.post('/admin/broadcast', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  if (!BOT_TOKEN) return res.status(500).json({ error: 'bot token not configured' });
  const body = req.body || {};
  const text = String(body.text || '').trim();
  // Optional image as a data URL (data:image/jpeg;base64,...), max 5MB.
  let image = null;
  if (body.image_base64) {
    const m = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image_base64));
    if (!m) return res.status(400).json({ error: 'image must be a jpeg/png/webp/gif data URL' });
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length || buffer.length > BROADCAST_MAX_IMAGE) {
      return res.status(400).json({ error: 'image too large (max 5MB)' });
    }
    image = { buffer, mime: 'image/' + m[1], ext: m[1] === 'jpeg' ? 'jpg' : m[1] };
  }
  if (!text && !image) return res.status(400).json({ error: 'text or image required' });
  // Optional link button — https / t.me links only.
  let replyMarkup = null;
  const buttonUrl = String(body.button_url || '').trim();
  if (buttonUrl) {
    if (!/^https:\/\/[^\s]+$/i.test(buttonUrl)) {
      return res.status(400).json({ error: 'button link must start with https://' });
    }
    const buttonText = String(body.button_text || '').trim().slice(0, 64) || 'খুলুন';
    replyMarkup = { inline_keyboard: [[{ text: buttonText, url: buttonUrl }]] };
  }
  // Recipients: everyone (non-banned) or one telegram_id.
  let recipients = [];
  if (body.target === 'all') {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('users')
        .select('telegram_id').eq('banned', false)
        .order('telegram_id', { ascending: true }).range(from, from + 999);
      if (error) return res.status(500).json({ error: error.message });
      recipients = recipients.concat((data || []).map(u => u.telegram_id));
      if (!data || data.length < 1000) break;
    }
  } else if (/^\d+$/.test(String(body.target || ''))) {
    recipients = [Number(body.target)];
  } else {
    return res.status(400).json({ error: "target must be 'all' or a telegram_id" });
  }
  if (!recipients.length) return res.json({ ok: true, total: 0, sent: 0, failed: 0 });
  let sent = 0, failed = 0;
  const BATCH = 20;
  for (let i = 0; i < recipients.length; i += BATCH) {
    const results = await Promise.all(
      recipients.slice(i, i + BATCH).map(id => tgBroadcastOne(id, text, image, replyMarkup))
    );
    for (const ok of results) { if (ok) sent++; else failed++; }
    if (i + BATCH < recipients.length) await new Promise(r => setTimeout(r, 1000));
  }
  return res.json({ ok: true, total: recipients.length, sent, failed });
});
app.get('/admin/settings', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  // Admin form must show the SAVED (manual) values, not the effective
  // work-window values, or OFF can never be seen/saved at night.
  return res.json(adminSettingsView(await getRawSettings()));
});
app.post('/admin/settings', async (req, res) => {
  const aErr = adminAuth(req);
  if (aErr) return res.status(aErr.status).json({ error: aErr.error });
  const allowed = ['reward_per_ad', 'hourly_limit', 'daily_limit', 'min_withdraw', 'referral_percent', 'referral_verify_ads', 'ad_cooldown_seconds', 'gigapub_enabled', 'monetag_enabled', 'vpn_block', 'bd_allowed', 'missions_enabled', 'mission_bonus_10', 'mission_bonus_50', 'mission_bonus_100', 'leaderboard_enabled', 'leaderboard_prize_enabled', 'leaderboard_prize_amount', 'offerwall_enabled', 'offerwall_project_id', 'offerwall_max_reward', 'offerwall_user_share_percent', 'offerwall_unit_verified', 'offerwall_manual_approval', 'levels_enabled', 'one_device_one_account', 'withdraw_bkash', 'withdraw_nagad', 'withdraw_rocket', 'withdraw_recharge', 'withdraw_binance', 'support_username', 'channel_username', 'web_visit_reward', 'channel_task_reward', 'checkin_rewards', 'withdraw_fee_percent', 'withdraw_presets', 'web_visit_seconds', 'banner_enabled', 'banner_code', 'earn_notice', 'ref_milestone_enabled', 'ref_tier1_count', 'ref_tier1_bonus', 'ref_tier2_count', 'ref_tier2_bonus', 'ref_tier3_count', 'ref_tier3_bonus', 'maintenance_mode', 'maintenance_message', 'work_override_until', 'work_start_time', 'work_end_time'];
  const patch = {};
  for (const k of allowed) if (req.body && req.body[k] !== undefined) patch[k] = req.body[k];
  // AUDIT FIX 2026-12-28: vpn_block is not enforced anywhere (VPN allowed
  // by rule, no detection provider) — never store ON and pretend it works.
  const settingsNotes = [];
  if (patch.vpn_block) settingsNotes.push('vpn_block is not enforced (VPN allowed, no detection provider) — kept OFF');
  if (patch.vpn_block !== undefined) patch.vpn_block = false;
  // Work hours (Kamrul, 2026-12-30): both times set, or both empty
  // (= 24 hours). One without the other is rejected, nothing saved.
  if (patch.work_start_time !== undefined || patch.work_end_time !== undefined) {
    const cur = await getRawSettings();
    const ns = patch.work_start_time !== undefined ? patch.work_start_time : cur.work_start_time;
    const ne = patch.work_end_time !== undefined ? patch.work_end_time : cur.work_end_time;
    const empty = v => v === null || v === '';
    if (empty(ns) && empty(ne)) { patch.work_start_time = null; patch.work_end_time = null; }
    else if (parseWorkTime(ns) === null || parseWorkTime(ne) === null) {
      return res.status(400).json({ error: 'কাজের সময়: শুরু ও শেষ দুটোই বসান, অথবা দুটোই খালি রাখুন (খালি = ২৪ ঘণ্টা কাজ চালু)।' });
    } else { patch.work_start_time = String(ns).trim(); patch.work_end_time = String(ne).trim(); }
  }
  // Manual toggle is master (Kamrul, 2026-12-27 night): saving
  // maintenance OFF outside the work window opens work until the
  // window next opens; saving ON closes immediately, clears override.
  // Admin UI only sends maintenance_mode when it changed, or when
  // effective maintenance is on but manual is off (explicit re-open).
  if (patch.maintenance_mode === false && patch.work_override_until === undefined) {
    const merged = Object.assign({}, await getRawSettings(), patch);
    if (!workWindowOpen(Object.assign({}, merged, { work_override_until: null }))) {
      patch.work_override_until = nextWorkStart(merged);
    }
  }
  if (patch.maintenance_mode === true) patch.work_override_until = null;
  patch.updated_at = new Date().toISOString();
  let upd = await supabase.from('settings').update(patch).eq('id', 1).select().single();
  if (upd.error && /column|schema cache/i.test(upd.error.message || '')) {
    // New amount columns not migrated yet — save the rest, report the gap.
    const newFields = ['maintenance_mode', 'maintenance_message', 'work_override_until', 'work_start_time', 'work_end_time', 'web_visit_reward', 'channel_task_reward', 'checkin_rewards', 'withdraw_fee_percent', 'withdraw_presets', 'web_visit_seconds', 'offerwall_user_share_percent', 'offerwall_unit_verified', 'offerwall_manual_approval'];
    const skipped = newFields.filter(k => patch[k] !== undefined);
    for (const k of newFields) delete patch[k];
    upd = await supabase.from('settings').update(patch).eq('id', 1).select().single();
    if (upd.error) return res.status(500).json({ error: upd.error.message });
    pubInvalidate();
    return res.json(Object.assign({}, adminSettingsView(Object.assign({}, SETTINGS_DEFAULTS, upd.data)), { _migration_needed: skipped, _notes: settingsNotes }));
  }
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  pubInvalidate();
  return res.json(Object.assign({}, adminSettingsView(Object.assign({}, SETTINGS_DEFAULTS, upd.data)), { _notes: settingsNotes }));
});


// ---- Bot welcome (/start webhook) + Gigapub Bot Offerwall (/offers) ----
app.post('/telegram-webhook', async (req, res) => {
  // AUDIT FIX 2026-12-28: when TELEGRAM_WEBHOOK_SECRET is set (Render env
  // + setWebhook secret_token with the SAME value), only Telegram can call
  // this — anyone else gets 401 and cannot forge /start updates. Until it
  // is set the bot keeps working exactly as before (no breakage).
  if (TELEGRAM_WEBHOOK_SECRET) {
    const got = String(req.headers['x-telegram-bot-api-secret-token'] || '');
    const a = Buffer.from(got), b = Buffer.from(TELEGRAM_WEBHOOK_SECRET);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ ok: false });
    }
  }
  res.json({ ok: true });
  try {
    const upd = req.body;
    if (!upd || typeof upd !== 'object' || typeof upd.update_id !== 'number') return;
    const msg = upd.message;
    if (!msg || !msg.chat || typeof msg.chat.id !== 'number' || typeof msg.text !== 'string') return;
    const command = (msg.text.trim().split(/\s+/)[0] || '').split('@')[0].toLowerCase();
    // Admin analysis (2026-12-29): Kamrul-only, private chat, read-only.
    // Works during maintenance too (admin is never locked out). Anyone
    // else: silent ignore — the command's existence is not advertised.
    if (command === '/admin' || command === '/stats' || command === '/analysis') {
      if (!isAdminBotMessage(msg)) return;
      const text = formatAnalysisBangla(await buildAnalysis());
      await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: ADMIN_ID, text })
      });
      return;
    }
    if (command === '/start' || command === '/offers') {
      const settings = await getSettings();
      if (settings.maintenance_mode) {
        await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: msg.chat.id,
            text: settings.maintenance_message || MAINTENANCE_MESSAGE,
            reply_markup: { inline_keyboard: [[{ text: '📢 আমাদের চ্যানেল', url: 'https://t.me/ProfitWayBDBot' }]] }
          })
        });
        return;
      }
    }
    if (command === '/offers') {
      await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: msg.chat.id,
          text: '🎁 Earn rewards by completing offers!',
          reply_markup: { inline_keyboard: [[{ text: '🎯 Open Offers', web_app: { url: GIGAPUB_BOT_OFFERWALL_URL } }]] }
        })
      });
      return;
    }
    if (command !== '/start') return;
    const name = String((msg.from && msg.from.first_name) || 'বন্ধু').replace(/[<>&]/g, '');
    const payload = (msg.text.split(/\s+/)[1] || '').trim();
    const refMatch = payload.match(/^(?:ref_)?(\d+)$/);
    const appUrl = 'https://jrkamrul85.github.io/profitway/?v=86' + (refMatch ? '&ref=' + refMatch[1] : '');
    const caption = `🎉✨ <b>ProfitWay-তে স্বাগতম, ${name}!</b> ✨🎉
━━━━━━━━━━━━━━━
💰 <b>প্রতিদিন ফ্রিতে আয় করুন!</b>
কোনো বিনিয়োগ নেই, কোনো ঝুঁকি নেই —
শুধু মোবাইল হাতে আয় শুরু করুন! 📱💸
━━━━━━━━━━━━━━━
🎬 <b>অ্যাড দেখুন</b> — প্রতিটা অ্যাডে টাকা
🧱 <b>OfferWall</b> — এক অফারে ৳৫০–৳৫০০+
📋 <b>টাস্ক</b> — সহজ কাজে বোনাস
🎁 <b>ডেইলি চেক-ইন</b> — প্রতিদিন ফ্রি বোনাস
🎯 <b>মিশন</b> — লক্ষ্য পূরণে বাড়তি টাকা
👥 <b>রেফার</b> — আজীবন ৫% কমিশন, ঘুমিয়েও আয়! 😴💰
🏆 <b>লিডারবোর্ড</b> — সেরা আয়কারীদের তালিকায় উঠুন
━━━━━━━━━━━━━━━
💸 <b>উইথড্র:</b> বিকাশ • নগদ • রকেট • Binance
✅ মাত্র ৳১০০ হলেই টাকা তুলতে পারবেন!
━━━━━━━━━━━━━━━
🚀 <b>দেরি না করে এখনই শুরু করুন!</b>
👇 নিচের বাটনে চাপ দিন 👇`;
    const form = new FormData();
    form.append('chat_id', String(msg.chat.id));
    form.append('photo', new Blob([Buffer.from(require('./welcome-banner.js'), 'base64')], { type: 'image/jpeg' }), 'welcome.jpg');
    form.append('caption', caption); form.append('parse_mode', 'HTML');
    form.append('reply_markup', JSON.stringify({ inline_keyboard: [[{ text: '🚀 Open ProfitWay', web_app: { url: appUrl } }], [{ text: '🎯 Open Offers', web_app: { url: GIGAPUB_BOT_OFFERWALL_URL } }, { text: '📢 আমাদের চ্যানেল', url: 'https://t.me/ProfitWayBDBot' }]] }));
    await fetchWithTimeout('https://api.telegram.org/bot' + BOT_TOKEN + '/sendPhoto', { method: 'POST', body: form }, 20000);
  } catch (e) { console.error('webhook', e.message); }
});

if (require.main === module) {
  app.listen(PORT, () => console.log('ProfitWay server listening on :' + PORT));
}
module.exports = app;
module.exports.verifyInitData = verifyInitData;
module.exports.initDataError = initDataError;
module.exports.adminAuth = adminAuth;
module.exports.isMemberStatus = isMemberStatus;
module.exports.levelFor = levelFor;
module.exports.gigapubPostbackHash = gigapubPostbackHash;
module.exports.workWindowOpen = workWindowOpen;
module.exports.effectiveSettings = effectiveSettings;
module.exports.dhakaHourNow = dhakaHourNow;
module.exports.adjustBalance = adjustBalance;
module.exports.verifyAdToken = verifyAdToken;
module.exports.makeAdToken = makeAdToken;
module.exports.verifyMiniAppOfferHash = verifyMiniAppOfferHash;
module.exports.clientIp = clientIp;
module.exports.gigapubPostbackTokenOk = gigapubPostbackTokenOk;
module.exports.gigapubStatsConfigured = gigapubStatsConfigured;
module.exports.buildAnalysis = buildAnalysis;
module.exports.formatAnalysisBangla = formatAnalysisBangla;
module.exports.isAdminBotMessage = isAdminBotMessage;
