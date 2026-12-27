-- ProfitWay maintenance + regular work window (Kamrul, 2026-12-27).
-- Regular system: every day 10:00-18:00 Asia/Dhaka work OPEN for
-- everyone; outside that FULL maintenance for all (BD/VPN/any IP).
-- The server enforces the window in code even before this migration;
-- running it makes manual maintenance + extension override persist.
alter table public.settings add column if not exists maintenance_mode boolean not null default false;
alter table public.settings add column if not exists maintenance_message text not null default '';
alter table public.settings add column if not exists work_override_until timestamptz;
update public.settings
set maintenance_message = '🛠️ ProfitWay এখন Maintenance Mode-এ আছে। সকাল ১০টা থেকে সন্ধ্যা ৬টা পর্যন্ত কাজ চালু থাকে — এই সময়ের বাইরে সবার জন্য কাজ বন্ধ। আপনার ব্যালেন্স ও হিসাব সম্পূর্ণ নিরাপদ আছে। সকাল ১০টায় আবার কাজ চালু হবে ইনশাআল্লাহ। ধৈর্য ধরার জন্য ধন্যবাদ।'
where id = 1;
