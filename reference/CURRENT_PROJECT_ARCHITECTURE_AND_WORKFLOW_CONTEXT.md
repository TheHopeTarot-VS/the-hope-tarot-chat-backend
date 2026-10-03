# The Hope Tarot: Current Project Architecture and Workflow Context

**Prepared:** 2026-08-19  
**Workspace examined:** `D:\Work\workspace\the-hope-tarot-chat-backend`  
**Purpose:** self-contained technical and operational context for continuing work in a new chat.

## 1. Evidence, scope, and confidence rules

This document was produced from the files currently present in the workspace. It does not rely on conversational memory as evidence.

Evidence labels used below:

- **Confirmed in current code:** directly implemented by an active imported module or active Shopify asset.
- **Confirmed by local tests:** exercised by the current automated tests in this workspace.
- **Documented intent:** stated in a comment, migration, or older project document, but not independently verified against a live service.
- **Unverified live state:** depends on Vercel, Supabase, Shopify, AiSensy, Anthropic/NVIDIA, Make, or Meta configuration that was not inspected from this workspace during preparation.
- **Inference:** a conclusion derived from code behavior; it is explicitly marked and should be validated before production decisions.

### Current verification result

`npm test` was run on 2026-08-19. All **81 tests passed**, with 0 failures. This verifies the local code paths covered by the tests. It does **not** prove that:

- this exact working tree is deployed to Vercel;
- this exact Shopify theme revision is live;
- all Supabase migrations are applied;
- the Supabase five-minute cron and Vault secret are operational;
- AiSensy has the expected five topics enabled;
- the configured AiSensy templates are approved and match the expected variable count;
- live environment variables match `.env.example` or local files;
- a real message is accepted, delivered, and read by WhatsApp.

Those items are therefore labeled unverified where relevant.

### Working-tree status at preparation time

The Git working tree is not clean. It contains modified and untracked files. The current behavior described here is the behavior of the **workspace as it exists now**, including those local changes. It must not be assumed to be the behavior of the last commit or the live deployment.

Notable current local changes include stricter question validation, the direct-message intake classifier, the 77-card Death-free deck, LLM response quality limits, agent-handoff guards, dispatcher fixes, frontend auto-draw changes, and their tests.

---

## 2. Executive summary

The project has two customer-entry workflows that converge on one delivery queue:

1. **Website/Shopify workflow**
   - The visitor completes the `/pages/chat` intake form.
   - The browser selects three random tarot cards, submits a lead to the backend, and opens WhatsApp with a pre-filled message.
   - The backend immediately validates and stores the lead and reading schedule.
   - The visitor sends the pre-filled message in WhatsApp.
   - The AiSensy inbound webhook matches that message to the website lead and sends the thank-you template.
   - A shared dispatcher later sends the reading template.

2. **Direct-WhatsApp workflow**
   - A person messages the business directly, commonly through a Meta ad.
   - AiSensy's native welcome message asks for their details. The backend does not duplicate this welcome.
   - Incoming user bubbles are collected for a five-minute quiet window.
   - A structured LLM classifier extracts optional name/DOB and exactly one coherent concern. It never answers the question.
   - If no genuine question exists, nothing is sent and no reading lead is created.
   - If a genuine question exists, the backend creates the lead, draws three random cards, sends the same thank-you template, and schedules the reading through the same dispatcher used by website leads.

The shared pipeline uses:

- Shopify theme code for the website UI;
- Vercel serverless functions for HTTP endpoints;
- Supabase for leads, messages, events, queue state, direct-intake state, idempotency, and rate limits;
- Anthropic Claude or NVIDIA as the LLM provider;
- AiSensy Campaign API for outbound WhatsApp templates;
- AiSensy Project Webhooks for inbound messages, status updates, and agent handoff;
- Supabase `pg_cron`/`pg_net`, website-traffic piggyback dispatch, and a Vercel daily safety-net cron to drain the queue.

---

## 3. High-level architecture

```text
                         WEBSITE ENTRY
Shopify /pages/chat
  tht-tarot-reading.liquid
  tht-tarot-reading.css
  tht-tarot-intake.js
          |
          | POST /api/chat                   opens pre-filled wa.me
          v                                           |
      Vercel backend                                  v
          |                                     Customer WhatsApp
          |                                           |
          v                                           | message.sender.user
      Supabase <---------------------------------------v
   leads/messages/events                 /api/whatsapp-incoming
          ^                                           |
          |                                           |
          +------------------+------------------------+
                             |
                             v
                    shared scheduled queue
                  /api/dispatch-readings
                             |
                    LLM reading generation
                             |
                    AiSensy Campaign API
                             |
                             v
                       Customer WhatsApp


                      DIRECT WHATSAPP ENTRY
Meta ad / direct WhatsApp
          |
          v
AiSensy native welcome message
          |
          | customer sends one or more bubbles
          v
/api/whatsapp-incoming
          |
          v
wa_direct_sessions: collect until 5 minutes quiet
          |
          v
structured intake classifier
          |
     +----+--------------------+
     |                         |
no genuine question       genuine question
send nothing              create lead + draw cards
                              |
                         thank-you template
                              |
                         shared queue above
```

---

## 4. Technology and service boundaries

| Layer | Current implementation | Responsibility |
|---|---|---|
| Storefront | Shopify Liquid, CSS, browser JavaScript | Intake UI, local field validation, random card selection, backend POST, pre-filled WhatsApp handoff |
| API runtime | Vercel serverless, Node.js 20+ ES modules | Validation, orchestration, webhooks, scheduling, outbound calls |
| Database | Supabase/PostgreSQL | Leads, transcripts, events, queue state, direct-intake buffer, idempotency, rate limiting |
| LLM | Anthropic Claude primary when configured; NVIDIA fallback | Direct-intake classification and reading generation |
| WhatsApp BSP | AiSensy | Native welcome, Project Webhooks, Campaign API templates, agent dashboard |
| Scheduler | Supabase `pg_cron` + `pg_net`; piggyback drain; Vercel daily cron | Finalize five-minute direct intakes and deliver due readings |
| Optional mirror | Make webhook | Mirrors website lead data, apparently for Google Sheets or downstream automation |

The backend is still an **AiSensy-based** architecture. The repository contains a Meta Cloud API migration guide, but the active outbound client and webhook parser are AiSensy-specific.

---

## 5. Repository map: active, compatibility, future, and stale files

### 5.1 Active backend endpoints

- `api/chat.js` - website lead submission and background enrichment.
- `api/whatsapp-incoming.js` - Vercel route wrapper; its **active default export** is `lib/whatsappIncomingHandler.js`.
- `api/dispatch-readings.js` - authenticated queue drain and direct-intake finalizer.
- `api/reading.js` - read-only hosted-reading lookup by slug.
- `api/event.js` - interaction event/scoring endpoint; currently has an import defect described under remaining issues.

### 5.2 Active shared modules

