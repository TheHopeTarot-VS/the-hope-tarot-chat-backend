# The Hope Tarot — Project Handoff & Architecture

> **Read this first.** It is the single source of truth for how this project works, what has
> been built, how to deploy it, and what is currently broken. It is written for an
> AI assistant (or engineer) picking the project up cold. Last updated after commit
> `60df274`.

---

## 1. What this project is

A **lead-capture funnel** for *The Hope Tarot* (Dr. Sneha Jain, a tarot reader in Delhi).
A visitor fills a form on the Shopify storefront, picks 3 tarot cards, and asks one
question. The backend:

1. instantly confirms on **WhatsApp** that the details were received,
2. generates a short personalised tarot **reading** with an LLM,
3. delivers that reading to the visitor's **WhatsApp**,
4. tags the lead 1★/2★/3★ so the sales team can follow up by tier.

The reading is **free** — one per phone number — and is the top of the sales funnel
(paid consultations are the goal).

**It is not a chatbot.** There is no back-and-forth. One form submission → two WhatsApp
messages (confirmation, then reading).

---

## 2. Stack & external services

| Layer | Tech | Notes |
| :--- | :--- | :--- |
| Storefront / UI | **Shopify** theme (Liquid) | `shopify-theme/`. Store `1kayns-mh`, theme `144215343217`, domain `thehopetarot.in` |
| Backend | **Vercel** serverless (Node 20, ESM) | `api/*.js`. Region **`bom1`** (Mumbai). Deployed via CLI, **not** Git |
| Database | **Supabase** Postgres | project ref `jjxgyggvqbyxffyeuccw`. Also runs the dispatch cron via `pg_cron` |
| LLM | **NVIDIA NIM** (`meta/llama-3.1-70b-instruct`) | OpenAI-compatible. Anthropic/Claude is a coded fallback |
| WhatsApp | **AiSensy** campaign API | Sends pre-approved Meta templates. No delivery webhook configured (see §13) |
| Webhook | **Make.com** | Fire-and-forget lead mirror to Google Sheets |

**Important operational facts:**
- **Deploys are CLI-based.** `git push` does **NOT** deploy anything. Production ships with
  `node node_modules/vercel/dist/index.js --prod --yes` (or `npm run deploy`). The Vercel
  CLI is already authenticated on the dev machine.
- **The Shopify CLI is already authenticated** on the dev machine too; theme changes ship with
  `shopify theme push --store 1kayns-mh --theme 144215343217 --path shopify-theme --nodelete`.
- **Supabase DDL cannot run through the REST/service key** — schema changes and the pg_cron
  job are applied by hand in the Supabase SQL Editor.
- **Nothing is on GitHub.** Both remotes (`origin` = TheHopeTarot-VS, `devatomic` = old account)
  are effectively empty; the full history lives only on the dev machine. Pushing is blocked
  on a credential mismatch (see §13).

---

## 3. End-to-end flow (the money path)

```
Visitor submits form (Shopify: tht-tarot-reading.liquid or tht-home-chat-intake.liquid)
        │  POST /api/chat  { sessionId, name, phone, dob, pob, question, cards, ... }
        ▼
api/chat.js  (handler)
  1. CORS + rate-limit (session + IP)
  2. Duplicate phone?  → send 'already_asked_question' template, return thank-you, STOP
  3. insertLead()  ← the ONE awaited DB write before responding
  4. Safety gate (screenQuestion) → if blocked, store canned reply, NO WhatsApp, return
  5. Compute queue number + estimatedTime (cosmetic)
  6. Return HTTP 200 immediately (~1s)  ← visitor sees thank-you screen
        │
        ▼  runAfterResponse()  → @vercel/functions waitUntil()  (lib/background.js)
doBackgroundWork()
  2.5 classifyStars() → store star_rating + reading_send_at (schedule) + send CONFIRMATION
  3.  generateReading() (lib/reading.js) → store assistant message in chat_messages
       └─ if READING_DELAY_MODE=instant: send the READING right here (atomic claim)
  4.  piggyback drain: dispatchDueReadings() sends OTHER leads whose reading is due
```

**Delivery of the reading** normally happens **later**, decoupled from the request:
- `reading_send_at` is set to a moment **30–60 min** out (production) or **now** (test mode).
- `pg_cron` in Supabase calls `GET /api/dispatch-readings` **every 5 minutes**; that endpoint
  drains any lead whose `reading_send_at` is due and sends its reading.
- A **piggyback drain** at the end of every submission also sends up to 3 due readings (so the
  queue keeps moving even between cron ticks).

