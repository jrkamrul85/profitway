-- ProfitWay maintenance mode (Kamrul, 2026-12-22).
-- Run ONLY with Kamrul's approval. Until this runs, maintenance is ON
-- via the server code default (SETTINGS_DEFAULTS.maintenance_mode=true)
-- and the admin toggle does not persist.
alter table public.settings add column if not exists maintenance_mode boolean not null default false;
alter table public.settings add column if not exists maintenance_message text not null default '';
update public.settings
set maintenance_mode = true,
    maintenance_message = '🛠️ ProfitWay এখন Maintenance Mode-এ আছে। এই মুহূর্তে বটের কাজ সাময়িকভাবে বন্ধ রয়েছে। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে। কাজ আবার চালু হলে চ্যানেলে জানিয়ে দেওয়া হবে। ধৈর্য ধরার জন্য ধন্যবাদ।'
where id = 1;
insert into public.notices (title, body, active)
values ('🛠️ Maintenance Mode', '🛠️ ProfitWay এখন Maintenance Mode-এ আছে। এই মুহূর্তে বটের কাজ সাময়িকভাবে বন্ধ রয়েছে। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে। কাজ আবার চালু হলে চ্যানেলে জানিয়ে দেওয়া হবে। ধৈর্য ধরার জন্য ধন্যবাদ।', true);
