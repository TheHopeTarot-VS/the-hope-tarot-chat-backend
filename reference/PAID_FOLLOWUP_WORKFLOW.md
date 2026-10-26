# Paid Follow-up Question: Workflow and Architecture

**Prepared:** 23 October 2026 (Asia/Calcutta)
**Status:** Design ready for build. Nothing is live.
**Related:** [PAID_FOLLOWUP_QUESTION_PLAN.md](PAID_FOLLOWUP_QUESTION_PLAN.md) (why and options) · [PAID_FOLLOWUP_SETUP_GUIDE.md](PAID_FOLLOWUP_SETUP_GUIDE.md) (owner setup steps) · DB migration [`supabase/migrations/20261023_paid_questions.sql`](../supabase/migrations/20261023_paid_questions.sql)

**Defaults used below.** All are changeable through env settings without code changes:
- Price ₹99
- Answer 100–130 words
- Three fresh cards per follow-up
- Payment link valid 24 h
- Answer promised within 2 h, otherwise refund
- Bot pauses 6 h after a human agent writes (before payment only)
- Campaign v1 excludes health and pregnancy concerns

---

## 1. Which backend and database

### Decision: the existing chatbot backend and its Supabase database

| | Choice |
|---|---|
| **Backend** | Vercel project `the-hope-tarot-chatbot` (this repo), region `bom1`, domain `api.thehopetarot.in` |
| **Database** | Supabase project `TheHopeTarot-database` (`jjxgyggvqbyxffyeuccw`), with two new tables: `paid_questions` and `payment_events` |
| **Payments** | The same Razorpay account the reports site uses, with a **separate webhook** for this backend |
| **WhatsApp** | AiSensy Campaign API (templates), as today |
| **Scheduler** | The existing Supabase `pg_cron` job that calls `/api/dispatch-readings` every minute |
| **AI** | The existing reading pipeline (`lib/reading.js`, Claude Sonnet) |

### Why not the other options

| Option | Problem |
|---|---|
| **The reports backend** (`the-hope-tarot-services`, which already has Razorpay) | It does not receive WhatsApp messages. Every inbound message would have to be forwarded between two backends and two databases, and the question, the previous reading and the lead all live in the chatbot database |
| **cam-remarketing service** | Built for marketing decisions (who to message and when), not for transactions, and it is not live yet. It should *consume* the events from this workflow (purchases suppress marketing), not run it |
| **A new separate service and database** | Duplicates the WhatsApp webhook, AiSensy sender, reading generator and cron for no gain, and adds cross-database joins |

The deciding factor is that **the routing decision has to happen inside the WhatsApp inbound handler**. When someone sends a second question, the same code that today sends `already_asked_question` must instead start the paid flow. That code, the original reading, and the lead all live here. Putting the workflow anywhere else adds network hops and failure points to every customer message.

### Infrastructure checks before taking money

| Check | Status | Action |
|---|---|---|
| Supabase plan size (500 MB on the free plan) | About 165 MB after the 13 Oct cleanup. These tables add about 1 KB per order | Fine |
| Supabase backups | The free plan has no downloadable backups | **Recommended:** upgrade to Pro once payments are live, because payment records are business records. Razorpay keeps its own copy either way |
| Vercel plan | Not confirmed (the API needed a re-authorisation). Vercel's Hobby plan is for non-commercial use | **Check the plan in the Vercel dashboard.** If it is Hobby, move to Pro before taking payments |
| Vercel function count | 6 today; this adds 2 (`api/razorpay-webhook.js`, `api/pay.js`) | Fine |
| Cron | `pg_cron` calls dispatch every minute | Reused for debounce, reconcile, reminders and expiry |

---

## 2. Components

### New files

| File | Role |
|---|---|
| `lib/paidFollowup.js` | The state machine: create order, accept question, finalise, mark paid, deliver, expire, refund. All database writes are atomic status updates (`update … where status = <expected>`) |
| `lib/razorpay.js` | Create payment link, fetch link status, verify webhook signature, create refund. Plain `fetch` with Basic auth; no SDK |
| `lib/followupReading.js` | Builds the follow-up prompt with context, calls the existing generator, runs the quality gate |
| `api/razorpay-webhook.js` | Receives Razorpay events (raw body, signature check, de-duplication) |
| `api/pay.js` | `/pay/<token>`: looks up the order, re-issues the link if expired, then sends a 302 redirect to Razorpay |
| `scripts/followup-campaign.mjs` | Sends T1 offers to a selected cohort of Hot leads (phase 4) |
| Tests | One per file above, with mocked Supabase and Razorpay |