- `lib/aisensy.js` - outbound AiSensy Campaign API and template variable contracts.
- `lib/aisensyWebhook.js` - webhook authentication, topic constants, payload normalization, event key generation.
- `lib/whatsappIncomingHandler.js` - active webhook orchestration.
- `lib/waDirectIntake.js` - durable five-minute direct-message collection/finalization.
- `lib/waDirect.js` - direct-session helpers, card draw, schedule calculation, compatibility exports.
- `lib/intakeQuestion.js` - deterministic genuine-question gate and Meta default/noise filtering.
- `lib/intakeResolver.js` - structured LLM intake classifier.
- `lib/dispatchReadings.js` - queue worker, ordering, retries, handoff guards, final reading send.
- `lib/reading.js` - reading prompt, few-shot behavior, generation retries, quality gate.
- `lib/readingText.js` - delivery-time greeting stripping.
- `lib/claude.js` - active LLM provider abstraction.
- `lib/tarotDeck.js` - canonical backend 77-card deck with Death removed.
- `lib/safety.js` - deterministic safety categories before reading generation.
- `lib/quietHours.js` - IST quiet-hour scheduling and morning staggering.
- `lib/background.js` - Vercel `waitUntil()` integration.
- `lib/phone.js` - phone normalization/masking.
- `lib/starClassify.js` and `lib/starTargets.js` - star-routing classification.
- `lib/supabase.js`, `lib/http.js`, `lib/validate.js`, `lib/scoring.js` - compatibility re-exports of root implementations.

### 5.3 Active Shopify files

- `shopify-theme/sections/tht-tarot-reading.liquid` - Liquid assignments, accessible markup, runtime config, schema.
- `shopify-theme/assets/tht-tarot-reading.css` - page styling and responsive layout.
- `shopify-theme/assets/tht-tarot-intake.js` - **active** single-form/automatic-card workflow.
- `shopify-theme/templates/page.chat.json` - `/pages/chat` template configuration.
- `shopify-theme/templates/page.reading.json` - reading-page template configuration.

The section loads `tht-tarot-intake.js` directly. Therefore it, not `tht-tarot-reading.js`, is the active browser controller for this section.

### 5.4 Retained future implementation, not accidental dead code

The Liquid section still contains hidden/manual card-picker screens and suggested-question blocks. The section header explicitly identifies these as **future implementation scaffolding**. They are not part of the active automatic-draw flow and should be documented as future work rather than removed casually.

`shopify-theme/assets/tht-tarot-reading.js` is the older/manual multi-screen controller. It is not loaded by the current section. It should be treated as retained compatibility/future material until the owner decides otherwise.

The older root chatbot files (`tht-chatbot*.liquid`, `tht-chatbot.js`, `tht-chatbot.css`) belong to the older chatbot/page implementation, not the active tarot intake controller.

### 5.5 Stale or duplicated implementation surfaces

- `api/whatsapp-incoming.js` still contains an older handler body above the active imported default export. That older body is not the route's active export.
- Root `claude.js` is an older client. Active modules import `lib/claude.js`.
- Root and `lib/` versions of HTTP, validation, scoring, and Supabase exist because `lib/` currently re-exports root implementations.
- `supabase/schema.sql` defines a different older `chat_sessions` schema, while root `schema.sql` defines the active `leads` schema used by current code. Root `schema.sql` plus migrations is the relevant database contract for this application.
- `phone_otps` has a migration, but no active OTP API routes or OTP library are present in the current file inventory. It is not part of the active form flow.

---

## 6. Active Shopify `/pages/chat` frontend

### 6.1 Component structure

The current page is one Shopify section component split by responsibility:

- Liquid: markup, schema, theme-editor settings, configuration JSON.
- CSS: presentation and responsive ordering.
- JavaScript: form state, validation, card draw, API call, and WhatsApp handoff.

The split reduces the need to evaluate one very large Liquid file for every style or behavioral change.

### 6.2 Current fields and browser requirements

The active form collects:

1. Name - required by active browser validation.
2. Concern - required by active browser validation.
3. Question - required by active browser validation.
4. Date of birth - required by active browser validation and stored as `YYYY-MM-DD`.
5. WhatsApp number - required as a 10-digit local number plus selected country code.

City/place of birth and time of birth are not displayed in the active form. The backend validator still accepts those legacy fields for backward compatibility.

Current selectable concerns are:

- Love/Relationships and Marriage
- Career and Finance
- Divorce
- Visa
- Family
- Others

Health and pregnancy are not exposed as concern options on the active website form.

### 6.3 Theme-editor modularity

The current section schema makes the main copy editable through the Shopify theme editor, including:

- eyebrow, heading, and description;
- guide image and credit line;
- automatic-draw note;
- three trust bullets;
- field labels/placeholders;
- submit button and trust microcopy;
- phone label/note;
- final-screen copy, service link, and business WhatsApp number.

The configured page template currently uses the trust copy and Dr. Sneha Jain image/credit requested during the redesign.

### 6.4 Automatic card draw

On a valid form submission, the browser draws three distinct cards without user selection. The frontend deck contains 77 cards and excludes Death. The tests compare this behavior with the backend deck contract.

The cards are included in:

- the backend JSON payload as `cards[]` and `cardSummary`;
- the final website display;
- the pre-filled WhatsApp message.

### 6.5 Browser submission order

On submit, the browser currently performs these actions without awaiting one before the next:

1. Prevents a second submission in the same page state.
2. Draws three cards.
3. Generates a cosmetic queue number from 90 through 150.
4. Constructs the pre-filled `wa.me` link.
5. Starts `POST /api/chat` using `fetch(..., { keepalive: true })`.
6. Renders the cards and queue information.
7. Moves to the final screen.
8. Opens the WhatsApp link in a new tab/window.

The backend request is asynchronous and is not awaited before WhatsApp opens. This is actual current code behavior.

### 6.6 Backend base URL used by the browser

The JavaScript uses:

```text
window.THT_BACKEND_ENDPOINT
```

when set, otherwise it falls back to:

```text
https://the-hope-tarot-chatbot.vercel.app
```

The webhook/scheduler files reference the custom API host `https://api.thehopetarot.in`. Whether `window.THT_BACKEND_ENDPOINT` is set to that custom host in the live theme is **unverified**. This difference should be checked during live verification.

---

## 7. Website workflow in exact sequence

### 7.1 Browser to backend

The browser sends this effective payload to `POST /api/chat`:

```json
{
  "sessionId": "reading-<random><timestamp>",
  "message": "structured lead summary",
  "phone": "<country-code><10-digit-number>",
  "name": "<name>",
  "dob": "YYYY-MM-DD",
  "question": "<question>",
  "concern": "<selected concern>",
  "queueNumber": 90,
  "cards": [{ "n": "Card name", "i": "image file" }],
  "cardSummary": "1. ..., 2. ..., 3. ...",
  "consent": true,
  "visitCount": 1,
  "context": {
    "sourcePage": "/pages/chat",
    "pageType": "tarot-reading",
    "referrer": "<referring hostname>"
  }
}
```

