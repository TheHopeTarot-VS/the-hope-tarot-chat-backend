# The Hope Tarot — Project Context File

> **Purpose**: This file gives any agent or developer a complete understanding of the project architecture, code layout, data flow, and conventions — enough to start working without additional research.

---

## 1. Project Overview

**The Hope Tarot** is a Shopify-hosted tarot reading service by Dr. Sneha Jain (Delhi, India). This repository is the **backend + Shopify theme** for the AI-powered lead-capture chatbot that:

1. Collects visitor details via a form on the Shopify storefront
2. Draws tarot cards (client-side)
3. Generates a personalized AI reading (NVIDIA Llama / Claude)
4. Delivers the reading to the visitor's WhatsApp via AISensy
5. Captures every lead in Supabase + Google Sheets (via Make.com)

**Live URLs**:
- Storefront: `https://thehopetarot.in` (Shopify store: `1kayns-mh.myshopify.com`)
- API: `https://api.thehopetarot.in` (Vercel, aliased)

---

## 2. Technology Stack

| Layer | Technology | Notes |
|:------|:-----------|:------|
| **Backend** | Vercel Serverless Functions (Node.js >=20, ESM) | Region: `bom1` (Mumbai). `maxDuration` 60s for chat/dispatch. |
| **Database** | Supabase (PostgreSQL) | RLS ON, service_role key only. Project: `jjxgyggvqbyxffyeuccw`. |
| **Primary LLM** | Anthropic Claude (`claude-sonnet-5`) | Primary when `ANTHROPIC_API_KEY` is set. Supports adaptive thinking. Default model: `claude-sonnet-5`. |
| **Fallback LLM** | NVIDIA NIM API (`meta/llama-3.1-70b-instruct`) | OpenAI-compatible `/chat/completions`. Used when `ANTHROPIC_API_KEY` is absent but `NVIDIA_API_KEY` is set. Override with `LLM_PROVIDER=nvidia`. |
| **WhatsApp** | AISensy Campaign API v2 | Template-based outbound delivery. Incoming webhook for thank-you replies. |
| **Frontend** | Shopify Liquid theme (Dwell base theme) | Custom `tht-*` sections/snippets/assets. No React/Vue — vanilla JS. |
| **Sync** | Make.com webhook -> Google Sheets | Fire-and-forget POST from backend. |
| **Shopify CLI** | `@shopify/cli` v4.6.0 | `npx shopify theme push --theme 144215343217 --allow-live` to deploy theme changes. |

---

## 3. Repository Structure

