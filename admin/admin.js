/* ProfitWay Admin — demo data until the server is connected.
 * To go live, set API_BASE to your server URL (bot/server) and ADMIN_ID
 * to your Telegram ID, then the admin endpoints in server.js are used.
 * Never put SUPABASE_SERVICE_KEY or TELEGRAM_BOT_TOKEN in this file.
 */
(function () {
  'use strict';
  var API_BASE = ''; // e.g. 'https://your-api.example.com'
  var ADMIN_ID = ''; // your Telegram ID, e.g. '123456789'
  var demoUsers = [
    { telegram_id: 903286512, name: 'Demo User 1', username: 'demo1', country: 'BD', balance: 42.5, total_ads: 812, banned: false },
    { telegram_id: 111222333, name: 'Demo User 2', username: 'demo2', country: 'BD', balance: 105.0, total_ads: 1750, banned: false },
    { telegram_id: 444555666, name: 'Demo User 3', username: 'demo3', country: 'IN', balance: 8.2, total_ads: 140, banned: false }
  ];
  var demoWithdrawals = [
    { id: 1, telegram_id: 111222333, amount: 100, method: 'bkash', account: '01XXXXXXXXX', status: 'pending' },
    { id: 2, telegram_id: 903286512, amount: 200, method: 'nagad', account: '01XXXXXXXXX', status: 'approved' }
  ];
  var demoTasks = [
    { title: 'Join Telegram Channel', kind: 'tg_channel', reward: 1.0 },
    { title: 'Web Visit (30 sec)', kind: 'web_visit', reward: 0.5 }
  ];

  window.showTab = function (name) {
    document.querySelectorAll('section').forEach(function (s) { s.classList.remove('active'); });
    var el = document.getElementById('tab-' + name);
    if (el) el.classList.add('active');
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === name); });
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
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function methodClass(m) { return ({ bkash: 'bkash', nagad: 'nagad', rocket: 'rocket', recharge: 'recharge', binance: 'binance' })[m] || ''; }
  function methodLabel(m) { return ({ bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket', recharge: 'Recharge', binance: 'Binance' })[m] || m; }
  function msg(id, text) { var e = document.getElementById(id); if (e) { e.textContent = text; e.classList.add('show'); } }

  window.renderUsers = function () {
    var q = (document.getElementById('userSearch').value || '').toLowerCase();
    var body = document.getElementById('usersBody');
    var rows = demoUsers.filter(function (u) {
      return !q || String(u.telegram_id).includes(q) || (u.name || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q);
    });
    body.innerHTML = rows.map(function (u) {
      var initial = (u.name || '?').charAt(0).toUpperCase();
      return '<div class="row-item"><div class="row-ic">' + esc(initial) + '</div>' +
        '<div class="row-body"><div class="row-title">' + esc(u.name) + ' <span class="muted">@' + esc(u.username) + '</span></div>' +
        '<div class="row-sub">ID ' + u.telegram_id + ' · ' + esc(u.country) + ' · ' + u.total_ads + ' অ্যাড</div></div>' +
        '<div class="row-amt">৳' + u.balance.toFixed(2) + '</div>' +
        '<span class="pill ' + (u.banned ? 'banned' : 'active') + '">' + (u.banned ? '🚫 Banned' : '✅ Active') + '</span>' +
        '<div class="row-actions"><button class="btn sm ' + (u.banned ? 'ok' : 'danger') + '" onclick="toggleBan(' + u.telegram_id + ')">' + (u.banned ? 'Unban' : 'Ban') + '</button></div></div>';
    }).join('') || '<div class="empty"><div class="big">🔍</div><b>No users found.</b>অন্য কিছু লিখে খুঁজে দেখুন।</div>';
  };
  window.toggleBan = function (id) {
    var u = demoUsers.find(function (x) { return x.telegram_id === id; });
    if (u) { u.banned = !u.banned; renderUsers(); }
  };
  function renderWithdrawals() {
    var body = document.getElementById('wdBody');
    body.innerHTML = demoWithdrawals.map(function (w) {
      var actions = w.status === 'pending'
        ? '<div class="row-actions"><button class="btn sm ok" onclick="decideWd(' + w.id + ',\'approved\')">✓ Approve</button> <button class="btn sm danger" onclick="decideWd(' + w.id + ',\'rejected\')">✕ Reject</button></div>'
        : '';
      return '<div class="row-item"><div class="row-ic ' + methodClass(w.method) + '">' + esc(methodLabel(w.method).charAt(0)) + '</div>' +
        '<div class="row-body"><div class="row-title">' + methodLabel(w.method) + ' · ' + esc(w.account) + '</div>' +
        '<div class="row-sub">User ID ' + w.telegram_id + ' · Request #' + w.id + '</div></div>' +
        '<div class="row-amt">৳' + w.amount + '</div>' +
        '<span class="pill ' + (w.status === 'pending' ? 'pending' : w.status === 'approved' ? 'approved' : 'rejected') + '">' + (w.status === 'pending' ? '⏳ Pending' : w.status === 'approved' ? '✓ Paid' : '✕ Rejected') + '</span>' + actions + '</div>';
    }).join('') || '<div class="empty"><div class="big">💸</div><b>No withdrawal requests.</b>কোনো উইথড্র রিকোয়েস্ট নেই।</div>';
  }
  window.decideWd = function (id, decision) {
    var w = demoWithdrawals.find(function (x) { return x.id === id; });
    if (w) { w.status = decision; renderWithdrawals(); }
  };
  function renderTasks() {
    var body = document.getElementById('taskBody');
    body.innerHTML = demoTasks.map(function (t) {
      var icon = t.kind === 'tg_channel' ? '📣' : '🌐';
      var kind = t.kind === 'tg_channel' ? 'Telegram চ্যানেল' : 'ওয়েব ভিজিট';
      return '<div class="row-item"><div class="row-ic">' + icon + '</div>' +
        '<div class="row-body"><div class="row-title">' + esc(t.title) + '</div>' +
        '<div class="row-sub">' + kind + '</div></div>' +
        '<div class="row-amt">৳' + t.reward.toFixed(2) + '</div></div>';
    }).join('') || '<div class="empty"><div class="big">📋</div><b>No tasks yet.</b>উপরে থেকে প্রথম টাস্ক যোগ করুন।</div>';
  }
  window.saveSettings = function () {
    if (!API_BASE) { msg('settingsMsg', 'Demo mode: settings saved locally only. Connect the server to save to Supabase.'); return; }
    fetch(API_BASE + '/admin/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-id': ADMIN_ID },
      body: JSON.stringify({
        reward_per_ad: parseFloat(document.getElementById('sReward').value),
        hourly_limit: parseInt(document.getElementById('sHour').value, 10),
        daily_limit: parseInt(document.getElementById('sDay').value, 10),
        min_withdraw: parseFloat(document.getElementById('sMinWd').value),
        referral_percent: parseFloat(document.getElementById('sRefPct').value),
        referral_verify_ads: parseInt(document.getElementById('sRefAds').value, 10),
        ad_cooldown_seconds: parseInt(document.getElementById('sCooldown').value, 10),
        gigapub_enabled: document.getElementById('sGigapub').checked,
        vpn_block: document.getElementById('sVpn').checked,
        bd_allowed: document.getElementById('sBdAllowed').checked,
        missions_enabled: document.getElementById('sMissions').checked,
        mission_bonus_10: parseFloat(document.getElementById('sM10').value),
        mission_bonus_50: parseFloat(document.getElementById('sM50').value),
        mission_bonus_100: parseFloat(document.getElementById('sM100').value),
        leaderboard_enabled: document.getElementById('sLb').checked,
        leaderboard_prize_enabled: document.getElementById('sLbPrize').checked,
        leaderboard_prize_amount: parseFloat(document.getElementById('sLbPrizeAmt').value),
        offerwall_enabled: document.getElementById('sOw').checked,
        offerwall_project_id: document.getElementById('sOwPid').value.trim(),
        offerwall_max_reward: parseFloat(document.getElementById('sOwMax').value),
        levels_enabled: document.getElementById('sLevels').checked,
        one_device_one_account: document.getElementById('sOneDevice').checked,
        withdraw_bkash: document.getElementById('sBkash').checked,
        withdraw_nagad: document.getElementById('sNagad').checked,
        withdraw_rocket: document.getElementById('sRocket').checked,
        withdraw_recharge: document.getElementById('sRecharge').checked,
        withdraw_binance: document.getElementById('sBinance').checked
      })
    }).then(function () { msg('settingsMsg', 'Settings saved to server.'); })
      .catch(function () { msg('settingsMsg', 'Save failed — server unreachable.'); });
  };
  window.saveNotice = function () { msg('noticeMsg', 'Demo mode: notice saved locally only. Connect the server to publish it.'); };
  window.addTask = function () {
    demoTasks.push({ title: document.getElementById('taskTitle').value || 'New task', kind: document.getElementById('taskKind').value, reward: parseFloat(document.getElementById('taskReward').value) || 0 });
    renderTasks();
    msg('taskMsg', 'Task added (demo). Connect the server to save it to Supabase.');
  };

  // Dashboard (demo numbers; live mode fetches /admin/dashboard)
  function init() {
    try { var saved = localStorage.getItem('pw_admin_theme'); if (saved) setTheme(saved); } catch (e) { /* private mode */ }
    var mode = document.getElementById('modeLine');
    if (API_BASE && mode) { mode.innerHTML = '<span class="dot"></span>Connected mode — API: ' + esc(API_BASE); mode.classList.add('live'); }
    document.getElementById('statUsers').textContent = demoUsers.length;
    document.getElementById('statAds').textContent = demoUsers.reduce(function (a, u) { return a + u.total_ads; }, 0);
    document.getElementById('statPending').textContent = demoWithdrawals.filter(function (w) { return w.status === 'pending'; }).length;
    document.getElementById('statRevenue').textContent = '৳' + (demoUsers.reduce(function (a, u) { return a + u.total_ads; }, 0) * 0.12).toFixed(0);
    var byCountry = {};
    demoUsers.forEach(function (u) { byCountry[u.country] = byCountry[u.country] || { users: 0, ads: 0 }; byCountry[u.country].users++; byCountry[u.country].ads += u.total_ads; });
    document.getElementById('countryTable').innerHTML =
      Object.keys(byCountry).map(function (c) {
        return '<div class="row-item"><div class="row-ic">🌍</div>' +
          '<div class="row-body"><div class="row-title">' + esc(c) + '</div>' +
          '<div class="row-sub">' + byCountry[c].users + ' জন ইউজার</div></div>' +
          '<div class="row-amt">' + byCountry[c].ads + ' অ্যাড</div></div>';
      }).join('') || '<div class="empty"><div class="big">🌍</div><b>No country data yet.</b></div>';
    renderUsers(); renderWithdrawals(); renderTasks();
    if (API_BASE) {
      fetch(API_BASE + '/admin/dashboard', { headers: { 'x-admin-id': ADMIN_ID } })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.total_users !== undefined) document.getElementById('statUsers').textContent = d.total_users;
          if (d.ads_last_24h !== undefined) document.getElementById('statAds').textContent = d.ads_last_24h;
          if (d.pending_withdrawals !== undefined) document.getElementById('statPending').textContent = d.pending_withdrawals;
        }).catch(function () { /* stay on demo numbers */ });
    }
  }
  init();
})();
