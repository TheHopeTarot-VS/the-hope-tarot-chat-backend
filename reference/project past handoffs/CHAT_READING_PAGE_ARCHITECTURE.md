# Chat and Tarot-Reading Page: Architecture, Data Flow, and Endpoint Reference

**Project:** The Hope Tarot
**Scope:** current Shopify theme, Vercel serverless backend, Supabase, LLM, AiSensy, and scheduled delivery implementation
**Inspected:** 13 August 2026
**Purpose:** explain how the live tarot-reading experience works, exactly what information moves between the visitor, website, backend, LLM, database, WhatsApp, and all implemented endpoints.

> This is an architecture record, not an implementation proposal. It intentionally describes the code as it exists in the working tree, including components prepared for future implementation that are not yet connected to the active journey. Terms such as “inactive” or “not yet integrated” describe current wiring only; they do **not** mean that those components are abandoned or unnecessary. No application code was changed while preparing it.

---

## 1. Executive summary

The active `/pages/chat` experience is **not a live website chatbot**. It is a one-question tarot-reading lead funnel that uses WhatsApp as the delivery channel:

```mermaid
flowchart TD
    V[Visitor on /pages/chat] --> S[Shopify: tht-tarot-reading.liquid]
    S -->|JSON POST with form data + selected cards| C[POST /api/chat on Vercel]
    S -->|Pre-filled wa.me message containing the same intake data| WA[Business WhatsApp number]
    C --> DB[(Supabase: leads, messages, events)]
    C --> BG[Vercel background work]
    BG --> LLM[Claude primary / NVIDIA fallback]
    BG --> DB
    WA --> AI[AiSensy inbound webhook]
    AI --> IN[POST /api/whatsapp-incoming]
    IN --> DB
    IN -->|thank-you template| AI
    CRON[Supabase pg_cron every 5 minutes] --> D[GET /api/dispatch-readings]
    C -->|small backstop batch| D
    D --> DB
    D -->|reading template| AI
    AI --> V
```

The two browser actions happen in parallel when the visitor submits:

1. The page uses `fetch(.../api/chat)` to create a lead and start background reading generation.
2. The page opens `wa.me` with a pre-filled message. The **visitor** sends that message to the business number, which opens the WhatsApp 24-hour service window and lets the backend know the hand-off reached WhatsApp.

The original conversational chatbot implementation remains in the repository as a future capability, but it is not the active `/pages/chat` template yet. The footer widget is disabled in `shopify-theme/sections/footer-group.json`, and `shopify-theme/templates/page.chat.json` renders `tht-tarot-reading`, not `tht-chatbot-page`.

---

## 2. The two different products in the repository

The repository contains two generations of UX. They share names and some endpoints, but should not be confused.

| Product | Main frontend files | Current activation | Purpose | Backend fit today |
|---|---|---|---|---|
| **Tarot-reading lead funnel** | `shopify-theme/sections/tht-tarot-reading.liquid`, `templates/page.chat.json`, `api/chat.js` | **Active on `/pages/chat`** | Capture one free question, let the visitor choose three cards, generate and schedule a WhatsApp reading | Current primary flow |
| Home-page intake variant | `shopify-theme/sections/tht-home-chat-intake.liquid` | Defined in `templates/index.json` but marked `disabled: true` | Similar full reading journey on the home page | Same `/api/chat` contract if enabled |
| Future conversational chatbot | `assets/tht-chatbot.js`, `sections/tht-chatbot.liquid`, `sections/tht-chatbot-page.liquid` | Footer widget marked `disabled: true`; no active template selects the full-page section | Multi-turn website conversation with quick replies and browser session history | **Prepared future implementation; needs integration with the current lead-funnel backend before activation** |

### Future chatbot: current integration status

The old widget sends a message/history-based payload to `POST /api/chat` and expects a conversational response. The current backend accepts that shape because its validator is broad, but it now orchestrates a reading lead instead:

- it inserts a `leads` row even when no phone or form fields were supplied;
- it schedules a reading, although no deliverable phone was collected;
- its immediate reply promises a WhatsApp reading rather than producing a true context-aware conversation;
- its `history` input is validated but is not used by `api/chat.js` to create the reading;
- the old widget's `POST /api/event` calls target a handler that imports a non-exported helper and refers to obsolete session fields (see section 11).

This does **not** mean the active reading page is broken, nor that the chatbot work should be treated as dead code. The active product is currently a WhatsApp lead-and-reading funnel. The conversational chat components are retained for a future rollout and need their data contract and backend wiring aligned before they are enabled.

---

## 3. How `/pages/chat` is wired in Shopify

### Template selection

`shopify-theme/templates/page.chat.json` defines one section:

```text
page.chat template
  └─ type: tht-tarot-reading
       └─ section: shopify-theme/sections/tht-tarot-reading.liquid
```