```
the-hope-tarot-chat-backend/
├── api/                          # Vercel serverless endpoints
│   ├── chat.js                   # POST /api/chat — main lead intake + LLM reading
│   ├── dispatch-readings.js      # GET/POST /api/dispatch-readings — cron dispatcher
│   ├── event.js                  # POST /api/event — client-side event tracking
│   ├── reading.js                # GET /api/reading — admin reading viewer
│   ├── whatsapp-incoming.js      # POST /api/whatsapp-incoming — AiSensy inbound webhook
│   ├── otp-send.js               # POST /api/otp-send — phone OTP for verification
│   └── otp-verify.js             # POST /api/otp-verify — OTP verification
│
├── lib/                          # Shared library modules (imported by api/)
│   ├── aisensy.js                # AiSensy API client (send templates, tag contacts)
│   ├── background.js             # runAfterResponse() — Vercel waitUntil() wrapper
│   ├── claude.js                 # LLM client (NVIDIA primary, Claude fallback)
│   ├── dispatchReadings.js       # Drains scheduled readings, sends via AiSensy
│   ├── http.js                   # Re-exports from root http.js
│   ├── otp.js                    # OTP generation and verification logic
│   ├── phone.js                  # Phone normalisation (digitsOnly, last10, maskPhone)
│   ├── prompt.js                 # Dr. Sneha Jain system prompt (the persona)
│   ├── quietHours.js             # 8PM-8AM IST delivery hold + morning stagger
│   ├── reading.js                # generateReading() — builds the LLM user prompt
│   ├── safety.js                 # Pre-LLM content screening (self-harm, violence, etc.)
│   ├── scoring.js                # Re-exports from root scoring.js
│   ├── scoring-config.js         # Re-exports from root scoring-config.js
│   ├── starClassify.js           # 1-star/2-star/3-star lead classifier for AiSensy routing
│   ├── starTargets.js            # Target ICP (concern, age range, cities)
│   ├── supabase.js               # Re-exports from root supabase.js
│   ├── validate.js               # Re-exports from root validate.js
│   └── waDirect.js               # Direct WhatsApp contact flow (no website visit)
│
├── *.js (root level)             # Primary module implementations
│   ├── claude.js                 # Root Claude client (legacy, not used by api/)
│   ├── http.js                   # CORS, JSON responses, body parsing, IP hashing
│   ├── prompt.js                 # Root system prompt (legacy, not used by api/)
│   ├── scoring.js                # Lead scoring engine (0-100, new/cold/warm/hot)
│   ├── scoring-config.js         # Scoring config (points, thresholds, signals)
│   ├── supabase.js               # Supabase client + all DB operations
│   └── validate.js               # Input validation & structured message generation
│
├── shopify-theme/                # Full Shopify Liquid theme
│   ├── assets/                   # JS, CSS, images (209 files, incl. 78 tarot card JPGs)
│   │   ├── tht-chatbot.js        # Frontend chatbot engine (custom element, 627 lines)
│   │   ├── tht-chatbot.css       # Chatbot styles (14KB)
│   │   ├── tht-base.css          # THT global styles
│   │   ├── tht-city-autocomplete.js # City input autocomplete
│   │   ├── tht-footer.css/js     # Custom footer
│   │   ├── tht-about-page.css/js # About page
│   │   └── base.css              # Theme base styles (101KB)
│   ├── sections/                 # 98 Liquid sections
│   │   ├── tht-tarot-reading.liquid     # MAIN: Full chat page form + card deck (126KB!)
│   │   ├── tht-home-chat-intake.liquid  # Homepage intake form (85KB)
│   │   ├── tht-chatbot-page.liquid      # Chat page wrapper
│   │   ├── tht-chatbot.liquid           # Floating chatbot widget
│   │   ├── tht-hero.liquid              # Homepage hero
│   │   ├── tht-svc-*.liquid             # Service detail pages (12 services)
│   │   ├── tht-about-*.liquid           # About page sections
│   │   ├── tht-footer.liquid            # Custom footer (57KB)
│   │   └── ... (standard Dwell theme sections)
│   ├── snippets/                 # 125 Liquid snippets (partials)
│   │   ├── tht-chatbot-mount.liquid     # Chatbot mounting point (loads JS/CSS)
│   │   ├── chat-drawer.liquid           # Chat drawer UI
│   │   └── ... (standard Dwell theme snippets)
│   ├── templates/                # 30 JSON page templates
│   │   ├── index.json            # Homepage
│   │   ├── page.chat.json        # /pages/chat -> tht-chatbot-page section
│   │   ├── page.reading.json     # /pages/reading -> tht-tarot-reading section
│   │   ├── page.svc-*.json       # 12 service pages
│   │   ├── page.about.json       # About page
│   │   ├── page.contact.json     # Contact page
│   │   └── page.services.json    # Services listing
│   ├── config/                   # Theme settings
│   ├── layout/                   # Theme layouts (theme.liquid)
│   └── locales/                  # i18n translations
│
├── supabase/
│   ├── schema.sql                # Canonical DB schema
│   └── migrations/               # Incremental migrations
│       ├── 20260731_aisensy_stars.sql
│       ├── 20260731_pgcron_dispatch.sql
│       ├── 20260731_reading_scheduled_send.sql
│       ├── 20260811_wa_direct_sessions.sql
│       └── 20260812_phone_otps.sql
│
├── reference/
│   └── SYSTEM_PROMPTS.md         # Canonical LLM persona reference
│
├── vercel.json                   # Function config, cron, security headers
├── package.json                  # ESM, Node >=20, deps: @supabase/supabase-js, @vercel/functions
├── .env.example                  # Full env var documentation
├── AISENSY-SETUP.md              # WhatsApp integration setup guide
├── CLAUDE.md                     # Agent instructions for Claude Code
└── PROJECT_HANDOFF.md            # Handoff documentation
```

---

## 4. Architecture & Data Flow

### 4.1 Website Lead Flow (Primary)

```
VISITOR (Browser) --> Shopify Storefront --> Vercel /api/chat --> Supabase
                                                |                    |
                                                |--> Make.com webhook --> Google Sheets
                                                |
                                                |--> NVIDIA/Claude LLM --> reading saved to DB
                                                |
                                          (15-30 min later)
                                                |
                                         Dispatcher (pg_cron / piggyback)
                                                |
                                                |--> AISensy --> WhatsApp reading delivery
```

**Detailed sequence:**

