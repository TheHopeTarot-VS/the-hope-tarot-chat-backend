-- ============================================================================
-- The Hope Tarot — funnel signals (lead monetization strategy, play P1)
--
-- ADDITIVE ONLY. Two nullable columns on wa_direct_sessions that keep the
-- first Click-to-WhatsApp ad referral (ctwa_clid, ad source id, headline) for a
-- phone number, including numbers that never became a lead.
--
-- All other P1 signals are ordinary chat_events rows and need no schema change:
--   reading_suggestion_reply, post_reading_reply, marketing_opted_out,
--   marketing_opted_in, marketing_preference
-- marketing_opted_out already flows to marketing_outbox through the existing
-- mkt_outbox_chat_events trigger (20261006_marketing_outbox.sql).
--
-- APPLY MANUALLY in the Supabase SQL editor (the service-role key cannot run
-- DDL). Safe to re-run. Until it is applied, lib/funnelSignals.js logs a
-- warning for referrals and keeps recording the chat_events signals.
--
-- ROLLBACK:
--   alter table public.wa_direct_sessions drop column if exists ad_referral;
--   alter table public.wa_direct_sessions drop column if exists ad_referral_at;
-- ============================================================================

alter table public.wa_direct_sessions add column if not exists ad_referral jsonb;
alter table public.wa_direct_sessions add column if not exists ad_referral_at timestamptz;

-- Verify:
--   select column_name from information_schema.columns
--   where table_name = 'wa_direct_sessions' and column_name like 'ad_referral%';

-- Read-only check queries once FUNNEL_SIGNALS_ENABLED=true:
--   select event_name, count(*) from public.chat_events
--   where event_name in ('reading_suggestion_reply','post_reading_reply','marketing_opted_out',
--                        'marketing_opted_in','marketing_preference')
--   group by 1 order by 2 desc;
--
--   select meta->>'intent' as intent, count(*) from public.chat_events
--   where event_name = 'post_reading_reply' group by 1 order by 2 desc;
--
--   select meta->>'choice' as choice, count(*) from public.chat_events
--   where event_name = 'reading_suggestion_reply' group by 1;
--
--   select count(*) filter (where ad_referral is not null) as with_referral, count(*) as sessions
--   from public.wa_direct_sessions where created_at > now() - interval '7 days';
