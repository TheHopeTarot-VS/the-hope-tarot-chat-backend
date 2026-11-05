# Code Audit: 26 Oct 2026

**Scope:** backend code on `feat/marketing-feed` at commit `fb51e21`, plus the live database (index and size stats).

**Method:** import-graph scan for dead files and exports, the test suite, reading the main request paths, and Supabase table statistics.

**Status:** findings only. **Nothing has been fixed.**

Severity:
- **P1**: wrong customer-facing behaviour or a data or privacy risk. Fix first.
- **P2**: will hurt as volume grows, or a hidden landmine.
- **P3**: dead code, structure and clean-up.

---

## P1: bugs and risks

### 1. The paid follow-up flow ignores agent takeover
- **Where:** `lib/whatsappIncomingHandler.js:404` (`routePaidFollowup` runs before the agent-pause check at line 407). `lib/paidFollowup.js` `routeOpenOrder` / `handleTypedMessage` never check `agentActiveRecently`.
- **Effect:** while an agent is chatting with a customer who has an open paid order (feedback sent, offered, awaiting question, awaiting payment), every customer message is still classified by Haiku. It can trigger a payment-link message, a cancellation or a question replacement in the middle of the human conversation.
  - Only the feedback send, the organic entry and the reminder check for an agent.

### 2. Customer personal data is committed to the GitHub repo
- **Where:** `db-exports/` (13 tracked files: `leads.csv`, `all_leads.csv`, `hot_leads.csv`, `chat_messages.csv`, `chat_events.csv`, JSON backups from 5 and 9 Aug) and `reference/db/data capture ref/chat_messages_rows (4).csv`.
- **What they contain:** phone numbers, names, dates of birth and questions, in the repo history on GitHub (the repo is private).
- **Risk:** the DPDP Act, plus anyone who gets repo access sees the whole lead list. Removing the files in a new commit is not enough; they stay in history until it is rewritten.
- **Not pushed:** two newer backup folders (`db-exports/cleanup-removed-rows-13-10-2026/`, `db-exports/thehopetarot-db-backup-13-10-2026/`) are untracked and were deliberately left out of the push.

### 3. Personal data goes to a hard-coded Make.com webhook
- **Where:** `api/chat.js:328-351`.
- **What:** every website lead sends name, phone, date of birth, place of birth, time of birth and question to `https://hook.eu1.make.com/…`, a fallback URL hard-coded in source. It is used even when `MAKE_WEBHOOK_URL` is unset. There is no switch to turn it off.
- **Also:** the `fetch` is not awaited. Inside a serverless background task the request can be cut off when the function freezes, so the sheet can silently miss rows.

### 4. A double submit can give two free readings
- **Where:** `api/chat.js:124-187`.
- **What:** the code checks `findLeadByPhone`, then inserts the lead. There is no database constraint on the phone number. Two submissions from the same number within a second (double tap, two tabs) both pass the check and both get a free reading. The check also deliberately fails open when the database lookup errors.

### 5. The "reading failed" status handler relies on stale campaign names
- **Where:** `lib/whatsappIncomingHandler.js:484-492`.
- **What:** a FAILED delivery status only marks the reading failed when the campaign name matches `AISENSY_CAMPAIGN_NAME_READING_READY`, whose fallback is `reading_ready_v7` (and `v5`). The live reading template is `reading_ready_v12`.
- **Risk:** if that environment variable is ever missing, failed readings are no longer recorded as failed. It currently works only because the variable is set.

---

## P2: will hurt as volume grows

### 6. Phone lookups can't use an index
- **Where:** `.like('phone', '%<last10>')` in 8 places: `whatsappIncomingHandler.js:133,240`, `api/whatsapp-incoming.js:100`, `paidFollowup.js:215`, `funnelSignals.js:125,206`, `readingSuggestion.js:104,286`.
- **What:** a leading-`%` LIKE cannot use `leads_phone_idx`, so every lookup scans the whole `leads` table.
- **Evidence:** live stats show **126,422 sequential scans** on `leads`. It runs on every inbound message and on every delivery-status webhook (about 3 per message sent).
- **Note:** `paid_questions` and `wa_direct_sessions` already use a `phone_tail` column. `leads` doesn't have one.

### 7. The database is growing towards the 500 MB free-plan limit
Live sizes: `chat_events` 129 MB (307k rows), `wa_webhook_events` 49 MB (57k rows), `marketing_outbox` 21 MB (97k rows).

- **chat_events:**
  - `aisensy_message_created` is stored for every API/SYSTEM/ASSISTANT message (about 2,000 in 2 days).
  - `whatsapp_status_sent`, `delivered` and `read` are each stored for every outbound message.
- **wa_webhook_events:** the de-duplication table is never pruned.

### 8. Status webhooks do several queries each
- **Where:** `findLeadForStatus` (`whatsappIncomingHandler.js:140`).
- **What:** one query per message ID, then the full-scan LIKE fallback from #6. Paid-flow templates have no lead message ID, so they always take the slow path. About 3 status webhooks per sent message.

### 9. Code defaults don't match production settings
- **Where:** `lib/paidFollowup.js` `config()`.
- **What:**
  - `PAID_FOLLOWUP_LINK_HOURS` defaults to 24, but production uses 168.
  - `PAID_FOLLOWUP_REISSUE_EXPIRED` defaults to `true`, but production uses `false`.
  - `ANSWER_SLA_MINUTES` is 120 with an automatic refund.
- **Risk:** a lost environment variable silently changes link expiry, re-issues expired links, or refunds money.