1. **Visitor** opens `thehopetarot.in`, fills form (name, DOB, city, phone, question), picks 3 tarot cards
2. **Frontend** (`tht-chatbot.js`) sends `POST /api/chat` with all form data + card names + sessionId
3. **api/chat.js Phase 1 (instant, ~2s)**:
   - Validates input (`validateChatPayload`)
   - Rate limits (session + IP)
   - Checks for duplicate phone number (`findLeadByPhone`)
   - Inserts lead row to Supabase (`insertLead`)
   - Runs safety screening (`screenQuestion`) — blocks self-harm, violence, etc.
   - Computes queue number (random 90-150) and estimated time ("15 to 30 minutes")
   - **Returns HTTP 200 immediately** with queue info
4. **api/chat.js Phase 2 (background, via `waitUntil`)**:
   - Saves user message to `chat_messages`
   - Fires Make.com webhook (Google Sheets sync)
   - Classifies lead stars (1/2/3-star for AiSensy routing)
   - Schedules reading delivery (`reading_send_at` = 15-30 min from now)
   - Generates LLM reading via NVIDIA/Claude
   - Saves reading to `chat_messages`
   - Opportunistically dispatches up to 3 OTHER due readings (piggyback drain)
5. **Thank-you screen** shows queue # and ETA, then redirects visitor to `wa.me` with pre-filled message
6. **Visitor sends WhatsApp message** to business number (opens 24h window)
7. **AiSensy incoming webhook** hits `/api/whatsapp-incoming` -> sends `thank_you_reply_v1` template
8. **Dispatcher** (pg_cron every 5 min + piggyback + daily Vercel cron) claims due readings and sends via AiSensy `reading_ready_v3` template

### 4.2 Direct WhatsApp Lead Flow

For people who message the business number directly (never visited the website):

1. AiSensy's Welcome Message asks for name/DOB/question
2. Their reply hits `/api/whatsapp-incoming`
3. No existing lead found -> `handleDirectContact()` in `lib/waDirect.js`
4. LLM parses their message to extract name/DOB/question
5. Three random Major Arcana cards are drawn
6. Normal pipeline: lead inserted -> reading scheduled -> thank-you sent -> dispatcher delivers reading

### 4.3 Reading Dispatch System

Three dispatch sources, all calling `dispatchDueReadings()`:
- **pg_cron** (Supabase): Every 5 minutes via `net.http_post()`
- **Vercel Cron**: Once daily at 03:30 UTC (safety net)
- **Piggyback**: Each `/api/chat` background work drains up to 3 due readings

Atomic claim pattern: `UPDATE leads SET reading_status='sending' WHERE reading_status='pending' AND reading_send_at <= now()` prevents double-sends.

**Quiet hours**: 8 PM - 8 AM IST. Readings scheduled during this window are held and released at ~8 AM, staggered over 45 minutes.

**Regeneration**: If the LLM reading was not generated at submit time (timeout), the dispatcher regenerates it at send time. Overdue readings (>3h) get a graceful fallback message.

---

## 5. Database Schema

### Tables

| Table | Purpose | Key Columns |
|:------|:--------|:------------|
| `leads` | One row per submission | `session_id` (unique), `full_name`, `phone`, `dob`, `place_of_birth`, `question`, `card_1/2/3`, `card_summary`, `lead_score` (0-100), `lead_status` (new/cold/warm/hot), `star_rating` (1-3), `reading_send_at`, `reading_status` (pending/sending/sent/failed), `whatsapp_sent`, `whatsapp_msg_id` |
| `chat_messages` | Conversation transcript | `session_id` (FK->leads), `role` (user/assistant), `content` (max 8000 chars) |
| `chat_events` | Scoring events | `session_id` (FK->leads), `event_name`, `points`, `meta` (JSONB) |
| `chat_rate_limit` | Fixed-window rate limit buckets | `bucket_key`, `hits`, `window_start` |

### Key Functions
- `tht_rate_limit_hit(key, window_s, max)` -> BOOLEAN (atomic rate limiter)
- `tht_touch_updated_at()` -> trigger on `leads` to auto-update `updated_at`

### Views
- `all_leads` — all leads, newest first
- `hot_leads` — warm/hot leads sorted by score

### Security
- RLS is ON for all tables with NO permissive policies
- Only `service_role` key (bypasses RLS) can read/write
- `anon` and `authenticated` roles have all privileges revoked

---

## 6. API Endpoints

