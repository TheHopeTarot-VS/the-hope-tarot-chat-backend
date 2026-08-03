# CLAUDE.md

**Read [PROJECT_HANDOFF.md](PROJECT_HANDOFF.md) first** — it is the full architecture,
what's built, how to deploy, and what's currently broken. This file is only the
must-know summary.

## What this is
A WhatsApp lead funnel for *The Hope Tarot*: Shopify form → Vercel serverless backend →
Supabase → NVIDIA LLM generates a short tarot reading → AiSensy delivers it to the
visitor's WhatsApp. One submission = two WhatsApp messages (confirmation, then reading).
Not a chatbot.

## Critical gotchas (don't get caught by these)
- **Deploys are CLI, not Git.** `git push` deploys NOTHING. Ship with
  `node node_modules/vercel/dist/index.js --prod --yes`. Shopify ships with `shopify theme push`.
  Both CLIs are already authenticated on this machine.
- **Supabase DDL is manual** — schema/cron changes are pasted into the Supabase SQL Editor;
  the service key can't run DDL.
- **`READING_DELAY_MODE=instant` is currently ON** (testing). Remove the Vercel env var to
  restore the production 30–60 min reading delay.
- **"readings not arriving" is NOT a code bug right now.** Sends are accepted by AiSensy
  (`chat_events.meta.error = null`) but not delivered by WhatsApp — an AiSensy/Meta account
  issue (wallet balance / Meta messaging limit). See PROJECT_HANDOFF §13.1. `reading_status='sent'`
  means "AiSensy accepted", not "delivered".
- **Nothing is on GitHub yet** (see PROJECT_HANDOFF §13.3).

## Where things live
- `api/chat.js` — orchestration (validate → dedupe → safety → insert → respond → background work).
- `lib/reading.js` — the LLM prompt + generation (the product).
- `lib/dispatchReadings.js` / `api/dispatch-readings.js` — scheduled reading delivery (pg_cron every 5 min).
- `lib/aisensy.js` — WhatsApp sending. `lib/safety.js` — pre-LLM safety gate.
- `shopify-theme/sections/tht-tarot-reading.liquid` + `tht-home-chat-intake.liquid` — the intake UI.

## Guardrails
Do not change the 0–100 scoring logic (`lib/scoring*.js`) or rate limiting. WhatsApp template
variables must be single-line and non-empty. No unit tests — verify with `node --check` + live
Supabase queries.
