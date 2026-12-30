-- ProfitWay admin-set work hours (Kamrul, 2026-12-30)
-- Run once in Supabase SQL Editor. Safe: adds two nullable columns,
-- touches no user/balance/history data. Default 10:00-18:00 keeps
-- current behaviour; setting both to NULL in Admin = 24-hour work.
alter table public.settings
  add column if not exists work_start_time text default '10:00',
  add column if not exists work_end_time   text default '18:00';