### `POST /api/chat` — Main Lead Intake
- **Input**: `{ sessionId, name, phone, dob, pob, tob, question, cards, cardSummary, consent, visitCount, context, queueNumber }`
- **Phase 1 (instant ~2s)**: Validate -> rate limit -> insert lead -> safety screen -> compute queue -> return HTTP 200
- **Phase 2 (background via `waitUntil`)**: Save messages -> fire Make.com webhook -> classify stars -> schedule reading -> generate LLM reading -> opportunistic dispatch drain
- **Duplicate guard**: One free question per phone number (matched on last 10 digits). Repeat numbers get the `already_asked_question` WhatsApp template.
- **Safety gate**: Self-harm, violence, child safety, death prediction, sex selection -> blocked before LLM with a caring response. No WhatsApp messages are sent.

### `GET/POST /api/dispatch-readings` — Cron Dispatcher
- **Auth**: `Authorization: Bearer <CRON_SECRET>`
- Drains up to 15 due readings. Each: claim atomically -> fetch/regenerate reading -> send via AiSensy -> mark sent/failed.
- Stuck claims (>8 min) are auto-released.
- Overdue readings (>3 hours) get a graceful fallback message.

### `POST /api/whatsapp-incoming` - AiSensy Inbound Webhook
- **Auth**: official `X-AiSensy-Signature` HMAC; transitional `?token=<WHATSAPP_INBOUND_SECRET>`
- `message.sender.user` is the only inbound automation trigger; `message.created` is observational
- Website leads receive `thank_you_reply_v1`; completed direct returns receive `already_asked_question` once
- If the phone has NO existing lead -> routes to `handleDirectContact()` (`lib/waDirect.js`)
- Status/intervened/closed topics record delivery evidence and suppress automation during agent takeover

### `POST /api/event` — Client Event Tracking
- Records scoring events (button clicks, intents)

### `GET /api/reading` — Admin Reading View
- Retrieves a reading by slug for internal review

### `POST /api/otp-send` + `POST /api/otp-verify`
- Phone number OTP verification flow

---

## 7. LLM System

### Provider Selection (`lib/claude.js`)
```
if LLM_PROVIDER env var is set -> force that provider (anthropic | nvidia)
else if ANTHROPIC_API_KEY is set -> use Claude (claude-sonnet-5, primary)
else if NVIDIA_API_KEY is set -> use NVIDIA Llama (meta/llama-3.1-70b-instruct, fallback)
else -> throw 'llm_not_configured'
```

Claude uses adaptive thinking (for supported models) with configurable effort level (`ANTHROPIC_EFFORT`, default `low`). Thinking + reply share the `max_tokens` budget (default 2000). Temperature/top_p are NOT sent to Claude (Sonnet 5 rejects them).

### System Prompt (`lib/prompt.js`)
The Dr. Sneha Jain persona — warm Indian tarot reader. Key rules:
- 3-part response format separated by ` ||| `
- No bullet points, no lists, flowing conversation only
- Banned words: energy, universe, cosmic, subconscious, etc.
- Timing always in months (never weeks, never specific dates)
- Hinglish mirroring when user writes in Hinglish
- Card accuracy: reference ONLY the given card names
- CTA at end: warm, non-pushy invitation for deeper reading

### Reading Generation (`lib/reading.js`)
- Builds a context-enriched user prompt with: person details, question, exact card names
- Quality checks: banned words, word count, card labelling
- Retry: 2 attempts with configurable timeout
- On failure: stores nothing (dispatcher regenerates at send time)

---

## 8. Lead Scoring

### Numeric Score (0-100)
Computed from signals: message_sent, contact_provided, repeat_visitor, consultation_intent, booking_intent, service_interest, etc.

| Status | Threshold |
|:-------|:----------|
| `cold` | 0-29 |
| `warm` | 30-59 |
| `hot` | 60-100 |

### Star Rating (1-star to 3-star)
Additive classification for AiSensy agent routing:
- **Concern match**: question mentions love/marriage/career/business (target concerns)
- **Age match**: within target age range
- **City match**: from a target city
- 3 matches = 3-star, 2 = 2-star, else 1-star

---

## 9. WhatsApp Templates (AISensy)

| Template | Trigger | Variables |
|:---------|:--------|:----------|
| `thank_you_reply_v1` | Visitor's first WhatsApp message | `{{1}}` = queue number |
| `reading_ready_v3` | Dispatcher sends reading (15-30 min later) | `{{1}}` = question, `{{2}}` = cards, `{{3}}` = reading text |
| `already_asked_question` | Repeat phone number submits again | (no variables) |

---

## 10. Frontend (Shopify Theme)