### Changes to existing files

| File | Change |
|---|---|
| `lib/whatsappIncomingHandler.js` | A new routing step at the top of `handleInboundUser` (section 4). The organic entry replaces the `already_asked_question` dead end when enabled |
| `api/dispatch-readings.js` | Calls `runPaidFollowupTick()`: finalise collected questions, reconcile unpaid links, send reminders, expire stale orders, retry generation |
| `lib/aisensy.js` | Small senders for the new templates (with URL-button parameter support) |
| `vercel.json` | Function entries for the two new routes, plus a rewrite `/pay/(.*)` → `/api/pay?token=$1` |
| `.env.example` | New settings (section 8) |

**Unchanged:** `lib/scoring*.js`, rate limiting, the free reading flow and its templates.

---

## 3. Sequence

### 3.1 Organic entry (people who already ask a second question)

```mermaid
sequenceDiagram
    autonumber
    actor P as Person (WhatsApp)
    participant A as AiSensy
    participant B as Chatbot backend
    participant D as Supabase
    participant R as Razorpay
    participant C as Claude

    P->>A: New question after the free reading
    A->>B: webhook message.sender.user
    B->>D: latest lead (whatsapp_sent = true) + open order?
    B->>D: insert paid_questions (entry=organic_repeat, status=collecting)
    Note over B: wait ~90 s for extra bubbles (cron finalises)
    B->>B: validate (usable question, safety, banned topics)
    B->>R: POST /v1/payment_links (reference_id = order id)
    R-->>B: plink id + short_url
    B->>D: status = awaiting_payment
    B->>A: T3b "free sawaal use ho chuka, naya sawaal ₹99" + [Pay now]
    A->>P: message with Pay button
    P->>B: GET /pay/<token>
    B-->>P: 302 to Razorpay page
    P->>R: pays (UPI / card)
    R->>B: webhook payment_link.paid (signed)
    B->>D: payment_events insert (dedupe) + status paid (atomic)
    B->>A: T9 "payment mil gaya ✅"
    B->>C: follow-up prompt (original reading + new question + new cards)
    C-->>B: answer (quality-checked)
    B->>A: T5 follow-up reading
    A->>P: answer
    B->>D: status delivered + chat_events paid_question_delivered
    B->>A: T6 upsell [Ek aur sawaal] [Expert se baat] (after ~30 min)
```

### 3.2 Campaign entry (Hot leads)

Same as above, with three steps in front:

1. `scripts/followup-campaign.mjs` inserts `paid_questions (entry=campaign_hot, status=offered)` and sends **T1** with the concern-matched suggested question.
2. The person taps **[Haan, aur poochna hai]** → status `awaiting_question`, send **T2** "apna sawaal likhiye".
3. The person types the question → `collecting`. From here the flow is identical to 3.1, except the payment message is **T3** instead of T3b.

---

## 4. Inbound routing (exact order inside `handleInboundUser`)

This runs before the agent-pause check, using the same rule as today's suggestion-button handler: it works in `bot` and `intervened` chats and is skipped in `closed` chats. It only runs when `PAID_FOLLOWUP_ENABLED=true`. While `PAID_FOLLOWUP_TEST_PHONES` is set, it only runs for those numbers.

```
1. Look up the open order for this phone (unique-open index → at most one).

2. Open order exists:
   a. status=offered,  text = YES button          → awaiting_question, send T2
   b. status=offered,  text = NO button           → cancelled (log only)
   c. status=awaiting_question | collecting, text  → append to question, status=collecting,
                                                    question_updated_at=now   (cron finalises)
   d. status=awaiting_payment:
        "paid / done / ho gaya / payment kar diya" → reconcile now (fetch link status)
        a usable new question                      → replace question (same link), log
        anything else                              → leave for agents (return)
   e. status=paid | generating                     → no bot reply (answer is on its way)
   → return (do not continue to the old flow)

3. No open order, lead.whatsapp_sent = true, text is a usable question,
   entry organic_repeat enabled, agent did not write in the last 6 h
   → insert order (organic_repeat, collecting, question=text) → return
   (this replaces handleRepeatLead's already_asked_question template)

4. Upsell buttons [Ek aur sawaal] → treat like a YES on a fresh offer:
   insert order (entry=upsell, parent_id=<last delivered order>, awaiting_question), send T2.

5. Otherwise → existing flow, unchanged.
```

