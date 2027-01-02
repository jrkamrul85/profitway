/* ProfitWay Mini App logic.
 * Demo mode (no apiBase): state lives in localStorage on this device.
 * Connected mode: every credit goes through the server (bot/server) so the
 * client can never grant itself a reward. The client only reports that
 * showGiga() resolved; the server checks limits + idempotency.
 */
(function () {
  'use strict';
  var CFG = window.PROFITWAY_CONFIG || {};
  var tg = (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;
  if (tg) { try { tg.ready(); tg.expand(); } catch (e) { /* ignore */ } }

  // ---- state (demo mode) ----
  var KEY = 'profitway_state_v1';
  var state = load() || {
    balance: 0, adsToday: 0, adsHour: 0, totalAds: 0,
    hourBucket: hourKey(), dayBucket: dayKey(),
    lastAdAt: 0, checkins: [], refCount: 0, refVerified: 0, refEarned: 0,
    history: [], tgTaskDone: false, webTaskDone: false, completedTaskIds: [], theme: 'red',
    missionClaims: {}, // demo mode: { 'm10:2026-12-11': true }
    level: { level: 1, name: 'Newcomer' },
    country: '', allowed: true
  };
  // Levels mirror the server (bot/server/server.js levelFor): badge only.
  function levelFor(totalAds) {
    var levels = CFG.levels || [{ level: 1, minAds: 0, name: 'Newcomer' }];
    var cur = levels[0];
    levels.forEach(function (l) { if (totalAds >= l.minAds) cur = l; });
    return cur;
  }
  function deviceId() {
    try {
      var d = localStorage.getItem('pw_device_id');
      if (!d) { d = 'dev_' + Date.now() + '_' + Math.random().toString(36).slice(2, 12); localStorage.setItem('pw_device_id', d); }
      return d;
    } catch (e) { return ''; }
  }
  function apiPost(path, body) {
    body = body || {};
    body.telegram_id = user().id;
    body.device_id = deviceId();
    body.initData = tg ? tg.initData : '';
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var ft = ctl ? setTimeout(function(){ try{ctl.abort();}catch(e){} }, 12000) : null;
    return fetch(CFG.apiBase + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined, keepalive: true
    }).then(function(r){ if(ft) clearTimeout(ft); return r; }, function(e){ if(ft) clearTimeout(ft); throw e; }).then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }
  function load() { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ } }
  function hourKey() { var d = new Date(); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate() + '-' + d.getHours(); }
  function dayKey() { var d = new Date(); return d.toDateString(); }
  function rollover() {
    if (state.hourBucket !== hourKey()) { state.hourBucket = hourKey(); state.adsHour = 0; }
    if (state.dayBucket !== dayKey()) { state.dayBucket = dayKey(); state.adsToday = 0; state.todayEarned = 0; }
  }
  // Credit balance AND today's earnings (home card "আজকের আয়").
  function addBalance(n) {
    state.balance = Math.round((state.balance + n) * 100) / 100;
    state.todayEarned = Math.round(((state.todayEarned || 0) + n) * 100) / 100;
  }
  // Today's earnings only (used when the server sets the balance itself,
  // so the client must not add the amount a second time).
  function addTodayEarned(n) {
    state.todayEarned = Math.round(((state.todayEarned || 0) + n) * 100) / 100;
  }
  function user() {
    if (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) return tg.initDataUnsafe.user;
    return { id: 0, first_name: 'Guest', username: '' };
  }
  if (!Array.isArray(state.completedTaskIds)) state.completedTaskIds = [];
  var serverTasks = null; // null = not loaded yet (hardcoded fallback shows)
  function escHtml(x) {
    return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n) { return (Math.round(n * 100) / 100).toFixed(2); }
  // Support contact is @Software_Service_Support. A stale server/config
  // value pointing at the bot itself must not override that; any other
  // admin-set support username is respected.
  function supportUsername() {
    var u = String(CFG.supportUsername || '').trim();
    if (!u || u.toLowerCase() === '@profitwaybd_bot' || u.toLowerCase() === 'profitwaybd_bot') return '@Software_Service_Support';
    return u.charAt(0) === '@' ? u : '@' + u;
  }
  // Missions: connected mode hides all mission promotion until the server
  // settings confirm missions_enabled (live default is OFF). Demo mode
  // (no apiBase) keeps local missions so the flow can be tested offline.
  CFG.missionsEnabled = !CFG.apiBase;
  function applyMissionsVisibility() {
    var on = !!CFG.missionsEnabled;
    document.querySelectorAll('[data-missions-promo]').forEach(function (el) {
      el.style.display = on ? '' : 'none';
    });
    // Daily-max copy follows the actual mission bonuses, never hardcoded.
    var total = (CFG.missions || []).reduce(function (a, m) { return a + (Number(m.bonus) || 0); }, 0);
    ['missionMaxReward', 'missionMaxNote'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && total > 0) el.textContent = '৳' + total.toFixed(2);
    });
  }
  // Task reward copy follows server settings / live task data. When
  // several tasks of a kind pay differently, show the honest range.
  function taskRewardText(kind) {
    var vals = [];
    if (serverTasks) serverTasks.forEach(function (t) {
      if (t.kind === kind && isFinite(Number(t.reward))) vals.push(Number(t.reward));
    });
    if (!vals.length) {
      var v = kind === 'tg_channel' ? CFG.channelTaskReward : CFG.webVisitReward;
      if (v != null && isFinite(Number(v))) vals.push(Number(v));
    }
    if (!vals.length) return null;
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    return lo === hi ? '৳' + lo.toFixed(2) : '৳' + lo.toFixed(2) + '–৳' + hi.toFixed(2);
  }
  function applyTaskRewardCopy() {
    [['tg_channel', ['tgTaskMenuReward', 'tgTaskEarnReward', 'tgTaskFallbackReward']],
     ['web_visit', ['webTaskMenuReward', 'webTaskEarnReward', 'webTaskFallbackReward']]].forEach(function (pair) {
      var txt = taskRewardText(pair[0]); if (!txt) return;
      pair[1].forEach(function (id) { var el = document.getElementById(id); if (el) el.textContent = txt; });
    });
    // Web-visit duration copy follows the live task/settings seconds.
    var secs = null;
    if (serverTasks) serverTasks.forEach(function (t) {
      if (t.kind === 'web_visit' && Number(t.visit_seconds) > 0 && secs === null) secs = Number(t.visit_seconds);
    });
    if (secs === null && Number(CFG.webVisitSeconds) > 0) secs = Number(CFG.webVisitSeconds);
    if (secs !== null) {
      document.querySelectorAll('[data-web-visit-seconds]').forEach(function (el) {
        el.textContent = 'পার্টনার সাইটে ' + secs + ' সেকেন্ড থাকুন';
      });
    }
  }
  function showMsg(id, text, ok) {
    var el = document.getElementById(id); if (!el) return;
    el.textContent = text; el.className = 'msg show ' + (ok ? 'ok' : 'err');
    // Slide-in via CSS; auto-fade after 6s so the toast never sticks around.
    if (el._fadeTimer) clearTimeout(el._fadeTimer);
    el._fadeTimer = setTimeout(function () {
      el.classList.add('msg-fade');
      setTimeout(function () { el.className = 'msg ' + (ok ? 'ok' : 'err'); }, 500);
    }, 6000);
  }
  // Balance count-up: animate smoothly from the last shown value.
  var displayedBalance = null, balanceAnim = null;
  function writeBalance(v) {
    ['balance', 'balance2', 'profileBalance', 'settingsBalance'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = fmt(v); });
  }
  function setBalanceAnimated(target) {
    var from = (displayedBalance === null) ? target : displayedBalance;
    displayedBalance = target;
    if (balanceAnim) cancelAnimationFrame(balanceAnim);
    if (from === target) { writeBalance(target); return; }
    var startTs = null;
    function step(ts) {
      if (startTs === null) startTs = ts;
      var p = Math.min(1, (ts - startTs) / 500);
      var eased = 1 - Math.pow(1 - p, 3);
      writeBalance(from + (target - from) * eased);
      if (p < 1) balanceAnim = requestAnimationFrame(step);
      else { writeBalance(target); balanceAnim = null; }
    }
    balanceAnim = requestAnimationFrame(step);
  }
  function pushHistory(type, amount, status) {
    state.history.unshift({ date: new Date().toLocaleString(), type: type, amount: amount, status: status });
    state.history = state.history.slice(0, 50);
  }

  // ---- screens (each screen feels like its own page) ----
  // Flat navigation: one simple stack, no nested loops.
  // Bottom-nav tabs reset the stack; back always returns to the
  // screen you came from (e.g. Profile item -> back -> Profile).
  var currentScreen = 'home', navStack = ['home'];
  window.goBack = function () {
    if (navStack.length > 1) navStack.pop();
    renderScreen(navStack[navStack.length - 1] || 'home');
  };
  window.showTab = function (name) { navStack = [name]; renderScreen(name); };
  window.showScreen = function (name) {
    var i = navStack.indexOf(name);
    if (i >= 0) navStack = navStack.slice(0, i + 1); // already open: go back to it, never nest
    else navStack.push(name);
    renderScreen(name);
  };
  function renderScreen(name) {
    currentScreen = name;
    document.querySelectorAll('.screen').forEach(function (s) { s.classList.remove('active'); });
    var el = document.getElementById('screen-' + name);
    if (el) el.classList.add('active');
    // Approved design: the Home header + notice live only on Home.
    // Sub-screens show their own appbar (page-head) instead — no double header.
    var top = document.querySelector('header.top');
    if (top) top.style.display = (name === 'home') ? '' : 'none';
    var hn = document.getElementById('homeNotice');
    if (hn) hn.style.display = (name === 'home' && state.allowed !== false && hn.textContent.trim()) ? '' : 'none';
    document.querySelectorAll('nav.bottom button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-screen') === name);
    });
    if (tg && tg.HapticFeedback) { try { tg.HapticFeedback.selectionChanged(); } catch (e) { /* ignore */ } }
    window.scrollTo(0, 0);
    if (name === 'missions') loadMissions();
    if (name === 'leaderboard') loadLeaderboard();
    if (name === 'offerwall') maybeShowOfferwall();
    if (name === 'withdraw' || name === 'history' || name === 'home') refreshHistory();
    if (name === 'home' || name === 'refer' || name === 'checkin' || name === 'profile') loadMe();
    if (name === 'tasks' || name === 'earn') loadTasks();
    if (name === 'home' || name === 'withdraw' || name === 'settings') loadSettings();
    renderBanner();
  }

  // ---- theme (red primary; picked in Settings, not on the Home page) ----
  var THEMES = ['red', 'green', 'blue', 'pink'];
  var THEME_NAMES = { red: 'লাল', green: 'সবুজ', blue: 'নীল', pink: 'পিংক' };
  function applyTheme() {
    document.body.setAttribute('data-theme', THEMES.indexOf(state.theme) >= 0 ? state.theme : 'red');
    document.querySelectorAll('.theme-opt').forEach(function (b) {
      b.classList.toggle('selected', b.getAttribute('data-theme-pick') === state.theme);
    });
    var stn = document.getElementById('settingsThemeName');
    if (stn) stn.textContent = THEME_NAMES[state.theme] || 'লাল';
  }
  function setTheme(name) {
    if (THEMES.indexOf(name) < 0) return;
    state.theme = name;
    save(); applyTheme();
  }
  document.querySelectorAll('.theme-opt').forEach(function (b) {
    b.addEventListener('click', function () { setTheme(b.getAttribute('data-theme-pick')); });
  });

  // ---- render ----
  function render() {
    rollover();
    var u = user();
    var name = (u.first_name || 'Guest') + (u.last_name ? ' ' + u.last_name : '');
    ['userName', 'profileName', 'settingsName'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = name; });
    var idLine = document.getElementById('userIdLine');
    if (idLine) idLine.textContent = u.id ? ('Telegram ID: ' + u.id) : 'Telegram login';
    var gn = document.getElementById('greetName'); if (gn) gn.textContent = name;
    ['avatarInitial', 'profileAvatar', 'settingsAvatar'].forEach(function (id) { var av = document.getElementById(id); if (av) av.textContent = (name || 'P').charAt(0).toUpperCase(); });
    var te = document.getElementById('todayEarned'); if (te) te.textContent = fmt(state.todayEarned || 0);
    var ep = document.getElementById('earnProgress');
    if (ep) ep.style.width = Math.min(100, (state.adsToday / CFG.dailyLimit) * 100) + '%';
    setBalanceAnimated(state.balance);
    ['adsToday', 'adsToday2'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = state.adsToday; });
    ['adsHour', 'adsHour2'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = state.adsHour; });
    var t = document.getElementById('totalAds'); if (t) t.textContent = state.totalAds;
    var rc = document.getElementById('refCount'); if (rc) rc.textContent = state.refCount;
    var prc = document.getElementById('profileRefCount'); if (prc) prc.textContent = state.refCount;
    var al = document.getElementById('adsLeft'); if (al) al.textContent = Math.max(0, CFG.dailyLimit - state.adsToday);
    var ahl = document.getElementById('adHourLeft'); if (ahl) ahl.textContent = Math.max(0, CFG.hourlyLimit - state.adsHour);
    var wp = document.getElementById('withdrawProgress');
    if (wp) wp.style.width = Math.min(100, (state.balance / CFG.minWithdraw) * 100) + '%';
    var wp2 = document.getElementById('withdrawProgress2');
    if (wp2) wp2.style.width = Math.min(100, (state.balance / CFG.minWithdraw) * 100) + '%';
    var wh = document.getElementById('withdrawHint');
    if (wh) {
      var remain = Math.max(0, CFG.minWithdraw - state.balance);
      wh.textContent = remain > 0
        ? '৳' + fmt(state.balance) + ' / ৳' + CFG.minWithdraw + ' · উইথড্র করতে আরও ৳' + fmt(remain) + ' লাগবে'
        : '৳' + fmt(state.balance) + ' · উইথড্র করা যাবে ✓';
    }
    // Approved design shows the reward RANGE, not the single server value.
    var rl = document.getElementById('rewardLabel'); if (rl) rl.textContent = '৳' + Number(CFG.rewardPerAd || 0.06).toFixed(2);
    var rl2 = document.getElementById('rewardLabel2'); if (rl2) rl2.textContent = '৳' + Number(CFG.rewardPerAd || 0.06).toFixed(2);
    var pu = document.getElementById('profileUser'); if (pu) pu.textContent = u.username ? '@' + u.username : '—';
    var pi = document.getElementById('profileId'); if (pi) pi.textContent = u.id || '—';
    var pa = document.getElementById('profileAds'); if (pa) pa.textContent = state.totalAds;
    var pc = document.getElementById('profileCountry'); if (pc) pc.textContent = state.country || '—';
    var lvl = levelFor(state.totalAds);
    var lb = document.getElementById('levelBadge'); if (lb) lb.textContent = 'লেভেল ' + lvl.level + ' · ' + lvl.name;
    var pl = document.getElementById('profileLevel'); if (pl) pl.textContent = 'লেভেল ' + lvl.level + ' · ' + lvl.name;
    var refLink = document.getElementById('refLink');
    if (refLink) refLink.value = 'https://t.me/ProfitWayBD_Bot?start=ref_' + (u.id || 'REF');
    var rt = document.getElementById('refTotal'); if (rt) rt.textContent = state.refCount;
    var rv = document.getElementById('refVerified'); if (rv) rv.textContent = state.refVerified;
    var re = document.getElementById('refEarned'); if (re) re.textContent = fmt(state.refEarned);
    var rp = document.getElementById('refProgress');
    if (rp) rp.style.width = Math.min(100, (state.totalAds / CFG.referralVerifyAds) * 100) + '%';
    var rh = document.getElementById('refHint');
    if (rh) rh.textContent = state.totalAds >= CFG.referralVerifyAds
      ? 'আপনি ' + CFG.referralVerifyAds + '+ অ্যাড দেখেছেন — আপনার রেফারার (যদি থাকে) এখন আপনার আয়ের ' + CFG.referralPercent + '% পাচ্ছেন।'
      : 'আরও ' + Math.max(0, CFG.referralVerifyAds - state.totalAds) + 'টি অ্যাড দেখলে আপনার রেফারার আপনার আয়ের ৫% পেতে শুরু করবেন।';
    renderCheckin(); renderHistory(); renderTgBadge();
  }
  var pwCheckinSig = '';
  function renderCheckin() {
    var wrap = document.getElementById('checkinDays'); if (!wrap) return;
    var sig = state.checkins.join(',') + '|' + (CFG.checkinRewards||[]).join(',');
    if (sig === pwCheckinSig && wrap.children.length) return;
    pwCheckinSig = sig;
    var today = new Date().toDateString();
    wrap.innerHTML = '';
    var bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭'];
    for (var i = 0; i < 7; i++) {
      var d = document.createElement('div');
      d.className = 'day' + (state.checkins.indexOf(today) >= 0 && i === state.checkins.length - 1 ? ' today' : '');
      if (i === 6) d.classList.add('day7');
      if (i < state.checkins.length) d.classList.add('claimed');
      // Approved design: Bengali day label, ✓ when claimed, reward otherwise.
      d.textContent = 'দিন ' + bn[i + 1] + '\n' + (i < state.checkins.length ? '✓' : '৳' + CFG.checkinRewards[i]);
      wrap.appendChild(d);
    }
    // Approved stat-row: current streak + this week's check-in earnings.
    var streak = document.getElementById('checkinStreak');
    if (streak) streak.textContent = String(state.checkins.length).replace(/\d/g, function (d) { return '০১২৩৪৫৬৭৮৯'[d]; }) + ' দিন';
    var week = document.getElementById('checkinWeekEarned');
    if (week) {
      var sum = 0;
      for (var j = 0; j < state.checkins.length && j < 7; j++) sum += CFG.checkinRewards[j];
      week.textContent = '৳' + sum.toFixed(2);
    }
  }
  // History filter (approved chips: সব / আয় / উইথড্র / রেফার).
  var histFilter = 'all';
  function histIcon(type) {
    if (type.indexOf('Ad reward') === 0) return '▶';
    if (type.indexOf('Channel join') === 0) return '📣';
    if (type.indexOf('Web visit') === 0) return '🌐';
    if (type.indexOf('Check-in') === 0) return '🎁';
    if (type.indexOf('Mission') === 0) return '🎯';
    if (type.indexOf('OfferWall') === 0) return '🎁';
    if (type.indexOf('Withdraw') === 0) return '💸';
    if (type.indexOf('Refer') === 0) return '👥';
    return '🧾';
  }
  function histPasses(h) {
    if (histFilter === 'income') return h.amount > 0 && h.type.indexOf('Withdraw') !== 0;
    if (histFilter === 'withdraw') return h.type.indexOf('Withdraw') === 0;
    if (histFilter === 'refer') return h.type.indexOf('Refer') === 0;
    if (histFilter === 'mission') return h.type.indexOf('Mission') === 0;
    return true;
  }
  function histRow(h) {
    var cls = h.amount >= 0 ? 'plus' : 'minus';
    var sign = h.amount >= 0 ? '+' : '−';
    return '<div class="row-item"><div class="ri">' + histIcon(h.type) + '</div><div class="rt"><b>' + escHtml(h.type) + '</b><small>' + escHtml(h.date) + ' · ' + escHtml(h.status) + '</small></div><span class="amt2 ' + cls + '">' + sign + '৳' + fmt(Math.abs(h.amount)) + '</span></div>';
  }
  function renderHistory() {
    // History summary strip — totals across all entries.
    var earned = 0, wdTotal = 0;
    state.history.forEach(function (h) {
      if (h.type.indexOf('Withdraw') === 0) { if (h.amount < 0) wdTotal += Math.abs(h.amount); }
      else if (h.amount > 0) { earned += h.amount; }
    });
    var te = document.getElementById('histTotalEarned'); if (te) te.textContent = fmt(earned);
    var tw = document.getElementById('histTotalWd'); if (tw) tw.textContent = fmt(wdTotal);
    var tc = document.getElementById('histTotalCount'); if (tc) tc.textContent = state.history.length;
    var body = document.getElementById('historyBody');
    if (body) {
      var list = state.history.filter(histPasses);
      if (!list.length) {
        body.innerHTML = '<div class="empty-state"><div style="font-size:34px;">📭</div><b>এখনো কোনো লেনদেন নেই</b><small>অ্যাড দেখলেই আপনার আয় এখানে দেখা যাবে।</small></div>';
      } else {
        body.innerHTML = list.map(histRow).join('');
      }
    }
    // Home "সাম্প্রতিক কার্যকলাপ" — latest 5 entries, approved row-items.
    var recent = document.getElementById('recentActivity');
    if (recent) {
      if (!state.history.length) { recent.innerHTML = '<div class="empty-state"><div style="font-size:30px;">📭</div><b>এখনো কোনো লেনদেন নেই</b><small>অ্যাড দেখলেই আপনার আয় এখানে দেখা যাবে।</small></div>'; }
      else {
        recent.innerHTML = state.history.slice(0, 5).map(histRow).join('');
      }
    }
    // Withdraw screen history — withdraw rows only, with status pills.
    var wd = document.getElementById('wdHistory');
    if (wd) {
      var wds = state.history.filter(function (h) { return h.type.indexOf('Withdraw') === 0; });
      if (!wds.length) { wd.innerHTML = '<p class="muted">No withdrawals yet.</p>'; }
      else {
        wd.innerHTML = wds.slice(0, 5).map(function (h) {
          var st = String(h.status || '').toLowerCase();
          var pill = (st === 'paid' || st === 'approved' || st === 'credited') ? '<span class="pill go">' + (st === 'approved' ? 'Approved ✓' : 'Paid ✓') + '</span>'
            : (st === 'rejected') ? '<span class="pill bad">Rejected</span>'
            : '<span class="pill wait">Pending</span>';
          return '<div class="row-item"><div class="ri">💸</div><div class="rt"><b>' + escHtml(h.type) + '</b><small>' + escHtml(h.date) + '</small></div>' + pill + '</div>';
        }).join('');
      }
    }
    // Withdraw status timeline (approved design) for the latest request.
    var tl = document.getElementById('wdTimeline');
    if (tl) {
      var latest = state.history.filter(function (x) { return x.type.indexOf('Withdraw') === 0; })[0];
      if (!latest) { tl.innerHTML = ''; }
      else {
        var lst = String(latest.status || '').toLowerCase();
        var done = lst === 'paid' || lst === 'approved' || lst === 'credited';
        var rejected = lst === 'rejected';
        tl.innerHTML = '<div class="sec-label">উইথড্র স্ট্যাটাস</div><div class="task-card">'
          + '<b>' + escHtml(latest.type) + ' · ৳' + fmt(Math.abs(latest.amount)) + '</b><small style="display:block;color:var(--muted)">' + escHtml(latest.date) + '</small>'
          + '<div class="tl"><div class="tl-step done">● রিকোয়েস্ট পাঠানো হয়েছে</div>'
          + '<div class="tl-step ' + (done || rejected ? 'done' : 'now') + '">● রিভিউ ' + (done || rejected ? 'সম্পন্ন' : 'চলছে — অপেক্ষায়') + '</div>'
          + '<div class="tl-step ' + (done ? 'done' : '') + '">' + (done ? '● পেমেন্ট সম্পন্ন ✓' : rejected ? '● বাতিল হয়েছে' : '○ পেমেন্ট সম্পন্ন — বাকি') + '</div></div></div>';
      }
    }
    renderNotifications();
  }
  function renderNotifications() {
    var wrap = document.getElementById('notifList'); if (!wrap) return;
    var items = state.history.slice(0, 10).map(function (x) {
      var icon = x.type.indexOf('Withdraw') === 0 ? '💸' : /refer/i.test(x.type) ? '👥' : /task|channel|join/i.test(x.type) ? '📣' : '🎁';
      return '<div class="row-item"><div class="ri">' + icon + '</div><div class="rt"><b>' + escHtml(x.type) + '</b><small>' + escHtml(x.date) + ' · ' + escHtml(x.status) + '</small></div><span class="amt2 ' + (x.amount >= 0 ? 'plus' : 'minus') + '">' + (x.amount >= 0 ? '+' : '−') + '৳' + fmt(Math.abs(x.amount)) + '</span></div>';
    }).join('');
    wrap.innerHTML = '<div class="row-item"><div class="ri">🎁</div><div class="rt"><b>রিওয়ার্ড রেট আপডেট</b><small>প্রতি অ্যাডে এখন ৳0.05–৳0.08 · দিনে সর্বোচ্চ 200 অ্যাড</small></div></div>'
      + (items || '<div class="empty-state"><div style="font-size:34px;">📭</div><b>এখনো কোনো নোটিফিকেশন নেই</b><small>নতুন টাস্ক, উইথড্র আপডেট ও রেফারের খবর এখানে আসবে।</small></div>');
  }
  // Fresh server history (withdraw status must never be stale local copy).
  function refreshHistory() {
    if (!CFG.apiBase) return;
    apiPost('/history', {}).then(function (h) {
      if (h.body && Array.isArray(h.body.history)) {
        state.history = h.body.history.map(function (r) {
          return { date: new Date(r.date).toLocaleString(), type: r.type, amount: r.amount, status: r.status };
        });
        save(); render();
      }
    }).catch(function () {});
  }
  function renderTgBadge() {
    var b = document.getElementById('tgTaskBadge'); if (!b) return;
    b.textContent = state.tgTaskDone ? 'Verified ✓' : 'Not joined';
    b.className = 'badge' + (state.tgTaskDone ? ' done' : '');
  }

  // ---- country gate: foreign-only while bd_allowed is OFF (admin toggle) ----
  // The server decides; the client only shows the message. VPN is allowed.
  function renderVpnGate() {
    var blocked = state.allowed === false;
    ['vpnGateHome', 'vpnGateTasks'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = blocked ? '' : 'none';
    });
    var hn = document.getElementById('homeNotice');
    if (hn && currentScreen === 'home') hn.style.display = (!blocked && hn.textContent.trim()) ? '' : 'none';
  }
  function gateMessage() {
    state.allowed = false; renderVpnGate();
    return '🛡️ VPN চালু করুন — এই অ্যাপটি বাংলাদেশের বাইরের ইউজারদের জন্য। VPN ব্যবহার অনুমোদিত। (Please turn on a VPN — VPN use is allowed.)';
  }
  // Slightly bigger, clearer gate toast (user 2026-12-12) + big notice card.
  function showGateMsg(id) {
    showMsg(id, gateMessage(), false);
    var el = document.getElementById(id);
    if (el) el.classList.add('msg-big');
  }
  // Hide completed task cards everywhere (Earn hub + Tasks screen).
  function isTaskCompleted(task) {
    return state.completedTaskIds.indexOf(Number(task.id)) >= 0;
  }
  function markTaskCompleted(taskId, kind) {
    if (taskId && state.completedTaskIds.indexOf(Number(taskId)) < 0) {
      state.completedTaskIds.push(Number(taskId));
    }
    // Legacy kind flags only when no server list (fallback cards).
    if (!serverTasks) {
      if (kind === 'tg_channel') state.tgTaskDone = true;
      if (kind === 'web_visit') state.webTaskDone = true;
    }
    save(); applyTaskVisibility();
  }
  function applyTaskVisibility() {
    // Dynamic (server) cards: hidden per task id once completed.
    document.querySelectorAll('[data-task-id]').forEach(function (el) {
      el.style.display = state.completedTaskIds.indexOf(Number(el.getAttribute('data-task-id'))) >= 0 ? 'none' : '';
    });
    // Hardcoded fallback cards: only when server list unavailable/empty.
    var useFallback = !serverTasks || !serverTasks.length;
    document.querySelectorAll('[data-fallback-task]').forEach(function (el) {
      var kind = el.getAttribute('data-task-kind');
      var done = kind === 'tg_channel' ? state.tgTaskDone : state.webTaskDone;
      el.style.display = (useFallback && !done) ? '' : 'none';
    });
    // Earn hub summary cards: show while any task of that kind remains.
    ['tg_channel', 'web_visit'].forEach(function (kind) {
      var remaining;
      if (serverTasks && serverTasks.length) {
        remaining = serverTasks.some(function (t) { return t.kind === kind && !isTaskCompleted(t); });
      } else {
        remaining = kind === 'tg_channel' ? !state.tgTaskDone : !state.webTaskDone;
      }
      document.querySelectorAll('#screen-earn [data-task-kind="' + kind + '"]').forEach(function (el) {
        el.style.display = remaining ? '' : 'none';
      });
    });
    // Approved empty state when every task is completed / none exist.
    var empty = document.getElementById('tasksEmpty');
    if (empty) {
      var anyVisible = false;
      document.querySelectorAll('#screen-tasks .task-card').forEach(function (el) {
        if (el.style.display !== 'none') anyVisible = true;
      });
      empty.innerHTML = anyVisible ? '' : '<div class="empty-state"><div style="font-size:34px;">📭</div><b>এখন কোনো টাস্ক নেই</b><small>সব টাস্ক শেষ অথবা নতুন টাস্ক আসেনি। ততক্ষণ Watch &amp; Earn করে আয় করুন।</small><button type="button" class="claim-btn" style="margin-top:10px;" onclick="showScreen(\'earn\')">Watch &amp; Earn-এ যান</button></div>';
    }
  }
  // Admin-added tasks sync: fetch the server list + per-task completion.
  function renderDynamicTasks() {
    var wrap = document.getElementById('dynamicTasks');
    if (!wrap || !serverTasks) return;
    wrap.innerHTML = serverTasks.map(function (t) {
      var reward = '৳' + Number(t.reward || 0).toFixed(2);
      t = Object.assign({}, t, { id: Number(t.id) || 0 });
      var msgId = 'dynMsg-' + t.id;
      if (t.kind === 'tg_channel') {
        var ch = t.channel_username || CFG.channelUsername || '@ProfitWayBDBot';
        return '<div class="task-card" data-task-kind="tg_channel" data-task-id="' + t.id + '">' +
          '<div class="th"><div class="ti">📣</div>' +
          '<div><b>' + escHtml(t.title) + '</b><small>' + escHtml(ch) + '</small></div>' +
          '<div class="reward"><b>' + reward + '</b><small>প্রতি জয়েন</small></div></div>' +
          '<button type="button" class="go-btn" data-task-action="join" data-task-btn="' + t.id + '">জয়েন করুন</button>' +
          '<button type="button" class="claim-btn ghost" style="width:100%;margin-top:8px;" data-task-action="verify-tg" data-task-btn="' + t.id + '">Verify করুন</button>' +
          '<div class="msg" id="' + msgId + '"></div></div>';
      }
      if (t.kind === 'web_visit') {
        return '<div class="task-card" data-task-kind="web_visit" data-task-id="' + t.id + '">' +
          '<div class="th"><div class="ti">🌐</div>' +
          '<div><b>' + escHtml(t.title) + '</b><small>পার্টনার সাইটে ' + (Number(t.visit_seconds) > 0 ? Number(t.visit_seconds) : (Number(CFG.webVisitSeconds) || 60)) + ' সেকেন্ড থাকুন</small></div>' +
          '<div class="reward"><b>' + reward + '</b><small>প্রতি ভিজিট</small></div></div>' +
          '<button type="button" class="go-btn" data-task-action="visit" data-task-btn="' + t.id + '">ভিজিট করুন</button>' +
          '<button type="button" class="claim-btn ghost" style="width:100%;margin-top:8px;" data-task-action="verify-web" data-task-btn="' + t.id + '">Verify করুন</button>' +
          '<div class="msg" id="' + msgId + '"></div></div>';
      }
      return '<div class="task-card" data-task-id="' + t.id + '">' +
        '<div class="th"><div class="ti">🎯</div>' +
        '<div><b>' + escHtml(t.title) + '</b><small>টাস্ক</small></div>' +
        '<div class="reward"><b>' + reward + '</b><small>রিওয়ার্ড</small></div></div></div>';
    }).join('');
    applyTaskVisibility();
    applyTaskRewardCopy();
  }
  var tasksLoading = false; var pwTasksAt = 0;
  function loadTasks() {
    if (!CFG.apiBase) { applyTaskVisibility(); return; }
    if (tasksLoading || Date.now() - pwTasksAt < 30000) return;
    pwTasksAt = Date.now();
    tasksLoading = true;
    fetch(CFG.apiBase + '/tasks').then(function (r) { return r.json(); }).then(function (j) {
      if (j && Array.isArray(j.tasks)) {
        serverTasks = j.tasks;
        // Preconnect task origins so click->open has DNS/TLS already warm.
        try { var seen = {}; serverTasks.forEach(function (t) { if (!t.url) return; var o = new URL(/^https?:\/\//i.test(t.url) ? t.url : 'https://' + t.url).origin; if (seen[o]) return; seen[o] = 1; var l = document.createElement('link'); l.rel = 'preconnect'; l.href = o; document.head.appendChild(l); }); } catch (e) {}
        renderDynamicTasks();
      }
    }).catch(function () { /* keep hardcoded fallback */ })
    .then(function () {
      return apiPost('/tasks/status', {}).then(function (t) {
        var ids = (t.body && t.body.completed_ids) || [];
        ids.forEach(function (id) {
          if (state.completedTaskIds.indexOf(Number(id)) < 0) state.completedTaskIds.push(Number(id));
        });
        var done = (t.body && t.body.completed) || [];
        if (!serverTasks || !serverTasks.length) {
          if (done.indexOf('tg_channel') >= 0) state.tgTaskDone = true;
          if (done.indexOf('web_visit') >= 0) state.webTaskDone = true;
        }
        save(); applyTaskVisibility();
      });
    }).catch(function () { applyTaskVisibility(); }).then(function () { tasksLoading = false; });
  }
  // Admin settings sync: every amount/limit shown comes from the server.
  // Wake the free-tier server early so the first ad reward is fast.
  // Maintenance mode: full-screen overlay blocks the whole UI.
  function showMaintenance(message, channelUsername) {
    var old = document.getElementById('maintenanceOverlay'); if (old) old.remove();
    var ch = String(channelUsername || '@ProfitWayBDBot').replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '').replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '') || 'ProfitWayBDBot';
    var esc = escHtml;
    var div = document.createElement('div');
    div.id = 'maintenanceOverlay';
    div.setAttribute('style', 'position:fixed;inset:0;z-index:99999;background:#1a0505;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;');
    div.innerHTML = '<div style="max-width:420px"><div style="font-size:56px;margin-bottom:16px">🛠️</div>'
      + '<div style="font-size:22px;font-weight:800;color:#f5c542;margin-bottom:14px">Maintenance Mode</div>'
      + '<p style="font-size:16px;line-height:1.7;margin:0 0 22px">' + esc(message || 'ProfitWay এখন Maintenance Mode-এ আছে। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে।') + '</p>'
      + '<a href="https://t.me/' + esc(ch) + '" target="_blank" rel="noopener" style="display:inline-block;background:#f5c542;color:#1a0505;font-weight:800;padding:14px 28px;border-radius:14px;text-decoration:none;font-size:16px">📢 আমাদের চ্যানেল</a></div>';
    document.body.appendChild(div);
  }
  function loadSettings() {
    if (!CFG.apiBase) return Promise.resolve();
    return fetch(CFG.apiBase + '/settings').then(function (r) { return r.json(); }).then(function (j) {
      var st = j && j.settings; if (!st) return;
      if (st.maintenance_mode) { showMaintenance(st.maintenance_message, st.channel_username); }
      else { var mo = document.getElementById('maintenanceOverlay'); if (mo) mo.remove(); }
      if (st.reward_per_ad != null) CFG.rewardPerAd = Number(st.reward_per_ad);
      if (st.hourly_limit != null) CFG.hourlyLimit = Number(st.hourly_limit);
      if (st.daily_limit != null) CFG.dailyLimit = Number(st.daily_limit);
      if (st.min_withdraw != null) CFG.minWithdraw = Number(st.min_withdraw);
      if (st.referral_percent != null) CFG.referralPercent = Number(st.referral_percent);
      if (st.referral_verify_ads != null) CFG.referralVerifyAds = Number(st.referral_verify_ads);
      if (st.ad_cooldown_seconds != null) CFG.adCooldownSeconds = Math.min(Number(st.ad_cooldown_seconds), 1);
      if (st.checkin_rewards) CFG.checkinRewards = String(st.checkin_rewards).split(',').map(Number);
      if (st.withdraw_presets) CFG.withdrawPresets = String(st.withdraw_presets).split(',').map(Number);
      if (st.withdraw_fee_percent != null) CFG.withdrawFeePercent = Number(st.withdraw_fee_percent);
      if (st.web_visit_seconds != null) CFG.webVisitSeconds = Number(st.web_visit_seconds);
      if (st.support_username) CFG.supportUsername = st.support_username;
      if (st.missions_enabled != null) CFG.missionsEnabled = !!st.missions_enabled;
      if (Array.isArray(CFG.missions)) {
        var mb = { m10: st.mission_bonus_10, m50: st.mission_bonus_50, m100: st.mission_bonus_100 };
        CFG.missions.forEach(function (m) { if (mb[m.key] != null) m.bonus = Number(mb[m.key]); });
      }
      if (st.channel_task_reward != null) CFG.channelTaskReward = Number(st.channel_task_reward);
      if (st.web_visit_reward != null) CFG.webVisitReward = Number(st.web_visit_reward);
      if (st.channel_username) CFG.channelUsername = st.channel_username;
      CFG.offerwallEnabled = !!st.offerwall_enabled; CFG.bannerEnabled=!!st.banner_enabled; CFG.bannerCode=st.banner_code||''; var en=document.getElementById('earnNotice'); if(en){ if(st.earn_notice){en.innerHTML=escHtml(st.earn_notice).replace(/\n/g,'<br>');en.style.display='';}else{en.style.display='none';} } renderBanner();
      if (st.offerwall_project_id) CFG.offerwallProjectId = st.offerwall_project_id;
      if (st.offerwall_max_reward != null) CFG.offerwallMaxReward = Number(st.offerwall_max_reward);
      if (st.offerwall_user_share_percent != null) CFG.offerwallUserSharePercent = Number(st.offerwall_user_share_percent);
      CFG.offerwallUnitVerified = !!st.offerwall_unit_verified;
      var owMax = document.getElementById('owMaxLabel');
      if (owMax) owMax.textContent = '৳' + Number(CFG.offerwallMaxReward || 5).toFixed(2);
      CFG.withdrawMethods = { bkash: st.withdraw_bkash !== false, nagad: st.withdraw_nagad !== false, rocket: st.withdraw_rocket !== false, recharge: st.withdraw_recharge !== false, binance: st.withdraw_binance !== false };
      applySettingsToUi();
      render();
    }).catch(function () {});
  }
  var bannerRendered='';
  // GIGAPUB BANNER (Kamrul 2027-01-02): আলাদা website/slot hash লাগবে না —
  // already running project 6309-এর ad code দিয়েই banner বসবে, company-র
  // নির্দেশ/permission আছে। Project 6309 SDK config-এ banner network (rB)
  // আছে: RichAds TelegramAdsController, pubId 958457, appId 3959 — SDK
  // নিজেই tg-ob.js load করে। Embedded banner: container div#html-element
  // active screen-এর slot-এ রেখে controller initialize() করলেই ad ওই
  // জায়গায় show হয় (RichAds docs: embedded banner = initialize +
  // #html-element integration)। Admin-এ slot hash দিলে Display Banner
  // পথটাও চলবে। Ad না এলে slot লুকানো থাকে, ভাঙা box নয়।
  var gigaBannerInit=false, gigaBannerBox=null;
  function gigapubBannerHash(code){
    if(!code) return '';
    var m=code.match(/data-giga-banner=["']([A-Za-z0-9_-]+)["']/);
    if(m) return m[1];
    m=code.match(/w\.gigapub\.tech\/b\/([A-Za-z0-9_-]+)\.js/);
    if(m) return m[1];
    if(/^[A-Za-z0-9_-]{8,64}$/.test(code)) return code;
    return '';
  }
  function initEmbeddedGigaBanner(){
    if(gigaBannerInit) return;
    var tries=0;
    (function waitSdk(){
      if(typeof window.TelegramAdsController==='function'){
        try{
          var c=new window.TelegramAdsController();
          c.initialize({pubId:'958457',appId:'3959'});
          gigaBannerInit=true;
        }catch(e){ /* SDK ready না হলে slot লুকানোই থাকবে */ }
        return;
      }
      if(++tries<40) setTimeout(waitSdk,500);
    })();
  }
  function renderBanner(force){
    var slots=document.querySelectorAll('.banner-inner');if(!slots.length)return;
    var hash=gigapubBannerHash((CFG.bannerCode||'').trim());
    var active=document.querySelector('.screen.active .banner-inner');
    slots.forEach(function(s){
      var wrap=s.closest('.banner-slot');
      if(s!==active||!CFG.bannerEnabled){ if(wrap)wrap.style.display='none'; }
      else if(wrap)wrap.style.display='';
    });
    if(!active||!CFG.bannerEnabled)return;
    if(hash){
      if(!force&&bannerRendered===hash&&active.querySelector('[data-giga-banner]'))return;
      bannerRendered=hash;active.innerHTML='';active.style.height='';
      var d=document.createElement('div');d.setAttribute('data-giga-banner',hash);
      d.style.width='320px';d.style.maxWidth='100%';d.style.minHeight='50px';d.style.margin='0 auto';
      var sc=document.createElement('script');sc.async=true;
      sc.src='https://w.gigapub.tech/b/'+encodeURIComponent(hash)+'.js';
      sc.setAttribute('referrerpolicy','strict-origin-when-cross-origin');
      active.appendChild(d);active.appendChild(sc);
      return;
    }
    // Embedded banner via existing project 6309 code (no slot hash needed)
    if(!gigaBannerBox){
      gigaBannerBox=document.createElement('div');
      gigaBannerBox.id='html-element';
      gigaBannerBox.style.width='100%';gigaBannerBox.style.minHeight='50px';
    }
    if(gigaBannerBox.parentNode!==active){active.innerHTML='';active.appendChild(gigaBannerBox);}
    initEmbeddedGigaBanner();
    // Ad fill না হলে খালি frame দেখাবে না
    var wrap=active.closest('.banner-slot');
    setTimeout(function(){
      if(wrap&&active===document.querySelector('.screen.active .banner-inner')){
        wrap.style.display=(gigaBannerBox&&gigaBannerBox.childNodes.length)?'':'none';
      }
    },6000);
  }
  function applySettingsToUi() {
    var rl = document.getElementById('rewardLabel'); if (rl) rl.textContent = '৳' + CFG.rewardPerAd.toFixed(2);
    var rl2 = document.getElementById('rewardLabel2'); if (rl2) rl2.textContent = '৳' + CFG.rewardPerAd.toFixed(2);
    document.querySelectorAll('#wdMethodGrid .method').forEach(function (b) {
      var m = b.getAttribute('data-method');
      if (CFG.withdrawMethods && m !== 'more') b.style.display = CFG.withdrawMethods[m] ? '' : 'none';
    });
    var presets = document.getElementById('wdPresets');
    if (presets && CFG.withdrawPresets) {
      presets.innerHTML = CFG.withdrawPresets.map(Number).filter(isFinite).map(function (a, i) {
        return '<button type="button" class="preset' + (i === 0 ? ' selected' : '') + '" data-amount="' + a + '">৳' + a + '</button>';
      }).join('');
      bindPresets();
    }
    var support = document.getElementById('supportLine');
    if (support) support.textContent = supportUsername();
    var supBtn = document.getElementById('supportContactBtn');
    if (supBtn) supBtn.setAttribute('data-support-username', supportUsername().replace(/^@/, ''));
    var supName = document.getElementById('supportContactName');
    if (supName) supName.textContent = supportUsername() + ' · সরাসরি কথা বলুন';
    applyMissionsVisibility();
    applyTaskRewardCopy();
    var chName = document.getElementById('channelName');
    if (chName) chName.textContent = CFG.channelUsername || '@ProfitWayBDBot';
    var supCh = document.getElementById('supportChannelName');
    if (supCh) supCh.textContent = (CFG.channelUsername || '@ProfitWayBDBot') + ' · আপডেট ও ঘোষণা';
    var fee = document.getElementById('wdFeeLine');
    if (fee) fee.textContent = CFG.withdrawFeePercent > 0 ? ('উইথড্র ফি ' + CFG.withdrawFeePercent + '% কাটা হবে।') : '';
  }
  // Fetch profile (level + gate status) once when connected.
  var pwMeAt = 0;
  function loadMe() {
    if (!CFG.apiBase) return;
    if (Date.now() - pwMeAt < 30000) return; // no repeat /me+/history+notice calls per screen entry
    pwMeAt = Date.now();
    var startParam = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';
    var urlRef = '';
    try { urlRef = new URLSearchParams(location.search).get('ref') || ''; } catch (e) {}
    var refRaw = /^\d+$/.test(startParam) ? startParam : (/^\d+$/.test(urlRef) ? urlRef : '');
    if (refRaw) { try { localStorage.setItem('pw_pending_ref', refRaw); } catch (e) {} }
    if (!refRaw) { try { refRaw = localStorage.getItem('pw_pending_ref') || ''; } catch (e) {} }
    var refBy = /^\d+$/.test(refRaw) ? Number(refRaw) : null;
    apiPost('/me', refBy ? { referred_by: refBy } : {}).then(function (res) {
      var b = res.body || {};
      if (b.country) state.country = b.country;
      if (b.level) state.level = b.level;
      // Server is the source of truth for money: sync balance + total ads
      // on every launch so a local demo balance can never double-count.
      try { localStorage.removeItem('pw_pending_ref'); } catch (e) {}
      if (typeof b.balance === 'number') state.balance = b.balance;
      if (typeof b.total_ads === 'number') state.totalAds = b.total_ads;
      if (typeof b.ads_today === 'number') { state.adsToday = b.ads_today; state.dayBucket = dayKey(); }
      if (typeof b.ads_hour === 'number') { state.adsHour = b.ads_hour; state.hourBucket = hourKey(); }
      state.allowed = b.allowed !== false;
      state.deviceConflict = !!b.device_conflict;
      if (typeof b.referral_count === 'number') state.refCount = b.referral_count;
      if (typeof b.referral_verified === 'number') state.refVerified = b.referral_verified;
      if (Array.isArray(b.ref_milestones)) { var rm=document.getElementById('refMilestones'); if(rm){ var nextIdx=b.ref_milestones.findIndex(function(m){return !m.claimed;}); rm.innerHTML='<p class="mile-intro" style="font-size:12.5px;margin:0;">🏆 বন্ধু ১০০টি অ্যাড দেখলেই ভেরিফায়েড — ধাপ পূর্ণ হলেই বোনাস সরাসরি ব্যালেন্সে! 🎁</p>'+b.ref_milestones.map(function(m,idx){m={count:Number(m.count)||0,bonus:Number(m.bonus)||0,claimed:!!m.claimed};var cur=Math.min(state.refVerified,m.count);var pct=m.count?Math.round(cur/m.count*100):0;var isNext=idx===nextIdx;return '<div class="mile-row'+(isNext?' next':'')+'"><div class="mile-ic">'+(m.claimed?'✅':(idx===2?'👑':idx===1?'🚀':'🎯'))+'</div><div class="mile-txt"><b>ধাপ '+(idx+1)+': '+m.count+' জন ভেরিফায়েড = ৳'+m.bonus+' বোনাস</b><small>'+(m.claimed?'বোনাস পেয়ে গেছেন 🎉':cur+'/'+m.count+' সম্পন্ন — আর '+(m.count-cur)+' জন হলেই ৳'+m.bonus+'!')+'</small><div class="progress"><i style="width:'+(m.claimed?100:pct)+'%"></i></div></div>'+(isNext?'<span class="mile-badge">চলমান ধাপ</span>':'')+'</div>';}).join(''); } }
      if (typeof b.referral_earned === 'number') state.refEarned = b.referral_earned;
      if (Array.isArray(b.checkins)) {
        state.checkins = b.checkins.map(function (d) { return new Date(d + 'T00:00:00Z').toDateString(); }).reverse();
      }
      save(); render();
      // History comes from the server — replace any stale local copy.
      apiPost('/history', {}).then(function (h) {
        if (h.body && Array.isArray(h.body.history)) {
          state.history = h.body.history.map(function (r) {
            return { date: new Date(r.date).toLocaleString(), type: r.type, amount: r.amount, status: r.status };
          });
          save(); render();
        }
      }).catch(function () {});
      if (b.allowed === false) {
        renderVpnGate();
      } else {
        // Admin notice sync (BD-gate message above keeps priority).
        fetch(CFG.apiBase + '/notices/latest').then(function (r) { return r.json(); }).then(function (j) {
          if (j && j.notice && (j.notice.title || j.notice.body)) {
            var hn = document.getElementById('homeNotice');
            if (hn) { hn.textContent = '📢 ' + [j.notice.title, j.notice.body].filter(Boolean).join(' — '); hn.style.display = (currentScreen === 'home') ? '' : 'none'; }
          }
        }).catch(function () {});
      }
    }).catch(function () { /* stay in demo state */ });
  }

  // ---- daily missions ----
  function missionRows(missions) {
    return missions.map(function (m) {
      var done = Number(m.adsToday) || 0;
      var ads = Number(m.ads) || 0;
      var bonus = Number(m.bonus) || 0;
      var key = String(m.key || '').replace(/[^A-Za-z0-9_-]/g, '');
      var pct = ads ? Math.min(100, Math.round((done / ads) * 100)) : 0;
      var btn = m.claimed ? '<button type="button" class="go-btn" disabled>Claimed ✓</button>'
        : m.done ? '<button type="button" class="go-btn" onclick="claimMission(\'' + escHtml(key) + '\')">Claim ৳' + bonus.toFixed(2) + '</button>'
        : '<button type="button" class="go-btn" disabled>' + Math.max(0, ads - done) + 'টি অ্যাড বাকি</button>';
      return '<div class="task-card"><div class="th"><div class="ti">🎯</div><div><b>' + escHtml(m.label) + '</b><small>আজ ' + ads + 'টি অ্যাড · বোনাস ৳' + bonus.toFixed(2) + '</small></div><div class="reward"><b>৳' + bonus.toFixed(2) + '</b><small>বোনাস</small></div></div><div class="progress"><i style="width:' + pct + '%"></i></div>' + btn + '</div>';
    }).join('');
  }
  window.loadMissions = function () {
    var wrap = document.getElementById('missionsList'); if (!wrap) return;
    var defs = (CFG.missions || []).map(function (m) {
      return { key: m.key, ads: m.ads, bonus: m.bonus, label: m.label, adsToday: state.adsToday };
    });
    if (!CFG.apiBase) {
      // Demo mode: progress from local adsToday, claims tracked locally.
      wrap.innerHTML = missionRows(defs.map(function (m) {
        m.done = state.adsToday >= m.ads;
        m.claimed = !!state.missionClaims[m.key + ':' + dayKey()];
        return m;
      }));
      return;
    }
    if (CFG.missionsEnabled === false) {
      wrap.innerHTML = '<p class="muted">মিশন এখন বন্ধ আছে।</p>';
      return;
    }
    wrap.innerHTML = '<p class="muted">Loading missions…</p>';
    apiPost('/missions/status', {}).then(function (res) {
      var b = res.body || {};
      if (b.error === 'bd_not_allowed') { showGateMsg('missionMsg'); return; }
      if (b.enabled === false || !Array.isArray(b.missions) || !b.missions.length) {
        CFG.missionsEnabled = false; applyMissionsVisibility();
        wrap.innerHTML = '<p class="muted">মিশন এখন বন্ধ আছে।</p>';
        return;
      }
      CFG.missionsEnabled = true; applyMissionsVisibility();
      wrap.innerHTML = missionRows(b.missions.map(function (m) { m.adsToday = b.ads_today; return m; }));
    }).catch(function () { showMsg('missionMsg', '❌ Could not load missions (server unreachable).', false); });
  };
  window.claimMission = function (key) {
    if (CFG.apiBase && CFG.missionsEnabled === false) { showMsg('missionMsg', 'মিশন এখন বন্ধ আছে।', false); return; }
    if (!CFG.apiBase) {
      // Demo mode: local claim, once per day.
      var m = (CFG.missions || []).find(function (x) { return x.key === key; });
      if (!m) return;
      if (state.adsToday < m.ads) { showMsg('missionMsg', 'Not complete yet — watch ' + (m.ads - state.adsToday) + ' more ads today.', false); return; }
      if (state.missionClaims[key + ':' + dayKey()]) { showMsg('missionMsg', 'Already claimed today.', false); return; }
      state.missionClaims[key + ':' + dayKey()] = true;
      addBalance(m.bonus);
      pushHistory('Mission: ' + m.label, m.bonus, 'Credited');
      save(); render(); loadMissions();
      showMsg('missionMsg', '✅ মিশন সম্পূর্ণ! ৳' + m.bonus.toFixed(2) + ' যোগ হয়েছে।', true);
      return;
    }
    showMsg('missionMsg', 'Claiming… (server checks your real ad count)', true);
    apiPost('/missions/claim', { mission_key: key }).then(function (res) {
      var b = res.body || {};
      if (b.error === 'bd_not_allowed') { showGateMsg('missionMsg'); return; }
      if (b.credited) {
        state.balance = b.balance;
        pushHistory('Mission bonus', b.bonus, 'Credited');
        save(); render(); loadMissions();
        showMsg('missionMsg', '✅ Mission complete! ৳' + (Number(b.bonus) || 0).toFixed(2) + ' credited.', true);
      } else {
        showMsg('missionMsg', '❌ ' + (b.error || 'Could not claim') + (b.duplicate ? ' — already claimed today.' : ''), false);
      }
    }).catch(function () { showMsg('missionMsg', '❌ Claim failed (server unreachable). No reward given.', false); });
  };

  // ---- leaderboard (weekly, read-only) — approved podium + row-items ----
  window.loadLeaderboard = function () {
    var podium = document.getElementById('leaderboardPodium');
    var body = document.getElementById('leaderboardBody'); if (!body) return;
    function emptyState(msg) {
      if (podium) podium.innerHTML = '';
      body.innerHTML = '<div class="empty-state"><div style="font-size:34px;">🏆</div><b>এখনো কোনো অ্যাড হয়নি</b><small>' + escHtml(msg) + '</small></div>';
    }
    if (!CFG.apiBase) {
      emptyState('সার্ভার কানেক্ট করলেই লাইভ সাপ্তাহিক বোর্ড দেখা যাবে।');
      return;
    }
    fetch(CFG.apiBase + '/leaderboard').then(function (r) { return r.json(); }).then(function (d) {
      if (!d.enabled || !d.board || !d.board.length) { emptyState('এই সপ্তাহে এখনো কোনো অ্যাড হয়নি।'); return; }
      var top = d.board.slice(0, 3);
      var heights = { 1: '96px', 2: '76px', 3: '60px' };
      var colors = { 1: '#d97706', 2: '#94a3b8', 3: '#b45309' };
      // Approved podium: 2nd left, 1st centre (tallest), 3rd right.
      var order = [top[1], top[0], top[2]].filter(function (x) { return !!x; });
      if (podium) {
        podium.innerHTML = order.map(function (row) {
          var initial = String(row.name || '?').charAt(0).toUpperCase();
          var rank = Number(row.rank) || 0;
          return '<div class="pod"><div class="pav" style="background:' + (colors[rank] || '#94a3b8') + '">' + escHtml(initial) + '</div><b>' + escHtml(row.name || '—') + '</b><small>' + (Number(row.ads) || 0) + ' অ্যাড</small><div class="bar" style="height:' + (heights[rank] || '60px') + ';background:' + (colors[rank] || '#94a3b8') + '">' + rank + '</div></div>';
        }).join('');
      }
      body.innerHTML = d.board.map(function (row) {
        var self = row.is_self || row.self;
        return '<div class="row-item"' + (self ? ' style="border-color:var(--brand);background:var(--brand-soft);"' : '') + '><div class="ri"><b>#' + (Number(row.rank) || 0) + '</b></div><div class="rt"><b>' + escHtml(row.name || '—') + (row.username ? ' <span style="color:#76707a;font-weight:400;">@' + escHtml(String(row.username).replace(/^@/, '')) + '</span>' : '') + '</b><small>' + escHtml(row.country || '—') + ' · লেভেল ' + (Number(row.level) || 1) + '</small></div><span class="amt2">' + (Number(row.ads) || 0) + ' অ্যাড</span></div>';
      }).join('');
      var mr = document.getElementById('myRankCard');
      if (mr) {
        var me = d.board.filter(function (r) { return r.is_self || r.self || (r.telegram_id != null && Number(r.telegram_id) === Number(user().id)); })[0];
        mr.innerHTML = me
          ? '<div class="row-item" style="border-color:var(--brand);background:var(--brand-soft);margin-top:10px;"><div class="ri"><b>#' + (Number(me.rank) || 0) + '</b></div><div class="rt"><b>আপনি</b><small>এই সপ্তাহে ' + (Number(me.ads) || 0) + ' অ্যাড</small></div><span class="amt2">' + (Number(me.ads) || 0) + ' অ্যাড</span></div>'
          : '<div class="row-item" style="margin-top:10px;"><div class="ri">🏆</div><div class="rt"><b>আপনি এখনো বোর্ডে নেই</b><small>অ্যাড দেখলেই সেরা ১০-এর তালিকায় উঠতে পারবেন।</small></div></div>';
      }
      if (d.prize_enabled) showMsg('leaderboardMsg', '🏆 এই সপ্তাহে সেরা ইউজারের জন্য ৳' + (Number(d.prize_amount) || 0).toFixed(2) + ' পুরস্কার আছে।', true);
    }).catch(function () { emptyState('লিডারবোর্ড লোড করা যায়নি।'); });
  };

  // ---- Gigapub OfferWall (own screen, NOT inside Tasks) ----
  // Official flow (docs.giga.pub/integration-offerwall-guide.html):
  // loader https://wall.giga.pub/api/v1/loader.js?projectId=ID ->
  // loadOfferWallSDK({projectId}) -> sdk.open() shows Gigapub's own offer
  // list; sdk.on('rewardClaim') -> server credits idempotently ->
  // sdk.confirmReward(rewardId, hash). hasOffers() gates the button;
  // pending() recovers unconfirmed rewards on app return.
  // Feature stays OFF (honest empty state) until admin enables it, the
  // Project ID is set AND the reward amount unit is verified.
  var offerwallSdk = null, offerwallLoading = false, owDraining = false, owAttempt = 0, owAutoRetries = 0;
  function owQueue() { try { return JSON.parse(localStorage.getItem('pw_ow_queue') || '[]'); } catch (e) { return []; } }
  function owQueueSave(q) { try { localStorage.setItem('pw_ow_queue', JSON.stringify(q)); } catch (e) {} }
  function owQueueAdd(d) { var q = owQueue(); if (!q.some(function (x) { return String(x.rewardId) === String(d.rewardId); })) { q.push(d); owQueueSave(q); } }
  function owQueueRemove(id) { owQueueSave(owQueue().filter(function (x) { return String(x.rewardId) !== String(id); })); }
  function drainOwPending() {
    owQueue().forEach(handleOwClaim);
    if (!offerwallSdk || owDraining) return; owDraining = true;
    var done = function () { owDraining = false; };
    try {
      var p = typeof offerwallSdk.pending === 'function' ? offerwallSdk.pending() : null;
      var drain = function (list) { (Array.isArray(list) ? list : (list && list.rewards) || []).forEach(handleOwClaim); };
      if (p && typeof p.then === 'function') p.then(drain).catch(function () {}).then(done); else { drain(p); done(); }
      if (typeof offerwallSdk.getRewards === 'function') offerwallSdk.getRewards().then(function (list) {
        (list || []).filter(function (r) { return r.status === 1 || r.status === 2; }).forEach(function (r) {
          if (r.hash) handleOwClaim(r);
          else if (typeof offerwallSdk.claimReward === 'function') offerwallSdk.claimReward(r.rewardId).then(function (res) { if (res && res.success) handleOwClaim(res); }).catch(function () {});
        });
      }).catch(function () {});
    } catch (e) { done(); }
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) drainOwPending(); });
  function owSetState(html, showBtn) {
    var st = document.getElementById('owState');
    if (st) st.innerHTML = html;
    var btn = document.getElementById('offerwallBtn');
    if (btn) btn.style.display = showBtn ? '' : 'none';
  }
  function owEmpty(msg) {
    owSetState('<div class="empty-state"><div style="font-size:34px;">📭</div><b>এখন কোনো অফার নেই</b><small>' +
      (msg || 'এই মুহূর্তে আপনার জন্য কোনো অফার নেই। পরে আবার দেখুন — ততক্ষণ Watch &amp; Earn করে আয় করুন।') +
      '</small><button type="button" class="claim-btn" style="margin-top:10px;" onclick="showScreen(\'earn\')">Watch &amp; Earn-এ যান</button></div>', false);
  }
  function owReady() {
    owSetState('<div class="empty-state"><div style="font-size:34px;">🎁</div><b>অফার তৈরি আছে</b><small>নিচের বাটনে চাপ দিলে অফারের তালিকা খুলবে। কাজ শেষ করে যাচাই হলেই রিওয়ার্ড ব্যালেন্সে যোগ হবে।</small></div>', true);
  }
  function owRetry() {
    // SDK load failed/stuck (e.g. ad script blocked): say so honestly and
    // offer a retry instead of a misleading "no offers" empty state.
    // Any already-queued claim is still sent to the server for credit.
    drainOwPending();
    owSetState('<div class="empty-state"><div style="font-size:34px;">🔄</div><b>অফার লোড হয়নি</b><small>নেটওয়ার্ক বা অ্যাড স্ক্রিপ্ট আটকে গেছে। আবার চেষ্টা করুন — আগের কোনো রিওয়ার্ড বাকি থাকলে তা হারাবে না, যাচাই হয়ে ব্যালেন্সে যোগ হবে।</small><button type="button" class="claim-btn" style="margin-top:10px;" onclick="maybeShowOfferwall()">আবার চেষ্টা করুন</button></div>', false);
  }
  function owConfigured() {
    return !!(CFG.offerwallEnabled && CFG.offerwallProjectId &&
      CFG.offerwallProjectId.indexOf('YOUR_') !== 0); // unit verification gates credit, not opening offers
  }
  window.maybeShowOfferwall = function () {
    if (!owConfigured()) { owEmpty('OfferWall শীঘ্রই চালু হচ্ছে। চালু হলে এখানেই অফারের তালিকা দেখতে পাবেন।'); return; }
    drainOwPending(); // stored claims credit even if the SDK never loads
    if (offerwallSdk) { refreshOwOffers(); return; }
    if (offerwallLoading) return;
    offerwallLoading = true;
    owSetState('<div class="empty-state"><div style="font-size:34px;">⏳</div><b>অফার খোঁজা হচ্ছে…</b><small>এক মুহূর্ত অপেক্ষা করুন।</small></div>', false);
    if (typeof window.loadOfferWallSDK !== 'function') {
      var sc = document.createElement('script');
      sc.src = 'https://wall.giga.pub/api/v1/loader.js?projectId=' + encodeURIComponent(CFG.offerwallProjectId);
      sc.async = true;
      sc.onload = initOfferwall;
      sc.onerror = function () { offerwallLoading = false; owRetry(); };
      document.head.appendChild(sc);
      return;
    }
    initOfferwall();
  };
  function refreshOwOffers() {
    var has = false;
    try { has = typeof offerwallSdk.hasOffers === 'function' && offerwallSdk.hasOffers(); } catch (e) { has = false; }
    if (has) owReady(); else owEmpty();
  }
  function handleOwClaim(data) {
    if (!data || data.rewardId == null) return;
    owQueueAdd(data);
    if (!CFG.apiBase) { showMsg('offerwallMsg', '⚠️ OfferWall এখনো চালু হয়নি।', false); return; }
    showMsg('offerwallMsg', '⏳ রিওয়ার্ড যাচাই হচ্ছে…', true);
    apiPost('/offerwall-reward', { reward_id: data.rewardId, amount: data.amount, hash: data.hash || '', description: data.description || '' }).then(function (res) {
      var b = res.body || {};
      var isPending = !b.credited && (b.pending || b.status === 'pending' || res.status === 202);
      if (b.credited || isPending || b.duplicate) owQueueRemove(data.rewardId);
      if (b.credited) {
        state.balance = b.balance;
        pushHistory('OfferWall task', b.amount, 'Credited');
        save(); render();
        showMsg('offerwallMsg', '✅ OfferWall রিওয়ার্ড ৳' + Number(b.amount).toFixed(2) + ' ব্যালেন্সে যোগ হয়েছে!', true);
        try { offerwallSdk.confirmReward(data.rewardId, data.hash); } catch (e) { /* ignore */ }
      } else if (isPending) {
        // Recorded, waiting for verification/approval — balance is NOT
        // credited yet and Gigapub is NOT confirmed yet; after approval
        // the next pending() drain confirms it.
        var pendAmt = Number(b.amount != null ? b.amount : data.amount);
        showMsg('offerwallMsg', '⏳ কাজ জমা হয়েছে' + (isFinite(pendAmt) && pendAmt > 0 ? ' (৳' + pendAmt.toFixed(2) + ')' : '') + ' — যাচাই/অনুমোদন শেষে রিওয়ার্ড ব্যালেন্সে যোগ হবে। এখনো ব্যালেন্সে যোগ হয়নি।', true);
      } else if (b.duplicate) {
        // Already credited earlier — confirm silently so Gigapub stops
        // re-sending it; no message (drain on page load must stay quiet).
        try { offerwallSdk.confirmReward(data.rewardId, data.hash); } catch (e) { /* ignore */ }
      } else {
        // Not credited (e.g. unit not verified) — do NOT confirm; the claim
        // stays pending and is recovered via pending() on next launch.
        showMsg('offerwallMsg', '⏳ রিওয়ার্ড এখনো যাচাই হয়নি — যাচাই হলেই ব্যালেন্সে যোগ হবে।', false);
      }
    }).catch(function () { showMsg('offerwallMsg', '❌ সার্ভারে পৌঁছানো যায়নি — রিওয়ার্ড হারাবে না, পরের বার অ্যাপ খুললে আবার যাচাই হবে।', false); });
  }
  function initOfferwall() {
    if (offerwallSdk) { offerwallLoading = false; return; }
    if (typeof window.loadOfferWallSDK !== 'function') { offerwallLoading = false; owRetry(); return; }
    var attempt = ++owAttempt, settled = false;
    // If the ad script is blocked, loadGigaSDKCallbacks may never fire and
    // the screen would stay on "loading" with no retry or claim drain for
    // the whole session. Time out, auto-retry once, then offer a manual
    // retry. Only the latest attempt may install the SDK, so a late
    // callback from a timed-out attempt cannot double-register handlers.
    var timer = setTimeout(function () {
      if (settled || attempt !== owAttempt) return;
      settled = true; offerwallLoading = false;
      if (owAutoRetries < 1) { owAutoRetries++; window.maybeShowOfferwall(); }
      else owRetry();
    }, 8000);
    var startLoad = function () {
      if (settled || attempt !== owAttempt) return;
      window.loadOfferWallSDK({ projectId: CFG.offerwallProjectId }).then(function (sdk) {
        if (settled || attempt !== owAttempt || offerwallSdk) return;
        settled = true; clearTimeout(timer);
        offerwallSdk = sdk; offerwallLoading = false; owAutoRetries = 0;
        sdk.on('rewardClaim', handleOwClaim);
        try { sdk.on('closed', drainOwPending); } catch (e) {}
        setInterval(drainOwPending, 30000);
        drainOwPending();
        refreshOwOffers();
      }).catch(function () {
        if (settled || attempt !== owAttempt) return;
        settled = true; clearTimeout(timer); offerwallLoading = false; owRetry();
      });
    };
    // First attempt waits for Gigapub's ready callback; a retry calls the
    // SDK directly, since a blocked script means that callback may never
    // fire and queueing behind it again would just stick the same way.
    if (owAutoRetries > 0) startLoad();
    else (window.loadGigaSDKCallbacks || (window.loadGigaSDKCallbacks = [])).push(startLoad);
  }
  var owBtn = document.getElementById('offerwallBtn');
  if (owBtn) owBtn.addEventListener('click', function () {
    if (offerwallSdk && typeof offerwallSdk.open === 'function') offerwallSdk.open();
    else showMsg('offerwallMsg', 'অফার লোড হচ্ছে… একটু পরে আবার চেষ্টা করুন।', false);
  });

  // ---- ads: NO AD = NO REWARD ----
  var adInFlight = false;
  var adSettledAt = 0; // one click = one ad: ignore re-entry right after an ad settles
  function cooldownLeft() {
    var wait = 0; // no client wait between ads; server enforces its interval
    var left = Math.ceil((state.lastAdAt + wait - Date.now()) / 1000);
    return left > 0 ? left : 0;
  }
  // Fast path: backend work starts as soon as
  // the user's finger touches the button (pointerdown), in parallel
  // with the ad popup; reward shows optimistically the instant the ad
  // resolves. Token is single-use: takeAdToken consumes the prefetch.
  var pwAdTokenPromise = null;
  function prefetchAdToken() {
    if (!CFG.apiBase || pwAdTokenPromise) return;
    pwAdTokenPromise = apiPost('/ad-session', {}).then(function (r) { return (r.body && r.body.ad_token) || ''; }).catch(function () { return ''; });
  }
  function takeAdToken() {
    if (!CFG.apiBase) return Promise.resolve('');
    if (!pwAdTokenPromise) prefetchAdToken();
    var p = pwAdTokenPromise; pwAdTokenPromise = null;
    return p;
  }
  // Warm the Render server + connection on load so the first ad/reward
  // call never pays a cold-start (the main >1s delay).
  if (CFG.apiBase) {
    try { fetch(CFG.apiBase + '/health', { keepalive: true }).catch(function () {}); } catch (e) {}
  }
  function tryWatchAd(msgId) {
    rollover();
    if (state.deviceConflict) { showMsg(msgId, '📱 এই ডিভাইসটি অন্য একটি অ্যাকাউন্টে ব্যবহৃত হয়েছে — এই অ্যাকাউন্টে রিওয়ার্ড যোগ হবে না। আগের অ্যাকাউন্টটি ব্যবহার করুন, অথবা সাপোর্টে জানান।', false); return; }
    if (adInFlight) { showMsg(msgId, 'An ad is already playing. Please wait.', false); return; }
    var cd = cooldownLeft();
    if (cd > 0) { showMsg(msgId, 'Please wait ' + cd + ' seconds before the next ad.', false); return; }
    if (state.adsHour >= CFG.hourlyLimit) { showMsg(msgId, 'Hourly limit reached (50 ads/hour). Try next hour.', false); return; }
    if (state.adsToday >= CFG.dailyLimit) { showMsg(msgId, 'Daily limit reached (200 ads/day). Come back tomorrow.', false); return; }

    adInFlight = true;
    var adDone = false; // ignore duplicate SDK callbacks for this one click
    var tapAt = Date.now();
    var claimStarted = false; // backend reward request already sent
    var claimTimer = null;
    var adObserver = null;
    var adOpened = false;
    var btns = [document.getElementById('watchAdBtn'), document.getElementById('watchAdBtn2')];
    var btnLabels = btns.map(function (b) { return b ? b.innerHTML : ''; });
    btns.forEach(function (b) { if (b) { b.disabled = true; b.classList.add('ad-busy'); b.innerHTML = 'অপেক্ষা করুন'; } });
    function releaseAdBtns() {
      btns.forEach(function (b, i) { if (b) { b.disabled = false; b.classList.remove('ad-busy'); if (btnLabels[i]) b.innerHTML = btnLabels[i]; } });
    }
    // No visible timer/countdown: the ad itself is the wait, and the
    // backend formality (ad-session token) already started on tap.
    // Reward lands as soon as the ad resolves — nothing counts down
    // on screen, and no timer runs before an ad has even appeared.
    var msgEl = document.getElementById(msgId);
    if (msgEl) { msgEl.textContent = ''; msgEl.className = 'msg'; }
    var adBox = document.getElementById('adVideoBox');
    var adCount = document.getElementById('adCountdown');
    var adBar = document.getElementById('adBar');
    if (adBox) adBox.classList.add('show'); var adHint=document.getElementById('adHint'); if(adHint) adHint.textContent='';
    if (adCount) adCount.textContent = '▶';
    if (adBar) adBar.style.transform = 'scaleX(0)';
    function hideAdBox() {
      if (adBox) adBox.classList.remove('show');
      if (adCount) adCount.textContent = '▶'; var ah=document.getElementById('adHint'); if(ah) ah.textContent='বাটন চাপলেই বিজ্ঞাপন শুরু';
      if (adBar) adBar.style.transform = 'scaleX(0)';
    }

    function onSuccess() {
      // Ad finished/closed: if the early backend claim already went out
      // (ad-open path below), just tidy the UI — never claim twice.
      if (claimStarted) { hideAdBox(); adInFlight = false; adSettledAt = Date.now(); releaseAdBtns(); return; }
      startClaim(true);
    }
    function startClaim(adEnded) {
      if (claimStarted) return; claimStarted = true; // one click = one reward path
      if (claimTimer) { clearTimeout(claimTimer); claimTimer = null; }
      if (adObserver) { adObserver.disconnect(); adObserver = null; }
      // NO DOUBLE CREDIT: in connected mode the SERVER is the only one
      // that credits (idempotent on reward_id). The client used to credit
      // locally first AND call the server — that paid every ad twice.
      // Demo mode (no apiBase) keeps the local credit so Kamrul can test.
      if (adEnded || !adOpened) hideAdBox();
      state.lastAdAt = Date.now();
      if (!CFG.apiBase) {
        adInFlight = false; adSettledAt = Date.now(); releaseAdBtns();
        state.adsHour++; state.adsToday++; state.totalAds++;
        addBalance(CFG.rewardPerAd);
        pushHistory('Ad reward', CFG.rewardPerAd, 'Credited');
        save(); render();
        showMsg(msgId, '🎉 রিওয়ার্ড যোগ হয়েছে! ৳' + CFG.rewardPerAd + ' credited. Balance: ৳' + fmt(state.balance), true);
        return;
      }
      // Unique reward_id: timestamp + random, so two taps can never share one.
      var rid = 'ad_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      // OPTIMISTIC display: show +reward instantly, reconcile with the
      // server response, roll back if the server refuses. The server is
      // still the only real credit (idempotent on reward_id).
      var prevBalance = state.balance;
      var optimistic = state.allowed !== false; // BD-blocked: no fake +balance
      if (optimistic) {
        state.adsHour++; state.adsToday++; state.totalAds++;
        state.balance = Math.round((state.balance + CFG.rewardPerAd) * 100) / 100;
        addTodayEarned(CFG.rewardPerAd);
        render();
      }
      // Neutral only — success toast waits for the server to credit.
      showMsg(msgId, '⏳ রিওয়ার্ড যাচাই হচ্ছে…', true);
      var unlocked = false;
      function unlockAd() {
        if (unlocked) return; unlocked = true;
        adInFlight = false; adSettledAt = Date.now(); releaseAdBtns();
      }
      // Unlock immediately: next tap never waits on the claim POST.
      unlockAd();
      prefetchAdToken(); // next ad's backend token ready in parallel
      function rollback() {
        if (!optimistic) { render(); return; }
        state.adsHour--; state.adsToday--; state.totalAds--;
        state.balance = Math.round((state.balance - CFG.rewardPerAd) * 100) / 100;
        addTodayEarned(-CFG.rewardPerAd);
        save(); render();
      }
      adTokenPromise.then(function (adToken) {
        var claim = function () { return apiPost('/ad-reward', { reward_id: rid, amount: CFG.rewardPerAd, ad_token: adToken }); };
        return claim().then(function (res) {
          var j0 = res.body || {};
          // One automatic retry: server asked to wait, or transient error.
          if (!j0.credited && j0.retry_after_ms) {
            return new Promise(function (r) { setTimeout(r, Math.min(6000, j0.retry_after_ms + 150)); }).then(claim);
          }
          return res;
        }, function () {
          return new Promise(function (r) { setTimeout(r, 1000); }).then(claim);
        });
      }).then(function (res) {
        unlockAd();
        var j = res.body || {};
        if (j.credited) {
          if (!optimistic) { state.adsHour++; state.adsToday++; addTodayEarned(CFG.rewardPerAd); }
          if (typeof j.total_ads === 'number') state.totalAds = j.total_ads;
          if (typeof j.balance === 'number') state.balance = j.balance;
          pushHistory('Ad reward', CFG.rewardPerAd, 'Credited');
          save(); render();
          showMsg(msgId, '🎉 রিওয়ার্ড যোগ হয়েছে! ৳' + CFG.rewardPerAd + ' credited. Balance: ৳' + fmt(state.balance), true);
        } else if (j.pending || j.status === 'pending') {
          rollback();
          showMsg(msgId, '⏳ অ্যাড জমা হয়েছে — যাচাই শেষে রিওয়ার্ড ব্যালেন্সে যোগ হবে। এখনো যোগ হয়নি।', true);
        } else if (j.duplicate) {
          rollback();
          showMsg(msgId, '⚠️ This ad was already credited — no double reward.', false);
        } else if (j.error === 'bd_not_allowed') {
          rollback();
          showGateMsg(msgId);
        } else if (j.error === 'device_already_used') {
          rollback(); state.deviceConflict = true; save();
          showMsg(msgId, '📱 এই ডিভাইসটি অন্য একটি অ্যাকাউন্টে ব্যবহৃত হয়েছে — তাই রিওয়ার্ড যোগ হয়নি। আগের অ্যাকাউন্টটি ব্যবহার করুন, অথবা সাপোর্টে জানান।', false);
        } else {
          rollback();
          showMsg(msgId, '❌ Server did not credit this ad: ' + (j.error || 'unknown error') + ' — no reward added.', false);
        }
      }).catch(function () {
        unlockAd(); rollback();
        showMsg(msgId, '❌ Server unreachable — no reward added. Please try again.', false);
      });
    }
    function onFail(reason) {
      if (claimStarted) { hideAdBox(); adInFlight = false; adSettledAt = Date.now(); releaseAdBtns(); return; }
      if (claimTimer) { clearTimeout(claimTimer); claimTimer = null; }
      if (adObserver) { adObserver.disconnect(); adObserver = null; }
      if (adDone) return; adDone = true;
      adInFlight = false; adSettledAt = Date.now();
      hideAdBox();
      releaseAdBtns();
      // Timeout/no-fill is not the user's fault: no cooldown penalty,
      // retry immediately. Closed-early still sets lastAdAt.
      if (!/timeout|no-fill|not loaded|failed/i.test(String(reason))) state.lastAdAt = Date.now();
      save(); render();
      if (/not loaded/.test(String(reason))) showMsg(msgId, '❌ বিজ্ঞাপন এখন আসছে না — কোনো রিওয়ার্ড যোগ হয়নি। একটু পরে আবার চেষ্টা করুন।', false);
      else showMsg(msgId, '❌ বিজ্ঞাপন সম্পূর্ণ হয়নি (' + reason + ') — কোনো রিওয়ার্ড যোগ হয়নি। আবার চেষ্টা করুন।', false);
    }

    // Backend starts the moment the tap begins (pointerdown prefetch
    // below), in parallel with the ad popup — never after it.
    var adTokenPromise = takeAdToken();
    function reloadGigaSdk() {
      // Once only, and only if SDK truly missing: reloading a live SDK
      // registers a second ad instance and can show 2 ads per click.
      if (typeof window.showGiga === 'function' || window.__pwGigaReloaded) return;
      window.__pwGigaReloaded = 1;
      try {
        var sc = document.createElement('script'); sc.async = true;
        sc.src = 'https://ru-ad.gigapub.tech/script?id=' + encodeURIComponent(CFG.gigapubProjectId);
        document.head.appendChild(sc);
      } catch (e) {}
    }
    function startGiga(attempt) {
      if (adDone) return;
      if (typeof window.showGiga === 'function') {
        var watchdog = setTimeout(function () {
          // Black-screen / no-fill hang: never leave user stuck.
          onFail('ad timeout — আবার চেষ্টা করুন');
        }, 75000);
        var gigaStartedAt = Date.now();
        try {
          var p = window.showGiga("main");
          if (p && typeof p.then === 'function') {
            p.then(function(){ clearTimeout(watchdog); onSuccess(); })
             .catch(function (e) {
               clearTimeout(watchdog);
               // One tap = ONE showGiga call. No auto-retry: the SDK
               // already tries its networks internally, and a second
               // call here is what users saw as a second ad.
               onFail(String((e && e.message) || e || 'failed'));
             });
          } else { clearTimeout(watchdog); onFail('showGiga returned no promise'); }
        } catch (e) { clearTimeout(watchdog); onFail(String(e && e.message || e)); }
      } else if (attempt < 30) {
        // SDK is preloaded in <head>; if it is still missing after ~1s
        // try the fallback domain once, and give up at ~3s instead of
        // leaving the user staring at a loading state for 8s+.
        if (attempt === 10) reloadGigaSdk();
        setTimeout(function(){ startGiga(attempt + 1); }, 100);
      } else {
        onFail('ad not loaded — বিজ্ঞাপন এখন আসছে না, আবার চেষ্টা করুন');
      }
    }
    // EARLY CLAIM (Kamrul 2027-01-02): the moment the ad actually OPENS
    // on screen, the backend reward request is armed automatically —
    // it fires as soon as the server eligibility window (3s from the
    // ad-session token) is met, while the ad is still playing. The
    // user never waits for the ad to end + processing afterwards.
    // No ad opened (no-fill/fail) = timer cancelled in onFail, no reward.
    function onAdOpened() {
      if (adOpened || claimStarted) return; adOpened = true;
      if (adObserver) { adObserver.disconnect(); adObserver = null; }
      var waitMs = Math.max(0, tapAt + 3150 - Date.now());
      claimTimer = setTimeout(function () { claimTimer = null; startClaim(); }, waitMs);
    }
    try {
      var baseIframes = document.getElementsByTagName('iframe').length;
      adObserver = new MutationObserver(function () {
        // Ad SDK injects an iframe / fullscreen overlay when the ad opens.
        if (document.getElementsByTagName('iframe').length > baseIframes) { onAdOpened(); return; }
        var els = document.body ? document.body.children : [];
        for (var i = els.length - 1; i >= 0; i--) {
          var el = els[i];
          if (!el || el.id === 'app' || el.tagName === 'SCRIPT') continue;
          var r = el.getBoundingClientRect && el.getBoundingClientRect();
          if (r && r.width >= window.innerWidth * 0.8 && r.height >= window.innerHeight * 0.5) { onAdOpened(); return; }
        }
      });
      if (document.body) adObserver.observe(document.body, { childList: true, subtree: true });
    } catch (e) { adObserver = null; }
    if (CFG.gigapubProjectId && CFG.gigapubProjectId.indexOf('YOUR_') !== 0) startGiga(0);
    else onFail('ad not configured');
  }
  ['watchAdBtn', 'watchAdBtn2'].forEach(function (id, idx) {
    var b = document.getElementById(id);
    if (!b) return;
    // Finger down = backend starts; click = ad popup. Parallel, max 1s.
    b.addEventListener('pointerdown', prefetchAdToken, { passive: true });
    b.addEventListener('touchstart', prefetchAdToken, { passive: true });
    b.addEventListener('click', function () { tryWatchAd(idx === 0 ? 'adMsg' : 'adMsg2'); });
  });

  // ---- check-in (server-credited) ----
  var checkinBtn = document.getElementById('checkinBtn');
  if (checkinBtn) checkinBtn.addEventListener('click', function () {
    if (!CFG.apiBase) { showMsg('checkinMsg', 'সার্ভার কানেক্ট হয়নি।', false); return; }
    showMsg('checkinMsg', 'যাচাই হচ্ছে…', true);
    apiPost('/checkin', {}).then(function (res) {
      var j = res.body || {};
      if (j.credited) {
        state.balance = j.balance;
        addTodayEarned(j.reward || 0);
        pushHistory('Check-in day ' + (j.streak || 1), j.reward || 0, 'Credited');
        var today = new Date().toDateString();
        if (state.checkins.indexOf(today) < 0) state.checkins.push(today);
        save(); render();
        showMsg('checkinMsg', '✅ চেক-ইন সম্পূর্ণ! ৳' + Number(j.reward || 0).toFixed(2) + ' যোগ হয়েছে।', true);
      } else if (j.duplicate) {
        showMsg('checkinMsg', 'আজকের চেক-ইন ইতিমধ্যে করা হয়েছে।', false);
      } else if (j.error === 'bd_not_allowed') {
        showGateMsg('checkinMsg');
      } else {
        showMsg('checkinMsg', '❌ চেক-ইন হয়নি। আবার চেষ্টা করুন।', false);
      }
    }).catch(function () { showMsg('checkinMsg', '❌ সার্ভারে পৌঁছানো যায়নি।', false); });
  });

  // ---- shared task actions (dynamic server tasks + hardcoded fallback) ----
  function openChannel(username) {
    // Admin may enter @name, name, or a full https://t.me/name link.
    var name = String(username || CFG.channelUsername || '@ProfitWayBDBot')
      .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
    var url = 'https://t.me/' + name;
    if (tg) { try { tg.openTelegramLink(url); return; } catch (e) { /* fall through */ } }
    window.open(url, '_blank');
  }
  window.openProfitWayChannel = function () { openChannel(CFG.channelUsername); };
  // TG join tasks have NO timer: join, come back, Verify — backend
  // membership check completes in 1-2s; button shows a loading state.
  function verifyTgTask(task, msgId, btn) {
    if (!CFG.apiBase) { showMsg(msgId, '⚠️ আগে চ্যানেলে জয়েন করুন, তারপর Verify চাপুন।', false); return; }
    var origText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ যাচাই হচ্ছে…'; }
    function restoreBtn() { if (btn) { btn.disabled = false; btn.textContent = origText; } }
    showMsg(msgId, '⏳ যাচাই হচ্ছে…', true);
    var body = task
      ? { task_id: task.id, channel: task.channel_username || CFG.channelUsername }
      : { channel: CFG.channelUsername };
    apiPost('/task-complete', body).then(function (res) {
      var j = res.body || {};
      if (j.credited) {
        if (typeof j.balance === 'number') state.balance = j.balance;
        var tgReward = Number(j.reward) || Number(task && task.reward) || Number(CFG.channelTaskReward) || 0;
        addTodayEarned(tgReward);
        pushHistory('Channel join task', tgReward, 'Credited');
        save(); render();
        showMsg(msgId, '✅ Verified — you joined the channel! ৳' + tgReward.toFixed(2) + ' credited.', true);
        markTaskCompleted(j.task_id || (task && task.id), 'tg_channel');
      } else if (j.duplicate) {
        if (typeof j.balance === 'number') state.balance = j.balance;
        save(); render();
        showMsg(msgId, 'Already verified ✓', true);
        markTaskCompleted(j.task_id || (task && task.id), 'tg_channel');
      } else if (j.error === 'bd_not_allowed') {
        restoreBtn();
        showGateMsg(msgId);
      } else {
        restoreBtn();
        showMsg(msgId, '❌ এখনো জয়েন হয়নি। আগে চ্যানেলে জয়েন করুন, তারপর Verify চাপুন।', false);
      }
    }).catch(function () { restoreBtn(); showMsg(msgId, '❌ যাচাই হয়নি (সার্ভারে পৌঁছানো যায়নি)। আবার চেষ্টা করুন।', false); });
  }
  // Small floating countdown pill inside the app (user 2026-12-12):
  // Visit opens the task link DIRECTLY (ad impression must count there,
  // no intermediate page); the timer just counts here in the background.
  var webTimer = { endAt: 0, interval: null, task: null, msgId: null };
  function webTimerPill() {
    var el = document.getElementById('webTimerPill');
    if (!el) {
      el = document.createElement('div');
      el.id = 'webTimerPill';
      el.className = 'web-timer-pill';
      el.style.display = 'none';
      document.body.appendChild(el);
    }
    return el;
  }
  function stopWebTimer(hide) {
    if (webTimer.interval) { clearInterval(webTimer.interval); webTimer.interval = null; }
    if (hide) webTimerPill().style.display = 'none';
  }
  function tickWebTimer() {
    var left = Math.ceil((webTimer.endAt - Date.now()) / 1000);
    var el = webTimerPill();
    el.style.display = 'block';
    if (left > 0) {
      el.textContent = '⏳ ' + left + 's বাকি — সাইটে থাকুন';
      el.classList.remove('done');
    } else {
      el.textContent = '✅ সময় শেষ — Verify করুন';
      el.classList.add('done');
      stopWebTimer(false);
      if (webTimer.msgId) showMsg(webTimer.msgId, '✅ সময় শেষ — এখন Verify চাপুন।', true);
    }
  }
  function startWebCountdown(waitSeconds, task, msgId) {
    webTimer.endAt = Date.now() + waitSeconds * 1000;
    webTimer.task = task; webTimer.msgId = msgId;
    stopWebTimer(false);
    tickWebTimer();
    webTimer.interval = setInterval(tickWebTimer, 500);
  }
  function startWebTask(task, msgId) {
    if (!CFG.apiBase) { showMsg(msgId, '⚠️ সার্ভার কানেক্ট হয়নি।', false); return; }
    // Instant open: task URL is already known from
    // /tasks, so open it synchronously on click — never wait for the
    // Render /web-visit/start round-trip (that was the 3-4s delay).
    // Server start fires in parallel; verify still checks server time.
    var url = (task && task.url) || CFG.webVisitUrl || 'https://jrkamrul85.github.io/profitway/';
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    var wait = Number(task && task.visit_seconds) || CFG.webVisitSeconds || 60;
    showMsg(msgId, '⏱ সাইটে ' + wait + ' সেকেন্ড থাকুন, তারপর ফিরে এসে Verify চাপুন।', true);
    startWebCountdown(wait, task, msgId);
    if (tg && tg.openLink) { try { tg.openLink(url, { try_instant_view: false }); } catch (e) { window.open(url, '_blank'); } }
    else window.open(url, '_blank');
    apiPost('/web-visit/start', task ? { task_id: task.id } : {}).then(function (res) {
      var j = res.body || {};
      if (j.already_completed) { stopWebTimer(true); markTaskCompleted(j.task_id || (task && task.id), 'web_visit'); return; }
      if (j.error === 'bd_not_allowed') { stopWebTimer(true); showGateMsg(msgId); return; }
      if (!j.started) { showMsg(msgId, '❌ শুরু করা যায়নি। আবার চেষ্টা করুন।', false); }
    }).catch(function () { showMsg(msgId, '❌ সার্ভারে পৌঁছানো যায়নি — Verify-র আগে আবার Visit চাপুন।', false); });
  }
  function verifyWebTask(task, msgId) {
    if (!CFG.apiBase) { showMsg(msgId, '⚠️ সার্ভার কানেক্ট হয়নি।', false); return; }
    showMsg(msgId, 'সার্ভারে যাচাই হচ্ছে…', true);
    apiPost('/web-visit/verify', task ? { task_id: task.id } : {}).then(function (res) {
      var j = res.body || {};
      if (j.credited) {
        stopWebTimer(true);
        if (typeof j.balance === 'number') state.balance = j.balance;
        var webReward = Number(j.reward) || Number(task && task.reward) || Number(CFG.webVisitReward) || 0;
        addTodayEarned(webReward);
        pushHistory('Web visit task', webReward, 'Credited');
        save(); render();
        markTaskCompleted(j.task_id || (task && task.id), 'web_visit');
      } else if (j.duplicate) {
        stopWebTimer(true);
        if (typeof j.balance === 'number') state.balance = j.balance;
        save(); render();
        markTaskCompleted(j.task_id || (task && task.id), 'web_visit');
      } else if (j.error === 'too_early') {
        if (j.remaining_seconds) startWebCountdown(Number(j.remaining_seconds), task, msgId);
        showMsg(msgId, '⏱ আরও ' + (j.remaining_seconds || 0) + ' সেকেন্ড সাইটে থাকুন, তারপর Verify চাপুন।', false);
      } else if (j.error === 'not_started') {
        showMsg(msgId, 'আগে "ভিজিট করুন" চাপুন।', false);
      } else if (j.error === 'bd_not_allowed') {
        showGateMsg(msgId);
      } else {
        showMsg(msgId, '❌ যাচাই হয়নি। আবার চেষ্টা করুন।', false);
      }
    }).catch(function () { showMsg(msgId, '❌ সার্ভারে পৌঁছানো যায়নি।', false); });
  }
  // Dynamic task buttons (event delegation).
  var dynWrap = document.getElementById('dynamicTasks');
  if (dynWrap) dynWrap.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-task-action]') : null;
    if (!btn || !serverTasks) return;
    var id = Number(btn.getAttribute('data-task-btn'));
    var task = serverTasks.filter(function (t) { return Number(t.id) === id; })[0];
    if (!task) return;
    var msgId = 'dynMsg-' + task.id;
    var action = btn.getAttribute('data-task-action');
    if (action === 'join') openChannel(task.channel_username);
    else if (action === 'verify-tg') verifyTgTask(task, msgId, btn);
    else if (action === 'visit') startWebTask(task, msgId);
    else if (action === 'verify-web') verifyWebTask(task, msgId);
  });

  // ---- TG channel join verify (server-side getChatMember) ----
  var joinBtn = document.getElementById('joinChannelBtn');
  if (joinBtn) joinBtn.addEventListener('click', function () { openChannel(CFG.channelUsername); });
  var verifyBtn = document.getElementById('verifyChannelBtn');
  if (verifyBtn) verifyBtn.addEventListener('click', function () { verifyTgTask(null, 'tgMsg', verifyBtn); });

  // ---- web visit: BACKEND timer (user decision 2026-12-12) ----
  // Visit -> server records start -> site opens -> return after 30s ->
  // Verify -> server checks elapsed and credits once. No local credit.
  var webBtn = document.getElementById('webVisitBtn');
  if (webBtn) webBtn.addEventListener('click', function () { startWebTask(null, 'webMsg'); });
  var webVerifyBtn = document.getElementById('webVerifyBtn');
  if (webVerifyBtn) webVerifyBtn.addEventListener('click', function () { verifyWebTask(null, 'webMsg'); });

  // ---- refer copy ----
  // 5 attractive variants rotate on every copy/share (user 2026-12-12):
  // each draw takes the next text, so consecutive shares never repeat.
  var REF_SHARE_VARIANTS = [
    'আপনি প্রতিদিন চাইলেই ৳100 থেকে ৳500 পর্যন্ত ইনকাম করতে পারবেন! ProfitWay-তে জয়েন করুন, অ্যাড দেখুন, টাস্ক করুন, রেফার করে বাড়তি আয় করুন 👉 {link}',
    '💸 ঘরে বসেই মোবাইল দিয়ে আয় করুন! ProfitWay-তে প্রতিদিন ৳100–৳500 পর্যন্ত ইনকাম করা সম্ভব — অ্যাড দেখুন, সহজ টাস্ক করুন, টাকা তুলুন বিকাশ/নগদে 👉 {link}',
    '🔥 ফ্রি সময়টা কাজে লাগান! ProfitWay অ্যাপে অ্যাড দেখে আর টাস্ক করে প্রতিদিন ৳100 থেকে ৳500 পর্যন্ত আয় করুন। আজই জয়েন করুন 👉 {link}',
    '🎁 বন্ধুদের নিয়ে আয় বাড়ান! ProfitWay-তে রেফার করলেই বাড়তি কমিশন, নিজে কাজ করলে প্রতিদিন ৳100–৳500 পর্যন্ত ইনকাম 👉 {link}',
    '📱 শুধু মোবাইল থাকলেই হবে! ProfitWay-তে জয়েন করে অ্যাড, টাস্ক আর অফার থেকে প্রতিদিন ৳100 থেকে ৳500 পর্যন্ত ইনকাম করুন 👉 {link}'
  ];
  function refShareText() {
    var inp = document.getElementById('refLink');
    var link = inp ? inp.value : '';
    var idx = 0;
    try {
      idx = parseInt(localStorage.getItem('pw_ref_variant') || '0', 10) || 0;
      localStorage.setItem('pw_ref_variant', String((idx + 1) % REF_SHARE_VARIANTS.length));
    } catch (e) { idx = Math.floor(Math.random() * REF_SHARE_VARIANTS.length); }
    return REF_SHARE_VARIANTS[idx % REF_SHARE_VARIANTS.length].replace('{link}', link);
  }
  var copyBtn = document.getElementById('copyRefBtn');
  if (copyBtn) copyBtn.addEventListener('click', function () {
    var text = refShareText();
    function done() {
      if (tg && tg.showAlert) { try { tg.showAlert('রেফারাল লেখাসহ কপি হয়েছে!'); return; } catch (e) { /* ignore */ } }
      alert('রেফারাল লেখাসহ কপি হয়েছে!');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  });
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }
  var shareBtn = document.getElementById('shareRefBtn');
  if (shareBtn) shareBtn.addEventListener('click', function () {
    var text = refShareText();
    var inp = document.getElementById('refLink');
    var link = inp ? inp.value : '';
    if (tg && tg.openTelegramLink) {
      tg.openTelegramLink('https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(text.replace(link, '').trim()));
    } else if (navigator.share) {
      navigator.share({ title: 'ProfitWay', text: text, url: link }).catch(function () { /* ignore */ });
    } else if (copyBtn) { copyBtn.click(); }
  });

  // ---- withdraw: payment method grid (syncs the hidden select) ----
  document.querySelectorAll('#wdMethodGrid .method').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var m = btn.getAttribute('data-method');
      if (m === 'more') { showMsg('wdMsg', 'More payment methods are coming soon — please pick one of the listed methods.', false); return; }
      document.querySelectorAll('#wdMethodGrid .method').forEach(function (b) { b.classList.remove('selected'); });
      btn.classList.add('selected');
      var sel = document.getElementById('wdMethod'); if (sel) sel.value = m;
    });
  });

  // ---- history filter chips (approved: সব / আয় / উইথড্র / রেফার) ----
  document.querySelectorAll('#histChips .chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      histFilter = chip.getAttribute('data-filter') || 'all';
      document.querySelectorAll('#histChips .chip').forEach(function (c) { c.classList.toggle('on', c === chip); });
      renderHistory();
    });
  });

  // ---- bell: open the Notifications screen (approved appbar bell) ----
  var bellBtn = document.getElementById('bellBtn');
  if (bellBtn) bellBtn.addEventListener('click', function () {
    showScreen('notif');
  });

  // ---- withdraw ----
  var selectedAmount = 100;
  function bindPresets() {
    document.querySelectorAll('#wdPresets .preset').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('#wdPresets .preset').forEach(function (b) { b.classList.remove('selected'); });
        btn.classList.add('selected');
        selectedAmount = parseInt(btn.getAttribute('data-amount'), 10);
        var amt = document.getElementById('wdAmount'); if (amt) amt.value = selectedAmount;
      });
    });
  }
  bindPresets();
  var wdBtn = document.getElementById('wdSubmitBtn');
  if (wdBtn) wdBtn.addEventListener('click', function () {
    var amt = parseFloat(document.getElementById('wdAmount').value) || selectedAmount;
    var method = document.getElementById('wdMethod').value;
    var account = document.getElementById('wdAccount').value.trim();
    if (!account) { showMsg('wdMsg', 'Please enter your account / number.', false); return; }
    if (amt < CFG.minWithdraw) { showMsg('wdMsg', 'Minimum withdraw is ৳' + CFG.minWithdraw + '.', false); return; }
    if (amt > state.balance) { showMsg('wdMsg', 'Insufficient balance. Your balance is ৳' + fmt(state.balance) + '.', false); return; }
    // NO DOUBLE DEDUCT: in connected mode the SERVER deducts and returns
    // the new balance; the client only syncs to it. Demo mode deducts
    // locally. (The old code deducted locally AND on the server.)
    if (!CFG.apiBase) {
      state.balance = Math.round((state.balance - amt) * 100) / 100;
      pushHistory('Withdraw (' + method + ')', -amt, 'Pending review');
      save(); render();
      showMsg('wdMsg', '✅ Withdrawal request submitted: ৳' + amt + ' via ' + method + '. Payment after approval.', true);
      return;
    }
    apiPost('/withdraw-request', { amount: amt, method: method, account: account, account_name: (document.getElementById('wdName') || {}).value ? document.getElementById('wdName').value.trim() : '' }).then(function (res) {
      var j = res.body || {};
      if (j.ok) {
        if (typeof j.balance === 'number') state.balance = j.balance;
        else state.balance = Math.round((state.balance - amt) * 100) / 100;
        pushHistory('Withdraw (' + method + ')', -amt, 'Pending review');
        save(); render();
        showMsg('wdMsg', '✅ Withdrawal request submitted: ৳' + amt + ' via ' + method + '. Payment after approval.', true);
      } else {
        showMsg('wdMsg', '❌ Withdrawal failed: ' + (j.error || 'unknown error') + ' — balance unchanged.', false);
      }
    }).catch(function () {
      showMsg('wdMsg', '❌ Server unreachable — withdrawal NOT submitted, balance unchanged.', false);
    });
  });

  // ---- phone login (backup) ----
  var phoneBtn = document.getElementById('phoneLoginBtn');
  if (phoneBtn) phoneBtn.addEventListener('click', function () {
    var phone = document.getElementById('phoneInput').value.trim();
    if (!phone) { showMsg('phoneMsg', 'Please enter your phone number.', false); return; }
    showMsg('phoneMsg', '📲 ফোন লগইন শীঘ্রই চালু হবে। এখন Telegram দিয়েই লগইন করুন।', true);
  });

  // ---- init (no cooldown ticker: no visible timer, no polling) ----
  var support = document.getElementById('supportLine');
  if (support) support.textContent = supportUsername();
  var supBtn0 = document.getElementById('supportContactBtn');
  if (supBtn0) supBtn0.addEventListener('click', function () {
    var name = String(supBtn0.getAttribute('data-support-username') || 'Software_Service_Support').replace(/[^A-Za-z0-9_]/g, '');
    var url = 'https://t.me/' + name;
    if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openTelegramLink) Telegram.WebApp.openTelegramLink(url);
    else window.open(url, '_blank');
  });
  applyMissionsVisibility();
  applyTaskRewardCopy();
  var chName = document.getElementById('channelName');
  if (chName) chName.textContent = CFG.channelUsername || '@ProfitWayBDBot';
  // Splash + onboarding (approved design) — first open only.
  try {
    if (!localStorage.getItem('pw_onboarded')) {
      var sp = document.getElementById('splash');
      if (sp) sp.style.display = 'flex';
      var sb = document.getElementById('splashStart');
      if (sb) sb.addEventListener('click', function () {
        try { localStorage.setItem('pw_onboarded', '1'); } catch (e) {}
        if (sp) sp.style.display = 'none';
      });
    }
  } catch (e) {}
  // Profile edit: withdrawal name + payment address/number, local only.
  // Auto-fills the withdraw form (name + account) on open and on save.
  try {
    var savedProfile = JSON.parse(localStorage.getItem('pw_profile') || '{}');
    var en = document.getElementById('editWdName'); if (en && savedProfile.wdName) en.value = savedProfile.wdName;
    var ep = document.getElementById('editPayNumber'); if (ep && savedProfile.pay) ep.value = savedProfile.pay;
    var wdAcc = document.getElementById('wdAccount'); if (wdAcc && savedProfile.pay && !wdAcc.value) wdAcc.value = savedProfile.pay;
    var wdNm = document.getElementById('wdName'); if (wdNm && savedProfile.wdName && !wdNm.value) wdNm.value = savedProfile.wdName;
    var psb = document.getElementById('profileSaveBtn');
    if (psb) psb.addEventListener('click', function () {
      var data = { wdName: en ? en.value.trim() : '', pay: ep ? ep.value.trim() : '' };
      try { localStorage.setItem('pw_profile', JSON.stringify(data)); } catch (e) {}
      if (wdAcc && data.pay) wdAcc.value = data.pay;
      if (wdNm && data.wdName) wdNm.value = data.wdName;
      showMsg('profileSaveMsg', '✅ সেভ হয়েছে — উইথড্র ফর্মে অটো বসবে।', true);
    });
  } catch (e) {}
  applyTheme();
  render();
  applyTaskVisibility(); // hide locally-known completed tasks immediately
  // Parallel start: settings, profile and tasks fetch together (fast open).
  loadSettings(); loadMe(); loadTasks();

  // ---- language toggle: Bangla / English (persisted on device) ----
  var PW_LANG_KEY = 'pw_lang';
  var PW_EN = {
    'বিজ্ঞাপন দেখুন · টাস্ক করুন · আয় করুন':'Watch ads · Do tasks · Earn money',
    'দেখুন ও আয় করুন':'Watch & Earn','বন্ধু আনলেই কমিশন':'Commission for bringing friends',
    'সহজ উইথড্র':'Easy withdraw','শুরু করুন':'Get Started','আসসালামু আলাইকুম':'Welcome',
    'VPN চালু করুন':'Turn on VPN',
    '💰 মোট ব্যালেন্স':'💰 Total Balance','মোট ব্যালেন্স':'Total Balance',
    '🎬 আজকের অ্যাড':"🎬 Today's Ads",'✨ আজকের আয়':"✨ Today's Earnings",
    '💸 উইথড্র করুন':'💸 Withdraw','ডেইলি বোনাস':'Daily Bonus','নিন':'Claim',
    'দ্রুত মেনু':'Quick Menu','প্রতি ভিডিও আয়':'Earn per video','TG টাস্ক':'TG Tasks',
    'জয়েনে':'per join','ওয়েব ভিজিট':'Web Visit','ভিজিটে':'per visit',
    'লিডারবোর্ড':'Leaderboard','সেরা আয়কারী':'Top earners','রেফার':'Refer','৫% কমিশন':'5% commission',
    'উইথড্র':'Withdraw','মিনিমাম ৳100':'Minimum ৳100','কাজ শেষে বড় রিওয়ার্ড':'Big rewards for tasks',
    'সাপোর্ট':'Support','FAQ ও সাহায্য':'FAQ & help','সাম্প্রতিক লেনদেন':'Recent Transactions',
    'সব দেখুন ›':'See all ›','আর্ন — টাস্কসমূহ':'Earn — Tasks','ভিডিও বিজ্ঞাপন দেখুন':'Watch video ads',
    'প্রতি অ্যাড':'per ad','বিজ্ঞাপন দেখতে নিচের বাটন চাপুন':'Tap the button below to watch the ad',
    'এই ঘণ্টায় বাকি':'Left this hour','আজ বাকি':'Left today',
    'অ্যাড পুরো শেষ না হলে বা ফেইল হলে কোনো রিওয়ার্ড নেই — সফল হলেই সার্ভার থেকে রিওয়ার্ড আসে।':'No reward if the ad is not completed or fails — reward comes from the server only on success.',
    '▶ বিজ্ঞাপন দেখুন':'▶ Watch Ad','ডেইলি চেক-ইন':'Daily Check-in',
    'প্রতিদিন লগইন করলেই বোনাস':'Bonus for daily login','আজকের বোনাস':"Today's bonus",
    'চেক-ইন করুন':'Check in','চ্যানেল/গ্রুপে জয়েন করুন':'Join channel/group','প্রতি জয়েন':'per join',
    'টাস্ক দেখুন':'View tasks','টেলিগ্রাম চ্যানেলে জয়েন করুন':'Join Telegram Channel',
    'প্রতি ভিজিট':'per visit','ভিজিট করুন':'Visit','ডেইলি মিশন':'Daily Missions',
    'অ্যাড দেখে মিশন শেষ করুন':'Complete missions by watching ads','দিনে সর্বোচ্চ':'Daily max',
    'মিশন দেখুন':'View missions','প্রতি অ্যাডে রিওয়ার্ড, ঘণ্টায় ও দিনে অ্যাডের লিমিট উপরে দেখানো হয়েছে।':'Per-ad reward and hourly/daily ad limits are shown above.',
    'টানা ৭ দিন এলেই বড় বোনাস':'Big bonus for 7 days in a row','বর্তমান স্ট্রিক':'Current streak',
    'এই সপ্তাহে পেয়েছেন':'Earned this week','একদিন মিস করলে স্ট্রিক আবার দিন ১ থেকে শুরু হবে।':'Miss a day and the streak restarts from day 1.',
    'আজকের চেক-ইন করুন':"Do today's check-in",
    'আজ অ্যাড দেখে মিশন শেষ করুন। বোনাস সার্ভার থেকে আপনার আসল অ্যাড সংখ্যা দেখে যাচাই হয় — দিনে একবার করে। দিনে সর্বোচ্চ':'Watch ads today to finish missions. Bonus is verified by the server from your real ad count — once a day. Up to',
    'বাড়তি।':'extra daily.',
    'সপ্তাহের সেরা আয়কারী':'Top earners of the week','সপ্তাহের সেরা ১০ জন (অ্যাড সংখ্যা অনুযায়ী)।':'Top 10 of the week (by ad count).',
    'টাস্ক':'Tasks','জয়েন ও ভিজিট করে আয় করুন':'Earn by joining & visiting',
    'জয়েন করুন':'Join','Verify করুন':'Verify',
    'আগে চ্যানেলে জয়েন করুন, তারপর Verify চাপুন। জয়েন না করে Verify চাপলে রিওয়ার্ড মিলবে না।':'Join the channel first, then tap Verify. No reward if you verify without joining.',
    'কাজ শেষ করুন, বড় রিওয়ার্ড পান':'Finish tasks, get big rewards',
    'অ্যাড দেখার বাইরে বাড়তি আয়':'Extra income beyond ads','কীভাবে কাজ করে':'How it works',
    'কাজ বেছে নিন':'Pick a task','কাজটা শেষ করুন':'Finish the task','যাচাই হলেই টাকা':'Paid after verification',
    'অফার খোঁজা হচ্ছে…':'Looking for offers…','এক মুহূর্ত অপেক্ষা করুন।':'Please wait a moment.',
    '🎁 অফারের তালিকা খুলুন':'🎁 Open offer list',
    'অফার দেশ অনুযায়ী বদলায় — আপনার দেশে অফার না থাকলে তালিকা খালি দেখাবে। রিওয়ার্ড শুধু যাচাই হওয়া সম্পূর্ণ কাজের জন্যই দেওয়া হয়।':'Offers vary by country — the list may be empty if no offers are available in yours. Rewards are paid only for verified completed tasks.',
    'রেফার করুন':'Refer Friends','বন্ধুদের আনুন, ৫% কমিশন পান':'Bring friends, earn 5% commission',
    'রেফার কমিশন':'Referral commission','৫% কমিশন':'5% Commission','কপি করুন':'Copy','শেয়ার করুন':'Share',
    'মোট রেফার':'Total referrals','ভেরিফায়েড':'Verified','রেফার আয়':'Referral earnings',
    '🎯 রেফার চ্যালেঞ্জ — মাইলস্টোন বোনাস':'🎯 Referral Challenge — Milestone Bonus',
    'রেফারে কত আয় হতে পারে? 💸':'How much can referrals earn? 💸',
    '১০ জন সক্রিয় রেফার':'10 active referrals','৫০ জন সক্রিয় রেফার':'50 active referrals','১০০ জন সক্রিয় রেফার':'100 active referrals',
    'আপনার টিম':'Your Team','এখনো কোনো রেফার নেই':'No referrals yet',
    'রেফার লিংক শেয়ার করলেই আপনার টিম এখানে দেখা যাবে।':'Share your referral link and your team will appear here.',
    'মিনিমাম ৳100 · প্রিসেট ৳100/200/500 · অনুমোদনের পর পেমেন্ট':'Minimum ৳100 · Presets ৳100/200/500 · Paid after approval',
    'পেমেন্ট মেথড':'Payment Method','বিকাশ':'bKash','নগদ':'Nagad','রকেট':'Rocket','মোবাইল রিচার্জ':'Mobile Recharge','আরও…':'More…',
    '👤 উইথড্রল নাম':'👤 Withdrawal Name','📱 পেমেন্ট মেথডের অ্যাড্রেস / নম্বর':'📱 Payment address / number',
    'পরিমাণ বেছে নিন':'Choose amount','💰 পরিমাণ (৳)':'💰 Amount (৳)','রিকোয়েস্ট পাঠান':'Send Request',
    'উইথড্র হিস্টোরি':'Withdrawal History','লেনদেন হিস্টোরি':'Transaction History',
    'সব আয় ও উইথড্রের হিসাব':'All earnings & withdrawals','মোট আয়':'Total earned','মোট উইথড্র':'Total withdrawn',
    'লেনদেন':'Transactions','সব':'All','আয়':'Income','মিশন':'Missions',
    'ব্যালেন্স':'Balance','মোট অ্যাড':'Total ads','📂 আমার অ্যাকাউন্ট':'📂 My Account',
    'পেমেন্ট তথ্য':'Payment Info','নোটিফিকেশন':'Notifications','🎨 থিম':'🎨 Theme',
    'লাল':'Red','সবুজ':'Green','নীল':'Blue','পিংক':'Pink','⚙️ অন্যান্য':'⚙️ Other',
    'সাপোর্ট ও FAQ':'Support & FAQ','সেটিংস':'Settings','✏️ পেমেন্ট তথ্য':'✏️ Payment Info',
    'উইথড্রের সময় অটো-ফিল হবে':'Auto-filled at withdraw','সেভ করুন':'Save',
    'সব খবর এক জায়গায়':'All updates in one place','হোমে ফিরুন':'Back to Home',
    'সাহায্য ও সাধারণ প্রশ্ন':'Help & common questions','ProfitWay সাপোর্ট':'ProfitWay Support',
    'টেলিগ্রাম চ্যানেলে জয়েন করুন':'Join Telegram Channel','সাপোর্টে মেসেজ করুন':'Message Support',
    'ভাষা, নোটিফিকেশন ও আইনি তথ্য':'Language, notifications & legal','⚙️ সাধারণ':'⚙️ General',
    'নোটিফিকেশন · চালু':'Notifications · On','আইনি':'Legal','শর্তাবলি':'Terms','গোপনীয়তা নীতি':'Privacy Policy',
    'হোম':'Home','আর্ন':'Earn','প্রোফাইল':'Profile','ভাষা · বাংলা':'Language · English',
    'যে নামে টাকা নেবেন':'Name for payment','প্রতিদিন লগইন করলেই ৳0.50':'৳0.50 for daily login',
    'লেভেল 1':'Level 1','লগইন:':'Login:','এখন কোনো টাস্ক নেই':'No tasks right now',
    'সব টাস্ক শেষ অথবা নতুন টাস্ক আসেনি। ততক্ষণ Watch & Earn করে আয় করুন।':'All tasks done or no new tasks yet. Earn with Watch & Earn meanwhile.',
    'Watch & Earn-এ যান':'Go to Watch & Earn',
    '💸 উইথড্র কিভাবে পাবো?':'💸 How do I withdraw?','👥 রেফারে কত আয় করা যায়?':'👥 How much can referrals earn?',
    '🎁 রিওয়ার্ড আসেনি কেন?':'🎁 Why no reward?','📣 চ্যানেল টাস্কে Verify ফেইল হচ্ছে কেন?':'📣 Why does channel Verify fail?',
    '🛡️ VPN ব্যবহার করা যাবে?':'🛡️ Can I use VPN?','⚡ আয় বাড়ানোর সেরা উপায় কী?':'⚡ Best way to earn more?',
    '🧱 OfferWall থেকে কত আয় হয়?':'🧱 How much from OfferWall?','💰 দিনে মোট কত আয় করা সম্ভব?':'💰 Total daily earning?',
    '😴 ঘুমিয়ে থাকলেও কি আয় হয়?':'😴 Earn while sleeping?','🧮 কাজ না করেও একজনের সমান আয় — কীভাবে?':'🧮 Earn like one person without working — how?',
    '📅 ডেইলি চেক-ইনে কী পাই?':'📅 Daily check-in rewards?','🎯 ডেইলি মিশন বোনাস কী?':'🎯 What is mission bonus?',
    '🌐 ওয়েব ভিজিট টাস্কে আয় কেমন?':'🌐 Web visit earnings?','🏅 লিডারবোর্ডে থাকলে কী লাভ?':'🏅 Leaderboard benefits?',
    '🆓 এখানে কি টাকা বিনিয়োগ করতে হয়?':'🆓 Any investment needed?','⏰ উইথড্রের টাকা কখন পাবো?':'⏰ When is withdraw paid?',
    "প্রতি অ্যাডে ৳0.05–৳0.08 · দিনে 200 পর্যন্ত":"৳0.05–৳0.08 per ad · up to 200/day",
    "বন্ধু ১০০ অ্যাড দেখলেই তার আয়ের ৫%":"5% of their earnings after 100 ads",
    "মিনিমাম ৳100 · বিকাশ, নগদ, রকেট, Binance":"Minimum ৳100 · bKash, Nagad, Rocket, Binance",
    "এই অ্যাপটি":"This app is for",
    "বাংলাদেশের বাইরের":"users outside Bangladesh",
    "ইউজারদের জন্য। বাংলাদেশ থেকে কাজ করতে VPN চালু করে অন্য দেশের সার্ভার সিলেক্ট করুন —":"To work from Bangladesh, turn on a VPN and select another country server —",
    "VPN ব্যবহার সম্পূর্ণ অনুমোদিত":"VPN use is fully allowed",
    ", কোনো সমস্যা নেই।":", no problem at all.",
    "/200 · এই ঘণ্টায়:":"/200 · This hour:",
    "📌 গুরুত্বপূর্ণ নোটিশ:":"📌 Important notice:",
    "১) প্রতি ১০টি অ্যাড দেখার পর অবশ্যই একটি অ্যাডে ক্লিক করে রেজিস্ট্রেশন সম্পন্ন করবেন।":"1) After every 10 ads, click one ad and complete the registration.",
    "২) অ্যাপ ইনস্টল করতে বললে অ্যাপটি ইনস্টল করবেন।":"2) If asked to install an app, install it.",
    "৩) রেজিস্ট্রেশন/ইনস্টল শেষে স্ক্রিনশটটি অ্যাডমিনের ইনবক্সে পাঠিয়ে দেবেন।":"3) Send the registration/install screenshot to the admin inbox.",
    "৪) প্রতি ৫০টি অ্যাড দেখার পর ফোনের Settings থেকে Google Advertising ID রিসেট করে নেবেন।":"4) After every 50 ads, reset your Google Advertising ID from phone Settings.",
    "০ দিন":"0 days",
    "পার্টনার সাইট: TechBlog BD · Movie Nexas · Shop Deals BD":"Partner sites: TechBlog BD · Movie Nexas · Shop Deals BD",
    "অ্যাপ ইনস্টল, গেমের লেভেল, সাইন-আপ বা সার্ভে — পছন্দের কাজ বেছে শেষ করলেই রিওয়ার্ড। প্রতি কাজে সর্বোচ্চ":"Install apps, play game levels, sign up or take surveys — finish a task you like and get rewarded. Up to",
    "পর্যন্ত।":"per task.",
    "তালিকা থেকে পছন্দের অফার খুলুন — প্রতিটার পাশে রিওয়ার্ড লেখা থাকবে।":"Open an offer you like — the reward is shown beside each one.",
    "যা বলা আছে ঠিক সেটাই করুন — শুধু ক্লিক করলে রিওয়ার্ড নেই।":"Do exactly what it says — clicking alone earns nothing.",
    "বিজ্ঞাপনদাতা যাচাই করলে রিওয়ার্ড সরাসরি আপনার ব্যালেন্সে যোগ হবে।":"Once the advertiser verifies, the reward goes straight to your balance.",
    "💡 অফারে যত টাকা লেখা আছে,":"💡 The exact amount written on the offer,",
    "ঠিক তত টাকাই":"that exact amount",
    "কাজ শেষ করে যাচাই/অনুমোদন হলেই আপনার ব্যালেন্সে যোগ হবে — যাচাই পর্যন্ত রিওয়ার্ড pending থাকতে পারে।":"is added to your balance once the finished task is verified/approved — the reward may stay pending until then.",
    "আপনার রেফার করা বন্ধু ১০০টি অ্যাড দেখার পর থেকে তার আয়ের ৫% আপনি পাবেন। ১০০ অ্যাডের আগে কোনো রেফারেল কমিশন নেই।":"After your referred friend watches 100 ads, you earn 5% of their earnings. No referral commission before 100 ads.",
    "ভেরিফায়েড রেফার বাড়লেই বাড়তি বোনাস সরাসরি ব্যালেন্সে! 🎁":"Extra bonus straight to your balance as verified referrals grow! 🎁",
    "আপনার বন্ধু যত আয় করবে, তার":"Whatever your friend earns,",
    "আপনি পাবেন — প্রতিদিন, আজীবন! আনুমানিক উদাহরণ:":"is yours — every day, for life! Estimated examples:",
    "প্রতিদিন আনুমানিক ৳৫০–৳১০০ · মাসে প্রায় ৳১,৫০০–৳৩,০০০ বাড়তি আয়":"About ৳50–৳100/day · roughly ৳1,500–৳3,000 extra/month",
    "প্রতিদিন আনুমানিক ৳২৫০–৳৫০০ · মাসে প্রায় ৳৭,৫০০–৳১৫,০০০ বাড়তি আয়":"About ৳250–৳500/day · roughly ৳7,500–৳15,000 extra/month",
    "প্রতিদিন আনুমানিক ৳৫০০–৳১,০০০ · মাসে প্রায় ৳১৫,০০০–৳৩০,০০০ বাড়তি আয়":"About ৳500–৳1,000/day · roughly ৳15,000–৳30,000 extra/month",
    "* আনুমানিক হিসাব — বন্ধুদের সক্রিয়তার উপর নির্ভর করে কম-বেশি হতে পারে। যত বেশি রেফার, তত বেশি আয়!":"* Estimates — actual earnings depend on your friends’ activity. More referrals, more income!",
    "🌐 ভাষা / Language":"🌐 Language / ভাষা",
    "বাংলা":"Bangla",
    "এক Telegram ID-তে এক অ্যাকাউন্ট · ফোন লগইন শীঘ্রই আসছে · VPN ব্যবহার করা যায়":"One account per Telegram ID · Phone login coming soon · VPN allowed",
    "প্রশ্ন বা সমস্যা হলে আমরা আছি — চ্যানেলে আপডেট, সাপোর্টে সরাসরি মেসেজ।":"Questions or problems? We are here — updates on the channel, direct messages to Support.",
    "@ProfitWayBDBot · আপডেট ও ঘোষণা":"@ProfitWayBDBot · Updates & announcements",
    "@Software_Service_Support · সরাসরি কথা বলুন":"@Software_Service_Support · Chat directly",
    "ব্যালেন্স ৳100 হলেই বিকাশ/নগদ/রকেট/Binance-এ রিকোয়েস্ট পাঠাতে পারবেন। অনুমোদনের পর সরাসরি পেমেন্ট যায়। অ্যাড, টাস্ক, চেক-ইন আর রেফার কমিশন — সব মিলিয়ে ব্যালেন্স দ্রুত বাড়ে! 🚀":"Once your balance reaches ৳100, request a payout to bKash/Nagad/Rocket/Binance. Payment is sent directly after approval. Ads, tasks, check-ins and referral commission — together your balance grows fast! 🚀",
    "বন্ধু ১০০টা অ্যাড দেখলেই ভেরিফায়েড — তারপর থেকে তার প্রতিদিনের আয়ের":"Your friend is verified after 100 ads — from then on, of their daily earnings",
    "আপনার! ১০ জন সক্রিয় বন্ধু থাকলে প্রতিদিন আনুমানিক ৳৫০–৳১০০, ১০০ জন থাকলে প্রতিদিন প্রায় ৳৫০০–৳১,০০০ পর্যন্ত বাড়তি আয় হতে পারে। যত বেশি রেফার, তত বেশি আয়! 👑":"is yours! With 10 active friends, about ৳50–৳100/day extra; with 100, up to roughly ৳500–৳1,000/day. More referrals, more income! 👑",
    "চিন্তা নেই, আগে এই তিনটা দেখুন: ১)":"No worries, check these three first: 1)",
    "VPN চালু আছে তো?":"Is your VPN on?",
    "বন্ধ থাকলে চালু করে আবার চেষ্টা করুন। ২) অ্যাড পুরোটা শেষ করেছেন তো? মাঝপথে বের হলে রিওয়ার্ড আসে না। ৩) অ্যাকাউন্টে কোনো সমস্যা থাকতে পারে। সব ঠিক থাকার পরও না এলে সাপোর্টে মেসেজ করুন — আমরা আছি পাশে! 💬":"If it is off, turn it on and retry. 2) Did you finish the whole ad? Leaving midway means no reward. 3) There may be an account issue. Still nothing? Message Support — we are here! 💬",
    "সহজ নিয়ম: প্রথমে চ্যানেলে":"Simple rule: first",
    "করুন, জয়েন সম্পূর্ণ হলে অ্যাপে ফিরে":"the channel, then come back to the app and tap",
    "চাপুন — রিওয়ার্ড সাথে সাথে! জয়েন না করে Verify চাপলে বা চ্যানেল ছেড়ে গেলে ফেইল হবে।":"— reward instantly! Verifying without joining, or leaving the channel, will fail.",
    "অবশ্যই! VPN ব্যবহার সম্পূর্ণ অনুমোদিত। বাংলাদেশ থেকে ব্যবহার করলে VPN চালু করে বিদেশি সার্ভার সিলেক্ট করুন। নির্দিষ্ট দেশের সার্ভার ব্যবহারের নির্দেশনা থাকলে সেটাই অনুসরণ করুন — তাহলেই সব টাস্ক ও রিওয়ার্ড ঠিকমতো কাজ করবে। ✅":"Of course! VPN use is fully allowed. From Bangladesh, turn on a VPN and select a foreign server. If a specific country is instructed, follow that — then all tasks and rewards work properly. ✅",
    "প্রতিদিন চেক-ইন করুন, সব টাস্ক শেষ করুন":"Check in daily, finish all tasks",
    ", মিশন বোনাস নিন":", claim mission bonuses",
    ", আর বন্ধুদের রেফার করুন — রেফার কমিশনই সবচেয়ে বড় আয়ের উৎস! প্রতিদিন একটু একটু করে টিম বড় করুন, আয় নিজে নিজেই বাড়বে। 📈":", and refer friends — referral commission is the biggest income source! Grow your team a little every day and income grows by itself. 📈",
    "এটাই সবচেয়ে বড় আয়ের জায়গা! 🎯 OfferWall-এ গেম খেলা, অ্যাপ ইন্সটল, সার্ভে পূরণের মতো সহজ অফার থাকে — একটা অফার শেষ করলেই আনুমানিক":"This is the biggest earning spot! 🎯 OfferWall has easy offers like games, app installs and surveys — finish one offer for roughly",
    "৳৫০ থেকে ৳৫০০+":"৳50 to ৳500+",
    "পর্যন্ত রিওয়ার্ড পেতে পারেন! বড় অফারে আরও বেশি। প্রতিদিন নতুন অফার আসে, তাই রোজ একবার ঢুঁ মেরে দেখুন — সুযোগ হাতছাড়া করবেন না! 🔥":"in rewards! Bigger offers pay more. New offers arrive daily, so check once a day — do not miss out! 🔥",
    "সব সোর্স মিলিয়ে হিসাবটা দারুণ! অ্যাড দেখা, ওয়েব ভিজিট, TG টাস্ক, চেক-ইন":"All sources together add up beautifully! Ads, web visits, TG tasks, check-ins",
    ", মিশন বোনাস":", mission bonuses",
    ", OfferWall আর রেফার কমিশন — সক্রিয় ইউজাররা প্রতিদিন আনুমানিক":", OfferWall and referral commission — active users can earn roughly",
    "৳১০০–৳৫০০+":"৳100–৳500+",
    "পর্যন্ত আয় করতে পারেন। যত বেশি সোর্স ব্যবহার করবেন, আয় তত বাড়বে! 💸":"per day. The more sources you use, the more you earn! 💸",
    "হ্যাঁ! এটাই রেফারের মজা — আপনার রেফার করা বন্ধুরা যখনই আয় করবে, তাদের আয়ের":"Yes! That is the magic of referrals — whenever your referred friends earn, of their earnings",
    "আপনার ব্যালেন্সে জমতেই থাকবে, আপনি ঘুমিয়ে থাকলেও! একবার টিম বানিয়ে ফেললে আয় চলতেই থাকে। 🌙💰":"keeps landing in your balance, even while you sleep! Build the team once, income keeps flowing. 🌙💰",
    "হিসাবটা খুব সহজ আর দারুণ! 🤩 প্রতিটা রেফার থেকে আপনি পান তার আয়ের":"The math is simple and amazing! 🤩 From each referral you get of their earnings",
    "কমিশন। তাহলে":"commission. So",
    "১০ জন":"10 people",
    "সক্রিয় রেফার মানেই ৫% × ১০ =":"active referrals means 5% × 10 =",
    "৫০%":"50%",
    "— মানে একজন মানুষের আয়ের অর্ধেক, আপনি কোনো কাজ না করেই! আর":"— half of one person’s income, without working at all! And",
    "২০ জন":"20 people",
    "রেফার হলে ৫% × ২০ =":"referrals means 5% × 20 =",
    "১০০%":"100%",
    "— পুরো একজন ব্যক্তির সমান আয়, নিজে একটাও অ্যাড না দেখে, এমনকি ঘুমিয়ে থাকলেও! 😴💰 রেফার যত বাড়াবেন, আয় ততই একজন মানুষের আয়কে ছাড়িয়ে যাবে — ৫০ জনে আড়াই গুণ, ১০০ জনে পাঁচ গুণ! ভাবুন তো — একজন মানুষ সারাদিন পরিশ্রম করে প্রতিদিন আনুমানিক":"— a full person’s income, without watching a single ad yourself, even while sleeping! 😴💰 More referrals means income beyond one person — 50 referrals is 2.5×, 100 is 5×! Imagine — one person works all day for about",
    "৳২০০":"৳200",
    "আয় করেন, আর আপনি কোনো পরিশ্রম ছাড়াই, শুধু রেফার করে বসে বসেই তাঁর চেয়েও বেশি আয় করতে পারছেন! 😍 তাই আজই টিম বানানো শুরু করুন — আপনার টিম কাজ করবে, আয় জমবে আপনার ব্যালেন্সে! 👑🚀":"a day, while you earn even more with no effort, just by referring! 😍 Start building your team today — your team works, income lands in your balance! 👑🚀",
    "প্রতিদিন অ্যাপে ঢুকে চেক-ইন করলেই ফ্রি বোনাস! টানা ৭ দিন চেক-ইন করলে বোনাস বাড়তে বাড়তে শেষ দিনে সবচেয়ে বড় পুরস্কার। একদিনও মিস করবেন না — স্ট্রিক ভাঙলেই আবার শুরু থেকে! 🎁":"Open the app and check in daily for a free bonus! Seven days in a row grows the bonus to the biggest prize on the last day. Do not miss a day — a broken streak restarts! 🎁",
    "প্রতিদিনের লক্ষ্য পূরণ করলেই বাড়তি বোনাস! ১০/৫০/১০০টা অ্যাড দেখলেই ধাপে ধাপে বোনাস আনলক হয় — অ্যাডের আয়ের উপর এক্সট্রা টাকা, একদম ফ্রি! 🏆":"Hit daily goals for extra bonuses! Watching 10/50/100 ads unlocks bonuses step by step — extra money on top of ad earnings, totally free! 🏆",
    "খুবই সহজ — ওয়েবসাইটে গিয়ে নির্দিষ্ট সময় থাকলেই রিওয়ার্ড! মাত্র কয়েক সেকেন্ডে আয়, দিনে একাধিক ওয়েব ভিজিট টাস্ক থাকে। অ্যাডের পাশাপাশি এটা বাড়তি আয়ের দারুণ উপায়। 🚀":"Very easy — visit a website and stay for the set time to get rewarded! Earnings in seconds, with multiple web visit tasks daily. A great extra income beside ads. 🚀",
    "সাপ্তাহিক লিডারবোর্ডে টপে থাকা মানেই আপনি সেরাদের একজন! 👑 নিয়মিত সক্রিয় থাকলে আপনার নাম সবার উপরে জ্বলবে — আর টপ ইউজারদের জন্য বিশেষ অফার ও বোনাসের সুযোগও আসতে পারে।":"Topping the weekly leaderboard means you are among the best! 👑 Stay active and your name shines at the top — special offers and bonuses may come for top users too.",
    "এক টাকাও না! ProfitWay সম্পূর্ণ ফ্রি — কোনো ডিপোজিট নেই, কোনো ফি নেই। শুধু আপনার সময় দিন, আয় আপনার। ঝুঁকি ছাড়াই শুরু করুন! ✅":"Not a single taka! ProfitWay is completely free — no deposit, no fees. Just give your time, the income is yours. Start risk-free! ✅",
    "রিকোয়েস্ট পাঠানোর পর যাচাই শেষে অনুমোদন হলেই টাকা সরাসরি আপনার বিকাশ/নগদ/রকেট/Binance-এ পৌঁছে যাবে। সঠিক নম্বর দিলে পেমেন্ট দ্রুত হয় — নম্বরটা দুবার মিলিয়ে নিন! 💸":"After you send the request and it is verified and approved, money goes directly to your bKash/Nagad/Rocket/Binance. A correct number means faster payment — double-check it! 💸",
    "যত বেশি অ্যাড দেখবেন, লেভেল তত বাড়বে — নতুন ইউজার থেকে কিংবদন্তি পর্যন্ত! লেভেল বাড়া মানেই আপনার প্রোফাইলে সম্মানের ব্যাজ, আর ভবিষ্যতে লেভেলভিত্তিক বিশেষ সুবিধার দরজা খুলতে পারে। 📈":"The more ads you watch, the higher your level — from new user to legend! Higher levels mean a badge of honour on your profile, and may unlock level-based perks later. 📈",
    "এক Telegram ID-তে এক অ্যাকাউন্ট। ফেক ভিউ / একাধিক অ্যাকাউন্ট = ব্যান, পেআউট নেই। VPN ব্যবহার করা যায়। অ্যাড না দেখলে রিওয়ার্ড নেই। উইথড্র রিভিউয়ের পর অনুমোদন হয়।":"One account per Telegram ID. Fake views / multiple accounts = ban, no payout. VPN is allowed. No ad, no reward. Withdrawals are approved after review.",
    "সাপোর্ট:":"Support:",
    "এখনো কোনো লেনদেন নেই":"No transactions yet",
    "অ্যাড দেখলেই আপনার আয় এখানে দেখা যাবে।":"Your earnings will appear here once you watch ads.",
    "উইথড্র স্ট্যাটাস":"Withdrawal Status",
    "● রিকোয়েস্ট পাঠানো হয়েছে":"● Request submitted",
    "রিওয়ার্ড রেট আপডেট":"Reward rate update",
    "প্রতি অ্যাডে এখন ৳0.05–৳0.08 · দিনে সর্বোচ্চ 200 অ্যাড":"Now ৳0.05–৳0.08 per ad · up to 200 ads/day",
    "এখনো কোনো নোটিফিকেশন নেই":"No notifications yet",
    "নতুন টাস্ক, উইথড্র আপডেট ও রেফারের খবর এখানে আসবে।":"New tasks, withdrawal updates and referral news will appear here.",
    "রিওয়ার্ড":"Reward",
    "বোনাস":"Bonus",
    "মিশন এখন বন্ধ আছে।":"Missions are currently off.",
    "এখনো কোনো অ্যাড হয়নি":"No ads yet",
    "আপনি":"You",
    "আপনি এখনো বোর্ডে নেই":"You are not on the board yet",
    "অ্যাড দেখলেই সেরা ১০-এর তালিকায় উঠতে পারবেন।":"Watch ads to climb into the top 10.",
    "এখন কোনো অফার নেই":"No offers right now",
    "এই মুহূর্তে আপনার জন্য কোনো অফার নেই। পরে আবার দেখুন — ততক্ষণ Watch & Earn করে আয় করুন।":"No offers for you right now. Check again later — earn with Watch & Earn meanwhile.",
    "অফার তৈরি আছে":"Offers are ready",
    "নিচের বাটনে চাপ দিলে অফারের তালিকা খুলবে। কাজ শেষ করে যাচাই হলেই রিওয়ার্ড ব্যালেন্সে যোগ হবে।":"Tap the button below to open the offer list. Finish a task and, once verified, the reward lands in your balance.",
    "01XXXXXXXXX / Binance ID / অ্যাড্রেস":"01XXXXXXXXX / Binance ID / address",
    "🏆 বন্ধু ১০০টি অ্যাড দেখলেই ভেরিফায়েড — ধাপ পূর্ণ হলেই বোনাস সরাসরি ব্যালেন্সে! 🎁":"🏆 A friend is verified after 100 ads — complete a step and the bonus goes straight to your balance! 🎁",
    "OfferWall শীঘ্রই চালু হচ্ছে। চালু হলে এখানেই অফারের তালিকা দেখতে পাবেন।":"OfferWall is launching soon. The offer list will appear here.",
    "১":"1","২":"2","৩":"3","৫%":"5%",
    '👑 লেভেল বাড়লে কী হয়?':'👑 Level benefits?'
  };
  var PW_SUB = [
    ['আজ:','Today:'],['এই ঘণ্টায়:','This hour:'],['লেভেল','Level'],['দিন','days'],
    ['সেভ হয়েছে','Saved'],['রিওয়ার্ড যোগ হয়েছে','Reward added'],['অভিনন্দন','Congratulations'],
    ['আর ','Only '],['জন হলেই','more referrals for'],['চলমান ধাপ','Current step'],
    ['সম্পন্ন','Completed'],['অপেক্ষমাণ','Pending'],['অনুমোদিত','Approved'],['বাতিল','Rejected'],
    ['আজকের','Today'],['গতকাল','Yesterday'],
    ["উইথড্র করতে আরও ৳", "more ৳ to withdraw: ৳"],
    [" লাগবে", " needed"],
    ["উইথড্র করা যাবে ✓", "Ready to withdraw ✓"],
    ["আপনি ", "You watched "],
    ["+ অ্যাড দেখেছেন — আপনার রেফারার (যদি থাকে) এখন আপনার আয়ের ", "+ ads — your referrer (if any) now earns "],
    ["% পাচ্ছেন।", "% of your earnings."],
    ["আরও ", "Watch "],
    ["টি অ্যাড দেখলে আপনার রেফারার আপনার আয়ের ৫% পেতে শুরু করবেন।", "more ads and your referrer will start earning 5% of your earnings."],
    ["দিন ", "Day "],
    [" দিন", " days"],
    ["● রিভিউ ", "● Review "],
    ["চলছে — অপেক্ষায়", "in progress — waiting"],
    ["উইথড্র ফি ", "Withdraw fee "],
    ["% কাটা হবে।", "% will be deducted."],
    ["ধাপ ", "Step "],
    [" জন ভেরিফায়েড = ৳", " verified = ৳"],
    [" বোনাস", " bonus"],
    [" সম্পন্ন — আর ", " done — only "],
    [" জন হলেই ৳", " more for ৳"],
    ["টি অ্যাড বাকি", " ads left"],
    ["পার্টনার সাইটে ", "Stay "],
    [" সেকেন্ড থাকুন", " seconds on the partner site"],
    ["আজ ", "Today "],
    ["টি অ্যাড · বোনাস ৳", " ads · bonus ৳"],
    ["মিশন সম্পূর্ণ! ৳", "Mission complete! ৳"],
    [" যোগ হয়েছে।", " added."],
    [" অ্যাড ", " ads "], [" অ্যাড।", " ads."], [" অ্যাড,", " ads,"],
    [" · লেভেল ", " · Level "],
    ["এই সপ্তাহে ", "This week: "],
    ["এই সপ্তাহে সেরা ইউজারের জন্য ৳", "Top user this week wins ৳"],
    [" পুরস্কার আছে।", " prize."],
    ["OfferWall রিওয়ার্ড ৳", "OfferWall reward ৳"],
    [" ব্যালেন্সে যোগ হয়েছে!", " added to balance!"],
    ["রিওয়ার্ড যোগ হয়েছে! ৳", "Reward added! ৳"],
    ["বিজ্ঞাপন সম্পূর্ণ হয়নি (", "Ad not completed ("],
    [") — কোনো রিওয়ার্ড যোগ হয়নি। আবার চেষ্টা করুন।", ") — no reward added. Try again."],
    ["চেক-ইন সম্পূর্ণ! ৳", "Check-in complete! ৳"],
    ["s বাকি — সাইটে থাকুন", "s left — stay on the site"],
    ["সাইটে ", "Stay on the site "],
    [" সেকেন্ড থাকুন, তারপর ফিরে এসে Verify চাপুন।", " seconds, then come back and tap Verify."],
    [" সেকেন্ড সাইটে থাকুন, তারপর Verify চাপুন।", " more seconds on the site, then tap Verify."],
    ["অ্যাড রিওয়ার্ড", "Ad reward"],
    ["ডেইলি চেক-ইন", "Daily check-in"],
    ["ওয়েব ভিজিট", "Web visit"],
    ["চ্যানেল টাস্ক", "Channel task"],
    ["রেফার কমিশন", "Referral commission"],
    ["মাইলস্টোন বোনাস", "Milestone bonus"],
    ["মিশন বোনাস", "Mission bonus"],
    ["উইথড্র —", "Withdraw —"],
    ["অ্যাডমিন অ্যাডজাস্টমেন্ট", "Admin adjustment"],
    ["ব্যালেন্স অ্যাডজাস্টমেন্ট", "Balance adjustment"],
    ["জানুয়ারি", "January"],
    ["ফেব্রুয়ারি", "February"],
    ["মার্চ", "March"],
    ["এপ্রিল", "April"],
    ["মে", "May"],
    ["জুন", "June"],
    ["জুলাই", "July"],
    ["আগস্ট", "August"],
    ["সেপ্টেম্বর", "September"],
    ["অক্টোবর", "October"],
    ["নভেম্বর", "November"],
    ["ডিসেম্বর", "December"],
    ["সকাল", "Morning"],
    ["দুপুর", "Noon"],
    ["বিকেল", "Afternoon"],
    ["সন্ধ্যা", "Evening"],
    ["রাত", "Night"],
    ["ভোর", "Dawn"]
  ];
  var PW_REV = {}; Object.keys(PW_EN).forEach(function(k){ PW_REV[PW_EN[k]] = k; });
  var pwLang = 'bn';
  try { pwLang = localStorage.getItem(PW_LANG_KEY) === 'en' ? 'en' : 'bn'; } catch (e) {}
  var pwApplying = false;
  function pwTranslateStr(s, toEn) {
    var map = toEn ? PW_EN : PW_REV;
    var t = s.trim();
    if (map[t]) return s.replace(t, map[t]);
    var out = s;
    PW_SUB.slice().sort(function(a,b){return (toEn?b[0].length:b[1].length)-(toEn?a[0].length:a[1].length);}).forEach(function(p){
      var from = toEn ? p[0] : p[1], to = toEn ? p[1] : p[0];
      if (out.indexOf(from) >= 0) out = out.split(from).join(to);
    });
    if (toEn) out = out.replace(/[০-৯]/g, function(d){ return '০১২৩৪৫৬৭৮৯'.indexOf(d); });
    return out;
  }
  var pwObserver = null;
  function pwObserve() { if (pwObserver) { try { pwObserver.observe(document.body, { childList: true, subtree: true, characterData: true }); } catch(e){} } }
  function pwApplyLang() {
    if (pwApplying) return; pwApplying = true;
    if (pwObserver) pwObserver.disconnect();
    var toEn = pwLang === 'en';
    try {
      var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: function(n){
          var p = n.parentElement;
          if (!p || p.closest('script,style,#homeNotice,#earnNotice,.banner-slot')) return NodeFilter.FILTER_REJECT;
          return n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      });
      var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(function(n){ var v = pwTranslateStr(n.nodeValue, toEn); if (v !== n.nodeValue) n.nodeValue = v; });
      document.querySelectorAll('input[placeholder]').forEach(function(inp){
        var v = pwTranslateStr(inp.getAttribute('placeholder'), toEn);
        inp.setAttribute('placeholder', v);
      });
      document.documentElement.lang = toEn ? 'en' : 'bn';
      document.querySelectorAll('[data-lang-pick]').forEach(function(b){
        b.classList.toggle('selected', b.getAttribute('data-lang-pick') === pwLang);
      });
      var lbl = document.querySelector('[data-lang-label]');
      if (lbl) lbl.textContent = toEn ? 'Language · English' : 'ভাষা · বাংলা';
    } catch (e) {}
    pwApplying = false; pwObserve();
  }
  function pwSetLang(l) {
    pwLang = l === 'en' ? 'en' : 'bn';
    try { localStorage.setItem(PW_LANG_KEY, pwLang); } catch (e) {}
    pwApplyLang();
  }
  window.setProfitWayLang = pwSetLang;
  document.querySelectorAll('[data-lang-pick]').forEach(function(b){
    b.addEventListener('click', function(){ pwSetLang(b.getAttribute('data-lang-pick')); });
  });
  // Dynamic renders (history, tasks, toasts) get translated too.
  // Translate SYNCHRONOUSLY in the observer microtask (before next paint),
  // so Bangla re-renders never flash on screen in EN mode. No debounce.
  try {
    pwObserver = new MutationObserver(function(records){
      if (pwLang !== 'en' || pwApplying) return;
      // Only re-translate if a mutation actually introduced Bangla text.
      var need = false;
      for (var i = 0; i < records.length && !need; i++) {
        var r = records[i];
        if (r.type === 'characterData' && /[\u0980-\u09FF]/.test(r.target.nodeValue || '')) need = true;
        else if (r.addedNodes) for (var j = 0; j < r.addedNodes.length; j++) {
          var n = r.addedNodes[j];
          if ((n.nodeType === 3 || n.nodeType === 1) && /[\u0980-\u09FF]/.test(n.textContent || '')) { need = true; break; }
        }
      }
      if (need) pwApplyLang();
    });
    pwObserve();
  } catch (e) {}
  if (pwLang === 'en') pwApplyLang();
})();
