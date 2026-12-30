/* ProfitWay Admin — demo data until the server is connected.
 * To go live, set API_BASE to your server URL (bot/server). Admin login
 * is Telegram ONLY: the panel sends Telegram initData (from Telegram
 * WebApp when opened inside Telegram, or from the Telegram Login Widget
 * in a browser) and the server verifies the HMAC and requires the user
 * id to equal ADMIN_TELEGRAM_ID (5058201527). There is no password and
 * no x-admin-id header anymore — that header was spoofable by anyone
 * who knew the id. Never put SUPABASE_SERVICE_KEY or TELEGRAM_BOT_TOKEN
 * in this file.
 */
(function () {
  'use strict';
  var API_BASE = 'https://profitway-server.onrender.com'; // e.g. 'https://your-api.example.com'
  // Telegram initData proving who the admin is. Filled from
  // Telegram.WebApp.initData (inside Telegram) or the Login Widget
  // (onTelegramAuth, in a browser). Sent as x-telegram-init-data.
  var adminInitData = '';
  var tgWeb = (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;
  // Persistent session: the Telegram-signed initData is stored in
  // localStorage so reopening the panel does not need another Login tap.
  // Security is unchanged — the server re-verifies the HMAC + admin id on
  // EVERY /admin/* call, and rejects auth_date older than 7 days, so the
  // stored value is useless after that window (we drop it client-side too).
  var SESSION_KEY = 'pw_admin_init';
  var SESSION_MAX_AGE = 7 * 24 * 3600; // seconds, mirrors server check
  function sessionFresh(initData) {
    try {
      var ad = Number(new URLSearchParams(initData).get('auth_date') || 0);
      return !!ad && Math.abs(Date.now() / 1000 - ad) <= SESSION_MAX_AGE;
    } catch (e) { return false; }
  }
  function saveSession() {
    try { if (adminInitData) localStorage.setItem(SESSION_KEY, adminInitData); } catch (e) { /* private mode */ }
  }
  function clearSession() {
    adminInitData = ''; adminSession = '';
    try {
      [localStorage, sessionStorage].forEach(function (s) {
        Object.keys(s).forEach(function (k) { if (k.indexOf('pw_admin') === 0 && k !== 'pw_admin_theme') s.removeItem(k); });
        s.removeItem(SESSION_KEY);
      });
    } catch (e) {}
  }
  var adminSession = '';
  try { adminSession = localStorage.getItem('pw_admin_session') || ''; } catch (e) {}
  var sessionRestored = false, sessionExpired = false;
  var loggedOut = false;
  try { loggedOut = sessionStorage.getItem('pw_admin_logged_out') === '1'; } catch (e) {}
  if (!loggedOut && tgWeb && tgWeb.initData) adminInitData = tgWeb.initData;
  if (!adminInitData && !loggedOut) {
    try {
      var stored = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY) || '';
      if (stored && sessionFresh(stored)) { adminInitData = stored; sessionRestored = true; }
      else if (stored) { sessionExpired = true; clearSession(); }
    } catch (e) {}
  }
  // Live data from the server (null = the demo arrays below are used).
  var loginInFlight = false;
  var authDenied = false;
  var live = { authed: false, users: null, withdrawals: null, history: null, tasks: null, offerwall: null, offerwallStats: null };
  var demoUsers = []; // demo data removed (user decision 2026-12-12)
  var demoWithdrawals = []; // demo data removed (user decision 2026-12-12)
  // All transactions (demo) — ad rewards, check-ins, missions, referrals, withdrawals.
  var demoHistory = []; // demo data removed (user decision 2026-12-12)
  var demoTasks = []; // demo data removed (user decision 2026-12-12)

  window.showTab = function (name) {
    document.querySelectorAll('section').forEach(function (s) { s.classList.remove('active'); });
    var el = document.getElementById('tab-' + name);
    if (el) el.classList.add('active');
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === name); });
    var titles = { dashboard: 'ড্যাশবোর্ড', users: 'ইউজার', referral: 'রেফারেল', tasks: 'টাস্ক', offerwall: 'OfferWall', withdraw: 'উইথড্র', history: 'হিস্টোরি', settings: 'সেটিংস', notices: 'নোটিস', broadcast: 'ব্রডকাস্ট' };
    var h = document.getElementById('pageTitle');
    if (h && titles[name]) h.textContent = titles[name];
    var crumb = document.getElementById('pageCrumb');
    if (crumb && titles[name]) crumb.textContent = 'ProfitWay Admin / ' + titles[name];
    // Instant switch from cached data; refresh in background if stale.
    if (live.authed && Date.now() - lastLiveLoad > 30000) loadLiveAll();
    if (name === 'notices') loadNotice();
  };
  window.adminLogout = function () {
    clearSession();
    live.authed = false;
    loginInFlight = false;
    authDenied = false;
    try { sessionStorage.setItem('pw_admin_logged_out', '1'); } catch (e) {}
    // No reload: show the login-only screen in place. Reloading here
    // caused a visible reload loop on some browsers.
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    lockPanel();
    var g = document.getElementById('adminGate'); if (g) g.style.display = 'block';
    var gm = document.getElementById('gateMsg'); if (gm) { gm.textContent = ''; gm.classList.remove('show'); }
    var cw = document.getElementById('loginCodeWrap'); if (cw) cw.style.display = 'none';
    var ci = document.getElementById('loginCode'); if (ci) ci.value = '';
  };
  window.toggleTheme = function () {
    var b = document.body;
    var themes = ['red', 'green', 'blue', 'pink'];
    var i = themes.indexOf(b.getAttribute('data-theme'));
    setTheme(themes[(i + 1) % themes.length]);
  };
  window.setTheme = function (name) {
    var themes = ['red', 'green', 'blue', 'pink'];
    if (themes.indexOf(name) < 0) name = 'red';
    document.body.setAttribute('data-theme', name);
    document.querySelectorAll('.theme-dot').forEach(function (d) {
      d.classList.toggle('selected', d.getAttribute('data-theme-pick') === name);
    });
    try { localStorage.setItem('pw_admin_theme', name); } catch (e) { /* private mode */ }
  };
  var usersShown = 25, histShown = 25; // Laravel-style "show more" paging
  window.moreUsers = function () { usersShown += 25; renderUsers(); };
  window.moreHistory = function () { histShown += 25; renderHistory(); };
  // PRODUCTION-32 (2026-12-29) #7: debounce admin search typing (150ms) so
  // every keystroke does not re-render the whole table.
  var pwDebounceTimers = {};
  window.pwDebounced = function (key, fnName) {
    clearTimeout(pwDebounceTimers[key]);
    pwDebounceTimers[key] = setTimeout(function () { if (window[fnName]) window[fnName](); }, 150);
  };
  var wdFilter = 'all'; // withdrawal list filter: all | pending | approved | rejected
  var wdMethod = 'all'; // withdrawal method filter: all | bkash | nagad | rocket | recharge | binance
  window.setWdFilter = function (f) {
    wdFilter = f;
    document.querySelectorAll('#wdFilters .chip').forEach(function (c) {
      c.classList.toggle('active', c.getAttribute('data-wd-filter') === f);
    });
    renderWithdrawals();
  };
  window.setWdMethod = function (m) {
    wdMethod = m;
    document.querySelectorAll('#wdMethodChips .chip').forEach(function (c) {
      c.classList.toggle('active', c.getAttribute('data-wd-method') === m);
    });
    renderWithdrawals();
  };
  function wdSrc() { return live.withdrawals || demoWithdrawals; }
  function renderWdMethodChips() {
    var box = document.getElementById('wdMethodChips');
    if (!box) return;
    var src = wdSrc();
    var counts = { all: src.length };
    src.forEach(function (w) { counts[w.method] = (counts[w.method] || 0) + 1; });
    var methods = ['all', 'bkash', 'nagad', 'rocket', 'recharge', 'binance'];
    box.innerHTML = methods.map(function (m) {
      var label = m === 'all' ? 'সব মেথড' : methodLabel(m);
      var n = counts[m] || 0;
      return '<button class="chip' + (wdMethod === m ? ' active' : '') + '" data-wd-method="' + m + '" onclick="setWdMethod(\'' + m + '\')">' + esc(label) + ' · ' + n + '</button>';
    }).join('');
  }
  function renderWdSummary() {
    var src = wdSrc();
    var pend = src.filter(function (w) { return w.status === 'pending'; });
    var paid = src.filter(function (w) { return w.status === 'approved' || w.status === 'paid'; });
    var sum = function (rows) { return rows.reduce(function (a, w) { return a + Number(w.amount || 0); }, 0); };
    var set = function (id, v) { var e = document.getElementById(id); if (e) e.textContent = v; };
    set('wdSumPending', '৳' + sum(pend).toFixed(2));
    set('wdSumPendingCount', pend.length);
    set('wdSumPaid', '৳' + sum(paid).toFixed(2));
    set('wdSumTotal', '৳' + sum(src).toFixed(2));
    set('wdSumTotalCount', src.length);
  }

  // Bangla date/time in Asia/Dhaka (raw ISO from server must never show in admin).
  var BN_MONTHS = ['জানুয়ারি','ফেব্রুয়ারি','মার্চ','এপ্রিল','মে','জুন','জুলাই','আগস্ট','সেপ্টেম্বর','অক্টোবর','নভেম্বর','ডিসেম্বর'];
  function bnNum(n) { return String(n).replace(/\d/g, function (d) { return '০১২৩৪৫৬৭৮৯'[d]; }); }
  function dhakaParts(v) {
    if (!v) return null;
    var d = new Date(v);
    if (isNaN(d.getTime())) return null;
    try {
      var p = {};
      new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
      return { y: +p.year, mo: +p.month, da: +p.day, h: +p.hour % 24, mi: p.minute };
    } catch (e) { return null; }
  }
  function fmtBnDate(v) { var p = dhakaParts(v); return p ? bnNum(p.da) + ' ' + BN_MONTHS[p.mo - 1] + ' ' + bnNum(p.y) : '—'; }
  function fmtBnTime(v) {
    var p = dhakaParts(v); if (!p) return '';
    var period = p.h < 4 ? 'রাত' : p.h < 6 ? 'ভোর' : p.h < 12 ? 'সকাল' : p.h < 16 ? 'দুপুর' : p.h < 18 ? 'বিকেল' : p.h < 20 ? 'সন্ধ্যা' : 'রাত';
    return period + ' ' + bnNum(p.h % 12 || 12) + ':' + bnNum(p.mi);
  }
  function fmtBnDT(v) { var p = dhakaParts(v); return p ? fmtBnDate(v) + ' · ' + fmtBnTime(v) : '—'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // Country display: flag emoji + name + code (e.g. 🇧🇩 Bangladesh · BD).
  // Stored value is an ISO code from IP lookup; unknown/empty -> 🌍 অজানা.
  var countryNames = null;
  try { countryNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) {}
  function countryInfo(raw) {
    var code = String(raw || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code) || code === 'XX') return { code: '', name: 'অজানা দেশ', flag: '🌍', label: '🌍 অজানা দেশ' };
    var flag = String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65, 0x1F1E6 + code.charCodeAt(1) - 65);
    var name = code;
    try { if (countryNames) name = countryNames.of(code) || code; } catch (e) {}
    return { code: code, name: name, flag: flag, label: flag + ' ' + name + ' · ' + code };
  }
  function countryLabel(raw) { return esc(countryInfo(raw).label); }
  function methodClass(m) { return ({ bkash: 'bkash', nagad: 'nagad', rocket: 'rocket', recharge: 'recharge', binance: 'binance' })[m] || ''; }
  function methodLabel(m) { return ({ bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket', recharge: 'Recharge', binance: 'Binance' })[m] || m; }
  function msg(id, text) { var e = document.getElementById(id); if (e) { e.textContent = text; e.classList.add('show'); } }
  window.toast = function (text, ok) {
    var wrap = document.getElementById('toastWrap'); if (!wrap) return;
    var t = document.createElement('div');
    t.className = 'toast ' + (ok === false ? 'err' : 'ok');
    t.textContent = text;
    wrap.appendChild(t);
    setTimeout(function () { t.remove(); }, 4200);
  };
  var modalOnOk = null;
  window.openModal = function (title, bodyHtml, okLabel, onOk) {
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = bodyHtml;
    var actions = document.getElementById('modalActions');
    actions.innerHTML = '<button class="btn ghost" onclick="closeModal()">বাতিল</button>' +
      (okLabel ? '<button class="btn" id="modalOkBtn">' + esc(okLabel) + '</button>' : '');
    modalOnOk = onOk || null;
    var okBtn = document.getElementById('modalOkBtn');
    if (okBtn) okBtn.addEventListener('click', function () { if (modalOnOk) modalOnOk(); });
    document.getElementById('modalWrap').style.display = 'flex';
  };
  window.closeModal = function () { document.getElementById('modalWrap').style.display = 'none'; modalOnOk = null; };
  // ---- Admin auth plumbing ----
  function adminHeaders() {
    var h = { 'Content-Type': 'application/json' };
    if (adminSession) h['x-admin-session'] = adminSession;
    else if (adminInitData) h['x-telegram-init-data'] = adminInitData;
    return h;
  }
  // All live admin calls go through here. 401/403 = not the admin: show
  // the denied state and stop (never fall back to demo data silently).
  function adminFetch(path, opts) {
    opts = opts || {};
    opts.headers = adminHeaders();
    return fetch(API_BASE + path, opts).then(function (r) {
      if (r.status === 401 || r.status === 403) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          window.__adminLastError = r.status + ' ' + (j.error || 'admin only');
          showAdminDenied();
          return Promise.reject(new Error('admin only'));
        });
      }
      // Any non-2xx is a failure: reject with the server's own error
      // text so callers can show it instead of a false success.
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || j.message || ('সার্ভার error ' + r.status));
        if (j && j.error) throw new Error(j.error);
        return j;
      });
    });
  }
  function errText(e) { return (e && e.message) ? e.message : 'সার্ভারে পৌঁছানো যায়নি'; }
  function setSectionsVisible(v) {
    document.querySelectorAll('main section').forEach(function (s) { s.style.display = v ? '' : 'none'; });
  }
  // Locked = login screen ONLY (no sidebar/menu/theme/topbar/sections).
  // Body starts locked in HTML so nothing flashes before auth; unlock
  // happens only after the server confirms admin identity.
  function lockPanel() { document.body.classList.add('locked'); setSectionsVisible(false); }
  function unlockPanel() { document.body.classList.remove('locked'); setSectionsVisible(true); }
  function showAdminDenied() {
    live.authed = false;
    loginInFlight = false;
    authDenied = true;
    clearSession();
    lockPanel();
    var g = document.getElementById('adminGate'); if (g) g.style.display = 'block';
    var gm = document.getElementById('gateMsg');
    if (gm) { gm.textContent = '⛔ লগইন হয়নি — আবার কোড নিয়ে চেষ্টা করুন।'; gm.classList.add('show'); }
  }
  // Bot-code login: server sends a one-time code ONLY to the admin's
  // Telegram chat; verifying it returns a signed 7-day session token.
  // No Telegram OAuth account memory, no wrong-account loop.
  window.requestLoginCode = function () {
    var btn = document.getElementById('loginCodeBtn');
    var gm = document.getElementById('gateMsg');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ কোড পাঠানো হচ্ছে…'; }
    fetch(API_BASE + '/admin/login/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (btn) { btn.disabled = false; btn.textContent = '✈️ আবার কোড পাঠান'; }
        if (!x.ok) { if (gm) { gm.textContent = '❌ ' + (x.j.error || 'কোড পাঠানো যায়নি'); gm.classList.add('show'); } return; }
        var cw = document.getElementById('loginCodeWrap'); if (cw) cw.style.display = 'block';
        var ci = document.getElementById('loginCode'); if (ci) { ci.value = ''; ci.focus(); }
        if (gm) { gm.textContent = '✅ কোড আপনার Telegram-এ পাঠানো হয়েছে।'; gm.classList.add('show'); }
      })
      .catch(function () {
        if (btn) { btn.disabled = false; btn.textContent = '✈️ Telegram-এ কোড পাঠান'; }
        if (gm) { gm.textContent = '❌ সার্ভারে পৌঁছানো যায়নি — আবার চেষ্টা করুন।'; gm.classList.add('show'); }
      });
  };
  window.verifyLoginCode = function () {
    var ci = document.getElementById('loginCode');
    var gm = document.getElementById('gateMsg');
    var code = ci ? ci.value.trim() : '';
    if (!/^\d{6}$/.test(code)) { if (gm) { gm.textContent = '৬ সংখ্যার কোড বসান।'; gm.classList.add('show'); } return; }
    var btn = document.getElementById('loginVerifyBtn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ যাচাই হচ্ছে…'; }
    fetch(API_BASE + '/admin/login/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (btn) { btn.disabled = false; btn.textContent = 'লগইন করুন'; }
        if (!x.ok || !x.j.session) { if (gm) { gm.textContent = '❌ ' + (x.j.error || 'ভুল কোড'); gm.classList.add('show'); } return; }
        adminSession = x.j.session;
        try { localStorage.setItem('pw_admin_session', adminSession); sessionStorage.removeItem('pw_admin_logged_out'); } catch (e) {}
        authDenied = false;
        tryAdminLogin();
      })
      .catch(function () {
        if (btn) { btn.disabled = false; btn.textContent = 'লগইন করুন'; }
        if (gm) { gm.textContent = '❌ সার্ভারে পৌঁছানো যায়নি — আবার চেষ্টা করুন।'; gm.classList.add('show'); }
      });
  };
  function setSkeleton(on) {
    document.querySelectorAll('.stat b').forEach(function (b) { b.classList.toggle('skl', on); });
    ['usersBody', 'wdBody', 'histBody', 'taskBody', 'countryTable'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e && on && !live.authed) e.innerHTML = '<div class="skl-row"></div><div class="skl-row"></div><div class="skl-row"></div>';
    });
  }
  function tryAdminLogin() {
    if (!API_BASE || (!adminInitData && !adminSession) || loginInFlight) return;
    loginInFlight = true;
    // Stay on the login screen while verifying — panel (menu/theme/data)
    // is revealed only after the server confirms admin identity.
    lockPanel();
    var g0 = document.getElementById('adminGate'); if (g0) g0.style.display = 'block';
    var gm = document.getElementById('gateMsg'); if (gm) gm.textContent = '⏳ লগইন যাচাই হচ্ছে…';
    setSkeleton(true);
    var mode0 = document.getElementById('modeLine');
    if (mode0) mode0.innerHTML = '<span class="dot"></span>⏳ লগইন যাচাই হচ্ছে…';
    adminFetch('/admin/dashboard').then(function (d) {
      live.authed = true;
      var g = document.getElementById('adminGate'); if (g) g.style.display = 'none';
      unlockPanel();
      var mode = document.getElementById('modeLine');
      if (mode) { mode.innerHTML = '<span class="dot"></span>Connected mode — API: ' + esc(API_BASE) + ' · Admin logged in ✓'; mode.classList.add('live'); }
      var setStat = function (id, v) { var e = document.getElementById(id); if (e && v !== undefined) e.textContent = v; };
      setStat('statUsers', d.total_users);
      setStat('statAds', d.ads_last_24h);
      setStat('statPending', d.pending_withdrawals);
      setStat('statTotalAds', d.total_ads);
      if (d.total_balance !== undefined) setStat('statRevenue', '৳' + Number(d.total_balance).toFixed(2));
      if (d.pending_amount !== undefined) setStat('statPendingAmt', '৳' + Number(d.pending_amount).toFixed(2));
      if (d.paid_amount !== undefined) setStat('statPaidAmt', '৳' + Number(d.paid_amount).toFixed(2));
      setStat('statReferrals', d.total_referrals); setStat('refStatTotal', d.total_referrals);
      if (d.referral_earned !== undefined) setStat('statRefEarned', '৳' + Number(d.referral_earned).toFixed(2)); setStat('refStatEarned', '৳' + Number(d.referral_earned).toFixed(2));
      if (d.by_country) {
        document.getElementById('countryTable').innerHTML =
          Object.keys(d.by_country).sort(function (a, b) { return d.by_country[b].users - d.by_country[a].users; }).map(function (c) {
            var ci = countryInfo(c);
            return '<div class="row-item"><div class="row-ic">' + ci.flag + '</div>' +
              '<div class="row-body"><div class="row-title">' + esc(ci.name) + (ci.code ? ' <span class="muted">· ' + ci.code + '</span>' : '') + '</div>' +
              '<div class="row-sub">' + (Number(d.by_country[c].users) || 0) + ' জন ইউজার</div></div>' +
              '<div class="row-amt">' + (Number(d.by_country[c].ads) || 0) + ' অ্যাড</div></div>';
          }).join('') || '<div class="empty"><div class="big">🌍</div><b>No country data yet.</b></div>';
      }
      setSkeleton(false);
      loginInFlight = false;
      saveSession();
      loadLiveAll();
      toast(sessionRestored ? '✅ স্বাগতম — সেশন থেকে লগইন হয়েছে' : '✅ অ্যাডমিন লগইন হয়েছে');
    }).catch(function () { loginInFlight = false; setSkeleton(false); /* 403 -> showAdminDenied already ran */ });
  }
  var lastLiveLoad = 0;
  function loadLiveAll() { lastLiveLoad = Date.now();
    loadLiveUsers(); loadLiveReferral(); loadLiveWithdrawals(); loadLiveHistory(); loadLiveTasks(); loadLiveSettings(); loadLiveOfferwall();
  }

  function loadLiveReferral() {
    adminFetch('/admin/referral').then(function (d) {
      var set=function(id,v){var e=document.getElementById(id);if(e&&v!==undefined)e.textContent=v;};
      set('refStatTotal',d.total); set('refStatVerified',d.verified); set('refStatPending',d.pending);
      set('refStatEarned','৳'+Number(d.commission||0).toFixed(2));
      set('refStatMile',(d.milestone_claims||0)+' · ৳'+Number(d.milestone_paid||0).toFixed(2));
      var nm=function(n,u,id){return esc(n||'—')+(u?' <span style="color:var(--muted)">@'+esc(u)+'</span>':'')+'<div style="color:var(--muted);font-size:11.5px">ID '+esc(id)+'</div>';};
      if(d.top&&d.top.length) document.getElementById('refTopTable').innerHTML='<div class="ref-wrap"><table class="ref-table"><tr><th>#</th><th>রেফারার</th><th>মোট</th><th>ভেরিফায়েড</th><th>কমিশন</th><th>মোট আয়</th></tr>'+
        d.top.map(function(t,i){return '<tr><td>'+(i+1)+'</td><td>'+nm(t.name,t.username,t.telegram_id)+'</td><td>'+(Number(t.total)||0)+'</td><td><span class="badge-ok">'+(Number(t.verified)||0)+'</span></td><td>৳'+Number(t.commission).toFixed(2)+'</td><td>৳'+Number(t.earned).toFixed(2)+'</td></tr>';}).join('')+'</table></div>';
      if(d.recent&&d.recent.length) document.getElementById('refRecentTable').innerHTML='<div class="ref-wrap"><table class="ref-table"><tr><th>রেফারার</th><th>রেফার করা ইউজার</th><th>স্ট্যাটাস</th><th>কমিশন</th><th>তারিখ</th></tr>'+
        d.recent.map(function(r){return '<tr><td>'+esc(r.referrer_name||r.referrer_id)+'</td><td>'+esc(r.referred_name||r.referred_id)+'</td><td>'+(r.verified?'<span class="badge-ok">✅ ভেরিফায়েড</span>':'<span class="badge-wait">⏳ বাকি</span>')+'</td><td>৳'+Number(r.commission_earned||0).toFixed(2)+'</td><td>'+fmtBnDate(r.created_at)+'</td></tr>';}).join('')+'</table></div>';
    }).catch(function(){});
  }
  function loadLiveUsers() {
    adminFetch('/admin/users?limit=100').then(function (d) { live.users = d.users || []; renderUsers(); }).catch(function () {});
  }
  function loadLiveWithdrawals() {
    adminFetch('/admin/withdrawals?limit=100').then(function (d) { live.withdrawals = d.withdrawals || []; renderWithdrawals(); }).catch(function () {});
  }
  function loadLiveHistory() {
    var p = '/admin/history?limit=100' + (histUser !== null ? '&telegram_id=' + histUser : '');
    adminFetch(p).then(function (d) { live.history = d.history || []; renderHistory(); }).catch(function () {});
  }
  function loadLiveTasks() {
    adminFetch('/admin/tasks').then(function (d) { live.tasks = d.tasks || []; renderTasks(); }).catch(function () {});
  }
  function loadLiveSettings() {
    adminFetch('/admin/settings').then(function (s) {
      var set = function (id, v) {
        var e = document.getElementById(id);
        if (e && v !== undefined) { if (e.type === 'checkbox') e.checked = !!v; else e.value = v; }
      };
      set('sReward', s.reward_per_ad); set('sHour', s.hourly_limit); set('sDay', s.daily_limit);
      set('sMinWd', s.min_withdraw); set('sRefPct', s.referral_percent); set('sRefAds', s.referral_verify_ads); set('sRefMileOn', s.ref_milestone_enabled !== false); set('sRefT1C', s.ref_tier1_count); set('sRefT1B', s.ref_tier1_bonus); set('sRefT2C', s.ref_tier2_count); set('sRefT2B', s.ref_tier2_bonus); set('sRefT3C', s.ref_tier3_count); set('sRefT3B', s.ref_tier3_bonus);
      set('sCooldown', s.ad_cooldown_seconds); set('sGigapub', s.gigapub_enabled); set('sBanner', s.banner_enabled); var bc=document.getElementById('sBannerCode'); if(bc) bc.value=s.banner_code||''; var en=document.getElementById('sEarnNotice'); if(en) en.value=s.earn_notice||'';
      set('sVpn', s.vpn_block); set('sBdAllowed', s.bd_allowed); set('sMissions', s.missions_enabled);
      set('sM10', s.mission_bonus_10); set('sM50', s.mission_bonus_50); set('sM100', s.mission_bonus_100);
      set('sLb', s.leaderboard_enabled); set('sLbPrize', s.leaderboard_prize_enabled);
      set('sLbPrizeAmt', s.leaderboard_prize_amount); set('sOw', s.offerwall_enabled);
      set('sOwPid', s.offerwall_project_id); set('sOwMax', s.offerwall_max_reward);
      set('sOwShare', s.offerwall_user_share_percent); set('sOwUnit', s.offerwall_unit_verified);
      set('sOwManual', s.offerwall_manual_approval !== false);
      set('sLevels', s.levels_enabled); set('sOneDevice', s.one_device_one_account);
      set('sBkash', s.withdraw_bkash); set('sNagad', s.withdraw_nagad); set('sRocket', s.withdraw_rocket);
      set('sRecharge', s.withdraw_recharge); set('sBinance', s.withdraw_binance);
      set('sWorkStart', s.work_start_time || ''); set('sWorkEnd', s.work_end_time || '');
      var wh=document.getElementById('sWorkHoursStatus'); if(wh) wh.textContent = (s.work_start_time && s.work_end_time) ? ('🕙 এখন কাজের সময়: প্রতিদিন ' + s.work_start_time + '–' + s.work_end_time + ' (Asia/Dhaka)। বাইরে maintenance। দুটোই খালি করে সেভ করলে ২৪ ঘণ্টা চলবে। Manual Maintenance ON থাকলে কাজ বন্ধই থাকবে।') : '🕛 এখন কোনো সময় set নেই — কাজ ২৪ ঘণ্টা চলবে (Manual Maintenance ON না থাকলে)। সময় বসিয়ে সেভ করলেই প্রতিদিন ওই সময়ে সীমাবদ্ধ হবে।';
      set('sMaintenance', s.maintenance_mode); var mm=document.getElementById('sMaintenanceMsg'); if(mm) mm.value=s.maintenance_message||'';
      window._pwMaintManual = !!s.maintenance_mode;
      window._pwMaintEffective = !!(s._effective ? s._effective.maintenance_mode : s.maintenance_effective);
      var ob=document.getElementById('sMaintOpenNow'); if(ob) ob.style.display=(!window._pwMaintManual&&window._pwMaintEffective)?'':'none';
      var ms=document.getElementById('sMaintenanceStatus');
      if(ms){ ms.textContent = window._pwMaintEffective
        ? (window._pwMaintManual ? '🔴 এখন Maintenance ON (manual) — সব কাজ বন্ধ। OFF করে সেভ করলেই কাজ চালু হবে।' : '🟠 এখন কাজ বন্ধ (সকাল ১০টা–সন্ধ্যা ৬টার বাইরে)। “এখনই manual কাজ চালু করুন” বোতাম চাপলেই পরের সকাল ১০টা পর্যন্ত কাজ চালু হবে।')
        : '🟢 এখন কাজ চালু আছে।'; }
      set('sCheckinRewards', s.checkin_rewards); set('sWdFee', s.withdraw_fee_percent);
      set('sWdPresets', s.withdraw_presets); set('sSupport', s.support_username); set('sChannel', s.channel_username); updateChannelLink();
      // Baseline = exactly what the server sent. Save sends only fields
      // changed from this snapshot, so an untouched (or not-yet-loaded)
      // form can never overwrite live values with HTML defaults.
      settingsBaseline = settingsRaw();
      // Support must be @Software_Service_Support. If the server still
      // holds the bot username (or nothing), show the correct one and
      // say plainly that the next Save will apply it — never silent.
      var sup = document.getElementById('sSupport');
      var supHint = document.getElementById('sSupportHint');
      if (sup && (!s.support_username || String(s.support_username).replace(/^@/, '').toLowerCase() === 'profitwaybd_bot')) {
        sup.value = '@Software_Service_Support';
        if (supHint) supHint.textContent = '⚠️ সার্ভারে এখন সাপোর্ট: ' + (s.support_username || '(খালি)') + ' — সঠিকটা @Software_Service_Support বসানো হয়েছে, সেভ চাপলেই সার্ভারে আপডেট হবে।';
      } else if (supHint) supHint.textContent = 'ইউজাররা এই ইউজারনেমেই সাপোর্টে মেসেজ দেবে।';
      var mState = document.getElementById('sMissionsState');
      if (mState) mState.textContent = s.missions_enabled
        ? '🟢 সার্ভারে এখন মিশন ON — ইউজার বোনাস পাচ্ছে।'
        : '🔴 সার্ভারে এখন মিশন OFF — ইউজার বোনাস পাবে না। অ্যাপ/বটে মিশনের প্রচার থাকলে হয় ON করুন, নয়তো প্রচার বন্ধ করুন।';
    }).catch(function () {});
  }

  window.openWorkNow = function () {
    if (!live.authed) { toast('🔐 আগে লগইন করুন', false); return; }
    adminFetch('/admin/settings', { method: 'POST', body: JSON.stringify({ maintenance_mode: false }) })
      .then(function () { toast('✅ কাজ চালু করা হয়েছে'); loadLiveSettings(); })
      .catch(function (e) { toast('❌ চালু করা যায়নি — ' + errText(e), false); });
  };
  window.clearWorkHours = function () {
    var a = document.getElementById('sWorkStart'), b = document.getElementById('sWorkEnd');
    if (a) a.value = ''; if (b) b.value = '';
    toast('🕛 সময় মোছা হয়েছে — এখন সেভ চাপলেই ২৪ ঘণ্টা কাজ চলবে');
  };
  window.updateChannelLink = function () {
    var inp = document.getElementById('sChannel');
    var a = document.getElementById('channelLink');
    if (!inp || !a) return;
    var name = String(inp.value || '').replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
    var url = 'https://t.me/' + (name || 'ProfitWayBDBot');
    a.href = url; a.textContent = url;
  };
  var countryFilter = '';
  window.filterCountry = function (code) { countryFilter = (countryFilter === code ? '' : code); renderUsers(); };
  window.renderUsers = function () {
    var q = (document.getElementById('userSearch').value || '').toLowerCase();
    var body = document.getElementById('usersBody');
    var src = live.users || demoUsers;
    var chips = document.getElementById('countryChips');
    if (chips) {
      var counts = {};
      src.forEach(function (u) { var c = countryInfo(u.country); var k = c.code || '??'; counts[k] = (counts[k] || 0) + 1; });
      chips.innerHTML = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).map(function (k) {
        var ci = countryInfo(k === '??' ? '' : k);
        var on = countryFilter === k;
        return '<button type="button" class="chip" style="' + (on ? 'background:var(--brand,#dc2626);color:#fff;' : '') + '" onclick="filterCountry(\'' + k + '\')">' + ci.flag + ' ' + esc(ci.code || 'অজানা') + ' · ' + counts[k] + '</button>';
      }).join('');
    }
    var rows = src.filter(function (u) {
      if (countryFilter && (countryInfo(u.country).code || '??') !== countryFilter) return false;
      return !q || String(u.telegram_id).includes(q) || (u.name || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q) || countryInfo(u.country).label.toLowerCase().includes(q);
    });
    var count = document.getElementById('usersCount');
    if (count) count.textContent = q ? rows.length + ' জন পাওয়া গেছে · মোট ' + src.length + ' জন' : src.length + ' জন';
    body.innerHTML = rows.slice(0, usersShown).map(function (u) {
      var initial = (u.name || '?').charAt(0).toUpperCase();
      return '<div class="row-item users-grid"><div class="row-ic c-avatar">' + esc(initial) + '</div>' +
        '<div class="row-body c-name"><div class="row-title" style="cursor:pointer" onclick="showUserDetail(' + (Number(u.telegram_id) || 0) + ')">' + esc(u.name || 'User') + ' <span class="muted">@' + esc(u.username || '') + '</span></div>' +
        '<div class="row-sub">ID ' + esc(u.telegram_id) + '</div></div>' +
        '<div class="c-country" title="' + countryLabel(u.country) + '">' + countryLabel(u.country) + '</div>' +
        '<div class="c-ads">' + (Number(u.total_ads) || 0) + ' অ্যাড</div>' +
        '<div class="row-amt c-amt">৳' + Number(u.balance || 0).toFixed(2) + '</div>' +
        '<span class="pill c-status ' + (u.banned ? 'banned' : 'active') + '">' + (u.banned ? '🚫 Banned' : '✅ Active') + '</span>' +
        '<div class="row-actions c-actions"><button class="btn sm ghost" title="এই ইউজারের হিস্টোরি দেখুন" onclick="showUserHistory(' + (Number(u.telegram_id) || 0) + ')">📜 হিস্টোরি</button> <button class="btn sm ' + (u.banned ? 'ok' : 'danger') + '" onclick="toggleBan(' + (Number(u.telegram_id) || 0) + ')">' + (u.banned ? 'Unban' : 'Ban') + '</button> <button class="btn sm ghost" title="ব্যালেন্স যোগ/বিয়োগ" onclick="adjustBalance(' + (Number(u.telegram_id) || 0) + ')">💰 ব্যালেন্স</button></div></div>';
    }).join('') || '<div class="empty"><div class="big">🔍</div><b>No users found.</b>অন্য কিছু লিখে খুঁজে দেখুন।</div>';
    if (rows.length > usersShown) body.innerHTML += '<button type="button" class="btn ghost" style="width:100%;margin-top:10px" onclick="moreUsers()">আরো দেখুন (' + (rows.length - usersShown) + ' জন বাকি)</button>';
  };
  window.toggleBan = function (id) {
    if (live.authed) {
      var cur = (live.users || []).find(function (x) { return x.telegram_id === id; });
      var next = !(cur && cur.banned);
      adminFetch('/admin/users/' + id + '/ban', { method: 'POST', body: JSON.stringify({ banned: next }) })
        .then(function () { loadLiveUsers(); }).catch(function (e) { toast('❌ Ban/Unban হয়নি — ' + errText(e), false); });
      return;
    }
    var u = demoUsers.find(function (x) { return x.telegram_id === id; });
    if (u) { u.banned = !u.banned; renderUsers(); }
  };
  window.adjustBalance = function (id) {
    if (!live.authed) { toast('🔐 লগইন করুন — শুধু অ্যাডমিন ব্যালেন্স বদলাতে পারবে।', false); return; }
    var u = (live.users || []).find(function (x) { return x.telegram_id === id; });
    openModal('💰 ব্যালেন্স যোগ / বিয়োগ',
      '<p class="muted">ইউজার: <b>' + esc(u ? (u.name || 'User') : 'User') + '</b> (ID ' + esc(id) + ') · বর্তমান ব্যালেন্স <b>৳' + Number(u ? u.balance : 0).toFixed(2) + '</b></p>' +
      '<label>পরিমাণ (৳) — যোগ করতে পজিটিভ, বিয়োগ করতে নেগেটিভ</label>' +
      '<input id="balAmount" type="number" step="0.01" placeholder="যেমন: 100 বা -100">' +
      '<div style="display:flex;gap:8px;margin-top:10px">' +
      [50, 100, 200, 500].map(function (a) { return '<button type="button" class="chip" onclick="document.getElementById(\'balAmount\').value=' + a + '">+৳' + a + '</button>'; }).join('') +
      '</div>',
      'সেভ করুন',
      function () {
        var amount = parseFloat(document.getElementById('balAmount').value);
        if (!isFinite(amount) || amount === 0) { toast('সঠিক পরিমাণ দিন (যেমন 100 বা -100)।', false); return; }
        adminFetch('/admin/users/' + id + '/balance', { method: 'POST', body: JSON.stringify({ amount: amount }) })
          .then(function (d) { closeModal(); loadLiveUsers(); toast('✅ নতুন ব্যালেন্স: ৳' + Number(d.balance).toFixed(2)); })
          .catch(function (e) { toast('❌ ব্যালেন্স বদলানো যায়নি — ' + errText(e), false); });
      });
  };
  window.showUserDetail = function (id) {
    var u = (live.users || []).find(function (x) { return x.telegram_id === id; });
    if (!u) return;
    openModal('👤 ' + (u.name || 'User'),
      '<div class="detail-grid">' +
      '<div><small>Telegram ID</small><b>' + esc(u.telegram_id) + '</b></div>' +
      '<div><small>ইউজারনেম</small><b>' + esc(u.username ? '@' + u.username : '—') + '</b></div>' +
      '<div><small>ব্যালেন্স</small><b>৳' + Number(u.balance || 0).toFixed(2) + '</b></div>' +
      '<div><small>মোট অ্যাড</small><b>' + (Number(u.total_ads) || 0) + '</b></div>' +
      '<div><small>দেশ</small><b>' + countryLabel(u.country) + '</b></div>' +
      '<div><small>স্ট্যাটাস</small><b>' + (u.banned ? '🚫 Banned' : '✅ Active') + '</b></div>' +
      '<div><small>জয়েন</small><b>' + esc(fmtBnDate(u.created_at)) + '</b></div>' +
      '<div><small>রেফারার</small><b>' + esc(u.referred_by || '—') + '</b></div>' +
      '</div>',
      '📜 হিস্টোরি দেখুন',
      function () { closeModal(); showUserHistory(id); });
  };
  function renderWithdrawals() {
    var body = document.getElementById('wdBody');
    renderWdSummary(); renderWdMethodChips();
    var src = wdSrc();
    var rows = src.filter(function (w) {
      return (wdFilter === 'all' || w.status === wdFilter) && (wdMethod === 'all' || w.method === wdMethod);
    });
    var count = document.getElementById('wdCount');
    if (count) {
      var pend = src.filter(function (w) { return w.status === 'pending'; }).length;
      count.textContent = src.length + ' টি রিকোয়েস্ট · ' + pend + ' টি পেন্ডিং' + (wdFilter !== 'all' ? ' · দেখানো হচ্ছে: ' + rows.length + ' টি' : '');
    }
    body.innerHTML = rows.map(function (w) {
      var actions = w.status === 'pending'
        ? '<div class="row-actions c-actions"><button class="btn sm ok" onclick="decideWd(' + (Number(w.id) || 0) + ',\'approved\')">✓ Approve</button> <button class="btn sm danger" onclick="decideWd(' + (Number(w.id) || 0) + ',\'rejected\')">✕ Reject</button></div>'
        : '<div class="row-actions c-actions"></div>';
      var isPaid = w.status === 'approved' || w.status === 'paid';
      var pillCls = w.status === 'pending' ? 'pending' : isPaid ? 'approved' : 'rejected';
      var pillTxt = w.status === 'pending' ? '⏳ Pending' : isPaid ? '✓ Paid' : '✕ Rejected';
      var wdName = '';
      var mNote = String(w.admin_note || '').match(/Withdrawal name:\s*([^·]+)/);
      if (mNote) wdName = mNote[1].trim();
      var dispName = wdName || w.user_name || 'User';
      var dt = w.requested_at || w.created_at;
      var dtTxt = fmtBnDT(dt);
      return '<div class="row-item wd-grid"><div class="row-ic c-avatar ' + methodClass(w.method) + '">' + esc(methodLabel(w.method).charAt(0)) + '</div>' +
        '<div class="row-body c-name"><div class="row-title">👤 ' + esc(dispName) + '</div>' +
        '<div class="row-sub">' + (wdName && w.user_name && wdName !== w.user_name ? esc(w.user_name) + ' · ' : '') + 'ID ' + esc(w.telegram_id) + ' · #' + esc(w.id) + '</div></div>' +
        '<div class="c-username">' + (w.username ? '@' + esc(w.username) : '—') + '</div>' +
        '<div class="c-date">🕐 ' + esc(dtTxt) + '</div>' +
        '<div class="c-account"><span class="acct-method">' + esc(methodLabel(w.method)) + '</span> <span class="acct-num">' + esc(w.account) + '</span> ' +
        '<button type="button" class="copy-btn" title="নম্বর কপি করুন" onclick="copyWdAcct(' + (Number(w.id) || 0) + ')">📋 কপি</button></div>' +
        '<div class="row-amt c-amt">৳' + Number(w.amount || 0).toFixed(2) + '</div>' +
        '<span class="pill c-status ' + pillCls + '">' + pillTxt + '</span>' + actions + '</div>';
    }).join('') || '<div class="empty"><div class="big">💸</div><b>No withdrawal requests.</b>এই ফিল্টারে কোনো উইথড্র রিকোয়েস্ট নেই।</div>';
  }
  window.copyWdAcct = function (id) {
    var w = wdSrc().find(function (x) { return Number(x.id) === Number(id); });
    if (!w) { toast('❌ নম্বর পাওয়া যায়নি — রিফ্রেশ করুন।', false); return; }
    copyAcct(String(w.account || ''));
  };
  window.copyAcct = function (num) {
    function done() { toast('✅ নম্বর কপি হয়েছে: ' + num); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(num).then(done).catch(function () { fallbackCopy(num, done); });
    } else fallbackCopy(num, done);
  };
  function fallbackCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('❌ কপি করা যায়নি', false); }
    document.body.removeChild(ta);
  }
  window.decideWd = function (id, decision) {
    if (live.authed) {
      adminFetch('/admin/withdrawals/' + id + '/decide', { method: 'POST', body: JSON.stringify({ decision: decision }) })
        .then(function () { toast(decision === 'approved' ? '✅ উইথড্র Approve হয়েছে' : '✕ উইথড্র Reject হয়েছে'); loadLiveWithdrawals(); loadLiveHistory(); })
        .catch(function (e) { toast('❌ সিদ্ধান্ত সেভ হয়নি — ' + errText(e), false); });
      return;
    }
    var w = demoWithdrawals.find(function (x) { return x.id === id; });
    if (w) { w.status = decision; renderWithdrawals(); }
  };

  // ---------- OfferWall approvals ----------
  var owFilter = 'all';
  window.setOwFilter = function (f) {
    owFilter = f;
    document.querySelectorAll('#owFilters .chip').forEach(function (c) {
      c.classList.toggle('active', c.getAttribute('data-ow-filter') === f);
    });
    renderOfferwall();
  };
  function loadLiveOfferwall() {
    adminFetch('/admin/offerwall?limit=100').then(function (d) {
      live.offerwall = d.conversions || [];
      live.offerwallStats = d.stats || null;
      renderOfferwall();
    }).catch(function () {});
  }
  window.loadLiveOfferwall = loadLiveOfferwall;
  function renderOfferwall() {
    var body = document.getElementById('owBody'); if (!body) return;
    var src = live.offerwall || [];
    var st = live.offerwallStats || {};
    var set = function (id, v) { var e = document.getElementById(id); if (e) e.textContent = v; };
    set('owStatRevenue', Number(st.total_revenue || 0).toFixed(2));
    set('owStatRewards', '৳' + Number(st.user_rewards || 0).toFixed(2));
    set('owStatPending', st.pending_count || 0);
    set('owStatApproved', st.approved_count || 0);
    var rows = src.filter(function (r) { return owFilter === 'all' || r.status === owFilter; });
    var count = document.getElementById('owCount');
    if (count) count.textContent = rows.length + 'টি কাজ · মোট ' + src.length + 'টি';
    body.innerHTML = rows.map(function (r) {
      var initial = (r.name || '?').charAt(0).toUpperCase();
      var pillCls = r.status === 'pending' ? 'pending' : r.status === 'credited' ? 'approved' : 'rejected';
      var pillTxt = r.status === 'pending' ? '⏳ Pending' : r.status === 'credited' ? '✅ Approved' : '✕ Rejected';
      var actions = r.status === 'pending'
        ? '<div class="row-actions c-actions"><button class="btn sm ok" onclick="decideOw(' + (Number(r.id) || 0) + ',\'approve\')">✓ Approve</button> <button class="btn sm danger" onclick="decideOw(' + (Number(r.id) || 0) + ',\'reject\')">✕ Reject</button></div>'
        : '<div class="row-actions c-actions"></div>';
      return '<div class="row-item ow-grid"><div class="row-ic c-avatar">' + esc(initial) + '</div>' +
        '<div class="row-body c-name"><div class="row-title">' + esc(r.name || 'User') + ' <span class="muted">@' + esc(r.username || '') + '</span></div>' +
        '<div class="row-sub">' + esc(r.description || 'OfferWall task') + ' · ID ' + esc(r.telegram_id) + ' · 🕐 ' + esc(fmtBnDT(r.created_at)) + '</div></div>' +
        '<div class="row-amt c-amt">৳' + Number(r.amount || 0).toFixed(2) + '</div>' +
        '<span class="pill c-status ' + pillCls + '">' + pillTxt + '</span>' + actions + '</div>';
    }).join('') || '<div class="empty"><div class="big">🎁</div><b>কোনো OfferWall কাজ নেই।</b>ইউজার কাজ শেষ করলেই এখানে আসবে।</div>';
  }
  window.decideOw = function (id, decision) {
    var row = (live.offerwall || []).find(function (r) { return r.id === id; });
    var label = decision === 'approve' ? '✅ Approve' : '✕ Reject';
    openModal(label + ' — OfferWall কাজ',
      '<p class="muted">' + esc(row ? (row.name || 'User') : 'User') + ' · রিওয়ার্ড <b>৳' + Number(row ? row.amount : 0).toFixed(2) + '</b>' +
      (decision === 'approve' ? ' — Approve করলেই টাকা ইউজারের ব্যালেন্সে যাবে।' : ' — Reject করলে টাকা যাবে না, রেকর্ড থেকে যাবে।') + '</p>',
      label, function () {
        closeModal();
        adminFetch('/admin/offerwall/' + id + '/' + decision, { method: 'POST', body: '{}' })
          .then(function () {
            toast(decision === 'approve' ? '✅ Approve হয়েছে — টাকা ব্যালেন্সে গেছে' : '✕ Reject হয়েছে');
            loadLiveOfferwall(); loadLiveUsers(); loadLiveHistory();
          }).catch(function (e) { toast('❌ হয়নি — ' + errText(e), false); });
      });
  };
  // ---------- History (all transactions) ----------
  var histFilter = 'all'; // all | income | withdraw | refer | mission
  var histUser = null; // telegram_id or null = all users
  function histIcon(t) {
    return ({ ad: '▶', checkin: '🎁', mission: '🎯', refer: '👥', withdraw: '💸', revoke: '−' })[t] || '🧾';
  }
  function histTypeLabel(t) {
    return ({ ad: 'অ্যাড', checkin: 'চেক-ইন', mission: 'মিশন', refer: 'রেফার', withdraw: 'উইথড্র', revoke: 'রিভোক' })[t] || t;
  }
  function histStatusPill(h) {
    if (h.status === 'credited') return '<span class="pill approved">✓ Credited</span>';
    if (h.status === 'paid') return '<span class="pill approved">✓ Paid</span>';
    if (h.status === 'pending') return '<span class="pill pending">⏳ Pending</span>';
    if (h.status === 'rejected') return '<span class="pill rejected">✕ Rejected</span>';
    if (h.status === 'revoked') return '<span class="pill rejected">− Revoked</span>';
    return '<span class="pill info">' + esc(h.status) + '</span>';
  }
  window.setHistFilter = function (f) {
    histFilter = f;
    document.querySelectorAll('#histFilters .chip').forEach(function (c) {
      c.classList.toggle('active', c.getAttribute('data-hist-filter') === f);
    });
    renderHistory();
  };
  window.showUserHistory = function (id) {
    histUser = id;
    var u = (live.users || demoUsers).find(function (x) { return x.telegram_id === id; });
    if (live.authed) loadLiveHistory(); // per-user history comes from the server
    var bar = document.getElementById('histUserBar');
    if (bar) {
      bar.style.display = 'block';
      bar.innerHTML = '<b>👤 ' + esc(u ? u.name : 'User') + ' (ID ' + esc(id) + ') এর হিস্টোরি</b> — শুধু এই ইউজারের লেনদেন দেখানো হচ্ছে। ' +
        '<button class="btn sm ghost" style="margin-left:8px" onclick="clearHistUser()">✕ সব ইউজার দেখুন</button>';
    }
    showTab('history');
    renderHistory();
  };
  window.clearHistUser = function () {
    histUser = null;
    var bar = document.getElementById('histUserBar');
    if (bar) { bar.style.display = 'none'; bar.innerHTML = ''; }
    renderHistory();
  };
  window.renderHistory = function () {
    var body = document.getElementById('histBody');
    if (!body) return;
    var q = (document.getElementById('histSearch').value || '').toLowerCase();
    var src = live.history || demoHistory;
    // Server history rows carry no name — look it up from the users list.
    var nameOf = function (id) {
      var all = (live.users || []).concat(demoUsers);
      var u = all.find(function (x) { return String(x.telegram_id) === String(id); });
      return u ? (u.name || '') : '';
    };
    var rows = src.filter(function (h) {
      if (histUser !== null && h.telegram_id !== histUser) return false;
      if (histFilter === 'income' && !(h.amount > 0)) return false;
      if (histFilter === 'withdraw' && h.type !== 'withdraw') return false;
      if (histFilter === 'refer' && h.type !== 'refer') return false;
      if (histFilter === 'mission' && h.type !== 'mission') return false;
      if (q && !(String(h.telegram_id).includes(q) || ((h.name || nameOf(h.telegram_id)) || '').toLowerCase().includes(q) || countryInfo(h.country).label.toLowerCase().includes(q))) return false;
      return true;
    });
    var count = document.getElementById('histCount');
    if (count) {
      var earned = src.filter(function (h) { return h.amount > 0; }).reduce(function (a, h) { return a + Number(h.amount || 0); }, 0);
      var paidOut = src.filter(function (h) { return h.amount < 0; }).reduce(function (a, h) { return a + Math.abs(Number(h.amount || 0)); }, 0);
      count.textContent = rows.length + ' টি লেনদেন · মোট আয় ৳' + earned.toFixed(2) + ' · মোট উইথড্র ৳' + paidOut.toFixed(2);
    }
    body.innerHTML = rows.slice(0, histShown).map(function (h) {
      var cls = h.amount >= 0 ? '' : 'neg';
      var sign = h.amount >= 0 ? '+' : '−';
      return '<div class="row-item hist-grid"><div class="row-ic">' + histIcon(h.type) + '</div>' +
        '<div class="row-body c-date"><div class="row-title">📅 ' + esc(fmtBnDate(h.date)) + '</div><div class="row-sub">🕐 ' + esc(fmtBnTime(h.date)) + '</div></div>' +
        '<div class="row-body c-name"><div class="row-title">' + esc(h.name || nameOf(h.telegram_id) || 'User') + '</div>' +
        '<div class="row-sub">ID ' + esc(h.telegram_id) + ' · ' + countryLabel(h.country) + (h.country && h.country_source === 'user_fallback' ? ' <span title="ইভেন্টের সময়ের দেশ রেকর্ড ছিল না — ইউজারের সংরক্ষিত দেশ দেখানো হচ্ছে">(আনুমানিক)</span>' : '') + '</div></div>' +
        '<div class="c-type"><div class="row-title" style="font-size:13.5px">' + esc(h.label) + '</div>' +
        '<div class="row-sub">' + esc(histTypeLabel(h.type)) + '</div></div>' +
        '<div class="row-amt c-amt ' + cls + '">' + sign + '৳' + Math.abs(h.amount).toFixed(2) + '</div>' +
        '<span class="c-status">' + histStatusPill(h) + '</span></div>';
    }).join('') || '<div class="empty"><div class="big">📜</div><b>No history found.</b>এই ফিল্টারে কোনো লেনদেন নেই।</div>';
    if (rows.length > histShown) body.innerHTML += '<button type="button" class="btn ghost" style="width:100%;margin-top:10px" onclick="moreHistory()">আরো দেখুন (' + (rows.length - histShown) + ' টি বাকি)</button>';
  };
  function renderTasks() {
    var body = document.getElementById('taskBody');
    var src = live.tasks || demoTasks;
    var count = document.getElementById('taskCount');
    if (count) count.textContent = src.length + ' টি টাস্ক';
    body.innerHTML = src.map(function (t) {
      var icon = t.kind === 'tg_channel' ? '📣' : '🌐';
      var kind = t.kind === 'tg_channel' ? 'Telegram চ্যানেল' : 'ওয়েব ভিজিট';
      return '<div class="row-item"><div class="row-ic">' + icon + '</div>' +
        '<div class="row-body"><div class="row-title">' + esc(t.title) + (t.active === false ? ' <span class="pill c-status banned">⏸ বন্ধ</span>' : '') + '</div>' +
        '<div class="row-sub">' + kind + (t.kind === 'web_visit' ? ' · ⏱ ' + (Number(t.visit_seconds) || 60) + ' সেকেন্ড' : '') + (t.url ? ' · ' + esc(t.url) : '') + (t.channel_username ? ' · ' + esc(t.channel_username) : '') + '</div></div>' +
        '<div class="row-amt">৳' + Number(t.reward || 0).toFixed(2) + '</div>' +
        (t.id ? '<button type="button" class="chip" onclick="editTask(' + (Number(t.id) || 0) + ')">✏️ এডিট</button> ' + (t.active === false
          ? '<button type="button" class="chip" onclick="reactivateTask(' + (Number(t.id) || 0) + ')">▶️ চালু করুন</button>'
          : '<button type="button" class="chip" onclick="deleteTask(' + (Number(t.id) || 0) + ')">⏸ বন্ধ করুন</button>') : '') + '</div>';
    }).join('') || '<div class="empty"><div class="big">📋</div><b>No tasks yet.</b>উপরে থেকে প্রথম টাস্ক যোগ করুন।</div>';
  }
  // Settings field map: elementId -> [serverKey, type, Bangla label, min, max]
  // type: bool | int | num | text | csv (comma numbers) | user (@username)
  var SETTINGS_FIELDS = {
    sReward: ['reward_per_ad', 'num', 'প্রতি অ্যাডে রিওয়ার্ড', 0, 100],
    sHour: ['hourly_limit', 'int', 'ঘণ্টায় সর্বোচ্চ অ্যাড', 0, 100000],
    sDay: ['daily_limit', 'int', 'দিনে সর্বোচ্চ অ্যাড', 0, 100000],
    sMinWd: ['min_withdraw', 'num', 'সর্বনিম্ন উইথড্র', 0, 1000000],
    sRefPct: ['referral_percent', 'num', 'রেফারেল কমিশন %', 0, 100],
    sRefAds: ['referral_verify_ads', 'int', 'রেফারেল যাচাই — সর্বনিম্ন অ্যাড', 0, 1000000],
    sRefMileOn: ['ref_milestone_enabled', 'bool', 'মাইলস্টোন চ্যালেঞ্জ'],
    sRefT1C: ['ref_tier1_count', 'int', 'ধাপ ১ ভেরিফায়েড রেফার', 0, 1000000],
    sRefT1B: ['ref_tier1_bonus', 'num', 'ধাপ ১ বোনাস', 0, 1000000],
    sRefT2C: ['ref_tier2_count', 'int', 'ধাপ ২ ভেরিফায়েড রেফার', 0, 1000000],
    sRefT2B: ['ref_tier2_bonus', 'num', 'ধাপ ২ বোনাস', 0, 1000000],
    sRefT3C: ['ref_tier3_count', 'int', 'ধাপ ৩ ভেরিফায়েড রেফার', 0, 1000000],
    sRefT3B: ['ref_tier3_bonus', 'num', 'ধাপ ৩ বোনাস', 0, 1000000],
    sCooldown: ['ad_cooldown_seconds', 'int', 'অ্যাডের মাঝে বিরতি (সেকেন্ড)', 0, 86400],
    sGigapub: ['gigapub_enabled', 'bool', 'Gigapub চালু'],
    sBanner: ['banner_enabled', 'bool', 'ব্যানার অ্যাড চালু'],
    sBannerCode: ['banner_code', 'text', 'ব্যানার অ্যাড কোড'],
    sEarnNotice: ['earn_notice', 'text', 'আর্ন পেজের নোটিশ'],
    sVpn: ['vpn_block', 'bool', 'VPN ব্লক'],
    sBdAllowed: ['bd_allowed', 'bool', 'বাংলাদেশ থেকে ব্যবহার'],
    sMissions: ['missions_enabled', 'bool', 'মিশন চালু'],
    sM10: ['mission_bonus_10', 'num', 'বোনাস — ১০ অ্যাড', 0, 100000],
    sM50: ['mission_bonus_50', 'num', 'বোনাস — ৫০ অ্যাড', 0, 100000],
    sM100: ['mission_bonus_100', 'num', 'বোনাস — ১০০ অ্যাড', 0, 100000],
    sLb: ['leaderboard_enabled', 'bool', 'লিডারবোর্ড চালু'],
    sLbPrize: ['leaderboard_prize_enabled', 'bool', 'লিডারবোর্ড ক্যাশ পুরস্কার'],
    sLbPrizeAmt: ['leaderboard_prize_amount', 'num', 'লিডারবোর্ড পুরস্কারের পরিমাণ', 0, 1000000],
    sOw: ['offerwall_enabled', 'bool', 'OfferWall চালু'],
    sOwPid: ['offerwall_project_id', 'text', 'OfferWall Project ID'],
    sOwMax: ['offerwall_max_reward', 'num', 'OfferWall প্রতি কাজে সর্বোচ্চ রিওয়ার্ড (ক্যাপ)', 0, 100000],
    sOwShare: ['offerwall_user_share_percent', 'num', 'OfferWall ইউজারের শেয়ার %', 0, 100],
    sOwUnit: ['offerwall_unit_verified', 'bool', 'OfferWall রিওয়ার্ডের একক যাচাই'],
    sOwManual: ['offerwall_manual_approval', 'bool', 'OfferWall ম্যানুয়াল অনুমোদন'],
    sLevels: ['levels_enabled', 'bool', 'লেভেল চালু'],
    sOneDevice: ['one_device_one_account', 'bool', 'এক ডিভাইস, এক অ্যাকাউন্ট'],
    sBkash: ['withdraw_bkash', 'bool', 'বিকাশ উইথড্র'],
    sNagad: ['withdraw_nagad', 'bool', 'নগদ উইথড্র'],
    sRocket: ['withdraw_rocket', 'bool', 'রকেট উইথড্র'],
    sRecharge: ['withdraw_recharge', 'bool', 'মোবাইল রিচার্জ উইথড্র'],
    sBinance: ['withdraw_binance', 'bool', 'Binance উইথড্র'],
    sCheckinRewards: ['checkin_rewards', 'csv', 'চেক-ইন রিওয়ার্ড (৭ দিন)'],
    sWdFee: ['withdraw_fee_percent', 'num', 'উইথড্র ফি %', 0, 100],
    sWdPresets: ['withdraw_presets', 'csv', 'উইথড্র প্রিসেট'],
    sMaintenanceMsg: ['maintenance_message', 'text', 'Maintenance নোটিশের লেখা'],
    sWorkStart: ['work_start_time', 'time', 'কাজ শুরুর সময়'],
    sWorkEnd: ['work_end_time', 'time', 'কাজ শেষের সময়'],
    sSupport: ['support_username', 'user', 'সাপোর্ট ইউজারনেম'],
    sChannel: ['channel_username', 'user', 'চ্যানেল ইউজারনেম']
  };
  // Text fields the admin may deliberately clear to empty.
  var SETTINGS_CLEARABLE = { banner_code: 1, earn_notice: 1, maintenance_message: 1, offerwall_project_id: 1, work_start_time: 1, work_end_time: 1 };
  var settingsBaseline = null; // raw form snapshot from last server load
  function settingsRaw() {
    var raw = {};
    Object.keys(SETTINGS_FIELDS).forEach(function (id) {
      var e = document.getElementById(id);
      raw[id] = e ? (e.type === 'checkbox' ? !!e.checked : String(e.value)) : null;
    });
    return raw;
  }
  window.saveSettings = function (msgId) { msgId = msgId || 'settingsMsg';
    if (!API_BASE) { msg(msgId, 'সার্ভার সংযোগ নেই — সেটিংস সেভ হয়নি।'); return; }
    if (!live.authed) { msg(msgId, '🔐 লগইন করুন — শুধু অ্যাডমিন সেটিংস বদলাতে পারবে।'); return; }
    if (!settingsBaseline) { msg(msgId, '⏳ সার্ভার থেকে সেটিংস এখনো লোড হয়নি — একটু অপেক্ষা করে আবার সেভ করুন (লোড না হলে সেভ করলে লাইভ মান নষ্ট হতে পারে)।'); loadLiveSettings(); return; }
    var raw = settingsRaw();
    var payload = {}, changedLabels = [], firstBad = null;
    Object.keys(SETTINGS_FIELDS).forEach(function (id) {
      if (raw[id] === settingsBaseline[id]) return; // untouched: never send
      var f = SETTINGS_FIELDS[id], key = f[0], type = f[1], label = f[2];
      var bad = function (why) { if (!firstBad) firstBad = { id: id, text: '❌ ' + label + ': ' + why + ' — কিছুই সেভ হয়নি, ঠিক করে আবার সেভ করুন।' }; };
      if (type === 'bool') { payload[key] = !!raw[id]; }
      else if (type === 'int' || type === 'num') {
        var v = type === 'int' ? Number(String(raw[id]).trim()) : parseFloat(raw[id]);
        if (String(raw[id]).trim() === '' || !isFinite(v)) { bad('সঠিক সংখ্যা বসান'); return; }
        if (type === 'int' && Math.floor(v) !== v) { bad('পূর্ণ সংখ্যা বসান (দশমিক নয়)'); return; }
        if (v < f[3] || v > f[4]) { bad(f[3] + ' থেকে ' + f[4] + '-এর মধ্যে হতে হবে'); return; }
        payload[key] = v;
      } else if (type === 'csv') {
        var parts = String(raw[id]).split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x !== ''; });
        if (!parts.length || parts.some(function (x) { return !isFinite(Number(x)) || Number(x) < 0; })) { bad('কমা দিয়ে শুধু সংখ্যা বসান (যেমন 0.5,1,2)'); return; }
        payload[key] = parts.join(',');
      } else if (type === 'user') {
        var u = String(raw[id]).trim();
        if (!/^@[A-Za-z0-9_]{5,32}$/.test(u)) { bad('@ দিয়ে সঠিক Telegram ইউজারনেম বসান (যেমন @Software_Service_Support)'); return; }
        payload[key] = u;
      } else if (type === 'time') {
        var tv = String(raw[id]).trim();
        if (tv !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(tv)) { bad('সঠিক সময় বসান'); return; }
        payload[key] = tv === '' ? null : tv;
      } else { // text
        var t = String(raw[id]).trim();
        if (t === '' && !SETTINGS_CLEARABLE[key]) { bad('খালি রাখা যাবে না'); return; }
        payload[key] = key === 'banner_code' ? String(raw[id]) : t;
      }
      changedLabels.push(label);
    });
    if (firstBad) {
      msg(msgId, firstBad.text); toast(firstBad.text, false);
      var badEl = document.getElementById(firstBad.id); if (badEl) badEl.focus();
      return;
    }
    // Work hours: both set, or both empty (= 24 hours).
    var _ws = String(raw.sWorkStart || '').trim(), _we = String(raw.sWorkEnd || '').trim();
    if ((_ws === '') !== (_we === '')) {
      var pairText = '❌ কাজের সময়: শুরু ও শেষ দুটোই বসান, অথবা দুটোই খালি রাখুন (খালি = ২৪ ঘণ্টা) — কিছুই সেভ হয়নি।';
      msg(msgId, pairText); toast(pairText, false); return;
    }
    // Send maintenance_mode only when toggled — otherwise saving other
    // settings at night would silently open/close work.
    var _maintChecked = document.getElementById('sMaintenance').checked;
    if (_maintChecked !== window._pwMaintManual) { payload.maintenance_mode = _maintChecked; changedLabels.push('Maintenance Mode'); }
    if (!Object.keys(payload).length) { msg(msgId, 'ℹ️ কোনো পরিবর্তন নেই — সেভ করার কিছু নেই।'); return; }
    adminFetch('/admin/settings', { method: 'POST', body: JSON.stringify(payload) }).then(function (d) {
        if (d && d._migration_needed && d._migration_needed.length) {
          msg(msgId, '⚠️ বাকি পরিবর্তন সেভ হয়েছে, কিন্তু এই ফিল্ডগুলো সেভ হয়নি (' + d._migration_needed.join(', ') + ') — Supabase-এ সংশ্লিষ্ট migration চালাতে হবে।');
          toast('⚠️ Migration দরকার — কিছু ফিল্ড সেভ হয়নি', false);
        } else {
          msg(msgId, '✅ সেভ হয়েছে (' + changedLabels.length + 'টি পরিবর্তন): ' + changedLabels.join(', '));
          toast('✅ সেটিংস সেভ হয়েছে');
        }
        loadLiveSettings(); // re-baseline from the server's stored values
      })
      .catch(function (e) { msg(msgId, '❌ সেভ হয়নি — সার্ভার বলেছে: ' + errText(e)); toast('❌ সেটিংস সেভ হয়নি', false); });
  };
  window.loadNotice = function () {
    if (!API_BASE) return;
    fetch(API_BASE + '/notices/latest?t=' + Date.now()).then(function(r){return r.json();}).then(function(j){
      var body = j && j.notice ? (j.notice.body || '') : '';
      var ta = document.getElementById('noticeText'); if (ta) ta.value = body;
      var cur = document.getElementById('noticeCurrent');
      if (cur) cur.textContent = body ? ('✅ এখন ইউজাররা দেখছে: ' + body) : 'এখন কোনো নোটিস নেই।';
    }).catch(function(){});
  };
  window.saveNotice = function () {
    if (!API_BASE) { msg('noticeMsg', 'সার্ভার সংযোগ নেই — নোটিস প্রকাশ হয়নি।'); return; }
    if (!live.authed) { msg('noticeMsg', '🔐 লগইন করুন — শুধু অ্যাডমিন নোটিস দিতে পারবে।'); return; }
    adminFetch('/admin/notices', { method: 'POST', body: JSON.stringify({ body: document.getElementById('noticeText').value }) })
      .then(function () { msg('noticeMsg', '✅ নোটিস প্রকাশ হয়েছে — ইউজাররা হোমে দেখতে পাবে।'); loadNotice(); })
      .catch(function (e) { msg('noticeMsg', '❌ সেভ হয়নি — সার্ভার বলেছে: ' + errText(e)); });
  };
  window.addTask = function () {
    var t = { title: document.getElementById('taskTitle').value || 'New task', kind: document.getElementById('taskKind').value, reward: parseFloat(document.getElementById('taskReward').value) || 0, visit_seconds: parseInt(document.getElementById('taskSeconds').value, 10) || 60 };
    var target = (document.getElementById('taskTarget').value || '').trim();
    if (t.kind === 'tg_channel') t.channel_username = target;
    else t.url = target;
    if (!API_BASE || !live.authed) {
      demoTasks.push(t);
      renderTasks();
      msg('taskMsg', '🔐 লগইন করুন — শুধু অ্যাডমিন টাস্ক যোগ করতে পারবে।');
      return;
    }
    adminFetch('/admin/tasks', { method: 'POST', body: JSON.stringify(t) })
      .then(function () { loadLiveTasks(); msg('taskMsg', '✅ Task saved to server.'); })
      .catch(function (e) { msg('taskMsg', '❌ টাস্ক সেভ হয়নি — ' + errText(e)); });
  };
  window.editTask = function (id) {
    var t = (live.tasks || []).find(function (x) { return x.id === id; });
    if (!t) return;
    openModal('✏️ টাস্ক এডিট',
      '<label>টাইটেল</label><input id="etTitle" value="' + esc(t.title) + '">' +
      '<label>' + (t.kind === 'tg_channel' ? 'চ্যানেল ইউজারনেম' : 'ওয়েবসাইট URL') + '</label>' +
      '<input id="etTarget" value="' + esc(t.kind === 'tg_channel' ? (t.channel_username || '') : (t.url || '')) + '">' +
      '<label>রিওয়ার্ড (৳)</label><input id="etReward" type="number" step="0.01" value="' + Number(t.reward || 0) + '">' +
      (t.kind === 'web_visit' ? '<label>ভিজিট টাইমার (সেকেন্ড)</label><input id="etSeconds" type="number" min="5" value="' + (Number(t.visit_seconds) || 60) + '">' : '') +
      '<label class="check"><input type="checkbox" id="etActive"' + (t.active === false ? '' : ' checked') + '><span><b>চালু আছে</b><span>বন্ধ করলে ইউজাররা দেখবে না</span></span></label>',
      'সেভ করুন',
      function () {
        var body = {
          title: document.getElementById('etTitle').value.trim(),
          reward: parseFloat(document.getElementById('etReward').value) || 0,
          active: document.getElementById('etActive').checked
        };
        var target = document.getElementById('etTarget').value.trim();
        if (t.kind === 'tg_channel') body.channel_username = target;
        else { body.url = target; body.visit_seconds = parseInt(document.getElementById('etSeconds').value, 10) || 60; }
        adminFetch('/admin/tasks/' + id + '/update', { method: 'POST', body: JSON.stringify(body) })
          .then(function () { closeModal(); loadLiveTasks(); toast('✅ টাস্ক আপডেট হয়েছে'); })
          .catch(function (e) { toast('❌ টাস্ক আপডেট হয়নি — ' + errText(e), false); });
      });
  };
  // Soft delete: task becomes inactive (users stop seeing it) but every
  // user's completion history is preserved — nothing is ever deleted.
  window.deleteTask = function (id) {
    if (!live.authed) { msg('taskMsg', '🔐 লগইন করুন — শুধু অ্যাডমিন টাস্ক বন্ধ করতে পারবে।'); return; }
    if (!confirm('টাস্ক বন্ধ করুন — হিস্টোরি থাকবে, শুধু টাস্ক বন্ধ হবে। ইউজাররা আর এই টাস্ক দেখবে না, কিন্তু সবার কমপ্লিশন হিস্টোরি থেকে যাবে।')) return;
    adminFetch('/admin/tasks/' + id + '/delete', { method: 'POST', body: '{}' })
      .then(function () { loadLiveTasks(); msg('taskMsg', '⏸ টাস্ক বন্ধ করা হয়েছে — হিস্টোরি অক্ষত আছে।'); })
      .catch(function (e) { msg('taskMsg', '❌ বন্ধ করা যায়নি — ' + errText(e)); });
  };
  window.reactivateTask = function (id) {
    if (!live.authed) { msg('taskMsg', '🔐 লগইন করুন — শুধু অ্যাডমিন টাস্ক চালু করতে পারবে।'); return; }
    adminFetch('/admin/tasks/' + id + '/reactivate', { method: 'POST', body: '{}' })
      .then(function () { loadLiveTasks(); msg('taskMsg', '▶️ টাস্ক আবার চালু হয়েছে।'); })
      .catch(function (e) { msg('taskMsg', '❌ চালু করা যায়নি — ' + errText(e)); });
  };
  // ---- Channel leave check (admin) ----
  // Best-effort: re-checks every completed channel task; if the user left,
  // the server deducts the ৳1.00 reward. Demo-safe when API_BASE is empty.
  window.runRevokeCheck = function () {
    if (!API_BASE) { msg('revokeMsg', 'Demo mode: connect the server to run the leave check.'); return; }
    if (!live.authed) { msg('revokeMsg', '🔐 লগইন করুন — শুধু অ্যাডমিন এই চেক চালাতে পারবে।'); return; }
    msg('revokeMsg', '🔍 Checking channel membership for all completed tasks…');
    adminFetch('/task-revoke-check', { method: 'POST', body: JSON.stringify({}) })
      .then(function (j) {
        var n = (j.revoked || []).length;
        msg('revokeMsg', n > 0
          ? ('⚠️ ' + n + ' জন ইউজার চ্যানেল ছেড়েছে — তাদের ৳1.00 রিওয়ার্ড কেটে নেওয়া হয়েছে। (' + j.checked + ' টি টাস্ক চেক করা হয়েছে)')
          : ('✅ কেউ চ্যানেল ছাড়েনি — সব ঠিক আছে। (' + j.checked + ' টি টাস্ক চেক করা হয়েছে)'));
        loadLiveHistory(); loadLiveUsers();
      })
      .catch(function (e) { msg('revokeMsg', '❌ চেক হয়নি — ' + errText(e)); });
  };

  // ---- Broadcast: text + optional image + optional link button ----
  var bcImageData = ''; // data URL of the picked image (max 5MB)
  window.bcPickImage = function (input) {
    var f = input.files && input.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      toast('❌ ছবি 5MB-এর বেশি — ছোট ছবি দিন।', false);
      input.value = ''; return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      bcImageData = String(reader.result || '');
      document.getElementById('bcPreviewImg').src = bcImageData;
      document.getElementById('bcPreview').style.display = 'block';
    };
    reader.readAsDataURL(f);
  };
  window.bcClearImage = function () {
    bcImageData = '';
    document.getElementById('bcImage').value = '';
    document.getElementById('bcPreview').style.display = 'none';
  };
  window.bcTargetChange = function () {
    var one = document.getElementById('bcTarget').value === 'one';
    document.getElementById('bcOneWrap').style.display = one ? 'block' : 'none';
    if (one) {
      // Offer known users as suggestions (value = telegram_id).
      var dl = document.getElementById('bcUserList');
      dl.innerHTML = (live.users || []).map(function (u) {
        return '<option value="' + esc(u.telegram_id) + '">' + esc(u.name || u.username || '') + '</option>';
      }).join('');
    }
  };
  window.sendBroadcast = function () {
    if (!live.authed) { msg('bcMsg', '🔐 লগইন করুন — শুধু অ্যাডমিন ব্রডকাস্ট পাঠাতে পারবে।'); return; }
    var text = document.getElementById('bcText').value.trim();
    var btnText = document.getElementById('bcBtnText').value.trim();
    var btnUrl = document.getElementById('bcBtnUrl').value.trim();
    if (!text && !bcImageData) { toast('❌ মেসেজের লেখা বা ছবি — অন্তত একটা দিন।', false); return; }
    if (btnUrl && !/^https:\/\//i.test(btnUrl)) { toast('❌ বাটনের লিংক https:// দিয়ে শুরু হতে হবে।', false); return; }
    var target = 'all', who = 'সব ইউজারকে';
    if (document.getElementById('bcTarget').value === 'one') {
      target = document.getElementById('bcUserId').value.trim();
      if (!/^\d+$/.test(target)) { toast('❌ সঠিক Telegram ID দিন।', false); return; }
      who = 'ইউজার ' + target + '-কে';
    } else {
      var n = document.getElementById('statUsers').textContent;
      who = 'সব ইউজারকে' + (n && n !== '0' ? ' (প্রায় ' + n + ' জন)' : '');
    }
    openModal('📣 ব্রডকাস্ট পাঠাবেন?',
      '<p>' + esc(who) + ' এই মেসেজটা পাঠানো হবে' + (bcImageData ? ' ছবিসহ' : '') + (btnUrl ? ' লিংক বাটনসহ' : '') + '।</p>' +
      (text ? '<div class="note" style="white-space:pre-wrap">' + esc(text) + '</div>' : ''),
      '📣 পাঠান',
      function () {
        closeModal();
        var btn = document.getElementById('bcSendBtn');
        btn.disabled = true; btn.textContent = '⏳ পাঠানো হচ্ছে…';
        msg('bcMsg', '⏳ পাঠানো হচ্ছে — ইউজার বেশি হলে কিছুক্ষণ লাগতে পারে…');
        adminFetch('/admin/broadcast', {
          method: 'POST',
          body: JSON.stringify({
            text: text,
            image_base64: bcImageData || undefined,
            button_text: btnText || undefined,
            button_url: btnUrl || undefined,
            target: target
          })
        }).then(function (j) {
          btn.disabled = false; btn.textContent = '📣 পাঠান';
          var line = '✅ পাঠানো হয়েছে: ' + (j.sent || 0) + ' জন, ব্যর্থ: ' + (j.failed || 0) + ' জন (মোট ' + (j.total || 0) + ')';
          msg('bcMsg', line); toast(line);
        }).catch(function (e) {
          btn.disabled = false; btn.textContent = '📣 পাঠান';
          msg('bcMsg', '❌ ব্রডকাস্ট যায়নি — সার্ভার বলেছে: ' + errText(e));
          toast('❌ ব্রডকাস্ট যায়নি।', false);
        });
      });
  };

  // Dashboard (demo numbers; live mode fetches /admin/dashboard)
  function init() {
    try { var saved = localStorage.getItem('pw_admin_theme'); if (saved) setTheme(saved); } catch (e) { /* private mode */ }
    var dateEl = document.getElementById('dashDate');
    if (dateEl) {
      try { dateEl.textContent = '📅 ' + new Date().toLocaleDateString('bn-BD', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }
      catch (e) { dateEl.textContent = '📅 ' + new Date().toLocaleDateString(); }
    }
    document.getElementById('statUsers').textContent = demoUsers.length;
    document.getElementById('statAds').textContent = demoUsers.reduce(function (a, u) { return a + u.total_ads; }, 0);
    document.getElementById('statPending').textContent = demoWithdrawals.filter(function (w) { return w.status === 'pending'; }).length;
    document.getElementById('statRevenue').textContent = '৳' + (demoUsers.reduce(function (a, u) { return a + u.total_ads; }, 0) * 0.12).toFixed(0);
    var byCountry = {};
    demoUsers.forEach(function (u) { byCountry[u.country] = byCountry[u.country] || { users: 0, ads: 0 }; byCountry[u.country].users++; byCountry[u.country].ads += u.total_ads; });
    document.getElementById('countryTable').innerHTML =
      Object.keys(byCountry).map(function (c) {
        var ci = countryInfo(c);
        return '<div class="row-item"><div class="row-ic">' + ci.flag + '</div>' +
          '<div class="row-body"><div class="row-title">' + esc(ci.name) + (ci.code ? ' <span class="muted">· ' + ci.code + '</span>' : '') + '</div>' +
          '<div class="row-sub">' + (Number(byCountry[c].users) || 0) + ' জন ইউজার</div></div>' +
          '<div class="row-amt">' + (Number(byCountry[c].ads) || 0) + ' অ্যাড</div></div>';
      }).join('') || '<div class="empty"><div class="big">🌍</div><b>No country data yet.</b></div>';
    renderUsers(); renderWithdrawals(); renderTasks(); renderHistory();
    if (!API_BASE) return; // demo mode: everything above is demo data.
    // Connected mode: the admin must prove identity with Telegram
    // initData. Without it the data sections stay hidden behind the
    // login gate (or the denied state if the user is not the admin).
    if (adminInitData || adminSession) {
      tryAdminLogin();
    } else {
      lockPanel();
      var g = document.getElementById('adminGate'); if (g && !authDenied) g.style.display = 'block';
      var mode2 = document.getElementById('modeLine');
      if (mode2) mode2.textContent = sessionExpired
        ? '⏰ সেশন শেষ হয়ে গেছে — আবার Telegram দিয়ে লগইন করুন।'
        : '🔐 Admin login required — Telegram দিয়ে লগইন করুন।';
      if (sessionExpired) toast('⏰ সেশন শেষ — আবার লগইন করুন', false);
    }
  }
  init();
})();
