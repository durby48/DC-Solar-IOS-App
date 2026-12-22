-- 2026-12-22 — Paid marketing dashboard (Devon): ad spend, impressions,
-- clicks and platform leads per platform / placement / campaign / day, from
-- the platform APIs (Meta now), a Google Ads script, CSV or manual entry.
-- Lead attribution (UTM / click ids) on leads. Read: owners, operators and
-- sales managers. Write: owners/operators from the app (manual rows); the
-- `ads-sync` edge function writes with the service role.
begin;

-- ---------------------------------------------------------------------------
-- Daily metrics, one row per platform + placement + account + campaign + day.
-- ---------------------------------------------------------------------------
create table if not exists public.ad_metrics_daily (
  id bigserial primary key,
  company text not null default 'dc-solar',
  platform text not null check (platform in ('meta', 'google_ads', 'linkedin', 'tiktok', 'nextdoor', 'yelp', 'other')),
  -- facebook / instagram / messenger / audience_network for Meta; search / display / youtube for Google; '' = all
  placement text not null default '',
  account_id text not null default '',
  campaign_id text not null default '',
  campaign_name text,
  day date not null,
  impressions bigint not null default 0 check (impressions >= 0),
  reach bigint check (reach is null or reach >= 0),
  clicks bigint not null default 0 check (clicks >= 0),
  link_clicks bigint check (link_clicks is null or link_clicks >= 0),
  spend numeric(12, 2) not null default 0 check (spend >= 0),
  platform_leads integer check (platform_leads is null or platform_leads >= 0),
  source text not null default 'manual' check (source in ('api', 'script', 'csv', 'manual')),
  note text,
  entered_by text,
  synced_at timestamptz not null default now(),
  constraint ad_metrics_daily_key unique (company, platform, placement, account_id, campaign_id, day)
);
create index if not exists ad_metrics_daily_day on public.ad_metrics_daily (company, day);

-- ---------------------------------------------------------------------------
-- One row per connected source: what was last synced and the last error.
-- ---------------------------------------------------------------------------
create table if not exists public.ad_connections (
  company text not null default 'dc-solar',
  platform text not null,
  account_id text not null default '',
  display_name text,
  method text not null default 'api' check (method in ('api', 'script', 'manual')),
  status text not null default 'pending' check (status in ('pending', 'ok', 'error')),
  last_synced_at timestamptz,
  last_error text,
  last_rows integer,
  primary key (company, platform, account_id)
);

-- ---------------------------------------------------------------------------
-- Sync ticks: cron inserts a row, a trigger POSTs its id to `ads-sync`, the
-- function claims the row once (< 1 h old) and runs it. No secret in SQL, and
-- a caller can only replay a fresh tick, never choose what runs.
-- ---------------------------------------------------------------------------
create table if not exists public.ad_sync_ticks (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  days integer not null default 3 check (days between 1 and 400),
  claimed_at timestamptz,
  result jsonb
);

create or replace function public.ad_sync_tick_post()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform net.http_post(
    url := 'https://kjamxfezsathrsbztiln.supabase.co/functions/v1/ads-sync',
    body := jsonb_build_object('tickId', new.id),
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 5000
  );
  return new;
exception when others then
  return new; -- never block the insert
end $$;

drop trigger if exists ad_sync_ticks_post on public.ad_sync_ticks;
create trigger ad_sync_ticks_post after insert on public.ad_sync_ticks
  for each row execute function public.ad_sync_tick_post();

-- ---------------------------------------------------------------------------
-- Lead attribution: utm_source / utm_medium / utm_campaign / utm_content /
-- utm_term / gclid / fbclid / landing_page / referrer, as the website saw it.
-- ---------------------------------------------------------------------------
alter table public.leads add column if not exists attribution jsonb;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
create or replace function public.can_see_marketing(comp text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_company_admin(comp) or public.is_sales_manager(comp)
$$;
revoke all on function public.can_see_marketing(text) from public;
grant execute on function public.can_see_marketing(text) to authenticated;

alter table public.ad_metrics_daily enable row level security;
alter table public.ad_connections enable row level security;
alter table public.ad_sync_ticks enable row level security;

drop policy if exists ad_metrics_read on public.ad_metrics_daily;
create policy ad_metrics_read on public.ad_metrics_daily for select to authenticated
  using (public.can_see_marketing(company));
drop policy if exists ad_metrics_admin_insert on public.ad_metrics_daily;
create policy ad_metrics_admin_insert on public.ad_metrics_daily for insert to authenticated
  with check (public.is_company_admin(company) and source in ('manual', 'csv'));
drop policy if exists ad_metrics_admin_update on public.ad_metrics_daily;
create policy ad_metrics_admin_update on public.ad_metrics_daily for update to authenticated
  using (public.is_company_admin(company) and source in ('manual', 'csv'))
  with check (public.is_company_admin(company) and source in ('manual', 'csv'));
drop policy if exists ad_metrics_admin_delete on public.ad_metrics_daily;
create policy ad_metrics_admin_delete on public.ad_metrics_daily for delete to authenticated
  using (public.is_company_admin(company) and source in ('manual', 'csv'));

drop policy if exists ad_connections_read on public.ad_connections;
create policy ad_connections_read on public.ad_connections for select to authenticated
  using (public.can_see_marketing(company));

revoke all on public.ad_sync_ticks from anon, authenticated;
grant select, insert, update, delete on public.ad_metrics_daily to authenticated;
grant usage on sequence public.ad_metrics_daily_id_seq to authenticated;
grant select on public.ad_connections to authenticated;

-- ---------------------------------------------------------------------------
-- Schedule: Meta every 3 hours (last 3 days), a 30-day refresh nightly.
-- ---------------------------------------------------------------------------
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('ads-sync-3h', 'ads-sync-nightly');
  perform cron.schedule('ads-sync-3h', '17 */3 * * *', $c$insert into public.ad_sync_ticks (days) values (3)$c$);
  perform cron.schedule('ads-sync-nightly', '47 8 * * *', $c$insert into public.ad_sync_ticks (days) values (30); delete from public.ad_sync_ticks where created_at < now() - interval '30 days'$c$);
end $$;

commit;
