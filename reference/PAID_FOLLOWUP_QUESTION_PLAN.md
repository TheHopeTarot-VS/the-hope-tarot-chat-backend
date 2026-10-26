# Paid Follow-up Question: Implementation Plan

**Prepared:** 22 October 2026 (Asia/Calcutta)
**Status:** Plan for review. Nothing is built.
**Builds on:** [LEAD_MONETIZATION_STRATEGY.md](LEAD_MONETIZATION_STRATEGY.md) (plays P2 and P8) and the funnel-signal logging in `lib/funnelSignals.js`.

---

## 1. Verdict

**Strategy 1 (paid follow-up question) can be built on the current stack:** the AiSensy Campaign API, the Razorpay account that the reports site already uses, and the existing Claude reading pipeline.

I recommend three changes to the idea as proposed:

1. **Question first, payment second.** After "Yes", ask for the question, check it, *then* send the payment link. We never charge for a question we would refuse (safety-blocked, junk, a death prediction), the payment message can show the person's own question, and someone who has already typed a question is more committed to paying.
2. **One payment buys one answer.** Do not build an open-ended chatbot. Each answer needs a paid credit. The answer still uses the earlier conversation as context, so it *feels* like a continuing conversation. Packs (3 questions for ₹249) give the "chat" feel while keeping cost, safety and quality under control. Section 6 explains why.
3. **Launch on people who are already asking first.** 13.6% of leads send a second question unprompted and currently get the dead-end `already_asked_question` reply. Offering them a paid answer costs no marketing fees and has no opt-in risk. Then run the hot-lead campaign.

**Strategy 2 (the 5,376 who never asked) is worth doing but is lower value.** These people re-enter the *free* funnel and can only pay later through Strategy 1. Turn on the 1-hour intake reminder that already exists for new contacts first. That reminder goes out inside the 24-hour window and costs nothing. Send a re-engagement campaign to older contacts only after Strategy 1 is live. See section 8.

---

## 2. End-to-end flow

```
Hot lead ── marketing template T1 ("Aur ek sawaal poochna chahenge?")  ┐
Organic second question (today's already_asked dead end) ──────────────┤
                                                                       ▼
                     [Haan, aur poochna hai]  ──►  T2 "Apna sawaal likhiye" (utility)
                                                                       ▼
                     Person types question ──► gather extra message bubbles (about 90 s)
                                                                       ▼
                     Validate: usable question + safety gate + not a banned topic
                        ├─ rejected ──► one polite retry prompt, never a payment link
                        ▼
                     Create Razorpay Payment Link (reference_id = our order id)
                                                                       ▼
                     T3 payment message (utility): their question + price + [Pay ₹99] button
                                                                       ▼
          ┌──────── Razorpay webhook payment_link.paid (primary) ─────────┐
          │         Reconcile cron polls pending links (backup)          │
          └──────────────────────────► order = paid ◄────────────────────┘
                                                                       ▼
                     Generate follow-up reading (original reading + earlier Q&A in context)
                                                                       ▼
                     T5 follow-up reading (utility) ──► T6 upsell [Ek aur sawaal] [Expert se baat]
```

---

## 3. How the system knows the payment is done

### 3.1 Recommended: Razorpay Payment Links + webhook

**Create the link** (server-side, `POST https://api.razorpay.com/v1/payment_links`, Basic auth with key id and secret):

| Field | Value | Why |
|---|---|---|
| `amount` | `9900` (paise) | Price set by the owner |
| `currency` | `INR` | |
| `reference_id` | our order id (unique, at most 40 characters) | The join key that tells us *which* question was paid. Razorpay rejects duplicates, which also blocks double links |
| `description` | "Tarot follow-up question" | Shown on the payment page |
| `customer.contact` | the WhatsApp number | Prefills the page; also a fallback match |
| `notify` | `{ sms: false, email: false }` | We send the link on WhatsApp ourselves |
| `reminder_enable` | `false` | We control reminders |
| `expire_by` | now + 24 h (must be at least 15 min ahead) | A stale link cannot be paid |
| `notes` | `{ kind: "paid_question", order_id, session_id }` | Searchable in the dashboard. **Do not use the key `intake_id`**, which the reports webhook looks for |
| `callback_url` (optional) | thank-you page on thehopetarot.in | "Payment received, your answer is coming on WhatsApp" |

