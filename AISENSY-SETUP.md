# The Hope Tarot — AiSensy + Agent Setup

Each lead receives **two WhatsApp messages**, both delivered inside WhatsApp (no
link, no redirect):

1. **Confirmation (instant)** — a heads-up that echoes the details they submitted.
   Sent the moment the form is submitted. It does **not** gate anything.
2. **Reading (automatic, on a timer)** — the personalised tarot reading, sent
   **automatically 30 min–6 hr later**, matching the queue time shown on the
   website. It is **not** waiting on a "YES" reply.

After the messages land, your team (Agent A / B / C, by star tier) follows up by
**phone call** or by **taking over the WhatsApp chat**.

## How the timing works (important)

A serverless function can't stay open for hours, so the reading is **generated and
stored at submission time** but its **send is scheduled** for a random moment inside
the promised queue window (`reading_send_at`). A tiny endpoint,
`api/dispatch-readings.js`, is pinged every ~10 minutes by a scheduler (Make.com or
Vercel Cron); it finds readings that are now due and sends them. This is what makes
the reading arrive "within the queue time" automatically. **You must set up the
scheduler (Part D) or the reading will never be sent.**

## What the backend does (already implemented)

1. Instantly returns the queue position to the website.
2. In the background: classifies the lead **1★ / 2★ / 3★**, sends **Message 1**
   (`lead_confirmation_v2`), generates the reading, and stores `reading_send_at`
   (a time inside the queue window) with `reading_status = 'pending'`.
3. `api/dispatch-readings.js` later sends **Message 2** (`reading_ready_v1`) when
   the reading is due, tags the contact, and marks `whatsapp_sent = true`.

WhatsApp forbids newlines inside a template variable and rejects empty variables, so
the reading's 3 parts are joined into one `✨` block and every variable has a
non-empty fallback.

---

## Part A — AiSensy dashboard (one-time)

### A1. Create the three tags
**Manage → Tags → + New Tag.** Create exactly (lowercase, hyphen):
`1-star`, `2-star`, `3-star`. Casing must match what the backend sends.

### A2. Create Template 1 — `lead_confirmation_v2`
**Manage → Template Message → + New.** Category **Utility**, language English.

**Body:**
```
Namaste {{1}} 🙏

Thank you for taking your One Free Question with The Hope Tarot. We've received your concern and your details:

👤 Name: {{1}}
📱 Phone: {{2}}
📍 City: {{3}}
❓ Question: {{4}}

Dr. Sneha Jain is preparing your personalised reading — it will arrive right here on WhatsApp within your queue time. You don't need to do anything.

Reply YES to confirm your details, or send any correction here. 💜

— The Hope Tarot
```

**Variables → sample values:**
`{{1}}` `Priyanka` · `{{2}}` `98679 84551` · `{{3}}` `Pune` · `{{4}}` `Will my business be profitable?`

> `{{1}}` appears **twice** (greeting + Name row) on purpose; the backend sends 4
> params for `{{1}}`–`{{4}}`, so it works as-is. **If AiSensy/Meta rejects the
> duplicate `{{1}}`**, just delete the `👤 Name: {{1}}` line — no backend change.

### A3. Create Template 2 — `reading_ready_v1`
**Manage → Template Message → + New.** Category **Utility**, language English.

**Body:**
```
Namaskar {{1}} 🙏🔮

Here is your personal tarot reading from Dr. Sneha Jain.

❓ Your question:
{{2}}

🃏 Cards you drew:
{{3}}

✨ Your reading:
{{4}}

This can be explored in much greater depth — including remedies for a quicker resolution and a clear view of the road ahead.

Dr. Sneha Jain brings 20+ years of experience in Tarot Card Reading, with 50,000+ successful readings for clients across 70+ countries. Our team will connect with you personally very soon.

— The Hope Tarot
```

**Variables → sample values:**
`{{1}}` `Priyanka` · `{{2}}` `Will my business be profitable?` ·
`{{3}}` `Past: The Chariot, Present: Judgement, Future: The Star` ·
`{{4}}` `As a Pisces your drive shines and The Chariot shows real momentum. ✨ Judgement calls you to a turning point about direction. ✨ The Star promises renewal and profit within 3–4 months — stay disciplined and abundance follows.`

### A4. Create the two API campaigns
**Campaigns → + New Campaign → API Campaign** — twice:

| Campaign Name | Bind to template | Backend env var |
| :--- | :--- | :--- |
| `lead_confirmation_v2` | `lead_confirmation_v2` | `AISENSY_CAMPAIGN_NAME_CONFIRMATION` |
| `reading_ready_v1` | `reading_ready_v1` | `AISENSY_CAMPAIGN_NAME_READING_READY` |

