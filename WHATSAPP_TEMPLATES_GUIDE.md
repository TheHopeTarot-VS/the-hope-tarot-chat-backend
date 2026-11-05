# WhatsApp templates guide

How to change, replace, test, pause and schedule the automatic WhatsApp messages of The Hope Tarot.
Last updated: 2026-10-20 (follow-up `reading_suggestion_v2` 2 hours after the reading; thank-you `thank_you_reply_v2`; reading `reading_ready_v12`).

---

## 1. Two systems send messages

| System | What it sends | Where it is configured |
|---|---|---|
| **Reading backend** (this repo, Vercel project `the-hope-tarot-chatbot`, Supabase `TheHopeTarot-database`) | thank-you, reading, follow-up, review images, reminder, "already asked" | Vercel environment variables, then a redeploy |
| **cam-remarketing** (repo `cam-remarketing`, Supabase `cam-remarketing`) | marketing campaigns such as `zodiac_bracelet_v1`, Navratri broadcasts | rows in its Supabase tables; no redeploy |

Both send through the same AiSensy account. Every template must first exist in AiSensy.

---

## 2. Messages sent by the reading backend

| Message | Template now | Env variable | When it is sent | Variables |
|---|---|---|---|---|
| Thank-you | `thank_you_reply_v2` | `AISENSY_CAMPAIGN_NAME_THANK_YOU` | when the question is received | none (v1 had `{{1}}` queue number; the code sends it only for v1) |
| Reading | `reading_ready_v12` (MARKETING category, ₹1.09/msg) | `AISENSY_CAMPAIGN_NAME_READING_READY` | at the scheduled reading time | `{{1}}` name, `{{2}}` question, `{{3}}` cards, `{{4}}` reading (YouTube link is fixed text in v12; v7/v8/v10/v11 had it as `{{5}}`) |
| Reading fallback | `reading_ready_v5` | `AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK` | only for the 5-variable templates when the YouTube URL is missing | 4 variables |
| Follow-up | **`reading_suggestion_v2`** | `AISENSY_CAMPAIGN_NAME_READING_SUGGESTION` | **2 hours after the reading** | `{{1}}` first name or `Dear` |
| Review images | `review_image_v1` | `AISENSY_CAMPAIGN_NAME_REVIEWS` | when the person taps **Yes, please** or **Maybe later** on the follow-up | none (image header) |
| Reminder | `reminder_massage_v1` | `AISENSY_CAMPAIGN_NAME_REMINDER` | 1 hour after a chat that never asked a question | none |
| Already asked | `already_asked_question` | `AISENSY_CAMPAIGN_NAME_ALREADY_ASKED` | a repeat question (currently **paused**: `ALREADY_ASKED_PAUSED=true`) | none |

Timing settings for the follow-up:

| Env variable | Now | Meaning |
|---|---|---|
| `READING_SUGGESTION_MIN_DELAY_MINUTES` | 120 | earliest send after the reading |
| `READING_SUGGESTION_MAX_DELAY_MINUTES` | 120 | latest send (set both equal for a fixed delay; different values spread sends) |
| `READING_SUGGESTION_MAX_AGE_HOURS` | 6 | skip if the reading is older than this (after an outage) |

Other settings: `MONTHLY_HOROSCOPE_YOUTUBE_URL` (reading `{{5}}`), quiet hours are **OFF since 2026-10-26** (`QUIET_HOURS_ENABLED=false`, everything sends 24 hours a day); to turn them back on, delete that variable and redeploy (window `QUIET_START_IST_HOUR` 22 / `QUIET_END_IST_HOUR` 7).

---

## 3. Replace a template in the reading backend (example: follow-up v1 to v2)

### Step 1. AiSensy
1. **Manage → Template Messages → New Template.** Use a new name (`reading_suggestion_v2`); never edit an approved template in place.
2. Keep the **same variables, in the same order**, as the old template (see the table in section 2).
3. Keep the **same button labels** where the code reacts to them (follow-up: `Yes, please` and `Maybe later`).
4. Wait for Meta approval.
5. **Campaigns → Launch → API Campaign**: template = the new one, campaign name = **exactly** the template name, status **Live**.

### Step 2. Vercel
1. vercel.com → project **the-hope-tarot-chatbot** → **Settings → Environment Variables**.
2. Find the variable (for the follow-up: `AISENSY_CAMPAIGN_NAME_READING_SUGGESTION`) → **Edit** → new value `reading_suggestion_v2` → environment **Production** → Save.
3. Change any timing variable the same way (for 2 hours: both delay variables = `120`).

From a terminal instead (the global CLI 63.x is not authorised on this machine; use 56.3.2):

```bash
npx vercel@56.3.2 env rm AISENSY_CAMPAIGN_NAME_READING_SUGGESTION production --yes
```
```bash
npx vercel@56.3.2 env add AISENSY_CAMPAIGN_NAME_READING_SUGGESTION production
```
(type the value when asked)

### Step 3. Redeploy (env changes only apply after a deploy)
- Dashboard: **Deployments** → latest Production deployment → **⋯ → Redeploy**.
- Terminal: `npx vercel@56.3.2 --prod --yes`

If Vercel shows **"Deployment Blocked … commit email could not be matched to a GitHub account"**, click **Fix Git Configuration** once on that deployment page and connect the GitHub account `DevAtomicRelease`. Until then, deploy from a copy of the folder without `.git`, `node_modules`, `.env*` and `db-exports`.

### Step 4. Check it worked (Supabase `TheHopeTarot-database` → SQL Editor)

