-- ProfitWay — per-event country tracking (2026-12-14)
-- Country at CREDIT time on every reward/ledger row, not just users.country
-- (last visit). country_source: 'event' = resolved from the credit request IP,
-- 'user_fallback' = copied from users.country (backfill / admin actions),
-- 'unknown' = could not resolve. Lets admin fine/refund per country later.
alter table public.ad_events        add column if not exists country text;
alter table public.ad_events        add column if not exists country_source text;
alter table public.transactions     add column if not exists country text;
alter table public.transactions     add column if not exists country_source text;
alter table public.checkins         add column if not exists country text;
alter table public.checkins         add column if not exists country_source text;
alter table public.mission_claims   add column if not exists country text;
alter table public.mission_claims   add column if not exists country_source text;
alter table public.task_completions add column if not exists country text;
alter table public.task_completions add column if not exists country_source text;
alter table public.offerwall_rewards add column if not exists country text;
alter table public.offerwall_rewards add column if not exists country_source text;
alter table public.withdrawals      add column if not exists country text;
alter table public.withdrawals      add column if not exists country_source text;

create index if not exists idx_ad_events_country on public.ad_events(country, created_at desc);
create index if not exists idx_transactions_country on public.transactions(country, created_at desc);

-- Backfill old rows from the user's stored country, marked as fallback
-- (approximate: it is their last-known country, not the event-time one).
update public.ad_events e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
update public.transactions e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
update public.checkins e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
update public.mission_claims e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
update public.task_completions e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
update public.offerwall_rewards e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
update public.withdrawals e set country = u.country, country_source = 'user_fallback'
  from public.users u where u.telegram_id = e.telegram_id and e.country is null and u.country is not null;