Its current theme settings include the business WhatsApp number and page copy. The section itself reads those settings through Liquid and renders the visitor-facing HTML/JavaScript/CSS.

There is a second `page.reading.json` that uses the same section type. It is another route configuration, not a different backend integration.

### Endpoint configuration

The reading page chooses its backend URL at runtime:

```js
const apiEndpoint = (
  window.THT_BACKEND_ENDPOINT ||
  'https://the-hope-tarot-chatbot.vercel.app'
).replace(/\/$/, '');
```

`window.THT_BACKEND_ENDPOINT` is an optional global override. If it is absent, the page uses the hard-coded Vercel fallback. The browser can see only this public origin; it does not receive the Supabase service-role key, LLM key, AiSensy campaign key, or Vercel secrets.

### Supporting frontend dependency

`shopify-theme/assets/tht-city-autocomplete.js` is loaded by the reading section for the city input. It is entirely local: it ships a bundled city list, suggests matching cities, permits free text, and makes no network call.

---

## 4. What the nearly 3,000-line reading section contains

The current `tht-tarot-reading.liquid` is about **2,980 raw lines**. It is a self-contained Shopify section, not “2,980 lines of chatbot logic.” Most of its size comes from the complete mobile-friendly interface and design system implementation living in one Liquid file.

| Approximate portion | What it contains | Why it exists |
|---:|---|---|
| ~470 lines | Liquid variables, HTML markup, accessibility labels, six visual states, form fields, the card area, final/blocked states, settings-driven text | Shopify sections are self-contained UI components; all DOM required by the journey is here |
| ~970 lines | Inline JavaScript | form validation, custom dropdowns, keyboard-accessible date/time wheels, card selection/reveal, session hand-off, WhatsApp link construction, POST request, blocked response UI |
| ~1,250 lines | Shopify `{% stylesheet %}` CSS | responsive desktop/mobile layout, card fan/reveal animation, form controls, design tokens, status states, final screen, accessibility/reduced-motion rules |
| ~64 lines | Small inline `<style>` overrides | card-back art and a few late CSS overrides |
| ~210 lines | Shopify `{% schema %}` | Theme Editor settings and suggested-question blocks |

### 4.1 The section is responsible for the full UX, not only data submission

The single file implements:

- an intake form split into two phases;
- a custom concern selector and suggested-question selector;
- custom date-of-birth wheels and optional time-of-birth wheels;
- local city autocomplete;
- two card-picking modes: visual card fan or numeric positions 1–77;
- a 77-card client-side deck (the `Death` card is deliberately absent from the website deck);
- card image rendering from Shopify assets;
- selection/reveal animations and responsive layout;
- a final phone step with country-code choices and local digit validation;
- a cosmetic queue position;
- a pre-filled WhatsApp deep link;
- a background-safe browser POST to the backend;
- a final thank-you state, including a special safe state when the backend blocks the question.

This explains the size. The page packages page content, interactive state machine, accessibility interactions, animation, responsive CSS, and Theme Editor schema in one `.liquid` asset.

### 4.2 The visible journey

```text
1. Intake phase 1: name, concern, question
2. Intake phase 2: date of birth, optional time of birth, city
3. Pick three cards visually or by number
4. Reveal three selected cards
5. Enter WhatsApp phone number
6. Submit -> lead saved + WhatsApp window opened
7. Visitor sees cards, queue number, and a reliable “Send on WhatsApp” fallback button
8. Backend later sends the reading to WhatsApp
```

The `confirm` screen and “preparing” screen markup remain for compatibility/visual support, but the normal current flow bypasses the earlier review step and lets visitors correct fields through the form/back link.

### 4.3 Browser-only state and persistence

| Browser state | Stored where | Purpose | Sent to backend? |
|---|---|---|---|
| Intake fields | in-memory `formData` and DOM inputs | Builds both the backend request and WhatsApp message from one data source | yes |
| Chosen cards | in-memory `selectedDeck` | Controls reveal, card summary, request payload, and WhatsApp message | yes |
| Queue number | in-memory `queueNo` | Shows same cosmetic number on final screen and backend records it for WhatsApp thank-you | yes |
| Home-page hand-off | `sessionStorage.tht_home_intake_data` | If a home CTA supplied form data before navigation, pre-fills the reading page and moves to cards | indirectly, once submitted |

The active reading page does **not** persist a multi-turn conversation. The older chatbot widget does use `sessionStorage` for chat history and `localStorage` for visit count/consent, but that widget is inactive in the current footer configuration.

---

## 5. Data collected from the visitor

### 5.1 Reading-page input fields