Names must match the env vars **exactly**.

### A5. Copy the Campaign API Key
Open either campaign → **Manage → API Key → Copy** (same key for the whole
project). Paste into Vercel as `AISENSY_CAMPAIGN_API_KEY` (Part C).

### A6. Add the three agents
**Manage → Agents → + Add Agent.** Role = **Live Chat Agent** for each (**not**
Manager — Managers bypass tag rules). A → 3★, B → 2★, C → 1★.

### A7. Agent Rules — restrict each agent to their tier
**Manage → Agents →** click each agent's **filter icon** → Tags:
Agent A → `3-star` · Agent B → `2-star` · Agent C → `1-star`.
Each agent then sees **only** their tier's chats.

### A8. (Optional) Auto-assign · A9. Enable the Live Chat / Team Inbox
Route by tag to the right agent's queue (Manage → Chatbot/Auto-Assign), and turn on
the Team Inbox so agents can take over chats.

---

## Part B — Supabase migrations
Run both, once each, in **Supabase → SQL Editor** (idempotent):
1. `supabase/migrations/20260731_aisensy_stars.sql` — star + WhatsApp columns.
2. `supabase/migrations/20260731_reading_scheduled_send.sql` — `reading_send_at`,
   `reading_status`, and the dispatcher's index.

## Part C — Vercel environment variables
**Project → Settings → Environment Variables** (Production + Preview), then redeploy:

| Variable | Value |
| :--- | :--- |
| `AISENSY_CAMPAIGN_API_KEY` | *(key from A5)* |
| `AISENSY_CAMPAIGN_NAME_CONFIRMATION` | `lead_confirmation_v2` |
| `AISENSY_CAMPAIGN_NAME_READING_READY` | `reading_ready_v1` |
| `AISENSY_ENDPOINT` | `https://backend.aisensy.com/campaign/t1/api/v2` |
| `CRON_SECRET` | a long random string (`openssl rand -hex 32`) |

While `AISENSY_CAMPAIGN_API_KEY` is blank, sends are skipped and readings stay
`pending` (they'll go out once the key is set) — nothing breaks.

---

## Part D — Scheduler (this is what actually sends the reading)

The reading only goes out when something calls
`GET /api/dispatch-readings` with `Authorization: Bearer <CRON_SECRET>`.

This project is on the Vercel **Hobby** plan, where cron jobs may only run **once per
day** — far too coarse for a 30-min–6-hr window. (A `*/10 * * * *` cron is rejected
at deploy time with "Hobby accounts are limited to daily cron jobs".) So delivery is
driven by two mechanisms that need **no external setup**:

### 1. Opportunistic drain — the primary driver ✅
Every new form submission, as part of its background work, also sends up to **3**
readings that have come due (`lib/dispatchReadings.js`, `reason=piggyback`). It rides
the existing `waitUntil` work, so it adds **no** user-facing latency, and rows are
claimed atomically so nothing can be sent twice.

**Trade-off:** this is powered by site traffic. With steady leads the queue keeps
moving on its own; during a quiet stretch (e.g. overnight) a due reading waits until
either the next submission or the daily cron below.

### 2. Daily cron — the safety net ✅
`vercel.json` declares a once-daily run, which Hobby allows, so nothing is ever
stranded for more than ~24h:
```json
"crons": [{ "path": "/api/dispatch-readings", "schedule": "30 3 * * *" }]
```
(03:30 UTC ≈ 09:00 IST.) Vercel attaches `Authorization: Bearer $CRON_SECRET`
automatically. Check it under **Vercel → Settings → Cron Jobs**.

### 3. Supabase pg_cron — exact 10-minute delivery, free ⭐ recommended
Vercel Hobby can't do sub-daily crons, but **Supabase can** — `pg_cron` and `pg_net`
are included on the **free** tier, so the database that holds the queue can call the
dispatcher itself every 10 minutes. No Make.com, no external service, no Vercel Pro,
no GitHub push.

Run `supabase/migrations/20260731_pgcron_dispatch.sql` in **Supabase → SQL Editor**,
after replacing `PASTE_YOUR_CRON_SECRET_HERE` with your `CRON_SECRET` from Vercel.

That file also contains the verification queries (`cron.job`, `cron.job_run_details`,
`net._http_response`) and the one-liner to remove the job again.

> The secret lives inside the job definition in `cron.job`, readable only with
> database/service-role access. If you'd rather not store it there, use Supabase
> Vault and reference it via `current_setting()`.

### 4. Other free external pings (alternatives to #3)
Any of these work equally well — pick whichever you prefer:

**Make.com** — new Scenario → **HTTP → Make a request**
- **URL:** `https://api.thehopetarot.in/api/dispatch-readings`
- **Method:** `GET`
- **Header:** `Authorization` = `Bearer <CRON_SECRET>`
- Schedule **every 10 minutes** → turn the scenario **ON**.

**Or cron-job.org / UptimeRobot** — same URL, same header, every 10 min.

Running any combination of these together is harmless: rows are claimed atomically
(`pending → sending`), so a reading can never be sent twice.

**Manual test / trigger:**
```bash
curl -s -H "Authorization: Bearer <CRON_SECRET>" https://<your-domain>/api/dispatch-readings
```
Returns e.g. `{"ok":true,"due":2,"sent":2,"failed":0,"skipped":0}`.

---

## Part D2 — One free question per phone number

The free reading is once-per-person, enforced **server-side** in `api/chat.js`
before the lead is inserted.

- Matching is on the **last 10 digits**, so `7017647487`, `+917017647487` and
  `917017647487` are all recognised as the same person.
- Cookies are deliberately **not** used as the gate — clearing them, using
  incognito, or switching browser/device would bypass it. The phone number is the
  identity that matters, since it's where the reading is delivered.
- A repeat submission gets HTTP 200 with `duplicate: true` and a polite message
  pointing them to WhatsApp for a paid consultation. **No** lead row is created, no
  WhatsApp message is sent, and no LLM call is made — so repeat submitters cost
  nothing.
- Fails **open**: if the lookup errors, the lead is allowed through. A database
  hiccup must never block a genuine first-time customer.
- Logged as `[chat] DUPLICATE_BLOCKED session=… phone=***1234 firstSession=…`
  (number masked).

> Existing duplicates in the table are left untouched — the guard applies to new
> submissions from the moment it deploys.

## Part E — How agents follow up (the 24-hour window)

WhatsApp has a **24-hour customer-service window**:
- Both messages are **business-initiated templates** — they don't open the window.
- The window opens when the **user replies** (e.g. YES to the confirmation, or any
  reply to the reading).
- **Window open (24h):** the assigned agent can send **free-form** messages / voice
  notes and fully take over the chat, free.
- **User hasn't replied:** the agent **calls the number** (on the AiSensy contact
  card — no setup) or sends an approved template to re-open (make a simple
  `agent_followup_v1`).

