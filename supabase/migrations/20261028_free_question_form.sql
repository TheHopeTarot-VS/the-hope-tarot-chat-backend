-- free_question_form (AiSensy API campaign) goes to a brand-new WhatsApp contact
-- once, ever. The send is claimed by flipping this column from NULL, and
-- wa_direct_sessions has one row per phone (unique phone_tail), so it can never
-- repeat for a number. Additive and nullable: existing rows are untouched.
alter table public.wa_direct_sessions add column if not exists form_sent_at timestamptz;
