-- reading_suggestion waits until 24h after the LAST message sent to a chat. That
-- is looked up per phone in wa_webhook_events (outbound = topic message.created),
-- so index that lookup. Additive; no data change.
create index if not exists wa_webhook_events_created_phone_idx
  on public.wa_webhook_events (phone_tail, created_at desc)
  where topic = 'message.created';