```sql
-- follow-ups sent / skipped / failed today
select event_name, coalesce(meta->>'reason', meta->>'error', '') detail, count(*)
from chat_events
where event_name like 'reading_suggestion_%' and created_at > now() - interval '1 day'
group by 1, 2 order by 1;

-- WhatsApp delivery of the new template
select event_name, meta->>'failure_code' code, count(*)
from chat_events
where meta->>'campaign' = 'reading_suggestion_v2' and event_name like 'whatsapp_status_%'
group by 1, 2;
```

`reading_suggestion_failed` with an AiSensy error means the campaign name is wrong, the campaign is not Live, or the variable count does not match. Fix it in AiSensy; failed follow-ups are not retried.

### Roll back
Set the variable back to the old template name and redeploy.

---

## 4. Things that must not break

1. **Variable count and order.** A template with a different number of `{{n}}` than the code sends fails on every send.
2. **Variables are single-line and never empty.** The code already flattens and fills them; do not add variables that could be blank.
3. **Campaign name = template name, campaign Live.** Otherwise AiSensy rejects the send.
4. **Follow-up buttons must stay `Yes, please` / `Maybe later`.** Those words trigger the review images. New labels need a code change (`SUGGESTION_BUTTON_RE` in `lib/readingSuggestion.js`).
5. **Review images go only to the matching concern** (love / career / pregnancy; others get none). Image lists live in `lib/reviewImages.js`.
6. **Each person gets the follow-up once.** Tracked by `leads.reading_suggestion_at`; people who got v1 will not get v2.
7. **Variable counts are coded per template.** Reading: v7/v8/v10/v11 send 5 variables, every other name sends 4 (`FIVE_VAR_READING_CAMPAIGNS` in `lib/aisensy.js`). Thank-you: only `thank_you_reply_v1` sends the queue number, every other name sends none (`QUEUE_THANK_YOU_CAMPAIGNS`). A new template with a different shape needs that list updated.
8. **Quiet hours are off** (`QUIET_HOURS_ENABLED=false`): thank-you, readings and follow-ups go out at any hour. cam-remarketing has its own separate night rule.
9. **Database cleanup**: the weekly job `weekly-db-cleanup` deletes only log rows; never delete `leads`, `chat_messages`, `wa_direct_sessions`.
10. **Marketing-category templates** (the reading is now one) cost more and can be limited by Meta per person (error 131026/131049). That is not a code bug.

---

## 5. cam-remarketing: templates, campaigns and jobs

All changes are SQL in Supabase project **cam-remarketing** → SQL Editor. Changes take effect on the next worker tick (about a minute); no deploy.

### 5.1 Change a campaign's delay (example: zodiac 4 hours after the reading)

```sql
update campaign_versions
   set rules = rules || jsonb_build_object('delay_from_reading_hours', 4)
 where id = 'zodiac_bracelet@1'
returning rules->'delay_from_reading_hours' as delay_hours;
```

### 5.2 Swap the template a campaign uses

```sql
-- 1. register the new template (inactive)
insert into templates (id, campaign_name, param_spec, has_url_button, header_media_url, active)
values ('zodiac_bracelet_v2', 'zodiac_bracelet_v2', '[]', true, null, true)
on conflict (id) do nothing;

-- 2. point the campaign step at it
update campaign_steps set template_id = 'zodiac_bracelet_v2'
 where campaign_version_id = 'zodiac_bracelet@1' and step_no = 1;
```

`param_spec` must describe the template's variables (copy it from the old template row:
`select param_spec, has_url_button from templates where id = 'zodiac_bracelet_v1';`).
`has_url_button = true` only for templates whose button URL ends in `{{1}}` (tracked links).

### 5.3 Create a new campaign

Follow the full example in `cam-remarketing/docs/ZODIAC_BRACELET_V1.md` (template row, `campaigns`, `campaign_versions` with rules, `campaign_steps`). Create everything with `active = false`, test, then switch on.

### 5.4 Jobs

Jobs are rows in the `jobs` table; the worker runs them within about a minute.

| job_type | What it does |
|---|---|
| `test_send` | sends one template to one allow-listed phone (works while the template is inactive) |
| `broadcast_send` | runs a broadcast (see `docs/NAVRATRI_BROADCAST.md`) |
| `shopify_check` | checks the Shopify connection |
| `shopify_register_webhooks` | registers Shopify webhooks (`{"dry_run": false}` to apply) |
| `noop` | does nothing (worker health check) |

Test a template on your phone:

```sql
insert into jobs (job_key, job_type, payload) values
  ('test_send:' || now(), 'test_send',
   '{"phone": "917017647487", "template_id": "zodiac_bracelet_v1", "first_name": "Friend"}');

-- about a minute later
select action, ref, created_at from audit_log where action = 'test_send' order by id desc limit 3;
```

### 5.5 Pause / resume a campaign

```sql
update campaigns set active = false where id = 'zodiac_bracelet';  -- pause
update campaigns set active = true  where id = 'zodiac_bracelet';  -- resume
```

Rules that always apply in cam-remarketing: opted-out and safety-blocked people never get messages, recent buyers are skipped, 48-hour gap between marketing messages, nothing 22:00–07:00 IST, once per person per campaign.

---

## 6. Shortcut: save the queries

In each Supabase project's SQL Editor, paste a query once and click **Save** (for example "Zodiac delay", "Follow-up report"). Next time open it from the sidebar, change the number or name, and press **Ctrl + Enter**.