**Human agents:** `handleMessageCreated` already sees `AGENT` messages. If an order is before payment (`offered`, `awaiting_question`, `collecting`, `awaiting_payment`), set `last_error='agent_active'`, and the cron sends nothing further (no reminder) for that order. **After payment the answer is always delivered,** because the person has paid.

---

## 5. State machine

```
offered ──YES──► awaiting_question ──text──► collecting ──(90 s quiet, valid)──► awaiting_payment ──paid──► paid ──► generating ──► delivered
   │                    │                        │                                    │                                   │
   NO ► cancelled       24 h ► expired           invalid ► rejected (T7)              24 h unpaid ► expired              3 failures ► failed ──► refunded (T8)
   │
   48 h no reply ► expired
```

### Transitions, owners and timers

| From | To | Trigger | Who runs it | Message |
|---|---|---|---|---|
| — | offered | Campaign script | Script | T1 |
| offered | awaiting_question | YES button | Webhook | T2 |
| offered | cancelled | NO button | Webhook | — |
| offered | expired | 48 h without a tap | Cron | — |
| awaiting_question | collecting | Any text | Webhook | — |
| awaiting_question | expired | 24 h without text | Cron | — |
| collecting | awaiting_payment | 90 s since last bubble + valid question + link created | Cron | T3 / T3b |
| collecting | rejected | Invalid or unsafe question | Cron | T7 (the person can send another question within 24 h, which re-opens collecting once) |
| awaiting_payment | paid | Verified `payment_link.paid` **or** reconcile status `paid` | Webhook / cron | T9 |
| awaiting_payment | — | 45 min unpaid, once | Cron | T4 reminder |
| awaiting_payment | expired | `payment_link.expired` or 24 h | Webhook / cron | — |
| paid | generating | Claimed by worker | Webhook background / cron | — |
| generating | delivered | Answer passes the quality gate and T5 is accepted | Worker | T5, then T6 after 30 min |
| generating | paid | Attempt failed (retry; `attempts` +1) | Worker | — |
| paid / generating | failed | 3 failed attempts or 2 h promise missed | Cron | Agent alert |
| failed | refunded | Refund API success (`refund.processed`) | Worker / webhook | T8 |

A worker claims an order with `update … set status='generating', attempts=attempts+1 where id=… and status='paid'`. A stuck `generating` row older than 5 min goes back to `paid`, the same recovery pattern `finalizeDueDirectIntakes` uses.

---

## 6. Payment handling in detail

### 6.1 Creating the link (`lib/razorpay.js` → `createPaymentLink`)

`POST https://api.razorpay.com/v1/payment_links`, Basic auth with `RAZORPAY_KEY_ID:RAZORPAY_KEY_SECRET`:

```json
{
  "amount": 9900,
  "currency": "INR",
  "accept_partial": false,
  "reference_id": "pq_<paid_questions.id without dashes>",
  "description": "Tarot follow-up question",
  "customer": { "contact": "+91XXXXXXXXXX" },
  "notify": { "sms": false, "email": false },
  "reminder_enable": false,
  "expire_by": 1793000000,
  "notes": { "kind": "paid_question", "order_ref": "pq_<id>" },
  "callback_url": "https://thehopetarot.in/pages/payment-received",
  "callback_method": "get"
}
```

- `expire_by` is a Unix timestamp, now + 24 h (Razorpay requires at least 15 min ahead).
- Store `id` → `plink_id`, `short_url` → `plink_url`, `expire_by` → `plink_expires_at`.
- **Isolation from the reports site:** the reference id is `pq_` + 32 hex characters, deliberately not a bare UUID, and the notes never contain `intake_id`. The reports webhook only acts on UUID intake ids, so it ignores these payments without even querying its database. A link re-issued by `/pay` after expiry gets an `_r<n>` suffix.
- A creation failure keeps the order in `collecting` with `last_error` set. The next cron tick retries; after 3 failures, an agent is alerted.

### 6.2 The `/pay/<token>` redirect (`api/pay.js`)

