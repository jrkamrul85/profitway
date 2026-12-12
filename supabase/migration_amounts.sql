-- ProfitWay migration 002: admin-editable money amounts (2026-12-12)
-- Run in Supabase SQL Editor. Safe to re-run. No data is deleted.
-- Until this runs, the server uses built-in defaults for these amounts
-- and admin saves of the new fields are reported as _migration_needed.

alter table public.settings
  add column if not exists web_visit_reward numeric(12,2) not null default 0.30,
  add column if not exists channel_task_reward numeric(12,2) not null default 1.00,
  add column if not exists checkin_rewards text not null default '0.5,0.5,0.5,1,1,1.5,2',
  add column if not exists withdraw_fee_percent numeric(5,2) not null default 0,
  add column if not exists withdraw_presets text not null default '100,200,500',
  add column if not exists web_visit_seconds integer not null default 60;

-- Referral commission is 5% of ৳0.06 = ৳0.003 per ad; 2-decimal columns
-- would round it to 0.00 forever. Widen to 4 decimals so it accumulates.
alter table public.users alter column balance type numeric(14,4);
alter table public.users alter column referral_earned type numeric(14,4);
alter table public.referrals alter column commission_earned type numeric(14,4);

-- Ad cooldown: user decision max 1 second between ads.
update public.settings set ad_cooldown_seconds = 1 where id = 1 and ad_cooldown_seconds > 1;

-- Correct default channel username.
update public.settings set channel_username = '@ProfitWayBDBot' where id = 1 and channel_username = '@ProfitWayBD';
