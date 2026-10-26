-- ============================================================================
-- The Hope Tarot — post-reading feedback step for paid follow-up questions
--
-- ADDITIVE / WIDENING ONLY, on top of 20261023_paid_questions.sql:
--   * new entry 'post_reading_feedback' (feedback after the reading was READ)
--   * new statuses 'feedback_due' (read receipt seen, short delay running)
--     and 'feedback_sent' (feedback template sent, waiting for a button)
--   * columns due_at (when the feedback should go out) and feedback
--     ('full' | 'partial', the button the person tapped)
--   * the one-open-order-per-phone index now also covers the feedback states
--   * at most ONE feedback order per lead, ever (read receipts can repeat)
--
-- Nothing reads these until PAID_FOLLOWUP_ENABLED=true and the entry
-- 'post_reading_feedback' is listed in PAID_FOLLOWUP_ENTRIES.
--
-- APPLY MANUALLY in the Supabase SQL editor. Safe to re-run.
--
-- ROLLBACK (only while no feedback rows exist):
--   drop index if exists public.paid_questions_one_feedback_per_lead;
--   (then re-run the constraint/index section of 20261023_paid_questions.sql)
-- ============================================================================

alter table public.paid_questions add column if not exists due_at timestamptz;
alter table public.paid_questions add column if not exists feedback text
  check (feedback is null or feedback in ('full', 'partial'));

alter table public.paid_questions drop constraint if exists paid_questions_entry_check;
alter table public.paid_questions add constraint paid_questions_entry_check
  check (entry in ('organic_repeat', 'campaign_hot', 'upsell', 'manual', 'post_reading_feedback'));

alter table public.paid_questions drop constraint if exists paid_questions_status_check;
alter table public.paid_questions add constraint paid_questions_status_check
  check (status in (
    'feedback_due', 'feedback_sent',
    'offered', 'awaiting_question', 'collecting', 'awaiting_payment', 'paid', 'generating',
    'delivered', 'rejected', 'expired', 'cancelled', 'failed', 'refunded'));

drop index if exists public.paid_questions_one_open_per_phone;
create unique index paid_questions_one_open_per_phone
  on public.paid_questions (phone_tail)
  where status in ('feedback_due', 'feedback_sent', 'offered', 'awaiting_question', 'collecting',
                   'awaiting_payment', 'paid', 'generating');

create unique index if not exists paid_questions_one_feedback_per_lead
  on public.paid_questions (lead_session_id)
  where entry = 'post_reading_feedback';

create index if not exists paid_questions_due_idx on public.paid_questions (status, due_at);

-- Verify:
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'public.paid_questions'::regclass and contype = 'c';
