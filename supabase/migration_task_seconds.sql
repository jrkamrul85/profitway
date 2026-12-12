-- ProfitWay migration: per-task web visit timer (2026-12-12)
-- Run in Supabase SQL Editor. Safe to re-run. No data is deleted.
-- Each web_visit task carries its own timer seconds (admin edits per task).
alter table public.tasks
  add column if not exists visit_seconds integer not null default 60;