| User-facing field | Browser field / source | Required by page | Sent to `/api/chat` | Included in WhatsApp pre-fill | Primary database destination |
|---|---|---:|---:|---:|---|
| Name | `name` | yes | yes | yes | `leads.full_name` |
| Concern category | `concern` | yes | yes | yes | carried in transcript; not a dedicated `leads` column |
| Question | `question` | yes | yes | yes | `leads.question` |
| Date of birth | `dob` | yes | yes | yes | `leads.dob` |
| Time of birth | `time_of_birth` / `tob` | no | yes | yes | `leads.time_of_birth` |
| City/place | `place_of_birth` / `pob` | yes | yes | yes | `leads.place_of_birth` |
| Phone number | country code + 10 local digits | yes at final step | yes | yes | `leads.phone` |
| Three cards | browser-selected canonical card names | yes | yes | yes | `leads.card_1`, `_2`, `_3`, `card_summary` |
| Browser context | pathname and referrer hostname | automatic | yes | no | source/page/referrer tracking columns |

### 5.2 The same data intentionally travels over two paths

The page creates two copies of the intake data for two different jobs:

| Destination | Data form | Reason |
|---|---|---|
| Vercel `POST /api/chat` | Structured JSON plus a human-readable `message` summary | Creates the lead, runs safety/dedupe/scoring, schedules/generates the reading |
| `wa.me` deep link | Human-readable multi-line WhatsApp text | The visitor sends it to the business number, opening the WhatsApp service window and allowing a WhatsApp acknowledgement |

The values are read by the shared `readForm()` helper so the backend payload and `wa.me` message use the same field values and selected cards. This reduces drift between what the database records and what arrives in WhatsApp.

### 5.3 Privacy and external sharing map

| Recipient/system | Receives | Why |
|---|---|---|
| Shopify/browser page | all form fields and card choices in browser memory/DOM | visitor fills the form and opens WhatsApp |
| Vercel backend | all submitted fields, full summary text, selected cards, page/referrer context | lead processing and reading workflow |
| Supabase | lead details, transcript, score, event metadata, reading state | durable operational record and scheduling |
| LLM provider | first name, optional DOB/place, question, and cards when a reading is generated; direct-contact parser receives the inbound text | generate reading or extract direct-contact fields |
| AiSensy | delivery phone, contact display name, approved-template variables such as question/cards/reading, tags and selected attributes | WhatsApp delivery/agent routing |
| Make.com webhook | name, phone, DOB, city, time, question, cards, score/status, source, timestamp | current fire-and-forget Google Sheets mirror |
| GA4 | legacy widget sends non-PII event measurements only | analytics; the active reading section itself does not call `/api/event` |

The raw IP address is not intentionally stored by the rate limiter; `clientKey()` derives a salted SHA-256-based key. The Supabase service-role key remains server-side and bypasses RLS; it must never be added to Shopify assets.

---

## 6. Exact request from the reading page to `POST /api/chat`

On final submission, `sendLeadToBackend()` generates a new session ID in this shape:

```text
reading-<random base36 fragment><timestamp base36>
```

It sends a JSON request like this (values abbreviated):

```json
{
  "sessionId": "reading-abc123xyz",
  "message": "Free Question Lead Submission: ...",
  "phone": "917XXXXXXXXX",
  "name": "Visitor name",
  "dob": "YYYY-MM-DD",
  "pob": "City, Country",
  "tob": "HH:MM",
  "question": "Visitor question",
  "concern": "Career and Finance",
  "queueNumber": 123,
  "cards": [
    { "n": "Card name", "i": "asset-file.jpg" },
    { "n": "Card name", "i": "asset-file.jpg" },
    { "n": "Card name", "i": "asset-file.jpg" }
  ],
  "cardSummary": "1. ..., 2. ..., 3. ...",
  "consent": true,
  "visitCount": 1,
  "context": {
    "sourcePage": "/pages/chat",
    "pageType": "tarot-reading",
    "referrer": "referrer-host.example"
  }
}
```

Important implementation details:

- `keepalive: true` is used so the request has a chance to complete after `window.open()` hands the visitor to WhatsApp.
- the page shows its final thank-you/queue view immediately; it does not wait for reading generation;
- a browser/network failure is logged to the console, but the already-opened WhatsApp link is still available to the visitor;
- if the API responds `blocked: true`, the page hides the queue, cards and WhatsApp CTA and displays the safe response instead.

---

## 7. `POST /api/chat`: the orchestration endpoint

`api/chat.js` is the primary entry point for a website form submission.

### 7.1 Request protection and validation

1. `applyCors()` applies the origin allow-list. The empty explicit list fails closed, though code also allows configured The Hope Tarot/MyShopify/localhost host patterns.
2. Only `POST` is accepted (`OPTIONS` returns 204).
3. `readJson()` accepts a JSON body up to the helper’s protected parsing behavior.
4. `validateChatPayload()` validates session ID format, caps string lengths, normalizes aliases, truncates history and card arrays, and builds a structured fallback `message` if no message was supplied.
5. Two fixed-window rate limits are applied through Supabase RPC:
   - session: 12 requests per 60 seconds;
   - salted client-IP key: 30 requests per 60 seconds.