The response contains `id` (`plink_…`) and `short_url` (`https://rzp.io/…`). Store both on the order.

**Confirm payment (primary): webhook.** In the Razorpay dashboard, add a *second* webhook pointing to `https://api.thehopetarot.in/api/razorpay-webhook` with the events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled` and `refund.processed`, and its own secret. The handler must:

1. Read the **raw** body and verify `X-Razorpay-Signature` = HMAC-SHA256(raw body, webhook secret) using a constant-time compare. The reports site's `lib/razorpay.js` `verifyWebhook` is the pattern to copy.
2. De-duplicate on the `x-razorpay-event-id` header, because Razorpay retries.
3. Look up the order by `payload.payment_link.entity.reference_id`, then check that the `plink` id matches, `amount_paid === amount` and `status === 'paid'`.
4. Move the order to `paid` atomically (`update … where status = 'awaiting_payment'`), so a duplicate event cannot trigger a second reading.
5. Store `payment_id` and `paid_at`, write a `paid_question_paid` event (amount, order id) for revenue reporting, and queue the reading.
6. Return 200 quickly. Do the generation in the background (`runAfterResponse`) or in the next dispatch-cron tick.

**Confirm payment (backup): reconcile.** The per-minute dispatch cron already exists. Every few minutes it checks orders in `awaiting_payment` that are less than 24 hours old with `GET /v1/payment_links/{id}`. If a link is `paid`, it runs the same completion path. This covers a missed or delayed webhook. When a person types "paid", "done" or "payment ho gaya", run this check immediately for their order instead of waiting.

**What must never count as proof:** a person saying they paid, a screenshot, or the browser landing on the callback URL by itself. Only the signed webhook or the API status counts.

**Living with the reports webhook:** a payment link creates a Razorpay order internally, so the reports site's webhook will also receive an `order.paid` event. It ignores the event because the notes carry no `intake_id` and no matching `report_orders` row. Verify this once with a test payment.

### 3.2 Alternatives considered

| Option | Verdict |
|---|---|
| **Razorpay Payment Link (UPI, cards, wallets)** | **Recommended.** Built for per-person, per-amount links, gives a webhook and status API, and works in test mode |
| UPI-only payment link (`upi_link: true`) | Possible variant: a faster UPI-intent experience, but no cards. Live mode only. A/B test later |
| WhatsApp native payments (Razorpay in-chat `order_details`) | Best experience (the person never leaves WhatsApp), but needs Meta Payments setup *and* AiSensy support, which is unconfirmed. Phase 4 |
| Shopify product "Ask another question" | Heavy checkout and no clean link back to the chat. Not recommended |
| Static UPI ID or QR code | Cannot be confirmed automatically. **Do not use** |
| Razorpay Payment Page | No per-person reference, so payments cannot be matched to an order reliably. Not recommended |

---

## 4. Messaging: everything the bot sends is a template

The backend can only send **approved templates** through the AiSensy Campaign API (`lib/aisensy.js`). There is no free-form send. Each step is a template, and template variables must be single-line and non-empty (project guardrail).

| # | Template (suggested name) | Category | Variables | Cost |
|---|---|---|---|---|
| T1 | `followup_offer_v1` | Marketing | {{1}} name, {{2}} concern phrase, {{3}} suggested question · quick replies **[Haan, aur poochna hai] [Abhi nahi]** | about ₹0.86 + GST per send |
| T2 | `followup_ask_question_v1` | Utility | {{1}} name: "Apna agla sawaal ek message mein likhiye. Jawab aapki pichli reading ko dhyan mein rakh kar milega." | Free inside the 24 h window |
| T3 | `followup_payment_v1` | Utility | {{1}} name, {{2}} their question (trimmed), {{3}} price · URL button `https://api.thehopetarot.in/pay/{{1}}` | Free in window |
| T4 | `followup_payment_reminder_v1` | Utility | {{1}} name · same URL button. Sent once, 45 min after T3 if unpaid | Free in window |
| T5 | `followup_reading_v1` | Utility | {{1}} name, {{2}} question, {{3}} cards, {{4}} reading | Free in window; about ₹0.115 after |
| T6 | `followup_upsell_v1` | Marketing or utility | **[Ek aur sawaal] [Expert se baat]** | Depends on category |
| T7 | `followup_question_rejected_v1` | Utility | Polite: "Is sawaal ka jawab hum nahi de sakte, kripya doosra sawaal likhiye" | Free in window |

