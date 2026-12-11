/* ProfitWay — Mini App configuration
 * Fill these in when you have them. NOTHING here is a real secret:
 * the Gigapub Project ID is a public placement identifier, the API base
 * is your own server URL. Never put TELEGRAM_BOT_TOKEN or
 * SUPABASE_SERVICE_KEY in this file — those live only on the server.
 */
window.PROFITWAY_CONFIG = {
  appName: 'ProfitWay',
  botUsername: '@ProfitWayBD_Bot',
  // TODO (Kamrul): paste your Gigapub Project ID here (from partner.giga.pub).
  // Until then the app runs in DEMO mode: ads show a demo dialog and no
  // real reward is credited.
  gigapubProjectId: 'YOUR_GIGAPUB_PROJECT_ID',
  // TODO: URL of the bot/server in profitway/bot/server (e.g. https://your-api.example.com)
  // Leave '' to run in local/demo mode (data stored in this device only).
  apiBase: '',
  supportUsername: '@ProfitWayBD_Bot',
  channelUsername: '@ProfitWayBD',
  // Defaults — the server / admin settings override these when connected.
  rewardPerAd: 0.06,      // ৳0.05–৳0.08, default ৳0.06
  hourlyLimit: 50,
  dailyLimit: 200,
  minWithdraw: 100,
  withdrawPresets: [100, 200, 500],
  referralPercent: 5,     // 5% of referred user's income
  referralVerifyAds: 100, // referrer earns only after referred user watches 100 ads
  adCooldownSeconds: 15, // 15-second wait between ad attempts
  checkinRewards: [0.5, 0.5, 0.5, 1, 1, 1.5, 2], // 7-day streak, ৳
  // Daily Missions — server-verified from today's ad count, once per day.
  // Max extra payout ৳3.50/day; profit stays positive at $1.00 eCPM (see README).
  missions: [
    { key: 'm10', ads: 10, bonus: 0.50, label: 'Watch 10 ads' },
    { key: 'm50', ads: 50, bonus: 1.00, label: 'Watch 50 ads' },
    { key: 'm100', ads: 100, bonus: 2.00, label: 'Watch 100 ads' }
  ],
  // Levels — badge + name only, NO extra payout. Thresholds = total ads.
  levels: [
    { level: 1, minAds: 0, name: 'Newcomer' },
    { level: 2, minAds: 100, name: 'Bronze' },
    { level: 3, minAds: 500, name: 'Silver' },
    { level: 4, minAds: 1500, name: 'Gold' },
    { level: 5, minAds: 5000, name: 'Diamond' }
  ],
  // Gigapub OfferWall — OFF until the admin enables it and sets the project
  // ID (a separate OfferWall project in partner.giga.pub). The button is
  // shown only when the SDK reports offers available.
  offerwallEnabled: false,
  offerwallProjectId: '',
  offerwallMaxReward: 5.00,
  // Country gate — target users are FOREIGN ONLY; VPN is allowed.
  // bd_allowed is admin-controlled, default OFF (BD users blocked while OFF).
  bdAllowed: false
};
