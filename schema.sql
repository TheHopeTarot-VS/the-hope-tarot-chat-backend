-- ============================================================================
-- The Hope Tarot — Lead Capture Database Schema (v2)
-- Project: TheHopeTarot-database
--
-- Run this ONCE in Supabase → SQL Editor → New query → Run.
-- Safe to re-run: every statement uses IF NOT EXISTS / CREATE OR REPLACE.
--
-- SECURITY MODEL
--   RLS is ON for every table with NO permissive policies.
--   Only the Vercel backend (service_role key, bypasses RLS) can read/write.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ---------------------------------------------------------------------------
-- LEADS: One row per visitor/submission. Stores ALL user-submitted fields.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.leads (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id        TEXT NOT NULL UNIQUE,

  -- User-submitted contact details (written directly from form)
  full_name         TEXT,
  phone             TEXT,
  email             TEXT,
  dob               TEXT,
  place_of_birth    TEXT, -- Stores User's Current City / Place of Living
  time_of_birth     TEXT,

  -- Question and reading
  question          TEXT,
  card_1            TEXT,
  card_2            TEXT,
  card_3            TEXT,
  card_summary      TEXT,

  -- Lead scoring
  lead_score        INTEGER NOT NULL DEFAULT 0 CHECK (lead_score >= 0 AND lead_score <= 100),
  lead_status       TEXT    NOT NULL DEFAULT 'new' CHECK (lead_status IN ('new', 'cold', 'warm', 'hot')),
  service_interest  TEXT,

  -- AiSensy star routing + WhatsApp delivery (additive; see supabase/migrations/20260731_aisensy_stars.sql)
  star_rating       SMALLINT CHECK (star_rating IN (1, 2, 3)),
  star_matches      JSONB,
  whatsapp_sent     BOOLEAN NOT NULL DEFAULT false,
  whatsapp_msg_id   TEXT,
  reading_page_slug TEXT UNIQUE,

  -- Scheduled (delayed) reading delivery (see supabase/migrations/20260731_reading_scheduled_send.sql)
  reading_send_at   TIMESTAMPTZ,
  reading_status    TEXT NOT NULL DEFAULT 'pending' CHECK (reading_status IN ('pending', 'sending', 'sent', 'failed')),

  -- Source tracking
  source            TEXT,
  source_page       TEXT,
  page_type         TEXT,
  referrer_host     TEXT,
  utm_source        TEXT,
  utm_medium        TEXT,
  utm_campaign      TEXT,

  -- Counters
  message_count     INTEGER NOT NULL DEFAULT 0,
  visit_count       INTEGER NOT NULL DEFAULT 1,

  -- Timestamps
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- CHAT MESSAGES: Conversation transcript (user + assistant messages).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES public.leads (session_id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content      TEXT NOT NULL CHECK (char_length(content) <= 8000),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- CHAT EVENTS: Scoring-relevant interactions (button clicks, intents).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES public.leads (session_id) ON DELETE CASCADE,
  event_name   TEXT NOT NULL,
  points       INTEGER NOT NULL DEFAULT 0,
  meta         JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- RATE LIMITING: Atomic fixed-window buckets.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_rate_limit (
  bucket_key    TEXT PRIMARY KEY,
  hits          INTEGER NOT NULL DEFAULT 0,
  window_start  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- INDEXES
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS leads_status_idx     ON public.leads (lead_status);
CREATE INDEX IF NOT EXISTS leads_score_idx      ON public.leads (lead_score DESC);
CREATE INDEX IF NOT EXISTS leads_created_idx    ON public.leads (created_at DESC);
CREATE INDEX IF NOT EXISTS leads_phone_idx      ON public.leads (phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_hot_idx        ON public.leads (updated_at DESC) WHERE lead_status = 'hot';

CREATE INDEX IF NOT EXISTS chat_messages_session_idx ON public.chat_messages (session_id, created_at);
CREATE INDEX IF NOT EXISTS chat_events_session_idx   ON public.chat_events (session_id, created_at);
CREATE INDEX IF NOT EXISTS chat_events_name_idx      ON public.chat_events (event_name);

-- ---------------------------------------------------------------------------
-- TRIGGER: Auto-update updated_at on row changes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tht_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS leads_touch ON public.leads;
CREATE TRIGGER leads_touch
  BEFORE UPDATE ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.tht_touch_updated_at();

-- ---------------------------------------------------------------------------
-- FUNCTION: Atomic fixed-window rate limiter.
-- Returns TRUE when the caller is ALLOWED, FALSE when limit is exceeded.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tht_rate_limit_hit(
  p_key             TEXT,
  p_window_seconds  INTEGER,
  p_max_hits        INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hits INTEGER;
BEGIN
  INSERT INTO public.chat_rate_limit AS r (bucket_key, hits, window_start)
  VALUES (p_key, 1, now())
  ON CONFLICT (bucket_key) DO UPDATE
    SET hits = CASE
                 WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN 1
                 ELSE r.hits + 1
               END,
        window_start = CASE
                 WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN now()
                 ELSE r.window_start
               END
  RETURNING r.hits INTO v_hits;

  RETURN v_hits <= p_max_hits;
END;
$$;

-- Housekeeping
CREATE OR REPLACE FUNCTION public.tht_prune_rate_limit()
RETURNS VOID
LANGUAGE sql
AS $$
  DELETE FROM public.chat_rate_limit WHERE window_start < now() - interval '1 day';
$$;

-- ---------------------------------------------------------------------------
-- ROW LEVEL SECURITY
-- ---------------------------------------------------------------------------
ALTER TABLE public.leads             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_events       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_rate_limit   ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.leads             FORCE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages     FORCE ROW LEVEL SECURITY;
ALTER TABLE public.chat_events       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.chat_rate_limit   FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.leads             FROM anon, authenticated;
REVOKE ALL ON public.chat_messages     FROM anon, authenticated;
REVOKE ALL ON public.chat_events       FROM anon, authenticated;
REVOKE ALL ON public.chat_rate_limit   FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.tht_rate_limit_hit(TEXT, INTEGER, INTEGER) FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- CONVENIENCE VIEWS
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.all_leads AS
  SELECT
    session_id, full_name, phone, email, dob,
    place_of_birth, time_of_birth, question,
    card_1, card_2, card_3, card_summary,
    lead_score, lead_status, service_interest,
    source, source_page, message_count,
    created_at, updated_at
  FROM public.leads
  ORDER BY created_at DESC;

CREATE OR REPLACE VIEW public.hot_leads AS
  SELECT
    session_id, full_name, phone, email, question,
    card_summary, lead_score, lead_status, source,
    created_at, updated_at
  FROM public.leads
  WHERE lead_status IN ('warm', 'hot')
  ORDER BY lead_score DESC, updated_at DESC;

REVOKE ALL ON public.all_leads FROM anon, authenticated;
REVOKE ALL ON public.hot_leads FROM anon, authenticated;