**Notes:**
- **The payment button goes through our own redirect** (`/pay/<order-token>` → 302 to the Razorpay `short_url`). The template's URL base stays fixed, we can re-issue an expired link without a new template, every click is logged, and Razorpay ids never appear in the template.
- **The 24-hour window opens with the person's last message,** not with the payment. If someone pays 25 hours after typing the question, T5 goes out as a charged utility template (about ₹0.115). That is still negligible.
- **Meta may reclassify a "utility" template as marketing** if the copy sounds promotional. Keep T2–T5 strictly transactional.
- **Ask AiSensy whether your plan includes a session-message (free-form) API.** If it does, T2, T4 and T7 can be plain replies and need no templates.
- **Length:** a template body is capped at about 1,024 characters including variables. A paid answer of 100–130 words (about 600–800 characters) fits. If longer answers are wanted, send a summary plus a private reading-page link (`reading_page_slug` already exists).

---

## 5. Conversation state and reply routing

### 5.1 New table `paid_questions` (manual DDL in the Supabase SQL Editor)

| Column | Purpose |
|---|---|
| `id` uuid, `token` (unguessable, for the `/pay/` link) | |
| `phone_tail`, `lead_session_id` | Original free-reading lead |
| `parent_id` | Previous paid question in the same thread (for context chains) |
| `entry` | `campaign_hot` · `organic_repeat` · `upsell` |
| `status` | `offered → awaiting_question → collecting → awaiting_payment → paid → generating → delivered`, plus `rejected`, `expired`, `cancelled`, `failed`, `refunded` |
| `question`, `concern` | The new question and its concern tag |
| `amount_paise`, `plink_id`, `plink_url`, `payment_id`, `paid_at` | Payment |
| `cards` jsonb, `reading`, `delivered_at`, `msg_ids` jsonb | Answer |
| `attempts`, `last_error`, `created_at`, `updated_at` | Operations |
| Unique partial index on `phone_tail` where status is open | At most one open order per number |

Credits for packs: add `credits_remaining` on a small `question_credits` table later (phase 4).

### 5.2 Inbound routing (the critical change in `lib/whatsappIncomingHandler.js`)

New step in `handleInboundUser`, placed **before** the repeat-lead / `already_asked` logic, using the same placement rule as the existing suggestion-button handler: it runs for `bot` and `intervened` chats and is skipped for `closed` chats.

1. **Button "Haan, aur poochna hai"** and an `offered` order exist → set `awaiting_question` and send T2.
2. **Button "Abhi nahi"** → set `cancelled` and log it. Nothing else is sent.
3. **`awaiting_question` / `collecting` + text** → append to the question buffer. About 90 seconds after the last bubble (finalised by the dispatch cron, the same pattern as `finalizeDueDirectIntakes`), validate with `isUsableQuestion`, `lib/safety.js` and the banned-topic list:
   - Pass: create the payment link, send T3, set `awaiting_payment`.
   - Fail: send T7 once. A second failure hands the chat to an agent.
4. **`awaiting_payment` + text:**
   - "paid / done / ho gaya": run an immediate reconcile check.
   - A new question: replace the stored question, which is allowed before payment, and keep the same link.
   - Anything else: leave it for agents.
