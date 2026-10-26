-- ============================================================================
-- The Hope Tarot — paid follow-up questions (reference/PAID_FOLLOWUP_WORKFLOW.md)
--
-- ADDITIVE ONLY. Adds two tables. Nothing existing is altered, and nothing
-- reads these tables until PAID_FOLLOWUP_ENABLED=true is set in Vercel.
--
--   paid_questions   one row per paid follow-up order (question -> payment ->
--                    answer). The single source of truth for the workflow.
--   payment_events   every verified Razorpay webhook, de-duplicated by its
--                    event id. Audit trail + idempotency.
--
-- RLS on, no policies, no anon/authenticated grants (same model as the other
-- tables). Only the backend service-role key can read or write.
--
-- APPLY MANUALLY in the Supabase SQL editor (the service-role key cannot run
-- DDL). Safe to re-run.
--
-- ROLLBACK (only before any real payment is stored; export the rows first):
--   drop table if exists public.payment_events;
--   drop table if exists public.paid_questions;
-- ============================================================================

create table if not exists public.paid_questions (
  id               uuid primary key default gen_random_uuid(),
  -- Unguessable token used in https://api.thehopetarot.in/pay/<token>.
  token            text not null unique default replace(gen_random_uuid()::text, '-', ''),
  phone            text not null,
  phone_tail       text not null,
  -- The free-reading lead this follow-up belongs to (context source).
  lead_session_id  text references public.leads (session_id) on delete set null,
  -- Previous paid question in the same thread, for multi-question context.
  parent_id        uuid references public.paid_questions (id) on delete set null,
  entry            text not null check (entry in ('organic_repeat', 'campaign_hot', 'upsell', 'manual')),
  status           text not null default 'offered' check (status in (
                     'offered',            -- T1 offer sent, waiting for the button
                     'awaiting_question',  -- tapped yes, T2 sent
                     'collecting',         -- question bubbles arriving (debounce)
                     'awaiting_payment',   -- question accepted, payment link sent
                     'paid',               -- verified payment, answer queued
                     'generating',         -- answer being written
                     'delivered',          -- answer sent on WhatsApp
                     'rejected',           -- question refused before payment
                     'expired',            -- link expired unpaid / offer timed out
                     'cancelled',          -- person said no
                     'failed',             -- paid but answer could not be produced
                     'refunded')),
  question         text,
  question_updated_at timestamptz,
  concern          text,
  language         text,
  amount_paise     integer not null check (amount_paise > 0),
  currency         text not null default 'INR',
  plink_id         text unique,             -- Razorpay payment link id (plink_...)
  plink_url        text,                    -- Razorpay short_url
  plink_expires_at timestamptz,
  payment_id       text unique,             -- Razorpay payment id (pay_...)
  paid_at          timestamptz,
  paid_amount_paise integer,
  refund_id        text,
  refunded_at      timestamptz,
  cards            jsonb,
  reading          text,
  delivered_at     timestamptz,
  msg_ids          jsonb not null default '{}'::jsonb,   -- template -> AiSensy msg id
  attempts         integer not null default 0,
  last_error       text,
  reminder_sent_at timestamptz,
  reconciled_at    timestamptz,             -- last Razorpay status poll (cron backup)
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- At most one OPEN order per phone number. A second tap or a duplicate webhook
-- cannot create a parallel order or a second payment link.
create unique index if not exists paid_questions_one_open_per_phone
  on public.paid_questions (phone_tail)
  where status in ('offered', 'awaiting_question', 'collecting', 'awaiting_payment', 'paid', 'generating');

create index if not exists paid_questions_status_idx on public.paid_questions (status, updated_at);
create index if not exists paid_questions_lead_idx on public.paid_questions (lead_session_id);

alter table public.paid_questions enable row level security;
alter table public.paid_questions force row level security;
revoke all on public.paid_questions from anon, authenticated;

create table if not exists public.payment_events (
  event_id     text primary key,            -- x-razorpay-event-id header
  event        text not null,               -- payment_link.paid, refund.processed, ...
  order_id     uuid references public.paid_questions (id) on delete set null,
  plink_id     text,
  payment_id   text,
  amount_paise integer,
  result       text,                        -- applied / duplicate / unmatched / amount_mismatch / ignored
  payload      jsonb not null default '{}'::jsonb,   -- entity ids and amounts only, no card data
  created_at   timestamptz not null default now()
);

alter table public.payment_events enable row level security;
alter table public.payment_events force row level security;
revoke all on public.payment_events from anon, authenticated;

-- Verify:
--   select table_name from information_schema.tables
--   where table_schema = 'public' and table_name in ('paid_questions', 'payment_events');
--
-- Daily revenue (read-only):
--   select date_trunc('day', paid_at at time zone 'Asia/Kolkata') as day,
--          count(*) as orders, sum(paid_amount_paise) / 100.0 as revenue_inr
--   from public.paid_questions where paid_at is not null group by 1 order by 1 desc;
--
-- Funnel by entry (read-only):
--   select entry, status, count(*) from public.paid_questions group by 1, 2 order by 1, 2;