### 7.2 Synchronous path before the HTTP 200 response

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as /api/chat
    participant S as Supabase
    B->>C: JSON lead submission
    C->>S: rate-limit session and IP
    C->>S: find prior lead by last 10 phone digits
    alt duplicate phone
        C-->>B: 200 thank-you response
        C-->>C: background already-asked WhatsApp notice
    else first-time phone
        C->>S: INSERT leads row
        C->>C: safety-screen question
        alt blocked
            C->>S: mark no reading + store transcript/event
            C-->>B: 200 {blocked: true, reply}
        else allowed
            C-->>B: 200 immediate queue/score response
            C-->>C: background work via waitUntil
        end
    end
```

#### Duplicate guard

If `findLeadByPhone()` finds a prior lead with the same last ten digits and a different session ID:

- no new `leads` row is inserted;
- no new reading is generated;
- the browser receives the ordinary thank-you-style response;
- `runAfterResponse()` attempts to send the static `already_asked_question` AiSensy template and stores an event against the original lead.

The lookup deliberately fails open: a database lookup failure should not deny a genuine first-time lead.

#### Safety gate

`screenQuestion()` runs before the LLM. It blocks explicit self-harm, harm to others, child safety/abuse, death prediction, prenatal sex-selection, and intimate/sexual questions. For a blocked question, the endpoint:

- marks `reading_status` as `sent` so the dispatcher will never send a reading;
- saves the user message and canned assistant response in `chat_messages`;
- inserts `safety_blocked` event metadata;
- returns `{ blocked: true, safetyCategory, reply, leadCaptured: true }`.

No reading and no WhatsApp message are scheduled on that path.

### 7.3 Immediate normal response

For a normal first-time submission, the endpoint returns before LLM generation:

```json
{
  "reply": "Namaskar ... your detailed reading will be delivered to WhatsApp ...",
  "score": 0,
  "status": "cold",
  "serviceInterest": "... or null",
  "leadCaptured": true,
  "consultationIntent": false,
  "queueNumber": 123,
  "estimatedTime": "15 to 30 minutes"
}
```

`queueNumber` is from the browser when provided, preserving the number shown in the web UI. The number is cosmetic; delivery timing is controlled by `reading_send_at` and quiet-hour logic.

### 7.4 Background work after response

Vercel can freeze ordinary unfinished promises after a response. `lib/background.js` wraps work in `@vercel/functions` `waitUntil()` so the background task can continue within the 60-second function duration.

The normal background sequence is:

1. Save the user transcript message to `chat_messages`.
2. Update `leads.message_count`, `lead_score`, `lead_status`, and optional `service_interest`.
3. Insert score-signal events into `chat_events`.
4. Fire a non-blocking Make.com webhook with lead details and score.
5. Calculate a separate 1/2/3-star routing classification from concern, age, and city.
6. Create `reading_page_slug`, store `star_rating`/`star_matches`, calculate `reading_send_at`, set `reading_status = pending`.
7. Generate the reading through the configured LLM provider and store it as an `assistant` message when successful.
8. If `READING_DELAY_MODE=instant`, atomically claim and attempt immediate WhatsApp reading delivery (test switch).
9. Run a small opportunistic dispatch batch for other due readings.

The normal production delay is a random time inside the page’s promised 15–30 minute window, reduced by an 8-minute scheduler margin. If it falls during 20:00–08:00 IST by default, `lib/quietHours.js` moves it to a staggered release after 08:00 IST.

---

## 8. Reading generation and the LLM boundary

### Provider selection

`lib/claude.js` chooses the LLM at runtime:

1. `LLM_PROVIDER=anthropic` or `nvidia` can force a provider.
2. Without a forced value, Anthropic is used when `ANTHROPIC_API_KEY` exists.
3. NVIDIA NIM is used only when Anthropic is unavailable and `NVIDIA_API_KEY` exists.
4. If neither key is configured, generation fails safely.

The current code calls Claude via the Messages API and NVIDIA via its OpenAI-compatible chat endpoint. The top-level root `claude.js` is an older single-provider helper; the active reading pipeline imports `lib/claude.js`.

### Data sent to the LLM for a website lead

`lib/reading.js` constructs a reading-specific user prompt containing:

- first name;
- DOB when present;
- place of birth/current city when present;
- exact question;
- the three selected card names.

The prompt sets format, language, tone, length, banned phrases, question-type branching and pregnancy handling. `generateReading()` retries transient failures or style failures, normalizes the result to two parts separated by `|||`, and stores no placeholder if generation fails.

### Why the dispatcher may generate the reading again

If the form-time LLM call times out or returns unusable text, `api/chat.js` leaves no assistant reading in the database. When the scheduled delivery becomes due, `lib/dispatchReadings.js` detects missing/placeholder text and tries again. This prevents a visitor receiving an empty/placeholder “reading.” After the reading has been overdue for three hours and regeneration still fails, the dispatcher has a final graceful fallback message rather than leaving the lead pending forever.

---

## 9. WhatsApp hand-off and inbound processing

### 9.1 Website-to-WhatsApp hand-off

The page’s `buildWhatsAppLink()` creates a URL of this form:

```text
https://wa.me/<business-number>?text=<encoded multi-line intake summary>
```

The text includes name, DOB, city, time, phone, concern, question, and three card names. The visitor’s own WhatsApp client sends it. This matters because the current flow relies on the inbound message to establish an active conversation window and send the queue thank-you after the visitor’s own message.

### 9.2 `POST /api/whatsapp-incoming`

This endpoint is shaped for the current AiSensy incoming-message webhook. It accepts only:

- `POST` for events;
- AiSensy's official `X-AiSensy-Signature` HMAC, or the transitional private `?token=` callback;
- a short `GET` health/verification acknowledgement.

It parses AiSensy's notification envelope and official Message fields (`data.message.phone_number`, `sender`, and `message_content.text`). Raw customer messages are not logged. `message.sender.user` alone enters the user-automation path; the broader `message.created` topic is observational so agent/API/broadcast messages cannot cause a reply loop. Durable notification IDs suppress provider retries.

#### Path A: message belongs to a website lead

1. Look up most recent lead with matching last ten digits.
2. If the reading is complete, send `already_asked_question` once for a direct return message; ignore a repeat website redirect because `/api/chat` already sends that notice.
3. Otherwise do nothing if `star_matches.thank_you_sent` is already true.
4. Do nothing if no reading was scheduled (for example, a safety-blocked submission).
5. During quiet hours, record `thank_you_deferred` and leave the dispatcher to send it later.
6. Otherwise, send `thank_you_reply_v1` via AiSensy with the queue number stored in `star_matches.queue_number`.
7. Persist `thank_you_sent` in the `star_matches` JSON, and insert `thank_you_sent`/`thank_you_failed` in `chat_events`.

The endpoint does not re-parse the website-generated WhatsApp message in this path because all structured information was already posted through `/api/chat`.

#### Path B: direct WhatsApp contact with no website lead

`lib/waDirect.js` is invoked only when no lead exists for the sender number.

Current behavior is a **direct-contact intake flow**, not an open-ended Claude chatbot:

1. A message that looks like the website’s own `wa.me` summary is ignored to avoid a race-created duplicate.
2. A bare greeting is stored as `awaiting_info` in `wa_direct_sessions`; the system sends nothing because it expects AiSensy’s native dashboard welcome message to ask for details.
3. A more substantive message is sent to the LLM for JSON extraction of `name`, `dob`, and `question`.
4. The extracted values are merged with earlier messages from the same phone number.
5. Until name, a valid DOB, and question are present, the direct session remains `awaiting_info` and the backend does not nag/send an answer.
6. Once sufficient information exists, it applies the same deterministic safety screen used by the website. A blocked question is retained for audit but never scheduled as a tarot reading.
7. For a safe question, it draws three random cards from the same 77-card, Death-free deck used by the website, creates a new `leads` row with `source/page_type = wa_direct`, and schedules a normal reading.
8. It sends the same thank-you queue template immediately unless quiet hours defer it.
9. The normal dispatcher later generates/delivers the same reading template as website leads.

Direct contacts therefore join the same lead table and delivery engine, but they do not pick cards in a browser. The direct path currently uses the LLM to **extract intake fields**, rather than answer every inbound WhatsApp question as a multi-turn chatbot.

---

## 10. Scheduled delivery: every way a reading can be dispatched

`lib/dispatchReadings.js` is the shared queue worker. It only sends rows where:

```text
reading_status = pending
AND reading_send_at <= now()
```

### Dispatch drivers

| Driver | How it calls the worker | Frequency / role |
|---|---|---|
| Supabase `pg_cron` + `pg_net` | `GET /api/dispatch-readings` with `Bearer CRON_SECRET` from Supabase Vault | Intended primary driver, every five minutes |
| Website submission backstop | `api/chat.js` calls `dispatchDueReadings({ limit: 3, reason: 'piggyback' })` in its background work | Runs only when new site leads submit |
| Vercel Cron | `GET /api/dispatch-readings` | Daily at `30 3 * * *`; safety net because the Hobby plan is limited |
| Test mode | `api/chat.js` atomic-claims its own newly generated reading | Immediate only when `READING_DELAY_MODE=instant` |

The dispatcher prevents double sends through an atomic update:

```text
pending -> sending -> sent | failed
```

Only the process that successfully changes a row from `pending` to `sending` may send it. Claims older than eight minutes are recovered to `pending`, allowing a future dispatch run to retry after a serverless interruption.

### Dispatcher behavior per lead

1. Stop completely during configured quiet hours.
2. Recover stale `sending` claims.
3. Fetch due leads ordered by scheduled time.
4. Atomically claim each lead.
5. If the website/direct thank-you has not been sent, send it first and reschedule the reading five minutes later by default so the two messages do not collide.
6. Read latest assistant message from `chat_messages`.
7. Regenerate it if absent or placeholder, subject to remaining Vercel time budget.
8. Send the AiSensy `reading_ready_v4` template with question, cards, and flattened reading text.
9. Update lead state and record an event with provider message ID/destination/error.

Important naming nuance: `whatsapp_reading_delivered` / `reading_status=sent` initially means **AiSensy accepted the campaign API request**. The `message.status.updated` webhook now records the later `SENT`, `DELIVERED`, `READ`, or `FAILED` provider status. A final `FAILED` reading status corrects the lead to `reading_status=failed` and `whatsapp_sent=false`.

---

## 11. Endpoint catalogue and data contracts

| Endpoint | Caller | Authentication / protection | Main request data | Response / side effects | Current status |
|---|---|---|---|---|---|
| `POST /api/chat` | Active reading page; future chatbot; home intake if enabled | CORS allow-list, body validation, session/IP rate limits | lead fields, question/cards, full message, queue number, browser context | synchronous lead insert/duplicate/safety result; background scoring, LLM, scheduling, Make webhook, dispatch | **Primary active endpoint; future chatbot requires contract alignment** |
| `POST /api/whatsapp-incoming` | AiSensy Project Webhook | official HMAC signature or transitional query token | notification envelope for five selected topics | handles inbound user intake, repeat notice, delivery status, idempotency, and agent state | Implemented; dependent on webhook configuration/current provider plan |
| `GET` or `POST /api/dispatch-readings` | Supabase pg_cron, Vercel Cron, manual secure trigger | `Authorization: Bearer <CRON_SECRET>` | no application body required | drains due reading queue; sends/retries/schedules WhatsApp messages | **Primary delivery worker** |
| `GET /api/reading?r=<hex slug>` | Potential hosted reading page | slug acts as bearer-like lookup key; CORS hard-coded to site origin | reading-page slug | returns name, cards, question, latest assistant reading; no phone/DOB | Implemented but not part of active `/pages/chat` journey |
| `POST /api/event` | Future `tht-chatbot.js` uses `sendBeacon`/fetch | CORS, IP rate limit, event validator | session ID, interaction event, optional phone | intended to update lead score | **Future integration endpoint; its current handler must be aligned with the current Supabase helper/schema before activation** |

### `GET /api/reading`

`api/reading.js` reads a lead by `reading_page_slug` and returns only:

```json
{
  "name": "...",
  "cards": "...",
  "question": "...",
  "reading": "... or null"
}
```

It is designed for a hosted reading page. The active WhatsApp delivery template currently embeds the reading text rather than linking to this endpoint, so it is not a dependency of the active reading flow.

### `POST /api/event` — future integration requirement

The future chatbot front end is designed to use this for `whatsapp_click`, `booking_click`, and `consultation_click`. Before the chatbot is enabled, this endpoint needs its planned integration work: its handler imports `getSession` from `lib/supabase.js`, and that module does not currently export it. It also refers to historical `chat_sessions`-style fields such as `contact_email`, `contact_phone`, and `consent_granted`, while the active storage model is `leads`. These are implementation items to complete, not a reason to remove the feature.

Until that integration work is completed, requests to this endpoint will fail before completing normal event scoring. The active `tht-tarot-reading.liquid` section does not call it, so this does not block a form lead/reading. It is important context for the planned future activation of the widget.

---

## 12. Supabase data model and how records connect

### `leads`: the central record

One unique `session_id` identifies a submitted free-question lead. The page always creates a fresh reading session ID. Important groups of fields:

| Purpose | Fields |
|---|---|
| Person and reading input | `full_name`, `phone`, `email`, `dob`, `place_of_birth`, `time_of_birth`, `question`, `card_1`, `card_2`, `card_3`, `card_summary` |
| Lead operations | `lead_score`, `lead_status`, `service_interest`, `message_count`, `visit_count` |
| AiSensy/delivery | `star_rating`, `star_matches`, `whatsapp_sent`, `whatsapp_msg_id`, `reading_page_slug`, `reading_send_at`, `reading_status` |
| Attribution | `source`, `source_page`, `page_type`, `referrer_host`, `utm_source`, `utm_medium`, `utm_campaign` |
| Record lifecycle | `created_at`, `updated_at` |

### Supporting tables

| Table | Relationship | What is stored |
|---|---|---|
| `chat_messages` | many rows per `leads.session_id` | incoming summary/direct message (`user`) and generated reading/safety reply (`assistant`) |
| `chat_events` | many rows per `leads.session_id` | scoring signals and WhatsApp/thank-you/safety event audit metadata |
| `chat_rate_limit` | keyed independently | fixed-window request counts; keys include session or salted IP hash |
| `wa_direct_sessions` | one row per last-10-digit phone | direct WhatsApp intake state, raw message, extracted fields, link to created lead |
| `wa_webhook_events` | one row per AiSensy notification id | durable idempotency, topic/message ids, processing result, and retry attempt |
| `phone_otps` | future/previous OTP migration | OTP data-table definition remains, but the current active code has no OTP endpoints or flow wired to it |

### Data protection model

RLS is enabled on the central tables with no permissive `anon`/`authenticated` policies. The Vercel backend uses `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS. The direct-contact sessions table is similarly backend-only. Schema/pg_cron migrations are applied manually in Supabase SQL Editor, not through the API.