1. Find the order by `token`. If there is none, show a plain page: "Link not found, please message us on WhatsApp."
2. `delivered` / `paid` / `generating` → page: "Payment already received, your answer is on its way."
3. `awaiting_payment` with an expired link → create a fresh link (new `plink_id`; the old one is cancelled through the API), then redirect.
4. Otherwise: `302 Location: plink_url`. Log a `paid_question_link_opened` event.

### 6.3 The webhook (`api/razorpay-webhook.js`)

1. Read the raw body (no JSON body parser; limit 1 MB).
2. Verify `X-Razorpay-Signature` = `hex(HMAC_SHA256(raw, RAZORPAY_WEBHOOK_SECRET))` with a constant-time compare. On mismatch: 401 and a log line, with no other processing.
3. Insert into `payment_events` with `event_id = x-razorpay-event-id`. On a duplicate key, return 200 (`duplicate`) with no further processing.
4. `payment_link.paid`:
   - `link = payload.payment_link.entity`, `pay = payload.payment.entity`
   - Order found by `link.reference_id`, **and** `order.plink_id === link.id`, **and** `link.amount_paid === order.amount_paise`, **and** `pay.status === 'captured'`
   - `update paid_questions set status='paid', payment_id, paid_at, paid_amount_paise where id=… and status in ('awaiting_payment','expired')`
     - An `expired` order still becomes paid: if money arrived, we deliver.
   - Insert `chat_events` `paid_question_paid` `{amount_paise, order_id, entry}`. This is the revenue signal for reports and for cam-remarketing.
   - Send T9 and start generation in the background (`runAfterResponse`).
5. `payment_link.expired` / `payment_link.cancelled` → `expired` (only from `awaiting_payment`).
6. `refund.processed` → `refunded`, set `refund_id` and `refunded_at`. `refund.failed` → agent alert.
7. Anything unmatched → record `result='unmatched'` and return 200. Razorpay keeps retrying non-2xx responses, which helps nothing here.
8. Return 5xx **only** for transient database errors, so Razorpay retries those.

### 6.4 Reconcile (cron backup)

Every tick, for at most 20 orders in `awaiting_payment` that are less than 25 h old and were last checked more than 5 min ago: `GET /v1/payment_links/{plink_id}`. If `status === 'paid'`, run the same completion path as 6.3 step 4, taking the payment id from `payments[0]`. When the person writes "paid / done", run this check immediately for their order.

### 6.5 Refunds

Triggers: answer failed (`failed`), the 2 h promise was missed, or the owner refunds manually. `POST /v1/payments/{payment_id}/refund` with `{ "speed": "normal", "notes": { "order_id": … } }`. Send T8. A refund is never automatic for "didn't like the answer"; that goes to an agent.

---

## 7. Preparing the follow-up answer (`lib/followupReading.js`)

### 7.1 Context assembly

| Input | Source |
|---|---|
| First name, date of birth | `leads` (original lead) |
| Original question, original 3 cards | `leads.question`, `leads.card_1..3` |
| Original reading text | `chat_messages` (role `assistant`, latest for the session) |
| Earlier paid answers (max 3) | Walk `parent_id` → `question`, `reading` |
| New question + language | `paid_questions.question`, `detectQuestionLanguage()` |
| New cards | `drawThreeCards()` (the existing Death-free deck) |

### 7.2 Prompt shape

A new `buildFollowUpPromptParts()` next to `buildReadingPromptParts()`:

- **Cached block** (shared by every follow-up): house style, safety rules, banned words, two follow-up examples, and the output contract:
  - 100–130 words, no greeting, no name, no card names
  - Answer the *new* question specifically, with a gentle timeframe and one practical step
  - **Stay consistent** with the earlier reading: build on it and never contradict its timeframe. If the new cards suggest a change, explain it gently as "things are shifting", never as "the earlier reading was wrong"
  - Do not repeat sentences from earlier answers
  - No exact dates, initials or months; no death, medical or fertility promises; no guarantees
- **Per-person block:** the context from 7.1, in that order, with clear labels (`PREVIOUS READING`, `EARLIER FOLLOW-UPS`, `NEW QUESTION`).

### 7.3 Quality gate

`checkFollowUpQuality(text, cards, previous)` reuses `checkReadingQuality` with:
- Word band 80–140
- A **repetition check**: no sentence of 8 or more words copied from the previous answers
- Language matches the new question

On failure, retry once with the existing repair instruction. Then the order returns to `paid` for the next attempt, up to 3, and then `failed`.

