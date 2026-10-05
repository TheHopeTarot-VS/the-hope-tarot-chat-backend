-- ============================================================================
-- The Hope Tarot — marketing outbox for the cam-remarketing service
--
-- ADDITIVE ONLY. Adds one table and AFTER triggers that note marketing-relevant
-- changes as they happen. The remarketing service READS these rows through
-- api/marketing-feed.js; it never writes to this database.
--
-- SAFETY
--   * Every trigger body is wrapped in an exception handler: if writing the
--     outbox row fails for any reason, the original lead / event / session
--     write still succeeds (a WARNING is logged instead).
--   * Rows hold ids and changed values only: no question text, no DOB, no
--     reading text.
--   * RLS on, no policies, no anon/authenticated grants (same model as the
--     other tables). Only the backend service-role key can read it.
--
-- APPLY MANUALLY in the Supabase SQL editor (the service-role key cannot run
-- DDL). Rehearse on a scratch database first. Safe to re-run.
--
-- ROLLBACK (instant, run in the SQL editor):
--   drop trigger if exists mkt_outbox_leads on public.leads;
--   drop trigger if exists mkt_outbox_chat_events on public.chat_events;
--   drop trigger if exists mkt_outbox_wa_sessions on public.wa_direct_sessions;
--   select cron.unschedule('purge-marketing-outbox');
--   -- optional, after the service no longer needs the history:
--   -- drop table if exists public.marketing_outbox;
-- ============================================================================

create table if not exists public.marketing_outbox (
  id          bigint generated always as identity primary key,
  event_type  text not null,
  session_id  text,                       -- leads.session_id when known
  phone       text,                       -- for events without a lead row
  meta        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

alter table public.marketing_outbox enable row level security;
alter table public.marketing_outbox force row level security;
revoke all on public.marketing_outbox from anon, authenticated;

-- ---------------------------------------------------------------------------
-- leads: created, contact details changed, concern changed, reading status
-- ---------------------------------------------------------------------------
create or replace function public.mkt_outbox_leads()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'INSERT' then
      insert into public.marketing_outbox (event_type, session_id, phone)
      values ('lead.created', new.session_id, new.phone);
    else
      if new.phone is distinct from old.phone or new.full_name is distinct from old.full_name then
        insert into public.marketing_outbox (event_type, session_id, phone)
        values ('lead.updated', new.session_id, new.phone);
      end if;
      if (new.star_matches ->> 'selected_concern') is distinct from (old.star_matches ->> 'selected_concern') then
        insert into public.marketing_outbox (event_type, session_id, phone, meta)
        values ('concern.updated', new.session_id, new.phone,
                jsonb_build_object('concern', new.star_matches ->> 'selected_concern'));
      end if;
      if new.reading_status is distinct from old.reading_status then
        insert into public.marketing_outbox (event_type, session_id, phone, meta)
        values ('reading.status_changed', new.session_id, new.phone,
                jsonb_build_object('reading_status', new.reading_status));
      end if;
    end if;
  exception when others then
    raise warning 'marketing_outbox (leads) skipped: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists mkt_outbox_leads on public.leads;
create trigger mkt_outbox_leads
  after insert or update on public.leads
  for each row execute function public.mkt_outbox_leads();

-- ---------------------------------------------------------------------------
-- chat_events: delivery statuses, agent handoff, safety blocks, opt-outs
-- ---------------------------------------------------------------------------
create or replace function public.mkt_outbox_chat_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_meta jsonb := '{}'::jsonb;
begin
  begin
    if new.event_name like 'whatsapp\_status\_%' then
      v_type := 'message.status';
      v_meta := jsonb_build_object(
        'status',   upper(substr(new.event_name, length('whatsapp_status_') + 1)),
        'campaign', new.meta ->> 'campaign',
        'msg_id',   new.meta ->> 'msg_id');
    elsif new.event_name = 'aisensy_chat_intervened' then
      v_type := 'agent.intervened';
    elsif new.event_name = 'aisensy_chat_closed' then
      v_type := 'agent.closed';
    elsif new.event_name = 'safety_blocked' then
      v_type := 'lead.safety_blocked';
    elsif new.event_name = 'marketing_opted_out' then
      v_type := 'marketing.opted_out';
    elsif new.event_name = 'marketing_reply' then
      v_type := 'marketing.reply';
    end if;

    if v_type is not null then
      insert into public.marketing_outbox (event_type, session_id, meta)
      values (v_type, new.session_id, v_meta);
    end if;
  exception when others then
    raise warning 'marketing_outbox (chat_events) skipped: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists mkt_outbox_chat_events on public.chat_events;
create trigger mkt_outbox_chat_events
  after insert on public.chat_events
  for each row execute function public.mkt_outbox_chat_events();

-- ---------------------------------------------------------------------------
-- wa_direct_sessions: human handoff for numbers that may have no lead row
-- ---------------------------------------------------------------------------
create or replace function public.mkt_outbox_wa_sessions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if new.chat_state is distinct from old.chat_state and new.chat_state in ('intervened', 'closed') then
      insert into public.marketing_outbox (event_type, session_id, phone)
      values (case new.chat_state when 'intervened' then 'agent.intervened' else 'agent.closed' end,
              new.lead_session_id, new.phone);
    end if;
  exception when others then
    raise warning 'marketing_outbox (wa_direct_sessions) skipped: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists mkt_outbox_wa_sessions on public.wa_direct_sessions;
create trigger mkt_outbox_wa_sessions
  after update on public.wa_direct_sessions
  for each row execute function public.mkt_outbox_wa_sessions();

revoke all on function public.mkt_outbox_leads() from public, anon, authenticated;
revoke all on function public.mkt_outbox_chat_events() from public, anon, authenticated;
revoke all on function public.mkt_outbox_wa_sessions() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Housekeeping: keep 30 days (the service pulls every minute).
-- ---------------------------------------------------------------------------
select cron.unschedule('purge-marketing-outbox')
where exists (select 1 from cron.job where jobname = 'purge-marketing-outbox');
select cron.schedule(
  'purge-marketing-outbox',
  '17 21 * * *',   -- 02:47 IST daily
  $job$ delete from public.marketing_outbox where created_at < now() - interval '30 days' $job$
);

-- VERIFY (run separately):
--   select tgname, tgrelid::regclass from pg_trigger where tgname like 'mkt_outbox_%';
--   select event_type, count(*) from public.marketing_outbox group by 1;