---

## 13. Lead score and star routing are different systems

| System | Output | Inputs | Purpose |
|---|---|---|---|
| 0–100 lead scoring | `lead_score`, `lead_status` = `cold`, `warm`, `hot` | message keywords/length, contact, repeat visit, etc. | sales priority/analytics |
| Star classification | `star_rating` = 1, 2, 3 and `star_matches` JSON | concern type, age from DOB, city | AiSensy tag/agent routing |

`api/chat.js` computes a quick score before returning, then persists the actual signals in background work. Scoring is recomputed from event history rather than monotonically incremented, so a retry cannot simply inflate a score. Star classification is additive and does not alter the 0–100 score.

---

## 14. Environment variables by responsibility

Values are intentionally omitted. These categories show which integration owns which configuration.

| Responsibility | Variables used by current code |
|---|---|
| Browser origin and rate-limit privacy | `ALLOWED_ORIGINS`, `IP_HASH_SALT` |
| Supabase server access | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| LLM routing | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_MAX_TOKENS`, `ANTHROPIC_EFFORT`, `NVIDIA_API_KEY`, `NVIDIA_MODEL`, `NVIDIA_MAX_TOKENS`, `LLM_PROVIDER`, `SYSTEM_PROMPT` |
| AiSensy sending | `AISENSY_CAMPAIGN_API_KEY`, `AISENSY_ENDPOINT`, `AISENSY_CAMPAIGN_NAME_READING_READY`, `AISENSY_CAMPAIGN_NAME_THANK_YOU`, `AISENSY_CAMPAIGN_NAME_ALREADY_ASKED` |
| AiSensy inbound authentication | `AISENSY_WEBHOOK_SHARED_SECRET`, optional `AISENSY_PROJECT_ID`, transitional `WHATSAPP_INBOUND_SECRET` |
| Dispatch authorization/scheduling | `CRON_SECRET`, `MORNING_THANKYOU_READING_GAP_MIN`, `READING_DELAY_MODE` |
| Quiet hours | `QUIET_HOURS_ENABLED`, `QUIET_START_IST_HOUR`, `QUIET_END_IST_HOUR`, `QUIET_MORNING_SPREAD_MIN` |
| Lead scoring/config | `SCORING_OVERRIDES` |
| Spreadsheet mirror | `MAKE_WEBHOOK_URL` |

### Configuration/documentation drift to be aware of

The project has been changed quickly and some `.env.example` comments and older Markdown documentation describe prior provider/model behavior. For example, current `lib/claude.js` makes Claude primary when configured, while older config text describes NVIDIA as primary. The active source code and deployed environment should be treated as the current operational authority; `.env.example` is useful but not a guarantee of current live settings.

---

## 15. End-to-end flow walkthroughs

### A. Normal website visitor

```text
Visitor enters details and chooses cards
  -> browser validates fields locally
  -> browser creates a fresh reading session ID and cosmetic queue number
  -> browser POSTs complete lead payload to /api/chat
  -> browser opens wa.me pre-filled hand-off
  -> /api/chat rate-limits, deduplicates, inserts a lead and safety-screens
  -> /api/chat responds immediately
  -> background task stores messages/events/score, star routing and send schedule
  -> background task generates the reading if possible
  -> visitor sends their pre-filled WhatsApp message
  -> AiSensy webhook calls /api/whatsapp-incoming
  -> backend sends a queue thank-you template
  -> pg_cron/piggyback reaches the scheduled time
  -> dispatcher claims row, regenerates reading if necessary, sends reading template
  -> lead records final provider acceptance as sent/failed
