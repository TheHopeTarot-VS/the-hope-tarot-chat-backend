-- ============================================================================
-- The Hope Tarot — AiSensy star-routing + WhatsApp delivery columns
-- Ref: aisensy-integration-guide.md §2.3
--
-- Run ONCE in Supabase → SQL Editor → New query → Run.
-- Idempotent (IF NOT EXISTS on every column) so it is safe to re-run.
--
-- These columns are ADDITIVE. The existing lead_score / lead_status (0–100)
-- scoring is untouched; star_rating is a separate routing tag for AiSensy.
-- ============================================================================

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS star_rating       SMALLINT CHECK (star_rating IN (1, 2, 3)),
  ADD COLUMN IF NOT EXISTS star_matches      JSONB,          -- {"concern":true,"age":false,"city":true}
  ADD COLUMN IF NOT EXISTS whatsapp_sent     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_msg_id   TEXT,
  ADD COLUMN IF NOT EXISTS reading_page_slug TEXT UNIQUE;     -- e.g. abc123 → /pages/reading?r=abc123