5. **Organic entry:** a verified new question from a lead whose free reading is done (today's `handleRepeatLead`) creates the order directly in `collecting` and skips T1/T2. This replaces the dead-end `already_asked_question` template when `PAID_FOLLOWUP_ENABLED=true`.
6. Everything else falls through to today's logic unchanged.

**Human agents:** if an `AGENT` message arrives (`handleMessageCreated`) while an order is *before* payment, pause the bot flow for that number (owner decision: pause for N hours). **After payment, the answer is always delivered,** because the person has paid. Only a refund replaces delivery.

### 5.3 Failure handling

| Case | Handling |
|---|---|
| Webhook missed or late | Reconcile cron, plus an immediate check when the person says "paid" |
| Double tap or duplicate webhook | Unique open order, atomic status updates, event-id de-duplication |
| Paid twice (two links) | Only one link is ever open. Refund any extra payment through the API and log it |
| Link expired unpaid | `payment_link.expired` sets the order to `expired`. "Ek aur sawaal" later re-issues a link |
| Question refused | Caught *before* payment, so no refund is needed |
| Generation fails after payment | Retry (existing `generateReading` attempts). Then status `failed`, an agent alert, and an agent answer or refund within the promised time |
| Chat closed by an agent after payment | Still deliver T5 |

---

## 6. Preparing the follow-up answer

### 6.1 Context given to the model

Built per order in a new `buildFollowUpPromptParts()` in `lib/reading.js`. It reuses the cached instruction block, so prompt caching keeps cost down.

- **Person:** first name, date of birth, language detected from the *new* question.
- **Original reading:** original question, its three cards, and the delivered reading text (from `chat_messages`, the assistant row).
- **Earlier paid answers in the thread:** the last 2–3 question/answer pairs via `parent_id`.
- **New question** and its concern.

### 6.2 Card draw

Draw **three new cards** for the new question, which keeps the product consistent with the free reading. A variant to test is a single "clarifier card" for questions that only refine the first one (for example "kab?" after "hoga ya nahi?"). Cards appear only in the template, as today.

### 6.3 Output contract (paid answers are deeper than the free reading)

- 100–130 words: more detail, one practical step, no greeting, no card names.
- **Stay consistent** with the earlier reading. Build on it and do not contradict its timeframe. If the new cards point differently, explain it gently rather than flipping the answer.
- Answer the *new* question specifically. Do not repeat earlier sentences.
- Same safety and style rules as now: no exact dates or initials, no banned spiritual words, no death or medical predictions, no guarantees.
- Quality gate: a `checkFollowUpQuality()` variant of `checkReadingQuality` with an 80–140 word band, plus a check for overlap with the previous answer.

Model: the production reading model (`claude-sonnet-5`). Generation costs a few rupees per answer at most, which is small against the ₹99 price.

### 6.4 Why not an open-ended chatbot

1. **Cost and abuse are unbounded.** One payment could turn into dozens of model calls and messages.
2. **Every bot message is a template.** Free-form chat is not possible without a session-message API.
3. **Safety and quality** are checked per answer today. Open chat weakens both guarantees.
4. **"₹99 per question" is easy to understand and sell.** A vague "chat" is not.
5. **It protects the expert upsell.** Long open conversations are what paid live readings are for.

Packs (3 for ₹249) and the T6 "Ek aur sawaal" button give the continuing feel inside these limits.

---

## 7. Targeting for the campaign entry (T1)

- **Audience order:**
  1. The 1,555 leads who already tried a second question (most recent first).
  2. The rest of the Hot tier (2,326 total).
  3. Warm leads only after the first two groups have been measured.
- **Exclude:** health concerns, leads under 18, safety-blocked leads, opted-out numbers (`marketing_opted_out`), agent-closed chats, and undelivered readings. Pregnancy: either exclude it from v1 or use very gentle wording, with no fertility promises.
- **Suggested question per concern** (pre-written and owner-approved, never generated per person, so the template variable stays safe and never quotes a sensitive original question):

| Concern sub-type | {{2}} concern phrase | {{3}} suggested question |
|---|---|---|
| Marriage timing | aapki shaadi | "Meri shaadi kis tarah ke insaan se hogi?" |
| Reconciliation / ex | aapke rishte | "Kya woh dil se wapas aana chahte hain?" |
| Specific person | aapke rishte | "Unke mann mein mere liye kya hai?" |
| Career / government job | aapke career | "Kaunsa field ya mauka mere liye sabse accha rahega?" |
| Money / business | aapki financial situation | "Paise ki pareshani kab tak door hogi?" |
| General / other | aapke future | "Agle 6 mahine mere liye kaise rahenge?" |

- **Volume:** cohorts of 200–500 a day. Stop automatically if "Abhi nahi" plus opt-outs exceed about 3% or the quality rating drops (strategy §8).
- **Message cost:** about ₹1.02 per T1 (₹0.86 + 18% GST, plus the AiSensy markup). One ₹99 sale covers about 95 sends.

---

## 8. Strategy 2: the 5,376 who never asked

| Group | Size | Action |
|---|---|---|
| New incomplete contacts (from now on) | about 130/day (897 in the last 7 days) | **Turn on the existing 1-hour reminder** (`lib/reminders.js`, `AISENSY_CAMPAIGN_NAME_REMINDER`). Inside the 24 h window, so free if it is a utility template. Do this first |
| Last 7–30 days | 1,830 | One marketing template: "Aapka free sawaal abhi bhi aapka intezaar kar raha hai 🙏 Bas apna sawaal likh dijiye." Most recent first |
| Older than 30 days | 2,703 | Only if the 7–30-day cohort performs. Many only sent the ad's default text |
| Last 7 days | 897 | The reminder path covers these; do not campaign |

- **Economics:** about ₹1.02 per send, and a reactivated contact then costs one free reading. Run this only if (cost per send ÷ reply rate) is below your current ad cost per lead. For example, a 5% reply rate gives about ₹20 per reactivated lead.
- **Sequence:** run it *after* Strategy 1 is live, so reactivated people flow into the paid follow-up afterwards.
- Make the intake message state clearly that the first question is free. Some contacts asked "paisy bhi layti hai?" (do you charge?).

---

## 9. Pricing and unit economics

| Item | Per ₹99 sale |
|---|---|
| Razorpay fee (standard plan, about 2% + GST) | about ₹2.3 |
| Templates T2–T5 (in window: free; outside: about ₹0.115 each) | ₹0–0.5 |
| Model generation | a few rupees at most |
| T1 marketing cost, when the sale came from the campaign | about ₹1.02 × sends per sale |
| **Margin, organic entry** | **about ₹90+** |

Test ₹99 against ₹149 on separate cohorts. Add packs (3 for ₹249) once single-question conversion is known.

---

## 10. Build phases

| Phase | Work | Who |
|---|---|---|
| **0. Prerequisites** | Razorpay key id/secret added to the chatbot Vercel project; new Razorpay webhook plus secret; templates T2–T5 and T7 submitted (T1 and T6 later); price decided; ask AiSensy about a session-message API and WhatsApp Pay support; a refund/cancellation policy line for this product | Owner |
| **1. Core build** (about 3–4 dev days) | `paid_questions` table SQL; `lib/razorpay.js` (create link, verify webhook, fetch status, refund); `api/razorpay-webhook.js`; `/pay/:token` redirect; routing and state machine; follow-up prompt and quality gate; T5 delivery; reconcile in the dispatch cron; events; tests. Behind `PAID_FOLLOWUP_ENABLED` (default off) and `PAID_FOLLOWUP_TEST_PHONES` (allowlist) | Me |
| **2. Test** | Razorpay **test mode** end-to-end on allowlisted phones, then one real ₹1 live payment, then a refund test | Me + owner |
| **3. Organic entry live** | Replace the `already_asked` dead end for new repeat-askers. No marketing cost | Flag flip |
| **4. Campaign entry** | T1 to Hot cohorts after Meta approval | Flag + cohort script |
| **5. Later** | Packs/credits; T6 upsell to expert; WhatsApp native payments; Strategy 2 re-engagement campaign | |

---

## 11. Decisions needed from the owner

1. Price (₹99 or ₹149) and whether to offer a 3-pack.
2. Answer length: 100–130 words in WhatsApp, or a summary plus a private reading page.
3. Card draw: three fresh cards or one clarifier card.
4. Whether pregnancy concerns are excluded from v1.
5. Agent overlap rule: how long the bot stays paused after an agent writes, before payment.
6. Refund promise: for example, "Answer within 2 hours or full refund."
7. Template wording sign-off (T1–T7).