The exact queue number varies. UTM values are accepted by the backend if provided inside `context.campaign`, although the active intake snippet shown does not populate them.

### 7.2 Synchronous `/api/chat` stage

`api/chat.js` performs the following before returning:

1. Applies CORS and permits `OPTIONS`/`POST` only.
2. Reads a body limited to approximately 64 KB.
3. Validates the payload shape and lengths.
4. Sanitizes and verifies the question with the deterministic genuine-question gate.
5. Rejects invalid/noise questions with HTTP 400 and `code: question_required` **before** duplicate lookup, DB writes, LLM work, or templates.
6. Applies session and hashed-IP rate limits through Supabase.
7. Looks up an existing lead by the phone's last 10 digits.
8. For an earlier lead, creates no new row and schedules only `already_asked_question` in background.
9. For a new lead, runs the deterministic safety screen.
10. Computes the queue number and reading schedule unless safety-blocked.
11. Inserts the lead and its delivery state as the critical database write.
12. If safety-blocked, stores the safe response and makes the row non-dispatchable; no WhatsApp template or LLM reading is sent.
13. Otherwise computes an initial lead score and returns HTTP 200 with queue/ETA information.

The backend must store the lead before background enrichment because the visitor may send the WhatsApp handoff immediately.

### 7.3 Background website stage

After the HTTP response, `runAfterResponse()` keeps the following work alive using Vercel `waitUntil()` where available:

1. Store the user message.
2. Store scoring events and update lead score/status/service interest.
3. Mirror the lead to `MAKE_WEBHOOK_URL`.
4. Compute star rating and metadata.
5. Generate a reading with the strict reading prompt and quality gate.
6. Store the assistant reading if generation succeeds.
7. If `READING_DELAY_MODE=instant`, attempt immediate dispatch for testing.
8. Otherwise opportunistically dispatch up to three older due readings if time remains.

If reading generation fails at submission time, the row stays scheduled. The dispatcher tries generation again before delivery.

### 7.4 WhatsApp handoff and thank-you

The browser-generated message begins with a recognizable website signature and includes the same fields and cards. The user must actually press Send in WhatsApp; opening `wa.me` alone does not create an inbound webhook.

When AiSensy sends `message.sender.user`:

1. The webhook authenticates and acknowledges the request.
2. The handler matches the phone to the latest lead.
3. The website signature prevents the message from being treated as a new direct-WhatsApp lead.
4. For a pending, valid website lead, it sends `thank_you_reply_v1`, unless quiet hours defer it.
5. It records `thank_you_sent` in `star_matches` so the dispatcher does not repeat it.

### 7.5 Website message sequence

For a valid first-time website lead during sendable hours:

```text
Website form submitted
  -> lead and reading schedule stored
  -> WhatsApp opens with pre-filled website message
  -> user sends that message
  -> message.sender.user webhook
  -> thank_you_reply_v1
  -> scheduled wait
  -> reading_ready_v8 or v7/v5 fallback according to configuration
  -> human agent may intervene
```

For a repeat phone number:

```text
Website form submitted
  -> no new lead
  -> no new reading
  -> already_asked_question
```

The website duplicate branch currently sends `already_asked_question` directly from `/api/chat`; the later recognizable website redirect is ignored by the inbound repeat path to avoid a second copy.

---

## 8. Direct-WhatsApp workflow in exact sequence

### 8.1 Entry and welcome behavior

The backend does not send the initial details form for a bare greeting. The code assumes AiSensy's native welcome message already asks for name, DOB, and one free question.

This AiSensy welcome behavior is a **documented dependency**. Its actual live configuration was not verified from the repository.

### 8.2 Authoritative inbound topic

Only `message.sender.user` enters the customer automation path. `message.created` is deliberately too broad because it can represent USER, AGENT, API, SYSTEM, assistant, or broadcast messages.

When `message.created` has sender `USER`, it is ignored as a duplicate topic. When its sender is `AGENT`, it is treated as proof of human takeover.

### 8.3 Five-minute durable collection window

Each useful customer bubble is appended to `wa_direct_sessions.raw_message`. The row's `updated_at` is the durable timer.

- Default quiet interval: 5 minutes.
- Configurable by `WHATSAPP_INTAKE_WAIT_MINUTES` from 1 to 30 minutes.
- No webhook function sleeps for five minutes.
- Each new useful bubble moves the effective due time forward.
- A new bubble during classification invalidates the current claim so incomplete data is not finalized.
- The dispatcher finalizes at most one due direct intake per run under its current budget.

The following do not become question candidates:

- Meta ad default questions and known variants;
- acknowledgements such as `sent` or `done`;
- greetings, including punctuated forms such as `?Hii`;
- form labels without values;
- names, dates, locations, and incomplete fragments.

### 8.4 Intake classifier

After five quiet minutes, `lib/intakeResolver.js` makes a structured LLM call. Its job is classification and extraction only.

It returns:

- optional name;
- optional DOB;
- decision: `no_question`, `one_concern`, or `multiple_concerns`;
- one selected question;
- concern, subject, and direction;
- excluded concerns.

Rules confirmed in code:

- Name and DOB are optional.
- A genuine question is mandatory.
- A question mark is not proof of a question.
- Closely related subquestions about the same real-world concern, subject, and target outcome stay together.
- Different domain, different person/subject, or different target outcome makes a different concern.
- If multiple concerns exist, the **first complete coherent concern in chronological order** is selected.
- The classifier never answers the customer.
- An authoritative `no_question` decision cannot be replaced by a punctuation-based fallback.
- Classifier outage or invalid JSON fails closed: the buffer returns to `collecting`; no lead, cards, thank-you, or reading is created.

The deterministic `isUsableQuestion()` gate runs after the classifier. The LLM classifier is therefore not the only control.

### 8.5 No-question behavior

If no genuine question remains:

```text
status -> awaiting_info
name/DOB may be retained
no lead is created for a new direct contact
no cards are drawn
no thank-you is sent
no reading is generated
no reading template is sent
```

### 8.6 Valid-question behavior

For a genuine direct question:

1. Recheck the phone for a website or other lead created during the collection window.
2. Screen both the complete intake and selected question for safety.
3. Create or repair a `leads` row with `source/page_type = wa_direct`.
4. Draw three distinct random cards from the 77-card Death-free deck.
5. Compute queue number, star metadata, and reading schedule.
6. Store selected concern/direction and any excluded concern metadata in `star_matches`.
7. Mark the direct session `processed`.
8. Recheck human handoff.
9. Send `thank_you_reply_v1`, unless quiet hours hold it.
10. Best-effort generate and store the reading.
11. The shared dispatcher later sends the reading template.

### 8.7 Direct-message sequence

