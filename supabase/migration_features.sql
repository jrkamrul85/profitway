-- ProfitWay — migration 001: new features + foreign-only country gate
-- Run AFTER schema.sql, in Supabase SQL Editor (Dashboard > SQL Editor).
-- Run once. All statements are IF NOT EXISTS / ON CONFLICT safe to re-run.
--
-- RULE CHANGE (2026-12-11, user): target users are FOREIGN ONLY by default.
-- No Bangladeshi users. VPN is ALLOWED — vpn_block must be OFF/false.
-- Admin toggle bd_allowed (default false/OFF): BD users blocked while OFF,
-- allowed when the admin turns it ON.
--
-- NEW FEATURES in this migration:
--   Daily Missions (3/day, server-verified from ad_events)
--   OfferWall rewards (idempotent per rewardId)
--   Levels are derived from users.total_ads — no new table needed.
--   Leaderboard is a query over ad_events — no new table needed.

-- ============ 1. SETTINGS — new columns ============
alter table public.settings
  add column if not exists bd_allowed boolean not null default false,
  add column if not exists missions_enabled boolean not null default true,
  add column if not exists mission_bonus_10 numeric(12,2) not null default 0.50,
  add column if not exists mission_bonus_50 numeric(12,2) not null default 1.00,
  add column if not exists mission_bonus_100 numeric(12,2) not null default 2.00,
  add column if not exists leaderboard_enabled boolean not null default true,
  add column if not exists leaderboard_prize_enabled boolean not null default false,
  add column if not exists leaderboard_prize_amount numeric(12,2) not null default 0,
  add column if not exists offerwall_enabled boolean not null default false,
  add column if not exists offerwall_project_id text not null default '',
  add column if not exists offerwall_max_reward numeric(12,2) not null default 5.00,
  add column if not exists levels_enabled boolean not null default true;

-- VPN is ALLOWED: force vpn_block OFF everywhere (old default was true).
alter table public.settings alter column vpn_block set default false;
update public.settings set vpn_block = false, bd_allowed = false where id = 1;

-- ============ 2. DAILY MISSIONS — one claim per user per mission per day ============
create table if not exists public.mission_claims (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  mission_key text not null,               -- 'm10' | 'm50' | 'm100'
  claim_date date not null,                -- UTC date of the claim
  reward numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  unique (telegram_id, mission_key, claim_date)
);
create index if not exists idx_mission_claims_user_day
  on public.mission_claims(telegram_id, claim_date desc);

-- ============ 3. OFFERWALL REWARDS — idempotent per Gigapub rewardId ============
create table if not exists public.offerwall_rewards (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  reward_id text not null unique,          -- Gigapub rewardId, credited once
  amount numeric(12,2) not null,           -- credited amount (capped server-side)
  provider text not null default 'gigapub',
  status text not null default 'credited',  -- credited | duplicate | rejected
  created_at timestamptz not null default now()
);
create index if not exists idx_offerwall_user
  on public.offerwall_rewards(telegram_id, created_at desc);

-- ============ 4. RLS (same pattern as schema.sql: server-only, deny-by-default) ============
alter table public.mission_claims enable row level security;
alter table public.offerwall_rewards enable row level security;

-- ============ 5. LEVELS — derived, no table ============
-- Level is computed from users.total_ads, server-side (bot/server/server.js):
--   Level 1: 0+ ads   | Level 2: 100+ | Level 3: 500+ | Level 4: 1500+ | Level 5: 5000+
-- Badge + name only. No extra payout by default.