**Taking over:** Live Chat / Team Inbox → agent sees only their tier (Agent Rules) →
open the chat → assign to self → reply. The user's question and cards are visible in
the chat history and on the contact **attributes** (`question`, `cards`,
`star_rating`).

---

## Part F — End-to-end test
1. Submit a test form with **your own** phone number.
2. **Message 1** (confirmation) arrives within seconds. Optionally reply YES.
3. The reading is scheduled 30 min–6 hr out. **To test now without waiting**, make
   it due and trigger the dispatcher:
   ```sql
   update public.leads set reading_send_at = now()
   where session_id = '<your test session_id>' and reading_status = 'pending';
   ```
   ```bash
   curl -s -H "Authorization: Bearer <CRON_SECRET>" https://<your-domain>/api/dispatch-readings
   ```
4. **Message 2** (the reading) arrives; `leads.reading_status = 'sent'` and
   `whatsapp_sent = true`.
5. Confirm the chat appears in the **correct** agent's inbox only; that agent replies
   free-form and places a test call.

---

## Part G — Gotchas
1. **Reading never arrives** → the scheduler (Part D) isn't running, or `CRON_SECRET`
   mismatches. Test with the `curl` above; a 401 means the header/secret is wrong.
2. **Tag not applied** → tag missing or casing differs (`3-Star` vs `3-star`).
3. **Template rejected** → too promotional for Utility; keep it transactional or
   resubmit as Marketing.
4. **Duplicate `{{1}}` rejected** (confirmation) → delete the `Name: {{1}}` row.
5. **`invalid_phone`** → number stored with spaces/`+`; the client strips these.
6. **Agent sees other tiers' chats** → they're a **Manager**, not **Live Chat
   Agent**.
7. **Reading stuck in `sending`** → a dispatch crashed mid-send (rare). It is not
   auto-retried (to avoid double-send). Requeue manually:
   ```sql
   update public.leads set reading_status = 'pending'
   where reading_status = 'sending' and updated_at < now() - interval '30 minutes';
   ```
8. **`reading_status = 'failed'`** → the send was rejected (bad number, unapproved
   template). Check the `chat_events` row (`whatsapp_reading_failed`) for the error.
