-- team_leads_changed_since: rows of public.team_leads that changed after a time
-- (2026-10-29). Used by /api/team-leads-sync, which feeds the team's Google
-- Sheet every minute. Only changed rows are sent, so the sheet stays live
-- without re-downloading all 12k+ leads (free-plan egress).
--
-- A lead row "changes" when the lead itself is updated (reading status,
-- suggestion sent, stars...), its reading is delivered, the suggestion buttons
-- are tapped, or its feedback / paid question row changes.
--
-- Security: callable only by service_role (the Vercel endpoint). The view and
-- this function hold customer phone numbers; never grant them to anon or
-- authenticated.

create index if not exists leads_updated_at_idx on public.leads (updated_at);

create index if not exists chat_events_team_sync_idx on public.chat_events (created_at)
  where event_name in ('whatsapp_reading_delivered', 'suggestion_reply_reviews_sent', 'suggestion_reply_no_matching_reviews');

create index if not exists paid_questions_updated_at_idx on public.paid_questions (updated_at);

create or replace function public.team_leads_changed_since(p_since timestamptz)
returns setof public.team_leads
language sql
stable
set search_path = public
as $$
  with changed as (
    select session_id from public.leads where updated_at > p_since
    union
    select session_id from public.chat_events
    where created_at > p_since
      and event_name in ('whatsapp_reading_delivered', 'suggestion_reply_reviews_sent', 'suggestion_reply_no_matching_reviews')
    union
    select lead_session_id from public.paid_questions
    where updated_at > p_since and lead_session_id is not null
  )
  select t.* from public.team_leads t
  where t.session_id in (select session_id from changed);
$$;

revoke all on function public.team_leads_changed_since(timestamptz) from public, anon, authenticated;
grant execute on function public.team_leads_changed_since(timestamptz) to service_role;
