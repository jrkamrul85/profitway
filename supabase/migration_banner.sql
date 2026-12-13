alter table public.settings add column if not exists banner_enabled boolean not null default false;
alter table public.settings add column if not exists banner_code text not null default '';
