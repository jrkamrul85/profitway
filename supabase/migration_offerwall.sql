-- ProfitWay migration — OfferWall user share + amount-unit guard
-- (run AFTER schema.sql + migration_features.sql; safe to re-run).
-- DO NOT run live without Kamrul's approval. No data is deleted.
--
-- 1. settings gains the OfferWall user share % (default 40 — a starting
--    suggestion, admin-editable) and the amount-unit verification flag
--    (default false: no OfferWall credit until Kamrul confirms what unit
--    Gigapub reports rewardClaim.amount in).
-- 2. offerwall_rewards gains raw_amount + user_share_percent so every
--    credit keeps its audit trail (raw provider amount, share applied,
--    amount = credited ৳). Existing rows keep NULLs — history untouched.

alter table public.settings
  add column if not exists offerwall_user_share_percent numeric(5,2) not null default 40;
alter table public.settings
  add column if not exists offerwall_unit_verified boolean not null default false;

alter table public.offerwall_rewards
  add column if not exists raw_amount numeric(14,4);
alter table public.offerwall_rewards
  add column if not exists user_share_percent numeric(5,2);

-- 3. Manual approval (admin OfferWall section): conversions land as
--    status='pending' and credit only on admin Approve. Reject only marks
--    the row — rows are never deleted.
alter table public.settings
  add column if not exists offerwall_manual_approval boolean not null default true;
alter table public.offerwall_rewards
  add column if not exists description text;
