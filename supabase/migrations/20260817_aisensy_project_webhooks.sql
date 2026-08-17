-- AiSensy Project Webhook reliability and human-handoff state.
-- Safe to run more than once.

create table if not exists public.wa_webhook_events (
  notification_id text primary key,
  topic            text not null,
  message_id       text,
  phone_tail       text,
  delivery_attempt integer not null default 1,
  status           text not null default 'processing'
    check (status in ('processing', 'processed', 'failed')),
  result           jsonb not null default '{}'::jsonb,
  last_error       text,
  processed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists wa_webhook_events_topic_created_idx
  on public.wa_webhook_events (topic, created_at desc);

create index if not exists wa_webhook_events_message_idx
  on public.wa_webhook_events (message_id)
  where message_id is not null;

alter table public.wa_direct_sessions
  add column if not exists last_inbound_message_id text,
  add column if not exists repeat_notice_sent_at timestamptz,
  add column if not exists chat_state text not null default 'bot',
  add column if not exists intervened_at timestamptz,
  add column if not exists closed_at timestamptz;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'wa_direct_sessions_chat_state_check'
      and conrelid = 'public.wa_direct_sessions'::regclass
  ) then
    alter table public.wa_direct_sessions
      add constraint wa_direct_sessions_chat_state_check
      check (chat_state in ('bot', 'intervened', 'closed'));
  end if;
end $$;

alter table public.wa_webhook_events enable row level security;
revoke all on public.wa_webhook_events from anon, authenticated;