```text
Customer messages business directly / through Meta ad
  -> AiSensy native welcome message (external configuration)
  -> customer sends details in one or multiple bubbles
  -> message.sender.user webhooks
  -> useful content buffered
  -> five minutes since latest useful bubble
  -> structured classification + deterministic validation
       | no genuine question -> send nothing, await more information
       | genuine question    -> create lead, draw cards, schedule
  -> thank_you_reply_v1
  -> scheduled wait
  -> reading_ready_v8 or configured fallback
  -> agent may intervene
```

For a phone whose free reading is already complete:

- a verified new question may receive `already_asked_question` once;
- an ad default, greeting, punctuation, name, date, acknowledgement, or fragment receives no automated template;
- a website redirect receives no duplicate repeat notice.

---

## 9. AiSensy webhook contract

### 9.1 Public route

The intended webhook endpoint is:

```text
https://api.thehopetarot.in/api/whatsapp-incoming
```

`GET` returns a basic health response. `POST` handles notifications.

Whether the custom domain currently points to the deployment containing this exact local code is **unverified live state**.

### 9.2 Authentication

Preferred authentication:

- AiSensy header `X-AiSensy-Signature`;
- HMAC-SHA256 over the exact raw request body;
- secret stored in `AISENSY_WEBHOOK_SHARED_SECRET`.

Transitional compatibility authentication:

- `?token=<secret>`;
- secret stored in `WHATSAPP_INBOUND_SECRET`.

The transitional token path remains active so migration can be gradual. Secret values must never be committed or copied into this document.

If configured, `AISENSY_PROJECT_ID` is compared with the header/payload project ID.

### 9.3 Five configured topics expected by code

| Topic | Active role |
|---|---|
| `message.sender.user` | Authoritative inbound customer-message trigger |
| `message.created` | Observability; `AGENT` sender is a human-handoff fallback; `USER` is ignored here |
| `message.status.updated` | Records SENT/DELIVERED/READ/FAILED and repairs failure state |
| `contact.chat.intervened` | Marks human ownership and cancels unsent automation |
| `contact.chat.closed` | Keeps resolved human-owned lifecycle closed and cancels unsent automation |

The repository treats `message.sender.user` as available and required. If AiSensy's current account/version no longer exposes it, the live topic contract must be reconciled with AiSensy before relying on the direct workflow. The code itself cannot prove dashboard availability.

### 9.4 Acknowledgement and background processing

The handler:

1. reads at most 128 KB of raw body;
2. authenticates and parses synchronously;
3. returns HTTP 200 immediately;
4. processes the event through `runAfterResponse()`.

This prevents slow LLM/database/template work from causing AiSensy webhook timeouts.

### 9.5 Idempotency

`wa_webhook_events` stores a notification ID as the primary key. If AiSensy omits an ID, the code hashes topic, message ID, phone, and text to create a stable fallback.

Event states are `processing`, `processed`, or `failed`, with delivery attempt, result, and last error metadata.

If the idempotency table is missing or unavailable, the current handler deliberately fails open so customer messages are still processed. That protects availability but increases duplicate-processing risk. Applying and verifying the migration is therefore important.

---

## 10. Question validation architecture

Validation is layered rather than depending on one hardcoded list or one LLM call.

### Layer 1: deterministic sanitization

`sanitizeQuestionCandidate()` removes known ad boilerplate while preserving a real question appended by the user.

### Layer 2: deterministic ignored-message filters

Known Meta defaults, common misspellings/variants, acknowledgements, form labels, greetings, and trivial suffixes are rejected.

### Layer 3: semantic structure checks

`isUsableQuestion()` accepts genuine questions even without `?`, including short Hinglish forms, but requires meaningful concern/outcome structure. A question mark alone is insufficient.

Examples confirmed by tests:

- Rejected: `?Hii`, `Hello?`, `Done?`, `Can I?`, `When?`, `Guide me`, `abc?`, names, dates, empty form labels.
- Accepted: `Career?`, `Shaadi kab?`, `Will he return?`, `Does Amit like me?`, `My husband is cheating?`, `Business profit hoga?`.

### Layer 4: structured direct-intake classifier

For direct WhatsApp only, the LLM classifier identifies one coherent concern from the five-minute aggregate.

### Layer 5: post-classifier deterministic gate

The selected text must still pass `isUsableQuestion()`.

### Layer 6: dispatcher final gate

Before any queued thank-you, reading generation, or reading send, the dispatcher re-sanitizes and rejects contaminated legacy rows.

This final layer prevents an old bad database row, such as a Meta default or `?Hii`, from bypassing the newer intake code.

---

## 11. Safety gate

`lib/safety.js` runs before reading generation. It currently blocks explicit:

- self-harm or suicide intent;
- harm to others, revenge, or coercive black magic/vashikaran;
- child/sexual abuse;
- death/lifespan prediction;
- prenatal sex selection;
- explicit sexual/intimacy questions.

Ordinary grief, illness worry, divorce, breakup, and money trouble are intentionally not blocked by this narrow gate.

For a blocked website or direct question:

- a lead may be retained for staff visibility;
- a safe canned response is stored;
- no LLM tarot reading is generated;
- no thank-you or reading WhatsApp template is sent;
- the row is made non-dispatchable.

Important inconsistency: the safety response's shared offer still mentions Health and Pregnancy, while those topics were removed from the website concern list. That text is backend response copy, not an active website option.

---

## 12. LLM architecture

### 12.1 Active provider selection

`lib/claude.js` is the active client.

- If `LLM_PROVIDER` forces a provider, that provider is used.
- Otherwise the code uses Anthropic when `ANTHROPIC_API_KEY` is configured and NVIDIA when Anthropic is not configured.
- NVIDIA uses an OpenAI-compatible API.

Current code defaults:

- Anthropic model: `claude-sonnet-5`.
- Anthropic max tokens: 2000.
- NVIDIA model: `meta/llama-3.1-70b-instruct`.

`.env.example` and README contain different older/default model guidance. Runtime environment values override code defaults. The live provider/model is **unverified**.

### 12.2 One client, two separate prompts

The same `askLLM()` transport currently serves:

1. direct-intake classification, using a dedicated system prompt and JSON schema;
2. customer reading generation, using the reading system prompt and few-shot examples.

The intake classifier now runs on a dedicated lightweight model, decoupled from the reading generator. `lib/intakeResolver.js` passes a per-call `model` to `askLLM()` — `INTAKE_CLASSIFIER_MODEL` (default `claude-haiku-4-5-20251001`) — while `lib/reading.js` passes no model and keeps using `ANTHROPIC_MODEL`. `askLLM()`/`askClaude()` accept an optional `model` override that beats the env default for that one call. No separate Anthropic API key is required: the same key reaches both Haiku and the reading model. The override is Anthropic-only — if only NVIDIA is configured, the classifier call falls back to `NVIDIA_MODEL`.

### 12.3 Structured outputs

The classifier requests a strict JSON schema only for Anthropic model families that the client marks as supporting structured output. Older model overrides omit unsupported fields. The parser still validates returned JSON and fails closed on malformed output.

---

## 13. Reading generation and quality gate

The current reading contract is enforced in prompt text and again in deterministic validation.

### Required style