Two WhatsApp messages per lead: **`lead_confirmation_v2`** (instant) and **`reading_ready_v1`**
(scheduled). A repeat phone number gets **`already_asked_question`** instead.

---

## 4. Repo map

### `api/` — Vercel serverless endpoints
| File | Purpose |
| :--- | :--- |
| `chat.js` | Main entry. Validates, rate-limits, dedupes, safety-gates, inserts lead, returns instantly, then does background work (confirmation + reading generation + scheduling + instant/piggyback dispatch). |
| `dispatch-readings.js` | Cron/webhook endpoint. `Authorization: Bearer <CRON_SECRET>`. Drains due readings via `lib/dispatchReadings.js`. |
| `reading.js` | `GET /api/reading?r=<slug>` — read-only reading lookup for an (unused) hosted page. Lazy Supabase client. |
| `event.js` | Beacon endpoint for click events. **⚠️ BROKEN — see §13.** |

### `lib/` — shared logic
| File | Purpose |
| :--- | :--- |
| `reading.js` | **The heart of the product.** Builds the LLM prompt (branches by question type), `generateReading()` with retry + quality checks, `normalizeReading()`, `checkReadingQuality()`, `cardIsLabelled()`. |
| `aisensy.js` | AiSensy client. `sendWhatsAppTemplate()` (+ `toDestination()` phone normalisation, body-error detection, raw-response logging), plus `sendConfirmationTemplate()`, `sendReadingTemplate()`, `waVar()`, `buildCardSummary()`. |
| `dispatchReadings.js` | `dispatchDueReadings()` — atomic-claim, self-heal (regenerate placeholder/missing reading), graceful-fallback, stuck-claim recovery. |
| `safety.js` | `screenQuestion()` — blocks self-harm / harm-to-others / child-safety / death-prediction / sex-selection before the LLM. First-person canned replies. |
| `starClassify.js` / `starTargets.js` | 1★/2★/3★ routing from concern + age + city. Additive; independent of the 0–100 score. |
| `background.js` | `runAfterResponse()` — wraps background work in `waitUntil()` so it survives after the HTTP response (the fix for the original "nothing ran" bug). |
| `claude.js` | LLM client. `askLLM()` → NVIDIA if `NVIDIA_API_KEY` set, else Anthropic. Exported as `askClaude` for back-compat. |
| `phone.js` | `digitsOnly`, `last10`, `normalizePhone`, `maskPhone`. |
| `scoring.js` / `scoring-config.js` | 0–100 lead scoring. **Do not change the logic** (a hard constraint). |
| `prompt.js` | The Claude/assistant persona system prompt (used by the LLM system message). |
| `validate.js`, `http.js`, `supabase.js` | Input validation, CORS/JSON helpers, Supabase client + DB helpers. |

Note: several root files (`supabase.js`, `validate.js`, `http.js`, `prompt.js`, `scoring*.js`,
`claude.js`) are the real implementations; the `lib/*` versions of those re-export them.

### `shopify-theme/` — the storefront
Full Shopify theme. The two intake sections that matter:
- `sections/tht-tarot-reading.liquid` — the `/pages/chat` reading experience (form → cards → thank-you).
- `sections/tht-home-chat-intake.liquid` — the home-page intake variant.
- Configured by `templates/page.chat.json` and `templates/page.reading.json`.

### `supabase/migrations/` — run once each in the SQL Editor
| File | Adds |
| :--- | :--- |
| `20260731_aisensy_stars.sql` | `star_rating`, `star_matches`, `whatsapp_sent`, `whatsapp_msg_id`, `reading_page_slug` |
| `20260731_reading_scheduled_send.sql` | `reading_send_at`, `reading_status` + index |
| `20260731_pgcron_dispatch.sql` | pg_cron/pg_net + the `dispatch-tarot-readings` job (secret read from Vault) |

### Docs
- `AISENSY-SETUP.md` — full AiSensy dashboard + agent setup walkthrough.
- `PROJECT_HANDOFF.md` — this file.

---

## 5. Data model (Supabase)

**`leads`** — one row per submission (schema in `schema.sql`):
`session_id` (unique), `full_name`, `phone`, `email`, `dob`, `place_of_birth`,
`time_of_birth`, `question`, `card_1/2/3`, `card_summary`, `lead_score`, `lead_status`
(new/cold/warm/hot), `service_interest`, **`star_rating`** (1/2/3), **`star_matches`** (jsonb),
**`whatsapp_sent`**, **`whatsapp_msg_id`**, **`reading_page_slug`**, **`reading_send_at`**,
**`reading_status`** (`pending`|`sending`|`sent`|`failed`), source/utm fields, counters,
timestamps. RLS is ON with no policies → only the service_role key can read/write.

