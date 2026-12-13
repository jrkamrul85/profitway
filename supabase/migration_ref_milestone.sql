alter table public.settings add column if not exists ref_milestone_enabled boolean not null default true;
alter table public.settings add column if not exists ref_tier1_count int not null default 10;
alter table public.settings add column if not exists ref_tier1_bonus numeric not null default 20;
alter table public.settings add column if not exists ref_tier2_count int not null default 20;
alter table public.settings add column if not exists ref_tier2_bonus numeric not null default 50;
alter table public.settings add column if not exists ref_tier3_count int not null default 50;
alter table public.settings add column if not exists ref_tier3_bonus numeric not null default 200;
create table if not exists public.referral_milestone_claims (
  id bigint generated always as identity primary key,
  telegram_id bigint not null,
  tier int not null,
  verified_count int not null,
  amount numeric not null,
  created_at timestamptz not null default now(),
  unique (telegram_id, tier)
);
alter table public.referral_milestone_claims enable row level security;