### 7.4 Delivery

T5 `{{1}}` name, `{{2}}` question (300 chars, single line), `{{3}}` new cards, `{{4}}` answer (single line, newlines flattened). Store the text in `paid_questions.reading` **and** in `chat_messages` (role `assistant`), so the next follow-up sees it as context.

---

## 8. Settings (Vercel env)

| Variable | Default | Purpose |
|---|---|---|
| `PAID_FOLLOWUP_ENABLED` | unset (off) | Master switch for **new** orders. Orders already paid are always finished (generated, delivered or refunded) by the cron, even when it is off |
| `PAID_FOLLOWUP_TEST_PHONES` | unset | Comma-separated numbers; when set, **only** these numbers enter the flow |
| `PAID_FOLLOWUP_ENTRIES` | `organic_repeat` | Which entries are live: `organic_repeat,campaign_hot,upsell` |
| `PAID_FOLLOWUP_PRICE_PAISE` | `9900` | Price |
| `PAID_FOLLOWUP_ANSWER_SLA_MINUTES` | `120` | Promise used for failure and refund |
| `PAID_FOLLOWUP_AGENT_PAUSE_HOURS` | `6` | Bot pause after an agent writes (before payment) |
| `PAID_FOLLOWUP_YES_BUTTON` / `_NO_BUTTON` / `_MORE_BUTTON` | `Haan, aur poochna hai` / `Abhi nahi` / `Ek aur sawaal` | Must match the template button text exactly |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | — | The existing account keys (test keys first) |
| `RAZORPAY_WEBHOOK_SECRET` | — | Secret of the **new** webhook |
| `PAID_FOLLOWUP_PAY_BASE_URL` | `https://api.thehopetarot.in/pay` | Redirect base used in templates |
| `PAID_FOLLOWUP_CALLBACK_URL` | — | Thank-you page after payment |
| `AISENSY_CAMPAIGN_NAME_FOLLOWUP_OFFER` (T1), `_ASK` (T2), `_PAYMENT` (T3), `_PAYMENT_ORGANIC` (T3b), `_REMINDER` (T4), `_READING` (T5), `_UPSELL` (T6), `_REJECTED` (T7), `_REFUND` (T8), `_PAID` (T9) | — | AiSensy API campaign names; a missing name disables only that step |

---

## 9. Events and reporting

`chat_events` (linked to the original lead) records every step: `paid_question_offered`, `_accepted`, `_question_received`, `_rejected`, `_link_sent`, `_link_opened`, `_reminder_sent`, `_paid`, `_delivered`, `_failed`, `_refunded`, `_expired`.

`paid_question_paid` is the revenue event. If the marketing-outbox trigger is extended to forward it, cam-remarketing can stop crystal offers after a purchase.

**Funnel to watch:** offered → accepted → question received → link sent → link opened → paid → delivered. Read-only report queries are at the bottom of the migration file.

---

## 10. Security and privacy

- The webhook is signature-verified and de-duplicated; amount and link id are both checked before an order counts as paid.
- `payment_events.payload` keeps only entity ids, amounts and status. **No card, VPA or bank details.**
- The `/pay/` token is a random 32-hex string, so it cannot be guessed. The page shows no personal data.
- No phone number, name or question appears in any URL.
- Razorpay keys live only in Vercel env, never in the repo. The webhook secret is unique to this webhook.
- Questions are stored only in the database (as today) and never sent to Razorpay. Razorpay's notes carry ids only.

---

## 11. Test plan

| Stage | What | Pass condition |
|---|---|---|
| Unit | State transitions, routing order, signature verify (good/bad/duplicate), amount mismatch, expired-then-paid, repetition gate | `npm test` green for the new files |
| Razorpay test mode | Allowlisted phone; organic second question → link → pay with Razorpay's test UPI/card → answer | Answer arrives; `payment_events` has 1 row; `chat_events` has the full sequence |
| Failure drills | Webhook disabled (reconcile must catch it); double tap; pay after expiry; force generation failure → refund | Each ends in the documented state |
| Live ₹1 | `PAID_FOLLOWUP_PRICE_PAISE=100` with an allowlisted owner phone | Real payment settles, then refund test |
| Soft launch | Organic entry for all numbers (allowlist removed) | Watch the first 20 orders by hand |
| Campaign | T1 to 200 Hot leads, then expand | Stop rules from strategy §8 |