**`chat_messages`** — `session_id`, `role` (`user`|`assistant`), `content`. The reading is
stored here as the latest `assistant` message.

**`chat_events`** — audit log: `whatsapp_confirmation_sent/failed`, `whatsapp_reading_delivered/failed`,
`already_asked_notice_sent/failed`, `safety_blocked`, scoring signals. `meta` jsonb carries
`{ error, dest, msg_id, via }`. **`dest`** = the exact number handed to AiSensy — use it to
diagnose "sent but not received".

> **`reading_status` semantics:** `sent` initially means *AiSensy accepted the request*.
> `message.status.updated` adds later delivery/read/failure evidence; a final reading failure
> corrects the lead to `failed`.

---

## 6. Reading generation — `lib/reading.js`

This has been iterated heavily against real output. The prompt (`buildReadingPrompt`):

- **Branches by QUESTION TYPE** (this was a major fix):
  - **Type A — yes/no** ("will I get the job?"): verdict + timing, opener matches whether the
    answer is *good or difficult news for that person* (NOT yes/no — e.g. "is my husband
    cheating?" answered *no* is good news).
  - **Type B — open** ("what habit should I release?"): no happy/sorry opener, straight to insight.
  - **Type C — bereavement** ("will my late friend come back?"): never "unlikely"; warm, gentle.
- **Reads the spread first** (favourable vs hard cards), then answers the *actual question* —
  hard cards do not always mean "no".
- **Length:** exactly **4 sentences / 2 paragraphs (`|||` separated), ~50–60 words**. (In
  practice it often lands 60–75; the quality gate retries >78.)
- **Voice:** first person, warm, plain English. **Banned words** (energy, universe, cosmic,
  subconscious, manifest, "beta", etc.) enforced in code. Varied openers/connectives (no
  repeated "which means"). Names the card *as a card* ("The Sun card"). Uses the person's name
  once. No zodiac, no position labels, no trailing question, no coaching filler.
- **Empathy:** one short reassuring clause for worried questions (differs by good vs bad news;
  never falsely promises "everything will be fine").
- **Pregnancy:** answered normally + a check-up-with-your-doctor nudge.

**`checkReadingQuality()`** enforces the above (length, banned words, filler, card labelling,
zodiac, trailing "?"). A failing reading is **retried**; the last attempt is accepted rather
than sending nothing.

**Reliability:** NVIDIA times out intermittently (~1/3 of calls). On failure NOTHING is stored
(no placeholder), and the dispatcher **regenerates** the reading when it comes due — so a
transient stall self-heals before anything reaches WhatsApp.

**The WhatsApp reading template** joins the `|||` parts into one block (WhatsApp forbids
newlines inside a template variable, and rejects empty variables — every var has a fallback).

---

## 7. Delivery & scheduling

- **Confirmation** (`lead_confirmation_v2`) sends immediately in background work.
- **Reading** (`reading_ready_v1`) is **scheduled** via `reading_send_at`:
  - Production: random 30–52 min out (so it lands inside the "30 min–1 hr" promise even with
    cron lag).
  - **Test mode (`READING_DELAY_MODE=instant`, currently ON):** `reading_send_at = now`, and the
    reading is sent **in the same background run** (~9 s after submit).
- **Dispatch drivers:**
  1. **Supabase pg_cron** → `GET /api/dispatch-readings` every 5 min (job `dispatch-tarot-readings`,
     Bearer token from Supabase **Vault** key `cron_secret`). This is the primary driver.
  2. **Piggyback drain** at the end of each submission (backstop / keeps the queue warm).
  3. **Vercel cron** — only a daily safety net (`30 3 * * *`); Vercel **Hobby** plan forbids
     sub-daily crons, which is why pg_cron does the real work.
- Atomic claim (`pending → sending`) guarantees no double-send across all three drivers.
  Stuck `sending` rows (>8 min) are auto-recovered.

---

## 8. Safety gate — `lib/safety.js`

Runs **before** the LLM. Five categories blocked: self-harm, harm-to-others, child-safety,
death-prediction, sex-selection (deliberately narrow — matches explicit intent, not sensitive
topics; grief/illness/divorce pass through). A blocked question gets a **first-person canned
reply**, **no reading, no WhatsApp** — and does not consume the free question. Per brand
instruction the replies contain **no laws, no helplines, no "see a doctor"** — they point to
Dr. Sneha Jain.

---

## 9. Duplicate handling (one free question per phone)

- Matched on the **last 10 digits** (`7017647487` == `+917017647487`). Server-side in `api/chat.js`.
- A repeat number is **not blocked on the web** — it sees the normal thank-you screen — and
  gets the static **`already_asked_question`** WhatsApp template. No new lead row, no reading.
- Cookie/localStorage gating was **removed** from the theme.
- Fails **open** (a DB lookup error never blocks a genuine first-timer).

---

## 10. Environment variables

Set in **Vercel → Settings → Environment Variables** (production). `.env` is local-only and
git-ignored. `.env.example` documents them all.

| Var | Purpose | Prod status |
| :--- | :--- | :--- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | DB access | set |
| `NVIDIA_API_KEY` | LLM (primary) | set |
| `NVIDIA_MODEL` | defaults to `meta/llama-3.1-70b-instruct` | unset (uses default) |
| `NVIDIA_MAX_TOKENS` | =400 | set |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` / `ANTHROPIC_MAX_TOKENS` | LLM fallback (used only if NVIDIA key absent) | key set |
| `AISENSY_CAMPAIGN_API_KEY` | AiSensy send | set |
| `AISENSY_CAMPAIGN_NAME_CONFIRMATION` | =`lead_confirmation_v2` | set |
| `AISENSY_CAMPAIGN_NAME_READING_READY` | =`reading_ready_v1` | set |
| `AISENSY_CAMPAIGN_NAME_ALREADY_ASKED` | =`already_asked_question` (renamed from the misspelt `alread_asked_question`) | **must be updated in Vercel** |
| `AISENSY_CONFIRMATION_PARAMS` | =`name,name,question,phone,city` (maps the 5 vars of `lead_confirmation_v2`) | set |
| `AISENSY_ENDPOINT` | AiSensy API base | set |
| `CRON_SECRET` | gates `/api/dispatch-readings`; same value stored in Supabase Vault | set |
| `READING_DELAY_MODE` | **=`instant` (TESTING). Remove for production.** | set |
| `MAKE_WEBHOOK_URL` | Google-Sheets mirror | set |
| `ALLOWED_ORIGINS`, `IP_HASH_SALT` | CORS allow-list + rate-limit salt | set |
| `SYSTEM_PROMPT`, `SCORING_OVERRIDES` | optional overrides | unset |

---

## 11. How to deploy & verify

```bash
# Backend → production (machine already authed to Vercel)
node node_modules/vercel/dist/index.js --prod --yes

# Shopify theme → live (only push files you changed; --nodelete is important)
shopify theme push --store 1kayns-mh --theme 144215343217 --path shopify-theme --nodelete \
  --only sections/<file>.liquid --only templates/<file>.json

# Supabase schema / cron → paste the .sql into Supabase SQL Editor by hand
```

**Verify a lead end-to-end** (read-only; needs `.env` with the service key):
```js
// query leads / chat_events / chat_messages by session_id or full_name via the Supabase REST API
// key checks: reading_status=sent, whatsapp_sent=true, chat_events err=null, dest correct
```
There is no test suite. Verification is `node --check <file>` for syntax + live Supabase queries.

---

## 12. External-service setup state

- **AiSensy:** tags `1-star/2-star/3-star` created; templates + API campaigns live for
  `lead_confirmation_v2` (5 vars), `reading_ready_v1` (4 vars), `already_asked_question` (0 vars).
  Agents A/B/C by star tier (needs Live Chat Agent role + tag rules). Full guide in `AISENSY-SETUP.md`.
- **Supabase:** all 3 migrations applied; `pg_cron` job `dispatch-tarot-readings` runs every 5 min;
  `CRON_SECRET` stored in Vault as `cron_secret`.
- **Vercel:** Hobby plan (→ daily cron cap; pg_cron compensates), region `bom1`, CLI-deployed.
- **Shopify:** theme `144215343217` on store `1kayns-mh`. **Section settings edited in the theme
  editor override pushed files** — if a pushed change doesn't appear, it was overridden in the editor.

---

## 13. ⚠️ Open issues & known bugs (READ BEFORE CHANGING ANYTHING)

1. **🔴 WhatsApp messages are being ACCEPTED but NOT DELIVERED (current, unresolved).**
   Every send logs `error: null` with the correct `91xxxxxxxxxx` destination, yet recent test
   leads (Kakul, Armaan) received nothing. **The backend is not at fault** — AiSensy accepts the
   request and the message dies downstream at AiSensy/Meta. Almost certainly one of: **AiSensy
   wallet balance exhausted**, **Meta 24-hr messaging limit hit** (heavy testing), or a
   **template/number quality flag**. Diagnose in the **AiSensy dashboard**: wallet balance +
   Campaign message logs (Sent/Delivered/Failed) + Meta WhatsApp Manager limits. `lib/aisensy.js`
   now logs AiSensy's full raw response on the accepted path — check Vercel logs for
   `[aisensy] accepted … raw={…}`. **The fix is not in this codebase.**

2. **`READING_DELAY_MODE=instant` is ON.** This is a testing switch. **Remove the env var in
   Vercel and redeploy** to restore the production 30–60 min queue.

3. **Nothing is pushed to GitHub.** ~60 commits live only on the dev machine. `origin`
   (TheHopeTarot-VS) has only an initial commit + LICENSE; `devatomic` is the old account. A CLI
   push is blocked because Git Credential Manager is authenticated as a different GitHub account.
   Needs the user to authenticate as `TheHopeTarot-VS` (clear the cached credential first).

4. **`api/event.js` is broken (latent).** It imports `getSession` (not exported by `lib/supabase.js`)
   and reads old `chat_sessions` columns that don't exist on `leads`, so every `/api/event` call
   500s. Deliberately left alone — it's in the scoring/event path the user asked not to change.

5. **Planned migration to Claude Sonnet 5.** The user intends to switch the LLM off NVIDIA.
   `lib/claude.js` already has the Anthropic path (`askClaude`); switching is: set
   `ANTHROPIC_API_KEY` + `ANTHROPIC_MODEL=claude-sonnet-5`, unset `NVIDIA_API_KEY`, redeploy. The
   prompt/quality/retry logic all carry over unchanged and should behave better (the intermittent
   timeouts are NVIDIA-specific).

6. **Reading length** targets 50–60 words but often lands 60–75; a stronger model will hold it better.

---

## 14. Conventions & guardrails

- **Do not change** the 0–100 lead-scoring logic (`lib/scoring*.js`) or the rate limiting — hard
  constraints from the original brief.
- **WhatsApp template variables** must be single-line (no newlines/tabs) and non-empty. Every
  builder in `lib/aisensy.js` flattens + falls back accordingly.
- **The confirmation template `lead_confirmation_v2` has 5 variables** (`{{1}}` name, `{{2}}` Name,
  `{{3}}` Question, `{{4}}` Phone, `{{5}}` Place). If it's edited, update `AISENSY_CONFIRMATION_PARAMS`
  to match the count or AiSensy returns 400.
- **`sent` ≠ delivered** — see §5/§13.
- ESM everywhere (`"type": "module"`). Node 20. Windows dev machine (mind CRLF/LF).
- After editing, verify with `node --check` + live Supabase queries; there are no unit tests.

---

## 15. Recent changelog (newest first)

```
60df274 truly-instant reading send in test mode; log AiSensy raw response
77e2914 update chat intake heading and sub-heading
4fd4dff simplify post-submit UX (remove rotator/cookies/queue box); instant test mode; already-asked notice
1a804a4 make WhatsApp send failures visible; guard malformed numbers (toDestination)
a95f94c hold readings to four sentences; block zodiac and trailing questions
e0101fe branch readings by question type; one-hour delivery for everyone
1e0b3b7 read hard cards correctly on feared questions; add measured empathy
d4227cc match the reading's tone to good/bad news, not yes/no
8140698 decide the verdict before writing; first-person voice throughout
4bf719b name cards as cards ("The World card came up")
cb113c1 longer generation windows, retry on stall, pregnancy check-up reminder
2f792da 50-60 word readings, plain language, warmer sensitive-topic replies
29efaeb never deliver a placeholder as the reading; recover stuck claims
1c3dc42 safety gate for harmful questions
eaa4753 answer-first readings, cookie gate, bom1 region
3232b2e map confirmation params to the 5-variable lead_confirmation_v2 template
19ea916 fix 60s timeout kill, confirmation param mismatch, already-claimed UI
8318b65 / ae3974f  pg_cron dispatch (5-min) with Vault secret
```

---

## 16. First-steps checklist for a new session

1. Read this file + `AISENSY-SETUP.md`.
2. Skim `api/chat.js` (the orchestration) and `lib/reading.js` (the product).
3. If the task is "readings aren't arriving" → **it's §13.1 (AiSensy delivery), not the code.**
   Confirm via `chat_events.meta.dest` + `error`, then AiSensy wallet/logs.
4. Deploys are **CLI**, not Git. Supabase DDL is **manual**. Don't assume `git push` ships anything.
5. Before touching scoring/rate-limiting/LLM-provider, check §14.
