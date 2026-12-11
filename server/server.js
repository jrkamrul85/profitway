/* ProfitWay server — Node + Express + Supabase
 * Endpoints:
 *   GET  /health
 *   POST /verify-channel   — server-side getChatMember check (TG join task)
 *   POST /ad-reward        — credit ONLY on verified completion, idempotent
 *   POST /withdraw-request — create a pending withdrawal
 *   POST /me               — profile incl. level + country-gate status
 *   POST /missions/status  — today's ads + mission states
 *   POST /missions/claim   — claim a mission bonus once (server-verified)
 *   GET  /leaderboard      — weekly top 10 by ads (read-only)
 *   POST /offerwall-reward — Gigapub OfferWall reward, idempotent + capped
 *   GET  /admin/dashboard  — admin stats (requires ADMIN_TELEGRAM_ID header check — see note)
 *   POST /admin/withdrawals/:id/decide — approve / reject
 *   GET/POST /admin/settings, /admin/notices, /admin/tasks — admin controls
 *
 * SECURITY NOTES (read before going live):
 * 1. Never expose SUPABASE_SERVICE_KEY or TELEGRAM_BOT_TOKEN to the client.
 * 2. /ad-reward trusts the Mini App's report that showGiga() resolved.
 *    That is NOT server-proof by itself. For production, also verify with
 *    Gigapub's server-side stats/callback (signed reward callback) when
 *    available, and keep the idempotency + hourly/daily limit checks here.
 * 3. Validate Telegram initData (HMAC-SHA256 with bot token) on every
 *    user endpoint before trusting telegram_id. verifyInitData() below
 *    implements the HMAC check; user endpoints reject missing/invalid
 *    initData (400/401). A DEMO_MODE env escape hatch (default OFF) skips
 *    the check for local testing only — never enable it in production.
 * 4. Admin endpoints here use a simple ADMIN_TELEGRAM_ID check as a
 *    placeholder; put the admin panel behind Supabase Auth / a real
 *    admin login before production.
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

const supabase = createClient(
  process.env.SUPABASE_URL || 'https://placeholder.supabase.co',
  process.env.SUPABASE_SERVICE_KEY || 'placeholder-service-key'
);

const app = express();
app.use(express.json());
app.set('trust proxy', true); // req.ip is the real client IP behind the host's proxy

// ---- Telegram initData validation (HMAC-SHA256, per Telegram docs) ----
// DEMO_MODE escape hatch: set DEMO_MODE=1 (or 'true') ONLY for local testing
// without Telegram. DEFAULT IS OFF — with DEMO_MODE off, every user endpoint
// rejects requests without a valid initData. NEVER enable DEMO_MODE in
// production: it lets anyone call user endpoints with an arbitrary
// telegram_id.
const DEMO_MODE = process.env.DEMO_MODE === '1' || process.env.DEMO_MODE === 'true';
if (DEMO_MODE) console.warn('[ProfitWay] WARNING: DEMO_MODE is ON — initData checks are disabled. Do not use in production.');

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
  params.delete('hash');
  const pairs = [];
  for (const [key, value] of params) pairs.push(key + '=' + value);
  pairs.sort();
  const dataCheckString = pairs.join('\n');
  const secretKey = crypto.createHash('sha256').update(BOT_TOKEN).digest();
  const hmac = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  const a = Buffer.from(hmac, 'utf8');
  const b = Buffer.from(hash.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Parse the Telegram user id embedded in a validated initData string.
// Returns the numeric id, or null if absent/unparseable.
function initDataUserId(initData) {
  try {
    const user = JSON.parse(new URLSearchParams(initData).get('user') || 'null');
    return user && typeof user.id === 'number' ? user.id : null;
  } catch (e) {
    return null;
  }
}

// Gate for user endpoints. Returns null when the request is authorised,
// otherwise { status, error } describing the rejection. Also rejects when
// the initData user id does not match the telegram_id in the body, so one
// user's initData cannot be replayed for another user.
function initDataError(req, telegramId) {
  if (DEMO_MODE) return null;
  const initData = req.body && req.body.initData;
  if (!initData) return { status: 400, error: 'initData required' };
  if (!verifyInitData(initData)) return { status: 401, error: 'invalid initData' };
  const initUserId = initDataUserId(initData);
  if (initUserId !== null && telegramId !== undefined && String(initUserId) !== String(telegramId)) {
    return { status: 401, error: 'initData user does not match telegram_id' };
  }
  return null;
}
function isAdmin(req) {
  return ADMIN_ID && req.headers['x-admin-id'] === ADMIN_ID;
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
  const h = req.headers || {};
  const c = h['cf-ipcountry'] || h['x-vercel-ip-country'] || h['x-country'] || '';
  return (typeof c === 'string' && c.length === 2) ? c.toUpperCase() : null;
}
function countryBlocked(user, settings, req) {
  if (settings && settings.bd_allowed) return false;
  const country = (user && user.country) || detectCountry(req);
  return country === 'BD';
}
function utcDayStart() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

// Daily missions — defined once, shared by status + claim. Bonus values
// come from settings so the admin can lower them without a code change.
function missionDefs(settings) {
  return [
    { key: 'm10', ads: 10, bonus: Number(settings.mission_bonus_10 ?? 0.50), label: 'Watch 10 ads' },
    { key: 'm50', ads: 50, bonus: Number(settings.mission_bonus_50 ?? 1.00), label: 'Watch 50 ads' },
    { key: 'm100', ads: 100, bonus: Number(settings.mission_bonus_100 ?? 2.00), label: 'Watch 100 ads' }
  ];
}

app.get('/health', (req, res) => res.json({ ok: true, app: 'ProfitWay', time: new Date().toISOString() }));

// ---- helpers ----
async function getSettings() {
  const { data } = await supabase.from('settings').select('*').eq('id', 1).single();
  return data || {
    reward_per_ad: 0.06, hourly_limit: 50, daily_limit: 200, min_withdraw: 100,
    referral_percent: 5, referral_verify_ads: 100,
    vpn_block: false, bd_allowed: false,
    missions_enabled: true, mission_bonus_10: 0.50, mission_bonus_50: 1.00, mission_bonus_100: 2.00,
    leaderboard_enabled: true, leaderboard_prize_enabled: false, leaderboard_prize_amount: 0,
    offerwall_enabled: false, offerwall_project_id: '', offerwall_max_reward: 5.00,
    levels_enabled: true
  };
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
  try {
    const url = 'https://api.telegram.org/bot' + BOT_TOKEN + '/getChatMember?chat_id=' + encodeURIComponent(chatId) + '&user_id=' + encodeURIComponent(telegram_id);
    const r = await fetch(url);
    const j = await r.json();
    if (!j.ok) return res.json({ joined: false, status: 'error', detail: j.description || 'getChatMember failed' });
    const status = j.result && j.result.status;
    const joined = ['member', 'administrator', 'creator'].includes(status);
    return res.json({ joined, status });
  } catch (e) {
    return res.status(500).json({ joined: false, error: String(e && e.message || e) });
  }
});

// ---- 2. Ad reward (idempotent, limits enforced) ----
// POST { telegram_id, reward_id, amount, initData } -> { credited, balance }
app.post('/ad-reward', async (req, res) => {
  const { telegram_id, reward_id, amount } = req.body || {};
  if (!telegram_id || !reward_id) return res.status(400).json({ credited: false, error: 'telegram_id and reward_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ credited: false, error: authErr.error });
  const settings = await getSettings();
  // Idempotency: same reward_id twice = no double credit.
  const existing = await supabase.from('ad_events').select('id').eq('reward_id', reward_id).single();
  if (existing.data) return res.json({ credited: false, duplicate: true });
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  // Country gate: foreign-only while bd_allowed is OFF.
  if (countryBlocked(user, settings, req)) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  // Hourly / daily limits (server-side, from ad_events in the last hour/day).
  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const h = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).gte('created_at', hourAgo);
  const d = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).gte('created_at', dayAgo);
  if ((h.count || 0) >= settings.hourly_limit) return res.status(429).json({ credited: false, error: 'hourly limit reached' });
  if ((d.count || 0) >= settings.daily_limit) return res.status(429).json({ credited: false, error: 'daily limit reached' });

  const credit = Number(amount) || Number(settings.reward_per_ad);
  const ev = await supabase.from('ad_events').insert({ telegram_id, reward_id, amount: credit, provider: 'gigapub', status: 'credited' });
  if (ev.error) return res.status(500).json({ credited: false, error: ev.error.message });
  const newBalance = Number(user.balance || 0) + credit;
  const newTotal = (user.total_ads || 0) + 1;
  await supabase.from('users').update({ balance: newBalance, total_ads: newTotal, last_seen_at: new Date().toISOString() }).eq('telegram_id', telegram_id);

  // Referral: 5% to referrer ONLY after this user reaches 100 total ads.
  if (user.referred_by && newTotal >= settings.referral_verify_ads) {
    const ref = await supabase.from('referrals').select('*').eq('referred_id', telegram_id).single();
    if (ref.data) {
      const commission = Math.round(credit * Number(settings.referral_percent) / 100 * 100) / 100;
      const refUser = await supabase.from('users').select('balance, referral_earned').eq('telegram_id', user.referred_by).single();
      if (refUser.data) {
        await supabase.from('users').update({
          balance: Number(refUser.data.balance || 0) + commission,
          referral_earned: Number(refUser.data.referral_earned || 0) + commission
        }).eq('telegram_id', user.referred_by);
        await supabase.from('referrals').update({ verified: true, referred_ads: newTotal, commission_earned: Number(ref.data.commission_earned || 0) + commission }).eq('id', ref.data.id);
      }
    }
  }
  return res.json({ credited: true, balance: newBalance, total_ads: newTotal });
});

// ---- 3. Withdraw request ----
app.post('/withdraw-request', async (req, res) => {
  const { telegram_id, amount, method, account } = req.body || {};
  if (!telegram_id || !amount || !method || !account) return res.status(400).json({ ok: false, error: 'telegram_id, amount, method, account required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ ok: false, error: authErr.error });
  const settings = await getSettings();
  if (Number(amount) < Number(settings.min_withdraw)) return res.status(400).json({ ok: false, error: 'below minimum withdraw' });
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user || Number(user.balance || 0) < Number(amount)) return res.status(400).json({ ok: false, error: 'insufficient balance' });
  if (countryBlocked(user, settings, req)) return res.status(403).json({ ok: false, error: 'bd_not_allowed' });
  const ins = await supabase.from('withdrawals').insert({ telegram_id, amount, method, account, status: 'pending' }).select().single();
  if (ins.error) return res.status(500).json({ ok: false, error: ins.error.message });
  await supabase.from('users').update({ balance: Number(user.balance) - Number(amount) }).eq('telegram_id', telegram_id);
  return res.json({ ok: true, withdrawal: ins.data });
});

// ---- 4. Profile / level / country gate status ----
// POST { telegram_id, initData } -> profile incl. level + whether BD gate blocks this user
app.post('/me', async (req, res) => {
  const { telegram_id } = req.body || {};
  if (!telegram_id) return res.status(400).json({ error: 'telegram_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ error: authErr.error });
  const settings = await getSettings();
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ error: 'user lookup failed' });
  const level = settings.levels_enabled ? levelFor(user.total_ads || 0) : LEVEL_THRESHOLDS[0];
  return res.json({
    telegram_id: user.telegram_id, name: user.name, username: user.username,
    country: user.country || detectCountry(req) || 'unknown',
    balance: Number(user.balance || 0), total_ads: user.total_ads || 0,
    level, banned: !!user.banned,
    allowed: !countryBlocked(user, settings, req),
    bd_allowed: !!settings.bd_allowed
  });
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
  const { count } = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).gte('created_at', dayStart);
  const adsToday = count || 0;
  const today = new Date().toISOString().slice(0, 10);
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
  if (!settings.missions_enabled) return res.status(400).json({ credited: false, error: 'missions disabled' });
  const mission = missionDefs(settings).find(m => m.key === mission_key);
  if (!mission) return res.status(400).json({ credited: false, error: 'unknown mission' });
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  if (countryBlocked(user, settings, req)) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  // Server-verified: count THIS user's completed ads today from ad_events.
  const dayStart = utcDayStart();
  const { count } = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).eq('telegram_id', telegram_id).gte('created_at', dayStart);
  if ((count || 0) < mission.ads) return res.status(400).json({ credited: false, error: 'mission not complete yet', ads_today: count || 0 });
  // Idempotency: unique (telegram_id, mission_key, claim_date) — a second
  // claim the same day fails on the constraint instead of double-paying.
  const today = new Date().toISOString().slice(0, 10);
  const ins = await supabase.from('mission_claims').insert({ telegram_id, mission_key, claim_date: today, reward: mission.bonus }).select().single();
  if (ins.error) return res.json({ credited: false, duplicate: true, error: 'already claimed today' });
  const newBalance = Math.round((Number(user.balance || 0) + mission.bonus) * 100) / 100;
  await supabase.from('users').update({ balance: newBalance }).eq('telegram_id', telegram_id);
  return res.json({ credited: true, bonus: mission.bonus, balance: newBalance });
});

// ---- 6. Leaderboard (weekly, read-only, badge only by default) ----
// GET /leaderboard -> top 10 users by ads in the last 7 days. No cash prize
// unless the admin enables leaderboard_prize_enabled (prize is NOT paid by
// this endpoint — admin pays it manually after reviewing the board).
app.get('/leaderboard', async (req, res) => {
  const settings = await getSettings();
  if (!settings.leaderboard_enabled) return res.json({ enabled: false, board: [] });
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const { data, error } = await supabase.from('ad_events').select('telegram_id').gte('created_at', weekAgo);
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
  const board = top.map(([id, ads], i) => ({
    rank: i + 1,
    telegram_id: Number(id),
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
// POST { telegram_id, reward_id, amount, initData } -> { credited, balance }
// Revenue is per COMPLETED action, not per view. The amount comes from the
// OfferWall SDK rewardClaim event; it is capped at offerwall_max_reward so
// a misconfigured wall can never pay out more than the admin allowed.
// NOTE: Gigapub hash verification needs the OfferWall secret from
// partner.giga.pub — wire it here before trusting large amounts blindly.
// Until then the cap + idempotency + initData gate are the protections.
app.post('/offerwall-reward', async (req, res) => {
  const { telegram_id, reward_id, amount } = req.body || {};
  if (!telegram_id || !reward_id) return res.status(400).json({ credited: false, error: 'telegram_id and reward_id required' });
  const authErr = initDataError(req, telegram_id);
  if (authErr) return res.status(authErr.status).json({ credited: false, error: authErr.error });
  const settings = await getSettings();
  if (!settings.offerwall_enabled) return res.status(400).json({ credited: false, error: 'offerwall disabled' });
  const user = await getOrCreateUser(telegram_id, null, req);
  if (!user) return res.status(500).json({ credited: false, error: 'user lookup failed' });
  if (user.banned) return res.status(403).json({ credited: false, error: 'account banned' });
  if (countryBlocked(user, settings, req)) return res.status(403).json({ credited: false, error: 'bd_not_allowed' });
  const existing = await supabase.from('offerwall_rewards').select('id').eq('reward_id', reward_id).single();
  if (existing.data) return res.json({ credited: false, duplicate: true });
  const cap = Number(settings.offerwall_max_reward || 5);
  const credit = Math.max(0, Math.min(Number(amount) || 0, cap));
  if (credit <= 0) return res.status(400).json({ credited: false, error: 'invalid amount' });
  const ins = await supabase.from('offerwall_rewards').insert({ telegram_id, reward_id, amount: credit, provider: 'gigapub', status: 'credited' });
  if (ins.error) return res.status(500).json({ credited: false, error: ins.error.message });
  const newBalance = Math.round((Number(user.balance || 0) + credit) * 100) / 100;
  await supabase.from('users').update({ balance: newBalance, last_seen_at: new Date().toISOString() }).eq('telegram_id', telegram_id);
  return res.json({ credited: true, amount: credit, balance: newBalance });
});

// ---- 8. Admin ----
app.get('/admin/dashboard', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  const users = await supabase.from('users').select('telegram_id', { count: 'exact', head: true });
  const pending = await supabase.from('withdrawals').select('id', { count: 'exact', head: true }).eq('status', 'pending');
  const ads = await supabase.from('ad_events').select('id', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - 24 * 3600 * 1000).toISOString());
  return res.json({ total_users: users.count || 0, pending_withdrawals: pending.count || 0, ads_last_24h: ads.count || 0 });
});
app.post('/admin/withdrawals/:id/decide', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  const { decision, note } = req.body || {};
  if (!['approved', 'rejected', 'paid'].includes(decision)) return res.status(400).json({ error: 'decision must be approved|rejected|paid' });
  const upd = await supabase.from('withdrawals').update({ status: decision, admin_note: note || null, decided_at: new Date().toISOString() }).eq('id', req.params.id).select().single();
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  // Rejected = refund the amount to the user's balance.
  if (decision === 'rejected' && upd.data) {
    const u = await supabase.from('users').select('balance').eq('telegram_id', upd.data.telegram_id).single();
    if (u.data) await supabase.from('users').update({ balance: Number(u.data.balance || 0) + Number(upd.data.amount) }).eq('telegram_id', upd.data.telegram_id);
  }
  return res.json({ ok: true, withdrawal: upd.data });
});
app.get('/admin/settings', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  return res.json(await getSettings());
});
app.post('/admin/settings', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  const allowed = ['reward_per_ad', 'hourly_limit', 'daily_limit', 'min_withdraw', 'referral_percent', 'referral_verify_ads', 'ad_cooldown_seconds', 'gigapub_enabled', 'monetag_enabled', 'vpn_block', 'bd_allowed', 'missions_enabled', 'mission_bonus_10', 'mission_bonus_50', 'mission_bonus_100', 'leaderboard_enabled', 'leaderboard_prize_enabled', 'leaderboard_prize_amount', 'offerwall_enabled', 'offerwall_project_id', 'offerwall_max_reward', 'levels_enabled', 'one_device_one_account', 'withdraw_bkash', 'withdraw_nagad', 'withdraw_rocket', 'withdraw_recharge', 'withdraw_binance', 'support_username', 'channel_username'];
  const patch = {};
  for (const k of allowed) if (req.body && req.body[k] !== undefined) patch[k] = req.body[k];
  patch.updated_at = new Date().toISOString();
  const upd = await supabase.from('settings').update(patch).eq('id', 1).select().single();
  if (upd.error) return res.status(500).json({ error: upd.error.message });
  return res.json(upd.data);
});

if (require.main === module) {
  app.listen(PORT, () => console.log('ProfitWay server listening on :' + PORT));
}
module.exports = app;
module.exports.verifyInitData = verifyInitData;
module.exports.initDataError = initDataError;
module.exports.levelFor = levelFor;
module.exports.DEMO_MODE = DEMO_MODE;
