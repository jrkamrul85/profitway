/* ProfitWay integration smoke tests (PRODUCTION-32 #19, 2026-12-29).
 * Run: node --test server/test/smoke.test.js
 * No real credentials needed: placeholder Supabase/Telegram env, and only
 * routes that must refuse or answer without touching live data are hit.
 * Never point these at the live server with real tokens. */
'use strict';
process.env.SUPABASE_URL = 'https://placeholder.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'placeholder-service-key';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.ADMIN_TELEGRAM_ID = '5058201527';
process.env.GIGAPUB_POSTBACK_TOKEN = 'test-postback-token-not-real';
// GIGAPUB_STATS_API_KEY deliberately unset: stats must degrade gracefully.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('../server.js');

let server, base;
before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => server && server.close());

test('GET /ping ok', async () => {
  const r = await fetch(base + '/ping');
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).ok, true);
});

test('GET /health reports version + p95 fields', async () => {
  const r = await fetch(base + '/health');
  const j = await r.json();
  assert.strictEqual(j.ok, true);
  assert.match(j.version, /gigapub-tools/);
  assert.ok('p95_ms' in j && 'p95_samples' in j && 'uptime_s' in j);
});

test('security headers + rate-limit headers present', async () => {
  const r = await fetch(base + '/tasks');
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(r.headers.get('x-ratelimit-limit'), '900');
  assert.strictEqual(r.headers.get('x-powered-by'), null);
});

test('admin route refuses unauthenticated request', async () => {
  const r = await fetch(base + '/admin/users');
  assert.strictEqual(r.status, 401);
});

test('ad-reward refuses missing reward_id (no credit path)', async () => {
  const r = await fetch(base + '/ad-reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ telegram_id: 123 })
  });
  assert.strictEqual(r.status, 400);
  assert.strictEqual((await r.json()).credited, false);
});

test('history refuses missing telegram_id', async () => {
  const r = await fetch(base + '/history', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.strictEqual(r.status, 400);
});

test('verifyInitData rejects garbage', () => {
  assert.strictEqual(app.verifyInitData('user=%7B%7D&hash=deadbeef'), false);
  assert.strictEqual(app.verifyInitData(''), false);
});

test('gigapub miniapp postback: malformed = 400, wrong token = 403', async () => {
  let r = await fetch(base + '/gigapub/miniapp-postback?user_id=abc&transaction_id=x');
  assert.strictEqual(r.status, 400);
  r = await fetch(base + '/gigapub/miniapp-postback?user_id=123456789&transaction_id=tx_test_001&show_tag=level_complete&key=wrong');
  assert.strictEqual(r.status, 403);
});

test('gigapub miniapp postback: panel test values = 200, no credit', async () => {
  const r = await fetch(base + '/gigapub/miniapp-postback?user_id=123456789&transaction_id=tx_test_001&show_tag=level_complete&key=test-postback-token-not-real');
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.test, true);
  assert.strictEqual(j.credited, false);
});

test('gigapub stats: admin-only, unconfigured key degrades gracefully', async () => {
  const r = await fetch(base + '/admin/gigapub-stats');
  assert.strictEqual(r.status, 401);
  assert.strictEqual(app.gigapubStatsConfigured(), false);
  assert.strictEqual(app.gigapubPostbackTokenOk('test-postback-token-not-real'), true);
  assert.strictEqual(app.gigapubPostbackTokenOk('nope'), false);
});