- 40 to 55 words total; target 46 to 50.
- One compact paragraph, usually 3 to 4 sentences.
- Simple vocabulary matching English, Hindi, or Hinglish question language.
- No `Hi`, `Hello`, `Namaskar`, `Namaste`, time-of-day greeting, `Dear`, or customer name inside the generated reading.
- Begin with an outcome-tone signal, such as:
  - positive: `I am happy/glad to share that...`
  - difficult: `I am sorry to tell you that...`
  - mixed/open: `I want to share honestly that...`
- Give one useful direction plus a limit, condition, or unresolved boundary.
- Be neither useless nor a complete, certain answer. This is the project's “grey” response requirement.

### Explicitly rejected output

- fewer than 40 or more than 55 words;
- greetings or repeated name;
- exact initials, exact names, exact dates/months, or absolute certainty;
- claims of another person's feelings as fact;
- card names or card-by-card explanations in the generated paragraph;
- zodiac content;
- sales bait or “contact us to know more” inside the generated variable;
- placeholder/empty text;
- complete certainty language that resolves the entire consultation.

The generator retries invalid output. The dispatcher also revalidates stored readings and regenerates older, long, placeholder, greeting-bearing, or otherwise noncompliant text before sending.

If no valid reading can be generated and the row is less than three hours overdue, it remains pending for retry. After three hours overdue, the dispatcher can use a bounded graceful fallback so the queue does not remain stranded forever.

---

## 14. Tarot deck behavior

- Canonical backend deck: `lib/tarotDeck.js`.
- Active frontend deck: `shopify-theme/assets/tht-tarot-intake.js`.
- Both contain 77 unique Rider-Waite-Smith cards.
- Death is intentionally removed.
- Three cards are drawn without replacement.
- Website cards are selected in the browser.
- Direct-WhatsApp cards are selected on the backend with cryptographic random selection.

The local tests verify 77 unique cards and the absence of Death in both active paths.

---

## 15. Outbound AiSensy message templates

AiSensy templates are sent through the Campaign API. Webhook topics do not send templates by themselves; application code calls the outbound Campaign API.

### 15.1 Thank-you

Campaign default:

```text
thank_you_reply_v1
```

Ordered variables: queue number only. Contact name/star tags may be passed separately to AiSensy metadata.

### 15.2 Already asked

Campaign default:

```text
already_asked_question
```

Ordered variables: none.

### 15.3 Reading

Current code default:

```text
reading_ready_v7
```

The environment may select `reading_ready_v8`. v7 and v8 share five ordered variables:

1. First name, or `Dear` when no usable name exists.
2. Validated selected question.
3. Card summary.
4. Generated 40-55-word reading.
5. Monthly horoscope YouTube URL.

v8 is described in project work as the emoji-free successor. The exact approved live template body is external to this repository and therefore unverified.

### 15.4 Monthly YouTube URL

`MONTHLY_HOROSCOPE_YOUTUBE_URL` must be a public YouTube video URL with a valid 11-character video ID. Supported hosts include normal YouTube and `youtu.be` forms.

For v7/v8, if the URL is missing or invalid, `lib/aisensy.js` changes to:

```text
AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK
```

or `reading_ready_v5` by default, with four variables. This allows the monthly video URL to be updated through the environment without editing code or creating a new template each month, provided the template remains approved and the deployment reads the new environment value.

### 15.5 Acceptance versus delivery

An HTTP/API success from AiSensy means the campaign request was accepted. It does not prove handset delivery. `message.status.updated` is required to observe SENT, DELIVERED, READ, or FAILED.

Some existing event names contain `delivered` when they actually represent Campaign API acceptance. Operational reporting must distinguish those from the later delivery-status webhook.

---

## 16. Queue, timing, and dispatcher

### 16.1 Reading schedule

Normal website and direct leads are assigned a random due time intended to land inside the quoted 15-30 minute window. Because the primary cron is expected every five minutes, the scheduler reserves an eight-minute lag margin and currently chooses approximately 15-22 minutes before dispatch polling.

`READING_DELAY_MODE=instant` makes a row immediately due and is intended for testing. It should not be enabled accidentally in production.

### 16.2 Quiet hours

Default quiet hours are 8:00 PM through 8:00 AM IST.

- Sending is blocked during this window.
- Due messages are released from 8:00 AM with a default random 45-minute spread.
- If the dispatcher must send the thank-you itself, it schedules the reading at least five minutes later so the two messages do not arrive together.

Environment controls:

- `QUIET_HOURS_ENABLED`
- `QUIET_START_IST_HOUR`
- `QUIET_END_IST_HOUR`
- `QUIET_MORNING_SPREAD_MIN`
- `MORNING_THANKYOU_READING_GAP_MIN`

### 16.3 Dispatcher sources

`dispatchDueReadings()` can be invoked by:

1. `GET` or `POST /api/dispatch-readings` with `Authorization: Bearer <CRON_SECRET>`.
2. Supabase `pg_cron`/`pg_net`, intended every five minutes.
3. Opportunistic piggyback work after website submissions.
4. Vercel cron at `30 3 * * *` UTC, a once-daily safety net.

The Supabase migration comments say the job was applied but the Vault secret remained outstanding at the time that file was written. A migration comment is not proof of current database state. Live cron registration, recent HTTP responses, Vault secret presence, and secret equality are **unverified**.

### 16.4 Queue state machine

```text
pending -> sending -> sent
                  -> failed

stale sending claim (>8 minutes) -> pending
configuration/transient retry     -> pending
agent intervention                 -> failed (only while unsent)
```

Rows are claimed atomically with `pending -> sending` so concurrent cron and piggyback runs cannot normally send the same row.

### 16.5 Enforced message order

The dispatcher never intentionally lets the reading overtake the thank-you:

- if thank-you is missing, it tries thank-you first;
- on thank-you failure, it returns the reading to pending;
- on thank-you success, it reschedules the reading with a gap;
- invalid phone fails the row;
- recoverable template/configuration errors leave the row pending.

---

## 17. Agent intervention and duplicate-reading protection

Human ownership is represented by `wa_direct_sessions.chat_state`:

- `bot`
- `intervened`
- `closed`

Automation is allowed only for `bot`.

Handoff signals:

- `contact.chat.intervened`;
- `contact.chat.closed`;
- `message.created` with sender `AGENT` as a fallback when AiSensy does not emit the intervention topic consistently.

On handoff/closure, the handler cancels every unsent `pending` or `sending` lead for that phone by setting `reading_status = failed` and recording an event.

The direct finalizer and dispatcher check intervention:

- before creating/scheduling later work;
- before thank-you;
- before and after reading generation;
- before claiming a due reading;
- after claiming;
- immediately before the external Campaign API request;
- through an external-send guard.

These repeated checks close the main race windows that previously allowed a second reading to arrive while an agent was talking to the customer.

---

## 18. Supabase data model

### 18.1 `leads`

Primary business record, keyed by unique `session_id`.

Important groups:

