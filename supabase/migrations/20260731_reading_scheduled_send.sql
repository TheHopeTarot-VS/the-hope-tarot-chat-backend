-- ============================================================================
-- The Hope Tarot — scheduled (delayed) reading delivery
--
-- The confirmation WhatsApp goes out instantly, but the READING is sent later —
-- on a 30-min–6-hr timer that matches the queue time shown on the website — by
-- the api/dispatch-readings.js cron endpoint. These columns drive that queue.
--
-- Run ONCE in Supabase → SQL Editor. Idempotent — safe to re-run.
-- ============================================================================

ALTER TABLE public.leads
  -- When the reading becomes due to send (NULL = not scheduled yet).
  ADD COLUMN IF NOT EXISTS reading_send_at TIMESTAMPTZ,
  -- Dispatch state machine for the reading message.
  ADD COLUMN IF NOT EXISTS reading_status  TEXT NOT NULL DEFAULT 'pending'
    CHECK (reading_status IN ('pending', 'sending', 'sent', 'failed'));

-- The dispatcher polls for rows that are due: index them.
CREATE INDEX IF NOT EXISTS leads_reading_due_idx
  ON public.leads (reading_send_at)
  WHERE reading_status = 'pending';
