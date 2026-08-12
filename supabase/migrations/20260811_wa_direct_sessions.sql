-- ─────────────────────────────────────────────────────────────────────────────
-- wa_direct_sessions
--
-- One row per phone number that contacts the business WhatsApp DIRECTLY (not
-- through the website). It tracks the direct-contact conversation state and the
-- details we parsed from the person's reply, and links to the `leads` row that
-- is created once we have enough info to generate a reading (the reading itself
-- is delivered by the SAME pipeline the website uses — see lib/waDirect.js).
--
-- Statuses:
--   awaiting_info — we've seen them (a greeting, or a reply missing name/question);
--                   AiSensy's native Welcome asks them for details. Nothing sent.
--   processed     — details parsed, lead created, thank-you + reading in flight.
--
-- APPLY MANUALLY in the Supabase SQL editor — the service-role key used by the
-- backend cannot run DDL. (See PROJECT_HANDOFF / CLAUDE.md.)
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.wa_direct_sessions (
  id                 uuid primary key default gen_random_uuid(),
  phone              text not null,
  phone_tail         text not null,                         -- last 10 digits, for matching
  status             text not null default 'awaiting_info', -- awaiting_info | processed
  raw_message        text,                                  -- the inbound reply we parsed
  extracted_name     text,
  extracted_dob      text,
  extracted_question text,
  lead_session_id    text,                                  -- leads.session_id once processed
  queue_number       integer,
  processed_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- One direct session per number — this is the upsert conflict target used by
-- lib/waDirect.js ( upsert(..., { onConflict: 'phone_tail' }) ).
create unique index if not exists wa_direct_sessions_phone_tail_key
  on public.wa_direct_sessions (phone_tail);

create index if not exists wa_direct_sessions_status_idx
  on public.wa_direct_sessions (status);

-- Lock the table to the backend only. The service-role key the backend uses
-- BYPASSES row-level security; enabling RLS with no policies means the public
-- anon key has no access to these personal details (name / DOB / phone / question).
alter table public.wa_direct_sessions enable row level security;
