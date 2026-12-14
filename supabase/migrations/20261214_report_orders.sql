-- ============================================================================
-- Paid reports: orders, generated sections and delivery state.
-- Run once in Supabase -> SQL Editor. Safe to run again.
-- ============================================================================

create table if not exists public.report_orders (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- what was bought
  report_type     text not null,
  report_title    text,
  amount_paise    integer,

  -- buyer
  full_name       text,
  phone           text not null,
  email           text,
  dob             date,
  birth_time      text,
  birth_place     text,
  language        text default 'English',
  inputs          jsonb not null default '{}'::jsonb,

  -- payment
  payment_status      text not null default 'pending',
  razorpay_order_id   text,
  razorpay_payment_id text,
  paid_at             timestamptz,

  -- report and delivery
  report_status   text not null default 'waiting',
  facts           text,
  sections        jsonb not null default '[]'::jsonb,
  pdf_path        text,
  wa_sent_at      timestamptz,
  wa_message_id   text,
  attempts        integer not null default 0,
  last_error      text,
  gen_lease_until timestamptz,

  client_token    text unique
);

-- If an earlier version of this table was created, add the newer columns.
alter table public.report_orders add column if not exists facts text;
alter table public.report_orders add column if not exists sections jsonb not null default '[]'::jsonb;
alter table public.report_orders add column if not exists gen_lease_until timestamptz;
alter table public.report_orders add column if not exists wa_message_id text;

create index if not exists report_orders_work_idx
  on public.report_orders (payment_status, report_status, paid_at);
create index if not exists report_orders_phone_idx on public.report_orders (phone);
create unique index if not exists report_orders_payment_uidx
  on public.report_orders (razorpay_payment_id) where razorpay_payment_id is not null;
create unique index if not exists report_orders_rzp_order_uidx
  on public.report_orders (razorpay_order_id) where razorpay_order_id is not null;

alter table public.report_orders enable row level security;
-- No policies on purpose: only the backend (service role key) can read or write.

-- Private bucket for the PDFs (the backend hands out short-lived signed links).
insert into storage.buckets (id, name, public)
values ('reports', 'reports', false)
on conflict (id) do nothing;

-- ============================================================================
-- Delivery cron: every minute, calls the report tick.
-- Uses the same Vault secret (cron_secret) as the reading dispatcher.
-- Replace the URL's host if your backend answers on another domain.
-- ============================================================================
select cron.unschedule('tick-report-orders')
where exists (select 1 from cron.job where jobname = 'tick-report-orders');

select cron.schedule(
  'tick-report-orders',
  '* * * * *',
  $job$
    select net.http_get(
      url     := 'https://api.thehopetarot.in/api/report?route=tick',
      headers := jsonb_build_object(
        'Authorization',
        'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
      ),
      timeout_milliseconds := 58000
    );
  $job$
);