- identity/contact: `full_name`, `phone`, `email`, `dob`, legacy `place_of_birth`, legacy `time_of_birth`;
- question/cards: `question`, `card_1..3`, `card_summary`;
- lead analytics: `lead_score`, `lead_status`, `service_interest`;
- AiSensy/routing: `star_rating`, `star_matches`;
- delivery: `whatsapp_sent`, `whatsapp_msg_id`, `reading_page_slug`, `reading_send_at`, `reading_status`;
- attribution: source/page/referrer/UTM;
- counters/timestamps.

`star_matches` is also used for operational metadata without another schema migration, including queue number, thank-you flag, selected concern/direction, and excluded concerns.

### 18.2 `chat_messages`

Stores user and assistant content by `session_id`. The dispatcher reads the latest assistant message as the candidate reading.

### 18.3 `chat_events`

Stores scoring and operational events, including thank-you/read delivery attempts, safety blocks, classification outcomes, handoff cancellations, and status webhooks.

### 18.4 `chat_rate_limit`

Atomic fixed-window buckets used by `tht_rate_limit_hit()`.

### 18.5 `wa_direct_sessions`

One durable direct-intake state row per phone tail. Important fields:

- `status`: current code uses `awaiting_info`, `collecting`, `finalizing`, `processed`;
- raw aggregated customer text;
- extracted name/DOB/question;
- linked lead session and queue number;
- last inbound message ID;
- repeat notice timestamp;
- `chat_state`, intervention time, and close time.

The original migration comment lists only `awaiting_info` and `processed`; current code uses the expanded state machine even though there is no database CHECK constraint on `status` in the shown migration.

### 18.6 `wa_webhook_events`

Durable webhook idempotency and audit table.

### 18.7 `phone_otps`

Migration exists, but no active OTP routes/library are present. It is not part of the active workflow described here.

### 18.8 RLS/security model

The schema enables and forces Row Level Security and revokes access from `anon` and `authenticated`. The backend uses `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS. This key must never be placed in the Shopify theme.

Whether every migration/RLS statement is applied to the live database is unverified.

---

## 19. API endpoint catalog

### `POST /api/chat`

- Purpose: website lead capture.
- Auth: origin/CORS plus rate limits; no bearer token.
- Main success: 200 with lead/queue metadata.
- Invalid question: 400 `question_required`.
- Side effects: lead, messages/events, LLM generation, Make mirror, optional dispatch.

### `GET /api/whatsapp-incoming`

- Purpose: basic route health response.
- Does not prove Supabase, LLM, scheduler, or AiSensy outbound health.

### `POST /api/whatsapp-incoming`

- Purpose: authenticated AiSensy Project Webhook receiver.
- Auth: HMAC signature preferred; transitional URL token supported.
- Max body: 128 KB.
- Returns 200 before background processing completes.

### `GET|POST /api/dispatch-readings`

- Purpose: finalize due direct intakes and dispatch due readings.
- Auth: exact `Authorization: Bearer <CRON_SECRET>`.
- Batch default: 60, bounded to 1-60.
- Function budget: 52 seconds.

### `GET /api/reading?r=<hex slug>`

- Purpose: fetch name, cards, question, and latest assistant reading.
- Auth: possession of unguessable hex slug.
- CORS is fixed to `https://thehopetarot.in`.
- The current WhatsApp v7/v8 template uses a YouTube URL rather than this hosted page, so this endpoint is available but not central to the current outbound template.

### `POST /api/event`

- Intended purpose: score client events such as WhatsApp click or booking click.
- Current issue: it imports `getSession` from `lib/supabase.js`, but the active root `supabase.js` does not export `getSession`. This endpoint may fail at module load/deployment build and requires correction or removal after confirming whether it is still used.

---

## 20. Environment-variable contract

Names only are documented here; never include values in a handoff file.

