-- team_leads: one easy-to-read row per lead for the owner's team (2026-10-29).
-- A VIEW, not a copied table, so it is always live and never drifts.
-- Open it in Supabase -> Table Editor -> team_leads. Times are India time (IST).
--
-- Feedback columns:
--   suggestion_reply : the reading_suggestion_v2 buttons - "Yes, please",
--                      "Maybe later", "No reply", or "Not sent yet".
--   reading_feedback : the feedback message 1h after the reading - "Satisfied",
--                      "Partly satisfied", "No reply", or "Not sent".
--
-- Security: security_invoker, so table RLS still applies, and no API role can
-- read it (customer phone numbers). Only the dashboard / service role sees it.

create or replace view public.team_leads
with (security_invoker = true)
as
select
  (l.created_at at time zone 'Asia/Kolkata')                         as lead_created_ist,
  l.full_name                                                         as name,
  l.phone,
  l.dob,
  (l.lead_star_factors->>'age')::int                                  as age,
  nullif(trim(l.place_of_birth), '')                                  as city,
  l.question,
  l.star_matches->>'selected_concern'                                 as concern,
  l.lead_stars,
  case when (l.lead_star_factors->>'concern_match')::boolean then 'yes' else 'no' end as star_concern,
  case when (l.lead_star_factors->>'age_match')::boolean then 'yes' else 'no' end     as star_age,
  case l.lead_star_factors->>'city_match' when 'true' then 'yes' when 'false' then 'no' else null end as star_city,
  nullif(array_to_string(array(select jsonb_array_elements_text(coalesce(l.lead_star_factors->'keywords', '[]'::jsonb))), ', '), '') as star_keywords,
  l.star_rating                                                       as routing_star_rating,
  concat_ws(', ', l.card_1, l.card_2, l.card_3)                       as cards,
  l.reading_status,
  (l.reading_send_at at time zone 'Asia/Kolkata')                     as reading_due_ist,
  (rd.created_at at time zone 'Asia/Kolkata')                         as reading_sent_ist,
  case
    when fb.id is null then 'Not sent'
    when fb.feedback = 'full' then 'Satisfied'
    when fb.feedback = 'partial' then 'Partly satisfied'
    else 'No reply'
  end                                                                 as reading_feedback,
  (l.reading_suggestion_at at time zone 'Asia/Kolkata')               as suggestion_sent_ist,
  case
    when sr.button ilike 'yes%' then 'Yes, please'
    when sr.button ilike 'maybe%' then 'Maybe later'
    when sr.button is not null then sr.button
    when l.reading_suggestion_at is not null then 'No reply'
    else 'Not sent yet'
  end                                                                 as suggestion_reply,
  (sr.created_at at time zone 'Asia/Kolkata')                         as suggestion_reply_ist,
  pq.status                                                           as paid_question_status,
  pq.paid_amount_paise / 100.0                                        as paid_rupees,
  (pq.paid_at at time zone 'Asia/Kolkata')                            as paid_ist,
  l.source,
  l.utm_campaign,
  (l.updated_at at time zone 'Asia/Kolkata')                          as last_updated_ist,
  l.session_id
from public.leads l
left join lateral (
  select e.created_at from public.chat_events e
  where e.session_id = l.session_id and e.event_name = 'whatsapp_reading_delivered'
  order by e.created_at desc limit 1
) rd on true
left join lateral (
  select e.created_at, e.meta->>'button' as button from public.chat_events e
  where e.session_id = l.session_id
    and e.event_name in ('suggestion_reply_reviews_sent', 'suggestion_reply_no_matching_reviews')
  order by e.created_at desc limit 1
) sr on true
left join lateral (
  select q.id, q.feedback from public.paid_questions q
  where q.lead_session_id = l.session_id and q.entry = 'post_reading_feedback'
  limit 1
) fb on true
left join lateral (
  select q.status, q.paid_amount_paise, q.paid_at from public.paid_questions q
  where q.lead_session_id = l.session_id
  order by (q.paid_at is not null) desc, q.created_at desc limit 1
) pq on true;

comment on view public.team_leads is
  'One row per lead for the team: details, question, concern, lead stars, reading + feedback replies, paid question. Times in IST. Live view.';

revoke all on public.team_leads from anon, authenticated;