### Key Custom Sections
| File | Purpose |
|:-----|:--------|
| `tht-tarot-reading.liquid` | **THE MAIN PAGE** (126KB). Multi-step form: personal details -> card selection -> OTP -> thank-you. Card flip animations, deck rendering, queue display. |
| `tht-home-chat-intake.liquid` | Homepage inline form (85KB). Same flow, embedded in homepage. |
| `tht-chatbot-page.liquid` | Chat page layout wrapper |
| `tht-chatbot.liquid` | Floating chat widget (all pages) |
| `tht-hero.liquid` | Homepage hero section |
| `tht-svc-*.liquid` | 12 service detail page sections |
| `tht-footer.liquid` | Custom footer with WhatsApp CTA |

### Key Assets
| File | Purpose |
|:-----|:--------|
| `tht-chatbot.js` | Frontend engine. Custom element. Session management, API calls, message rendering, GA4 tracking. IIFE-wrapped to prevent double-load. |
| `tht-chatbot.css` | Chatbot styling (widget + fullpage) |
| `tht-base.css` | Global THT design tokens and utilities |
| `tht-city-autocomplete.js` | City input autocomplete for the form |
| `tarot-*.jpg` | 78 Rider-Waite-Smith card images (Major Arcana + 4 suits) |

### Design System
- **Palette**: Warm rose/burgundy (#4A1942, #8B2252, #D4A574), cream backgrounds
- **Typography**: Elegant serif headings + clean sans-serif body
- **Pattern**: "Reverent calm" — serene, authentic, no flashy animations
- **Mobile-first**: All forms and cards responsive

---

## 11. Environment Variables

See `.env.example` for full documentation. Critical ones:

| Variable | Required | Purpose |
|:---------|:---------|:--------|
| `NVIDIA_API_KEY` | Yes (or ANTHROPIC) | Primary LLM |
| `SUPABASE_URL` | Yes | Database |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Database auth (bypasses RLS) |
| `ALLOWED_ORIGINS` | Yes | CORS allow-list |
| `AISENSY_CAMPAIGN_API_KEY` | Yes (for WhatsApp) | AiSensy Campaign API key |
| `AISENSY_WEBHOOK_SHARED_SECRET` | Preferred | AiSensy Custom App signature secret |
| `AISENSY_PROJECT_ID` | Optional | Reject webhook events from a different project |
| `WHATSAPP_INBOUND_SECRET` | Transitional | Private URL-token webhook authentication |
| `MAKE_WEBHOOK_URL` | Optional | Google Sheets sync |
| `CRON_SECRET` | Yes (for dispatch) | Dispatch endpoint auth |
| `READING_DELAY_MODE` | Testing only | Set to `instant` for immediate delivery |

---

## 12. Deployment

### Backend (Vercel)
```bash
npx vercel --prod              # Deploy to production
npx vercel env ls production   # List env vars
npx vercel logs --follow       # Tail runtime logs
```

### Shopify Theme
```bash
cd shopify-theme
npx shopify theme push --theme 144215343217 --allow-live               # Push all
npx shopify theme push --theme 144215343217 --allow-live --only "sections/tht-tarot-reading.liquid"  # Push specific file
npx shopify theme list                                                  # List themes
```

Live theme ID: `144215343217` ("The Hope Tarot")

---

## 13. Key Conventions

1. **ESM everywhere**: All files use `import`/`export`. Package type is `"module"`.
2. **Root + lib pattern**: Primary implementations live at root (`supabase.js`, `validate.js`, etc.). `lib/` contains re-exports (`lib/supabase.js -> ../supabase.js`) plus lib-only modules.
3. **Never log PII**: Phone numbers are always masked with `maskPhone()` before logging.
4. **Fail open for rate limiting**: If the rate limit RPC fails, the request is allowed.
5. **Fail open for duplicate detection**: If the phone lookup fails, the lead is treated as new.
6. **No secrets in theme**: The Shopify theme NEVER contains API keys. It only knows the public endpoint URL.
7. **Background work via `runAfterResponse()`**: All post-response work MUST use this function (wraps Vercel `waitUntil()`). Bare fire-and-forget calls are silently killed.
8. **Atomic dispatch claims**: Reading dispatch uses `pending -> sending` atomic update to prevent double-sends.
9. **Theme prefix**: All custom theme files use `tht-` prefix to distinguish from base theme files.
10. **Safety before LLM**: The safety gate (`lib/safety.js`) runs BEFORE the LLM call, so blocked content never reaches the model.
