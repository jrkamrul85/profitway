-- ProfitWay audit fix 2026-12-28: atomic balance changes.
-- Run once in Supabase SQL editor (Kamrul approves). Changes NO data:
-- only creates/replaces a function + a partial index (if no duplicates).
-- server.js works before this runs (compare-and-swap fallback) and uses
-- this RPC automatically once it exists.

create or replace function public.pw_adjust_balance(
  p_telegram_id bigint,
  p_delta numeric,
  p_total_ads_delta int default 0,
  p_referral_delta numeric default 0,
  p_min_result numeric default null
) returns table (balance numeric, total_ads int, referral_earned numeric)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.users u
     set balance = u.balance + p_delta,
         total_ads = u.total_ads + coalesce(p_total_ads_delta, 0),
         referral_earned = u.referral_earned + coalesce(p_referral_delta, 0)
   where u.telegram_id = p_telegram_id
     and (p_min_result is null or u.balance + p_delta >= p_min_result)
  returning u.balance, u.total_ads, u.referral_earned;
end;
$$;

-- Only the server (service_role) may call it. Never anon/authenticated.
revoke all on function public.pw_adjust_balance(bigint, numeric, int, numeric, numeric) from public, anon, authenticated;
grant execute on function public.pw_adjust_balance(bigint, numeric, int, numeric, numeric) to service_role;

-- One-device-one-account: unique device binding where a device is set.
-- Skipped (with a notice) if duplicate device_id rows already exist, so
-- this migration can never fail halfway or touch user data.
do $$
begin
  if exists (
    select 1 from public.users
     where device_id is not null
     group by device_id having count(*) > 1
  ) then
    raise notice 'pw: duplicate device_id rows exist - unique index skipped, resolve manually';
  else
    create unique index if not exists idx_users_device_id_unique
      on public.users (device_id) where device_id is not null;
  end if;
end $$;
