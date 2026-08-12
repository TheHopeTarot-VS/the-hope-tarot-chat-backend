-- ─────────────────────────────────────────────────────────────────────────────
-- phone_otps
--
-- One row per phone number (last-10 digits) for the website's 4-digit WhatsApp
-- OTP verification (see lib/otp.js + api/otp-send.js + api/otp-verify.js).
-- Codes are stored ONLY as an HMAC hash, expire in 5 minutes, and are capped at
-- a few wrong attempts. On success a one-time verified_token is issued.
--
-- APPLY MANUALLY in the Supabase SQL editor — the service-role key cannot run DDL.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.phone_otps (
  id             uuid primary key default gen_random_uuid(),
  phone_tail     text not null,                 -- last 10 digits (upsert key)
  code_hash      text not null,                 -- HMAC-SHA256 of the code, never the code
  attempts       integer not null default 0,
  verified       boolean not null default false,
  verified_token text,
  expires_at     timestamptz not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- One live OTP per number — this is the upsert conflict target in lib/otp.js.
create unique index if not exists phone_otps_phone_tail_key
  on public.phone_otps (phone_tail);

-- Backend-only (service role bypasses RLS; anon has no access to codes/tokens).
alter table public.phone_otps enable row level security;
