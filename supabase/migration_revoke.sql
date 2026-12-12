-- ProfitWay migration — channel leave-deduction (run AFTER schema.sql +
-- migration_features.sql). Run in Supabase SQL Editor. Safe to re-run.
--
-- 1. task_completions gains a status so a reward can be REVOKED when the
--    user leaves the channel after completing the join task.
-- 2. transactions is a simple append-only ledger for negative entries
--    (revokes) and any future server-side adjustments. The admin History
--    tab reads it (type 'revoke').

alter table public.task_completions
  add column if not exists status text not null default 'credited';
alter table public.task_completions
  add column if not exists revoked_at timestamptz;

create table if not exists public.transactions (
  id bigserial primary key,
  telegram_id bigint not null references public.users(telegram_id) on delete cascade,
  kind text not null,                            -- 'task_revoke' | 'adjustment' | ...
  amount numeric(12,2) not null,                -- negative for deductions
  label text,
  status text not null default 'credited',      -- 'revoked' for deductions
  ref_id bigint,                                 -- task_completions.task_id etc.
  created_at timestamptz not null default now()
);
create index if not exists idx_transactions_user
  on public.transactions(telegram_id, created_at desc);

-- Pattern A (same as schema.sql): RLS enabled, NO public policies —
-- deny-by-default. Only bot/server (service key) touches this table.
alter table public.transactions enable row level security;
