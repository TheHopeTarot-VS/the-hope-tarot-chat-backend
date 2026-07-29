-- ============================================================================
-- The Hope Tarot — chatbot schema
-- Run once in Supabase → SQL Editor → New query → Run.
-- Safe to re-run: every statement is idempotent.
--
-- SECURITY MODEL
--   RLS is ON for every table and NO policy is created for anon/authenticated.
--   Under RLS, "no policy" means "deny all". The browser therefore cannot read
--   or write these tables even with the anon key. Only the Vercel backend, which
--   holds the service_role key (and bypasses RLS), can touch them.
-- ============================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- Sessions: one row per visitor conversation. Carries the lead record.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_sessions (
  id                uuid primary key default gen_random_uuid(),
  session_id        text not null unique,

  lead_score        integer not null default 0 check (lead_score >= 0 and lead_score <= 100),
  lead_status       text    not null default 'cold' check (lead_status in ('cold', 'warm', 'hot')),
  service_interest  text,

  source_page       text,
  page_type         text,
  referrer_host     text,
  utm_source        text,
  utm_medium        text,
  utm_campaign      text,

  -- Contact details are only ever written after explicit consent.
  consent_granted   boolean not null default false,
  consent_at        timestamptz,
  contact_name      text,
  contact_email     text,
  contact_phone     text,
  contact_dob       text,
  place_of_birth    text, -- Stores User's Current City / Place of Living
  time_of_birth     text,
  user_question     text,

  message_count     integer not null default 0,
  visit_count       integer not null default 1,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint chat_sessions_contact_requires_consent check (
    consent_granted = true
    or (contact_name is null and contact_email is null and contact_phone is null and contact_dob is null)
  )
);

-- ---------------------------------------------------------------------------
-- Messages: the conversation transcript.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_messages (
  id           bigint generated always as identity primary key,
  session_id   text not null references public.chat_sessions (session_id) on delete cascade,
  role         text not null check (role in ('user', 'assistant')),
  content      text not null check (char_length(content) <= 8000),
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Events: scoring-relevant interactions (button clicks, detected intents).
-- ---------------------------------------------------------------------------
create table if not exists public.chat_events (
  id           bigint generated always as identity primary key,
  session_id   text not null references public.chat_sessions (session_id) on delete cascade,
  event_name   text not null,
  points       integer not null default 0,
  meta         jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Rate limiting: atomic, survives serverless cold starts.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_rate_limit (
  bucket_key    text primary key,
  hits          integer not null default 0,
  window_start  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------
create index if not exists chat_sessions_status_idx     on public.chat_sessions (lead_status);
create index if not exists chat_sessions_score_idx      on public.chat_sessions (lead_score desc);
create index if not exists chat_sessions_created_idx    on public.chat_sessions (created_at desc);
create index if not exists chat_sessions_hot_idx        on public.chat_sessions (updated_at desc)
  where lead_status = 'hot';

create index if not exists chat_messages_session_idx    on public.chat_messages (session_id, created_at);
create index if not exists chat_events_session_idx      on public.chat_events (session_id, created_at);
create index if not exists chat_events_name_idx         on public.chat_events (event_name);

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function public.tht_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists chat_sessions_touch on public.chat_sessions;
create trigger chat_sessions_touch
  before update on public.chat_sessions
  for each row
  execute function public.tht_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Atomic fixed-window rate limiter.
-- Returns true when the caller is ALLOWED, false when the limit is exceeded.
-- ---------------------------------------------------------------------------
create or replace function public.tht_rate_limit_hit(
  p_key             text,
  p_window_seconds  integer,
  p_max_hits        integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hits integer;
begin
  insert into public.chat_rate_limit as r (bucket_key, hits, window_start)
  values (p_key, 1, now())
  on conflict (bucket_key) do update
    set hits = case
                 when r.window_start < now() - make_interval(secs => p_window_seconds) then 1
                 else r.hits + 1
               end,
        window_start = case
                 when r.window_start < now() - make_interval(secs => p_window_seconds) then now()
                 else r.window_start
               end
  returning r.hits into v_hits;

  return v_hits <= p_max_hits;
end;
$$;

-- Housekeeping: call from a scheduled job if you enable pg_cron.
create or replace function public.tht_prune_rate_limit()
returns void
language sql
as $$
  delete from public.chat_rate_limit where window_start < now() - interval '1 day';
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security — enabled with NO permissive policies, so every
-- non-service_role client is denied outright.
-- ---------------------------------------------------------------------------
alter table public.chat_sessions   enable row level security;
alter table public.chat_messages   enable row level security;
alter table public.chat_events     enable row level security;
alter table public.chat_rate_limit enable row level security;

alter table public.chat_sessions   force row level security;
alter table public.chat_messages   force row level security;
alter table public.chat_events     force row level security;
alter table public.chat_rate_limit force row level security;

-- Belt and braces: strip any default grants the anon/authenticated roles hold.
revoke all on public.chat_sessions   from anon, authenticated;
revoke all on public.chat_messages   from anon, authenticated;
revoke all on public.chat_events     from anon, authenticated;
revoke all on public.chat_rate_limit from anon, authenticated;
revoke all on function public.tht_rate_limit_hit(text, integer, integer) from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Convenience view for reading hot leads in the Supabase dashboard.
-- ---------------------------------------------------------------------------
create or replace view public.chat_hot_leads as
  select
    session_id,
    lead_score,
    lead_status,
    service_interest,
    source_page,
    utm_source,
    utm_campaign,
    contact_name,
    contact_email,
    contact_phone,
    message_count,
    created_at,
    updated_at
  from public.chat_sessions
  where lead_status in ('warm', 'hot')
  order by lead_score desc, updated_at desc;

revoke all on public.chat_hot_leads from anon, authenticated;