```

### B. Website visitor with duplicate phone

```text
Browser POST -> /api/chat -> prior same last-10-digit phone found
  -> no new lead / no new LLM reading
  -> immediate thank-you style browser response
  -> background static “already asked” WhatsApp template attempt
```

### C. Website visitor with blocked/safety question

```text
Browser POST -> /api/chat -> safety category matched
  -> no LLM and no WhatsApp delivery
  -> user + safe canned response stored in transcript
  -> reading queue disabled for this lead
  -> browser changes final UI to show the safe response only
```

### D. Person messages WhatsApp directly

```text
AiSensy webhook -> /api/whatsapp-incoming
  -> verify X-AiSensy-Signature (or transitional private URL token)
  -> accept only message.sender.user as the inbound automation trigger
  -> no existing website lead found
  -> bare greeting: record awaiting_info, let AiSensy native welcome handle it
  -> later details message: LLM extracts name/DOB/question
  -> fields accumulate per phone tail in wa_direct_sessions
  -> sufficient details: safety screen + random cards + normal lead row + schedule
  -> thank-you now (unless quiet hours) and reading later through same dispatcher
```

---

## 16. Important operational observations

1. **The frontend always generates the cards client-side.** The backend accepts the three card names sent by the browser; it does not independently reproduce browser card selection. Direct WhatsApp contacts are the exception: their three cards are randomly chosen server-side from the same 77-card, Death-free deck.
2. **Website lead creation occurs before the user actually sends the WhatsApp message.** The `wa.me` click is intentionally a second confirmation/handoff channel. A visitor could close WhatsApp after the lead has already been stored, which is why inbound thank-you state is tracked separately.
3. **The browser queue number and backend schedule are different concepts.** The number is cosmetic but kept consistent with the thank-you template; delivery timing is driven by `reading_send_at`, dispatch cadence, and quiet hours.
4. **A reading may be generated twice in failure cases.** The dispatcher regenerates only if form-time generation produced no usable result; it is a reliability mechanism, not normal duplicate interpretation.
5. **The direct WhatsApp experience depends on AiSensy configuration outside the repository.** The backend code expects an inbound webhook to be configured and assumes AiSensy’s native welcome message asks a bare new contact for details. No backend source code alone can activate that inbound path.
6. **AiSensy campaign acceptance and recipient status remain separate.** Campaign acceptance is recorded first; `message.status.updated` later records delivery/read/failure evidence and corrects a final reading failure on the lead.
7. **The previous explicit chatbot has been superseded operationally.** Do not reactivate its section or `/api/event` integration without aligning it to the current `leads` model and deciding whether it should be a real multi-turn bot or a bridge into the form/WhatsApp funnel.

---

## 17. Source files reviewed for this record

### Active reading funnel and Shopify wiring

- `shopify-theme/templates/page.chat.json`
- `shopify-theme/templates/page.reading.json`
- `shopify-theme/sections/tht-tarot-reading.liquid`
- `shopify-theme/sections/tht-home-chat-intake.liquid`
- `shopify-theme/assets/tht-city-autocomplete.js`
- `shopify-theme/layout/theme.liquid`
- `shopify-theme/sections/footer-group.json`

### Backend and integrations

- `api/chat.js`
- `api/whatsapp-incoming.js`
- `api/dispatch-readings.js`
- `api/reading.js`
- `api/event.js`
- `lib/reading.js`
- `lib/claude.js`
- `lib/safety.js`
- `lib/dispatchReadings.js`
- `lib/aisensy.js`
- `lib/waDirect.js`
- `lib/background.js`
- `lib/quietHours.js`
- `lib/starClassify.js`, `lib/starTargets.js`, `lib/phone.js`
- root `validate.js`, `http.js`, `supabase.js`, `scoring.js`, `scoring-config.js`, `prompt.js`
- `schema.sql` and all current migrations under `supabase/migrations/`
- `vercel.json`, `.env.example`, `package.json`
- legacy chatbot assets/sections for comparison: `assets/tht-chatbot.js`, `sections/tht-chatbot.liquid`, `sections/tht-chatbot-page.liquid`, `snippets/tht-chatbot-mount.liquid`

---

## 18. Plain-language conclusion

The current system is a deliberate multi-stage funnel:

**The website collects the question and card choices. Vercel turns that into a secure lead and a scheduled job. Supabase keeps the durable state. The visitor’s own WhatsApp message confirms the channel. The LLM creates the reading. The scheduler and AiSensy deliver it.**

The main code-heavy frontend file is large because it owns the entire polished, responsive card-draw experience—not because it contains the LLM or secrets. The business logic, credentials, data persistence, safety checks, lead scoring, retries, quiet hours, and WhatsApp delivery live server-side.