### 10. The core pipelines have no working tests
- **Pipeline test files fail to load:** `tests/agent-handoff.test.js`, `tests/direct-whatsapp-pipeline.test.js` and `tests/website-pipeline.test.js`. Their AiSensy mock is missing `sendWhatsAppTemplate` and `alreadyAskedEnabled`. So the website flow, the direct-WhatsApp flow and agent handoff are untested.
- **Stale tests:** 5 more tests (`intake-resolver`, `reading-greeting`) assert rules the prompts and quality gate deliberately dropped (40–60 words, "hard certainty", "card discussion").
- **Result:** the suite has shown "8 failures" for weeks, so a new real failure won't stand out.

### 11. Every website submission also runs the dispatcher
- **Where:** `api/chat.js:484-504`.
- **What:** each submission also sends up to 3 other leads' due readings and 5 reminders inside the customer's request. This was a workaround for "Vercel Cron runs once a day". pg_cron now runs every minute, so it only adds concurrency and time to the user-facing function.
- **Also:** the comment at line 485 and the daily Vercel cron in `vercel.json` (`30 3 * * *`) are leftovers.

### 12. The organic paid path calls Haiku without logging it
- **Where:** `paidFollowup.js` `routeWithoutOrder`.
- **What:** any message of 2+ words from any past lead without an open order goes to Haiku. Non-question verdicts aren't logged, so cost and volume can't be seen.

---

## P3: dead code, structure and clean-up

### Dead or unreachable code
| Item | Where | Notes |
|---|---|---|
| `legacyHandler` (~120 lines) | `api/whatsapp-incoming.js:35-192` | Never called; the default export is the lib handler. Keeps `waDirect.handleDirectContact` alive, which nothing else uses |
| Old root `claude.js`, `prompt.js` | repo root | Superseded by `lib/claude.js` and `lib/prompt.js`; not imported anywhere |
| `lib/scoring-config.js` | lib | Not imported |
| `test-nvidia.mjs`, `test-dom-verify.mjs` | repo root | One-off scripts |
| Unused quality-gate rules | `lib/reading.js:34-47` | `HARD_CERTAINTY_RE`, `THIRD_PARTY_CERTAINTY_RE`, `DISCLOSURE_BOUNDARY_RE`, `USEFUL_SIGNAL_RE`, `OUTCOME_TONE_OPENING_RE` and their exported helpers are no longer used by `checkReadingQuality`; only old tests use them |
| `buildReadingPrompt` | `lib/reading.js` | Only used by tests |
| `validateQuestion`, `debounceSeconds` | `lib/paidFollowup.js` | Replaced by the Haiku classifier and no waiting window |
| `createCampaignOffer`, `OFFER` / `UPSELL` steps, `campaign_hot` / `upsell` entries | `lib/paidFollowup.js` | No caller and no campaign configured |
| `sendConfirmationTemplate` | `lib/aisensy.js` | Removed from the flow; never called |
| `quietHoursEnabled`, `CONCERN_TAGS` | `lib/quietHours.js`, `lib/concernTags.js` | Exported, never imported |
| Prompt-cache markers on readings | `lib/reading.js:283`, `lib/followupReading.js:156` | No effect: Haiku 4.5 only caches 4,096+ token prompts; readings are about 1,000 (live logs show `cache_read=0`) |
| `READING_DELAY_MODE=instant` path | `api/chat.js:420-479`, `528` | Test-only switch, about 60 lines in the production handler |

### Structure
- **Duplicate root and lib modules:** `lib/supabase.js`, `lib/http.js`, `lib/validate.js`, `lib/scoring.js` only re-export same-named files at the repo root. Real code lives in two places, which is confusing.
- **Shopify theme dumps committed:** `.codex-theme-inspection-development/` (614 files) and `.codex-theme-inspection-ns2gsk-ky-163576643799/` (149 files). That's about 760 files that aren't part of the backend, next to the real `shopify-theme/` (614 files).
- **Old widget files at the repo root:** `tht-chatbot.js`, `.css` and three `.liquid` files, `page.chat.json`, `footer-group.json`.
- **Prompt backups:** `reference/prompt-backups/*.original.js` are copies of source files; git history already keeps them.
- **`lib/paidFollowup.js` is 1,275 lines:** configuration, database helpers, routing, payments, delivery, webhook and cron in one module.
- **Two "incoming WhatsApp" implementations side by side:** the legacy one in `api/` and the current one in `lib/`.

### Leftovers in the working copy (not pushed)
- `_tmp_ais.mjs`: a debug script that reads one paid order directly. Delete it.
- `paid-followup.patch` (worktree only) and the two new `db-exports/*-13-10-2026/` folders.

### Out-of-date documentation
- **`CLAUDE.md`:**
  - It says pg_cron runs "every 5 min"; it runs every minute.
  - It says `READING_DELAY_MODE=instant` "is currently ON". Verify before trusting this.
  - It says "No unit tests", but there are 18 test files.
  - It says "Nothing is on GitHub yet", but the code is on GitHub now.
- **`api/chat.js` comments:**
  - Line 108 says rate limiting runs "(parallel)", but it is sequential.
  - Line 485 still describes Vercel Hobby cron.

---

## Suggested fix order (when approved)
1. #1 (agent takeover in the paid flow): a small code change.
2. #2 (remove customer data from the repo and its history) and #3 (Make.com URL to an env var, awaited, with a kill switch).
3. #4 (duplicate guard: unique index or advisory lock) and #5 (campaign-name check).
4. #6 and #8 (`phone_tail` column and index on `leads`), and #7 (retention clean-up for the event tables).
5. #10 (repair the test mocks and assertions) before any refactor, then the P3 clean-up.