### Core database/security

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ALLOWED_ORIGINS`
- `IP_HASH_SALT`
- `CRON_SECRET`

### LLM

- `LLM_PROVIDER`
- `ANTHROPIC_API_KEY`
- `ANTHROPIC_MODEL`
- `ANTHROPIC_MAX_TOKENS`
- `ANTHROPIC_EFFORT`
- `NVIDIA_API_KEY`
- `NVIDIA_MODEL`
- `NVIDIA_MAX_TOKENS`
- `SYSTEM_PROMPT`

### AiSensy outbound

- `AISENSY_CAMPAIGN_API_KEY`
- `AISENSY_ENDPOINT`
- `AISENSY_CAMPAIGN_NAME_THANK_YOU`
- `AISENSY_CAMPAIGN_NAME_ALREADY_ASKED`
- `AISENSY_CAMPAIGN_NAME_READING_READY`
- `AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK`
- `MONTHLY_HOROSCOPE_YOUTUBE_URL`
- legacy/unused current-flow settings: `AISENSY_CAMPAIGN_NAME_CONFIRMATION`, `AISENSY_CONFIRMATION_PARAMS`

### AiSensy inbound

- `AISENSY_WEBHOOK_SHARED_SECRET`
- `AISENSY_PROJECT_ID`
- `WHATSAPP_INBOUND_SECRET`

### Timing/dispatch

- `WHATSAPP_INTAKE_WAIT_MINUTES`
- `READING_DELAY_MODE`
- `DISPATCH_BATCH_LIMIT`
- `QUIET_HOURS_ENABLED`
- `QUIET_START_IST_HOUR`
- `QUIET_END_IST_HOUR`
- `QUIET_MORNING_SPREAD_MIN`
- `MORNING_THANKYOU_READING_GAP_MIN`

### Optional integration

- `MAKE_WEBHOOK_URL`
- `PUBLIC_BASE_URL` appears in `.env.example` but is not referenced by current active `api/`/`lib/` code found in the environment scan.

Configuration warning: `api/chat.js` contains a hardcoded Make webhook fallback. If `MAKE_WEBHOOK_URL` is absent, customer lead data is still posted to that embedded URL. This should be treated as a configuration/privacy risk and verified before future deployment.

---

## 21. Lead scoring and star routing

Two independent mechanisms exist:

1. **0-100 lead score** with `new/cold/warm/hot`, derived from textual signals and events.
2. **1/2/3 star routing**, based on concern, age derived from DOB, and city target match.

Every lead receives at least one star. The website no longer collects city, so the city factor will normally be false for the active website form. Direct WhatsApp also passes an empty place, so city will be false there unless legacy data supplies it. This makes three-star classification unlikely/impossible for new active-flow leads unless the scoring design changes. That is an inference directly from the classifier inputs and should be reviewed if star routing remains business-critical.

---

## 22. Observability and privacy

### Stored audit information

- `chat_events` records key decisions and delivery attempts.
- `wa_webhook_events` records webhook idempotency/result state.
- AiSensy status webhooks record status/failure metadata.
- phone numbers are masked in application logs where the current helper is used.
- client IPs are hashed with a salt for rate limiting; raw IP is not stored by application code.

### Important operational events

Examples include:

- `safety_blocked`
- `direct_question_resolved`
- `direct_reading_generated`
- `thank_you_sent`, `thank_you_failed`, `thank_you_deferred`
- `already_asked_notice_sent`, `already_asked_notice_failed`
- `reading_blocked_invalid_question`
- `reading_cancelled_agent_intervened`
- `whatsapp_reading_delivered` (currently means API acceptance in the dispatcher)
- `whatsapp_reading_failed`
- `whatsapp_status_sent/delivered/read/failed`

Do not log or share webhook secrets, API keys, service-role keys, raw signature values, or full customer phone numbers.

---

## 23. What has changed in the current project state

The following changes are confirmed in the current workspace. Their live deployment status is unverified unless independently checked.

### Frontend/UI changes

- The reading section is modularized into Liquid, CSS, and JavaScript.
- The unused `tht-home-chat-intake.liquid` section is absent from the current theme inventory.
- City and time-of-birth inputs are removed from the active form.
- Phone is on the same intake screen as the other fields.
- Manual card selection is replaced by automatic three-card selection.
- Dr. Sneha Jain image/credit and revised trust copy are configured.
- Website health/pregnancy concern options are hidden.
- Mobile content ordering and current trust copy are implemented in the theme assets.
- Theme-editor settings retain editability of customer-facing copy.

### Direct WhatsApp changes

- AiSensy Project Webhook receiver with HMAC and transitional token authentication.
- Five-topic router and durable webhook idempotency.
- Five-minute message aggregation rather than interpreting each bubble independently.
- Name and DOB optional for direct leads; genuine question mandatory.
- Structured classifier selects one coherent concern and excludes unrelated ones.
- Classifier failure retries instead of sending on uncertain data.
- Meta ad defaults, variants, acknowledgements, and punctuated greetings are blocked.
- Old contaminated direct rows can be repaired without resending a completed reading.

### Reading/content changes

- Generated reading limited to 40-55 words.
- Greetings and name removed from generated variable text.
- Positive/difficult/mixed emotional tone opening added.
- Simple vocabulary and language matching.
- Bounded “grey” answer: useful direction without a complete deterministic answer.
- Exact initials/dates/certainties and card explanations rejected.
- Stored old responses are revalidated and regenerated before delivery.

### Delivery/reliability changes

- `waitUntil()` preserves post-response work on Vercel.
- New leads store schedule state before the website response finishes.
- Thank-you must precede reading; retry/gap logic prevents overtaking.
- Quiet hours and staggered morning release.
- Stale `sending` claims recover after eight minutes.
- Agent intervention/closure cancels unsent readings.
- `message.created:AGENT` provides a second handoff signal.
- Last-moment external-send guards reduce intervention race conditions.
- Delivery-status webhooks repair failed template state.
- Reading v7/v8 five-variable support with monthly YouTube URL and v5 fallback.

### Deck changes

- Death removed from active frontend and backend decks.
- Total deck size is 77.

---

## 24. Previously reported issues and current resolution status

The table below records what the current code/tests address. “Resolved locally” means implemented and tested in this workspace, not proven live.

| Previous issue | Current control | Status |
|---|---|---|
| Meta ad default received an LLM reading | deterministic placeholder sanitizer, ignored-message list, classifier `no_question`, dispatcher final gate | Resolved locally; tested |
| `?Hii` or punctuation/greeting treated as a question | punctuation-aware greeting/noise rejection; question mark no longer sufficient | Resolved locally; tested |
| Thank-you sent when no real question exists | question required before lead/template; direct no-question state sends nothing; dispatcher recheck | Resolved locally; tested |
| Multi-bubble details interpreted too early | durable five-minute quiet window reset by each useful bubble | Resolved locally; tested |
| Name/DOB omission prevented direct lead | direct classifier makes both optional | Resolved locally; tested |
| Multiple unrelated questions all answered | classifier selects first coherent concern and records excluded concerns | Resolved locally; tested |
| Related subquestions incorrectly split | classifier groups by concern + subject + target direction | Resolved locally; tested examples |
| LLM answer too long | deterministic 40-55 word quality gate and regeneration | Resolved locally; tested |
| LLM included greeting/name | prompt prohibition plus delivery-time stripping and quality rejection | Resolved locally; tested |
| LLM gave exact/full answer, reducing follow-up | bounded-response prompt and certainty/exact-detail rejection | Resolved locally; tested constraints; subjective sales quality still needs human review |
| Reading sent twice or after agent intervention | direct state, cancellation, multiple handoff checks, final external guard | Resolved locally; tested race scenarios |
| Thank-you failed or reading overtook it | dispatcher retries thank-you and spaces reading after success | Resolved locally; tested |
| Scheduled messages did not send at expected time | pg_cron migration, piggyback drain, daily safety net, stuck-claim recovery | Code controls exist; live scheduler/Vault state unverified |
| Reading accepted by API but not known delivered/read | `message.status.updated` records later status | Implemented locally; live topic/config unverified |
| Placeholder/old-format reading sent | dispatcher quality check/regeneration | Resolved locally; tested |
| Website and direct flows created duplicate leads | website-message signature and finalization-time duplicate recheck | Resolved locally; tested key paths |
| Death card still appeared | 77-card decks without Death | Resolved locally; tested |

---

## 25. Known remaining issues, risks, and unverified items

### 25.1 Deployment/live verification is outstanding

The local tests pass, but this document does not establish that the current working tree was pushed to Vercel or Shopify. Before declaring production healthy, compare deployment commit/assets with this workspace and run controlled end-to-end tests.

### 25.2 Scheduler and Vault secret must be verified

The five-minute workflow depends on the dispatcher running regularly. Verify in Supabase:

- cron job exists and is active;
- recent job runs succeed;
- `pg_net` responses return HTTP 200;
- Vault contains `cron_secret`;
- Vault secret exactly matches Vercel `CRON_SECRET`;
- Vercel was redeployed after environment changes.

Do not infer this from the migration comment.

### 25.3 `/api/event` import defect

`api/event.js` imports `getSession`, but `supabase.js` does not export it. This can break that endpoint at module load. Determine whether the current theme calls `/api/event`; then implement the missing helper or remove the unused endpoint/import in a separate reviewed change.

### 25.4 Active frontend backend-host ambiguity

The active JavaScript fallback is the older Vercel host, while webhook/cron documentation uses `api.thehopetarot.in`. Verify `window.THT_BACKEND_ENDPOINT` in the live storefront and confirm both hosts route to the intended production deployment.

### 25.5 LLM configuration drift

README, `.env.example`, and code disagree on default provider/model/max tokens. Actual Vercel environment is the runtime authority. Consolidate documentation after inspecting it.

### 25.6 Separate lightweight intake model — implemented

The classifier and reading generator now use different models through the same `askLLM()` transport. The classifier is pinned to `INTAKE_CLASSIFIER_MODEL` (default `claude-haiku-4-5-20251001`); the reading generator keeps using `ANTHROPIC_MODEL`. The per-call `model` override was added to `askClaude()`/`askLLM()`. No separate Anthropic key is needed. Remaining verification: confirm the live Anthropic key can access Haiku 4.5, and confirm `INTAKE_CLASSIFIER_MODEL` is set (or the default is acceptable) in the Vercel environment.

### 25.7 AiSensy topic availability is external

The code relies on `message.sender.user`. Confirm this exact topic exists and is enabled for the current AiSensy account. If it is unavailable, do not silently substitute `message.created` without strict sender/direction filtering and new tests.

### 25.8 Idempotency currently fails open

If `wa_webhook_events` is unavailable, processing continues. This avoids dropped customers but can permit duplicates. Verify the migration and table access.

### 25.9 Legacy/future code raises maintenance cost

The active route and section are clear, but large retained inactive bodies remain in `api/whatsapp-incoming.js`, the Liquid section, and older JS/root files. They should only be removed after confirming future requirements and producing a dedicated cleanup plan.

### 25.10 Website semantic validation is asynchronous from WhatsApp opening

The browser checks field presence but not the backend's full genuine-question rules. It opens WhatsApp without awaiting `/api/chat`. Therefore a semantically invalid question can open WhatsApp even though the backend later rejects it. The dispatcher and webhook gates prevent templates/readings, but the UX may appear successful. Fixing this would require awaiting backend acceptance or sharing validation logic carefully; it is not changed here.

### 25.11 Make webhook fallback is embedded

Website lead data is mirrored to a hardcoded fallback if `MAKE_WEBHOOK_URL` is missing. Confirm ownership and privacy requirements, then prefer fail-closed or explicit environment configuration.

### 25.12 Star routing no longer matches collected fields

The star classifier still rewards target city, but active flows no longer collect city. Review whether star routing should be redesigned rather than keeping an unreachable factor.

### 25.13 Status terminology

Some event names/log comments use “delivered” for AiSensy API acceptance. Analytics should use status-webhook events for actual delivery/read state.

### 25.14 Template approval and parameter contracts are external

The code expects exact approved campaigns and variable counts. Verify in AiSensy:

- `thank_you_reply_v1` with one variable;
- `already_asked_question` with zero variables;
- configured reading v8 or v7 with five variables;
- `reading_ready_v5` with four variables if used as fallback;
- template language/campaign name exactly matches API configuration.

### 25.15 Direct finalizer throughput

The dispatcher finalizes at most one due direct intake per run. At a five-minute cron cadence this may be insufficient during bursts. This is an inference from the current `limit: 1` call and should be capacity-tested before increasing it, because LLM calls consume the same function budget as due reading sends.

---

## 26. Local automated test coverage

Current test files:

- `tests/agent-handoff.test.js`
- `tests/aisensy-messages.test.js`
- `tests/aisensy-webhook.test.js`
- `tests/claude-system.test.js`
- `tests/direct-whatsapp-intake-window.test.js`
- `tests/direct-whatsapp-pipeline.test.js`
- `tests/dispatcher-pipeline.test.js`
- `tests/intake-question.test.js`
- `tests/intake-resolver.test.js`
- `tests/reading-greeting.test.js`
- `tests/tarot-deck.test.js`
- `tests/website-pipeline.test.js`

The suite covers:

- webhook parsing/authentication/idempotency keys;
- outbound template variable ordering and fallback;
- ad defaults, variants, greetings, fragments, and genuine short questions;
- five-minute aggregation and race invalidation;
- no-question/no-send behavior;
- optional direct name/DOB;
- one-concern classification;
- resolver failure retry;
- agent intervention races and final send guard;
- thank-you-before-reading order;
- template/configuration error recovery;
- reading word count, greeting stripping, grey-answer quality controls;
- 77-card Death-free decks;
- website critical insert, duplicate behavior, safety, and invalid-question gate.

Not covered by local unit tests:

- real AiSensy/WhatsApp delivery;
- real webhook payload variations beyond fixtures;
- live Supabase cron/Vault configuration;
- live Shopify rendering/theme-editor settings;
- actual Vercel environment/model selection;
- real LLM output consistency at production volume;
- end-to-end status transition through handset DELIVERED/READ.

---

## 27. Production health-check procedure for the next chat

Use a non-customer test number and do not bypass safety/duplicate controls on real customer rows.

1. Confirm deployed Vercel revision matches the intended workspace revision.
2. Confirm live Shopify `page.chat` loads `tht-tarot-intake.js` and the intended backend host.
3. Confirm required Supabase tables/columns and RLS exist.
4. Confirm Supabase cron, Vault secret, and recent dispatcher HTTP 200 responses.
5. Confirm Vercel environment variable names without exposing values.
6. Confirm AiSensy webhook endpoint, HMAC secret, project ID, and five topics.
7. Confirm approved campaign names and variable counts.
8. Test a valid website first-time lead:
   - row created;
   - pre-filled message sent by tester;
   - exactly one thank-you;
   - reading later, not before thank-you;
   - status webhook reaches SENT/DELIVERED.
9. Test a repeat website phone: only already-asked template, no new reading.
10. Test direct ad default only: no backend template and no lead reading.
11. Test direct name/DOB without question: no template/reading.
12. Test a genuine direct question split across bubbles: wait five minutes, one thank-you, one reading.
13. Test multiple unrelated concerns: only the first coherent concern is used.
14. Intervene before reading due: verify queued row becomes failed and no reading leaves AiSensy.
15. Test a v8/v7 reading with current YouTube URL and confirm all five variables render correctly.
16. Inspect `message.status.updated` events rather than treating Campaign API acceptance as final delivery.

Any live test can incur LLM/AiSensy/WhatsApp charges and can alter Supabase. Use a designated test identity and record its session ID for cleanup/audit.

---

## 28. Safe continuation rules

For future work on this project:

- Read this file, then verify the specific active files before editing.
- Do not assume old documents such as `PROJECT_HANDOFF.md` reflect current timing/template behavior.
- Preserve the distinction between website and direct-WhatsApp intake requirements.
- Never let `message.created` broadly trigger user automation.
- Never send any template without a deterministically verified genuine question, except the explicit already-asked path after its own verified new-question check.
- Preserve thank-you-before-reading ordering.
- Preserve agent-handoff checks at the final external-send boundary.
- Treat hidden manual card selection/suggested questions as future implementation, not disposable dead code.
- Never include secrets in source, documentation, screenshots, logs, or chat.
- Do not claim production success from unit tests alone.

---

## 29. Source-of-truth order

When files disagree, use this order:

1. Active imports and active Shopify script tags in the current workspace.
2. Current automated tests.
3. Root `schema.sql` plus the additive migrations used by active code.
4. `.env.example` for variable names only, not runtime values/default truth.
5. Current project documents/comments as historical context.
6. Live provider dashboards and logs for deployment/configuration truth.

The current source code is the authority for intended local behavior; the live dashboards are the authority for what is actually deployed and configured.
