-- ProfitWay — Supabase (Postgres) schema
-- Run in Supabase SQL Editor (Dashboard > SQL Editor > New query).
-- No credentials in this file. Create the project first, then paste this.
-- Money is stored as NUMERIC(12,2) in BDT (৳).

-- ============ SETTINGS (single row, id = 1) ============
create table if not exists public.settings (
  id int primary key default 1,
  reward_per_ad numeric(12,2) not null default 0.06,   -- ৳0.05–৳0.08
  hourly_limit int not null default 50,
  daily_limit int not null default 200,
  min_withdraw numeric(12,2) not null default 100,
  referral_percent numeric(5,2) not null default 5,    -- 5%
  referral_verify_ads int not null default 100,        -- referrer earns after 100 ads
  ad_cooldown_seconds int not null default 15,
  gigapub_enabled boolean not null default true,
  monetag_enabled boolean not null default false,
  -- RULE (2026-12-11): target users are FOREIGN ONLY; VPN is ALLOWED.
  -- vpn_block must stay OFF. bd_allowed (default false) is the admin toggle:
  -- BD users are blocked while OFF, allowed when the admin turns it ON.
  vpn_block boolean not null default false,
  bd_allowed boolean not null default false,
  -- New features (see migration_features.sql for the same columns on live DBs)
  missions_enabled boolean not null default true,
  mission_bonus_10 numeric(12,2) not null default 0.50,
  mission_bonus_50 numeric(12,2) not null default 1.00,
  mission_bonus_100 numeric(12,2) not null default 2.00,
  leaderboard_enabled boolean not null default true,
  leaderboard_prize_enabled boolean not null default false,
  leaderboard_prize_amount numeric(12,2) not null default 0,
  offerwall_enabled boolean not null default false,
  offerwall_project_id text not null default '',
  offerwall_max_reward numeric(12,2) not null default 5.00,
  offerwall_user_share_percent numeric(5,2) not null default 40,
  offerwall_unit_verified boolean not null default false,
  levels_enabled boolean not null default true,
  one_device_one_account boolean not null default true,
  withdraw_bkash boolean not null default true,
  withdraw_nagad boolean not null default true,
  withdraw_rocket boolean not null default true,
  withdraw_recharge boolean not null default true,
  withdraw_binance boolean not null default true,
  support_username text not null default '@ProfitWayBD_Bot',
  channel_username text not null default '@ProfitWayBD',
  updated_at timestamptz not null default now(),
  constraint settings_single_row check (id = 1)
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ============ USERS ============
create table if not exists public.users (
  telegram_id bigint primary key,               -- Telegram ID = account key
  name text,
  username text,
  photo_url text,
  phone text unique,                            -- phone login backup
  country text,                                 -- e.g. 'BD', from Telegram/IP (admin view)
  device_id text,                               -- one-device rule
  balance numeric(12,2) not null default 0,
  total_ads int not null default 0,
  ads_today int not null default 0,
  ads_this_hour int not null default 0,
  ads_day_bucket date,
  ads_hour_bucket timestamptz,
  referral_code text unique,                    -- = telegram_id as text
  referred_by bigint references public.users(telegram_id),
  referral_earned numeric(12,2) not null default 0,
  banned boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);
create index if not exists idx_users_referred_by on public.users(referred_by);
create index if not exists idx_users_country on public.users(country);
create index if not exists idx_users_banned on public.users(banned);

-- ============ AD EVENTS (one row per completed ad; idempotency via reward_id) ============
create table if not exists public.ad_events (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  reward_id text not null unique,               -- client-generated, e.g. ad_<ts>_<rand>
  amount numeric(12,2) not null,               -- reward credited for this ad
  provider text not null default 'gigapub',     -- gigapub | monetag
  status text not null default 'credited',      -- credited | failed | duplicate
  created_at timestamptz not null default now()
);
create index if not exists idx_ad_events_user_day on public.ad_events(telegram_id, created_at desc);
create index if not exists idx_ad_events_reward on public.ad_events(reward_id);

-- ============ REFERRALS ============
create table if not exists public.referrals (
  id bigserial primary key,
  referrer_id bigint not null references public.users(telegram_id) on delete cascade,
  referred_id bigint not null references public.users(telegram_id) on delete cascade,
  referred_ads int not null default 0,          -- ads watched by referred user
  verified boolean not null default false,      -- true once referred_ads >= 100
  commission_earned numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (referrer_id, referred_id)
);
create index if not exists idx_referrals_referrer on public.referrals(referrer_id);

-- ============ WITHDRAWALS ============
create table if not exists public.withdrawals (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  amount numeric(12,2) not null,
  method text not null,                          -- bkash | nagad | rocket | recharge | binance
  account text not null,                         -- number / Binance ID
  status text not null default 'pending',        -- pending | approved | rejected | paid
  admin_note text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists idx_withdrawals_status on public.withdrawals(status, created_at desc);
create index if not exists idx_withdrawals_user on public.withdrawals(telegram_id, created_at desc);

-- ============ TASKS (TG channel join, web visit, etc.) ============
create table if not exists public.tasks (
  id bigserial primary key,
  kind text not null,                            -- tg_channel | web_visit | other
  title text not null,
  channel_username text,                        -- for tg_channel: e.g. @ProfitWayBD
  channel_id text,                              -- numeric chat id, e.g. -1001234567890
  url text,                                     -- for web_visit
  reward numeric(12,2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.task_completions (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  task_id bigint not null references public.tasks(id) on delete cascade,
  reward numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (telegram_id, task_id)
);

-- ============ CHECK-INS ============
create table if not exists public.checkins (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  checkin_date date not null,
  day_number int not null,                      -- 1..7 streak day
  reward numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (telegram_id, checkin_date)
);
create index if not exists idx_checkins_user on public.checkins(telegram_id, checkin_date desc);

-- ============ DAILY MISSIONS — one claim per user per mission per day ============
create table if not exists public.mission_claims (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  mission_key text not null,               -- 'm10' | 'm50' | 'm100'
  claim_date date not null,
  reward numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (telegram_id, mission_key, claim_date)
);
create index if not exists idx_mission_claims_user_day
  on public.mission_claims(telegram_id, claim_date desc);

-- ============ OFFERWALL REWARDS — idempotent per Gigapub rewardId ============
create table if not exists public.offerwall_rewards (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  reward_id text not null unique,
  amount numeric(12,2) not null,          -- credited ৳ (raw x share%, capped)
  raw_amount numeric(14,4),               -- provider-reported amount (audit)
  user_share_percent numeric(5,2),        -- share applied at credit time
  provider text not null default 'gigapub',
  status text not null default 'credited',
  created_at timestamptz not null default now()
);
create index if not exists idx_offerwall_user
  on public.offerwall_rewards(telegram_id, created_at desc);

-- ============ NOTICES (home / popup) ============
create table if not exists public.notices (
  id bigserial primary key,
  title text,
  body text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ============ RLS — notes (do not skip) ============
-- Enable RLS on every table. The Mini App must NEVER talk to Supabase with
-- the service key. Two safe patterns:
--   A) Mini App + admin talk ONLY to bot/server, which uses the service key.
--      Then keep RLS enabled and add NO public policies (deny-by-default).
--   B) Mini App uses the anon key + Supabase Auth (Telegram login via a
--      custom JWT). Then add per-user policies, e.g. users can SELECT/UPDATE
--      only the row where telegram_id = (auth.jwt() ->> 'telegram_id')::bigint.
-- Pattern A is the default for this project. The statements below only
-- enable RLS; add policies only if you switch to pattern B.
alter table public.settings enable row level security;
alter table public.users enable row level security;
alter table public.ad_events enable row level security;
alter table public.referrals enable row level security;
alter table public.withdrawals enable row level security;
alter table public.tasks enable row level security;
alter table public.task_completions enable row level security;
alter table public.checkins enable row level security;
alter table public.notices enable row level security;
alter table public.mission_claims enable row level security;
alter table public.offerwall_rewards enable row level security;
