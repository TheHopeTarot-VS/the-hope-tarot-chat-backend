# The Hope Tarot — Chatbot & Lead Capture

A Claude-powered assistant for the Shopify storefront, with conversation and
lead storage in Supabase, configurable lead scoring, and GA4 events.

Two surfaces, one engine: a floating widget on every page, and a full page at
`/pages/chat`. When both are on the same page the floating widget hides itself.

---

## Audit summary (read this first)

Three findings changed the shape of this work:

1. **The two theme exports are the same theme.** Identical file lists; only 8
   of ~450 files differ. `templates/page.services.json` and all 11 `tht-svc-*`
   sections were **already fully integrated** in the active theme, and all 13
   sections validate against their schemas with zero unknown settings.
2. **The "Services" export was an older backup.** Its `tht-svc-trust.liquid`
   is 6,955 bytes against the active theme's 36,762, and it lacks the awards
   carousel entirely. Merging it would have **regressed** the live site. Per
   your decision it was discarded; nothing from it is used here.
3. **`code.html` was a static mockup, not a chatbot** — no chat logic, a
   duplicate header/footer, Tailwind CDN that resets your border radii, four
   undefined CSS classes, and four expiring `googleusercontent` image URLs.
   Its *visual language* was rebuilt here against your real theme tokens.

Two pre-existing bugs are documented under **Optional fixes** below.

---

## File map

Everything is **additive**. No existing section, snippet, or asset is edited,
so nothing that works today can regress. Only `sections/footer-group.json` is
replaced, and that file is a patched copy of your current one with all
existing footer content preserved.

### Shopify (upload to your theme)

| Copy this file | To this path in the theme |
| --- | --- |
| `shopify/assets/tht-chatbot.css` | `assets/tht-chatbot.css` |
| `shopify/assets/tht-chatbot.js` | `assets/tht-chatbot.js` |
| `shopify/snippets/tht-chatbot-mount.liquid` | `snippets/tht-chatbot-mount.liquid` |
| `shopify/sections/tht-chatbot.liquid` | `sections/tht-chatbot.liquid` |
| `shopify/sections/tht-chatbot-page.liquid` | `sections/tht-chatbot-page.liquid` |
| `shopify/templates/page.chat.json` | `templates/page.chat.json` |
| `shopify/sections/footer-group.json` | `sections/footer-group.json` *(replaces)* |

### Backend (deploy to Vercel)

```
backend/
├── api/chat.js               POST /api/chat   — conversation + scoring
├── api/event.js              POST /api/event  — interaction events
├── lib/claude.js             Claude Messages API client
├── lib/prompt.js             the PRIVATE system prompt (server-only)
├── lib/scoring-config.js     ← the only file you edit to retune scoring
├── lib/scoring.js            scoring engine (no hardcoded numbers)
├── lib/supabase.js           service-role DB access
├── lib/validate.js           input validation
├── lib/http.js               CORS allow-list, JSON, hashed client key
├── supabase/schema.sql       run once in Supabase
├── package.json
├── vercel.json
└── .env.example
```

---

## Install

### 1. Supabase (5 min)

1. Create a project at supabase.com.
2. **SQL Editor → New query** → paste all of `backend/supabase/schema.sql` → **Run**.
3. **Project Settings → API**, copy the **Project URL** and the **`service_role`** key.

> The `service_role` key bypasses row-level security. It belongs only in Vercel's
> environment variables — never in the theme, never in a browser.

The schema enables RLS on every table and creates **no** policies for
`anon`/`authenticated`, which under RLS means deny-all. Only your backend can
read this data.

### 2. Vercel (5 min)

```bash
cd backend
npm install
npx vercel            # first deploy (preview)
npx vercel --prod     # production
```

Then in **Vercel → Project → Settings → Environment Variables**, set the values
from `.env.example`:

| Variable | Required | Notes |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | yes | from console.anthropic.com |
| `SUPABASE_URL` | yes | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | the service_role key, not anon |
| `ALLOWED_ORIGINS` | yes | comma-separated, no trailing slashes |
| `IP_HASH_SALT` | yes | `openssl rand -hex 32` |
| `ANTHROPIC_MODEL` | no | defaults to `claude-haiku-4-5` |
| `ANTHROPIC_MAX_TOKENS` | no | defaults to 600 |
| `SYSTEM_PROMPT` | no | overrides `lib/prompt.js` without a redeploy |
| `SCORING_OVERRIDES` | no | JSON, deep-merged over `lib/scoring-config.js` |

`ALLOWED_ORIGINS` **fails closed**: if it's empty, every cross-origin request is
refused. Set it, or the widget will not work. Include every domain the store
answers on, e.g.:

```
https://thehopetarot.com,https://www.thehopetarot.com,https://1kayns-mh.myshopify.com
```

Redeploy after setting variables.

### 3. Shopify theme

Work on a **duplicate** of the live theme. Nothing here publishes anything.

1. **Online Store → Themes → ⋯ → Duplicate** on the live theme.
2. On the duplicate: **⋯ → Edit code**.
3. Add each file from the table above. For `sections/footer-group.json`, open the
   existing file, select all, and paste the supplied version over it.
4. **Save**.

### 4. Wire up the endpoint

1. **Customize** the duplicated theme.
2. In the left panel, open the **Footer** group → **Chatbot widget**.
3. Paste your Vercel URL into **Backend endpoint** — e.g.
   `https://the-hope-tarot-bot.vercel.app`, no trailing slash.
4. Adjust **Distance from bottom** if needed (see *Shopify Inbox* below).
5. **Save**.

If the endpoint is blank the widget renders nothing on the storefront, and shows
a short "not connected yet" note in the Theme Editor only.

### 5. The full-page chat

1. **Online Store → Pages → Add page**. Title it *Chat* (the handle must be
   `chat`). Under **Theme template**, choose **page.chat**. Save.
2. **Customize** → navigate to that page → open the **Chatbot page** section →
   paste the same **Backend endpoint** → **Save**.
3. It lives at `/pages/chat`.

### 6. GA4

Events fire through your existing `gtag`/`dataLayer`, so if GA4 is already on the
store there is nothing to install. Mark the ones you care about as conversions in
**GA4 → Admin → Events**:

| Event | Parameters |
| --- | --- |
| `chatbot_opened` | `surface`, `page_type` |
| `chatbot_message_sent` | `message_length`, `turn_index`, `page_type` |
| `quick_reply_clicked` | `reply_index` |
| `lead_score_updated` | `lead_score`, `lead_status` |
| `lead_captured` | `lead_score`, `lead_status` |
| `consultation_intent` | `lead_status` |
| `whatsapp_clicked` | `page_type` |
| `booking_clicked` | `page_type` |
| `chatbot_error` | `error_type` |

**No PII is ever sent to GA4** — no message text, names, emails or phone
numbers. Only scores, statuses, counts and page types.

To mark any link as a booking intent, add `data-tht-intent="booking_click"`.
Links to `wa.me` and `tel:` are detected automatically.

---

## Shopify Inbox

Your theme already renders Shopify Inbox globally (`snippets/chat-drawer.liquid`,
called from `layout/theme.liquid` line 44). You chose to keep both for now, so:

- The custom launcher defaults to **96px** from the bottom, stacking it above
  Inbox's ~24px launcher. They will not overlap.
- Nothing about Inbox was modified.

When you decide, no code change is needed either way:

- **Drop Inbox** → uninstall the Inbox app, then set **Distance from bottom** to
  ~24px.
- **Drop the custom bot** → clear the **Backend endpoint** setting.

---

## Tuning lead scoring

Everything lives in `backend/lib/scoring-config.js`. `lib/scoring.js` contains no
numbers of its own, and `api/chat.js` never needs to change.

Defaults:

| Signal | Points | Cap |
| --- | --- | --- |
| `contact_provided` | 35 | — |
| `booking_intent` | 30 | — |
| `booking_click` | 30 | — |
| `consultation_intent` | 25 | — |
| `whatsapp_click` | 25 | — |
| `consultation_click` | 25 | — |
| `urgency` | 20 | 20 |
| `pricing_question` | 15 | 30 |
| `repeat_visitor` | 15 | 15 |
| `service_interest` | 10 | 30 |
| `quality_message` (≥80 chars) | 5 | 20 |
| `message_sent` | 2 | 20 |

Thresholds: **warm ≥ 30**, **hot ≥ 70**, max 100.

Caps exist so a chatty visitor cannot grind to "hot" on volume alone. Scores are
**recomputed from the full signal history** on every turn rather than
incremented, so a retried request can never inflate a score.

To retune without a redeploy, set `SCORING_OVERRIDES` in Vercel:

```
SCORING_OVERRIDES={"thresholds":{"hot":80},"points":{"urgency":25}}
```

Read your leads in Supabase via the `chat_hot_leads` view.

---

## Testing checklist

**Backend**

```bash
# Should return 403 — origin not in the allow-list (proves CORS fails closed)
curl -i -X POST https://YOUR.vercel.app/api/chat \
  -H 'Content-Type: application/json' -H 'Origin: https://evil.example' \
  -d '{"sessionId":"test-session-1234","message":"hello"}'

# Should return 200 with a reply
curl -i -X POST https://YOUR.vercel.app/api/chat \
  -H 'Content-Type: application/json' -H 'Origin: https://thehopetarot.com' \
  -d '{"sessionId":"test-session-1234","message":"How much is a reading?"}'

# Should return 400 — invalid session id
curl -i -X POST https://YOUR.vercel.app/api/chat \
  -H 'Content-Type: application/json' -H 'Origin: https://thehopetarot.com' \
  -d '{"sessionId":"x","message":"hi"}'

# Fire 15 in a row: the last few should return 429
```

**Storefront**

- [ ] Launcher appears bottom-right on every page, above the Inbox launcher.
- [ ] Both launchers are tappable and do not overlap.
- [ ] Opening the panel fires `chatbot_opened` (GA4 DebugView).
- [ ] Asking "How much is a reading?" gets a reply that quotes no price.
- [ ] Asking "Are you Dr. Sneha?" gets a clear "no, I'm the AI assistant".
- [ ] Quick replies send and then disappear.
- [ ] `Esc` closes the panel; focus returns to the launcher.
- [ ] Tab order works; focus rings are visible.
- [ ] On a phone the panel is full-screen.
- [ ] `/pages/chat` renders inline **and the floating widget is hidden there**.
- [ ] Reloading mid-conversation restores the transcript (sessionStorage).
- [ ] Clicking a `wa.me` link raises the score (check `chat_events`).

**Data**

- [ ] `chat_sessions` has a row with `lead_score` and `lead_status`.
- [ ] `chat_messages` holds both sides of the transcript.
- [ ] Contact details are stored **only** after consent is accepted.
- [ ] Declining consent stores no contact details, and chat still works.

**Security**

- [ ] `view-source` on the storefront: no API key, no service-role key, no prompt.
- [ ] Supabase anon key cannot read `chat_sessions` (RLS deny-all).

---

## Optional fixes (not applied — your call)

Both are pre-existing and unrelated to the chatbot, so I left your files alone.

1. **Duplicate CSS rule.** `assets/tht-base.css` defines `.tht-stars` twice
   (lines 217 and 302). The second silently overrides the first, so the "Star
   fields" block is dead code and only the petal shape ever renders. Delete
   lines 216–229 to remove the dead rule, or rename one of them if you wanted
   both effects.
2. **`tht-base.css` is never loaded centrally.** Three sections each inject it
   via `stylesheet_tag`, and no page without one of those sections gets it at
   all. Moving one `{{ 'tht-base.css' | asset_url | stylesheet_tag }}` into
   `layout/theme.liquid` would make it reliable. The chatbot does not depend on
   this — its CSS binds to your variables with literal fallbacks and works
   standalone.

Also available from the discarded export, if you want them: the hero portrait
caption style (`1.75rem`, weight 600, text-shadow — yours is `1.3rem`) and the
hero `trust_line` value `★ 4.9 Rated · 40,000+ Happy Clients` (yours is empty).

---

## Design and safety notes

- The bot **never claims to be Dr. Sneha**, never performs readings, and never
  invents a price. The AI disclosure is a visible, editable setting — keep it.
- The system prompt drops the sales thread entirely on any sign of crisis or
  self-harm, and routes medical, legal, and visa questions to real professionals
  rather than predicting outcomes.
- Contact details are consent-gated in the UI, in the API, **and** by a database
  `CHECK` constraint — three independent layers.
- Raw IP addresses are never stored; rate limiting uses a salted SHA-256 hash.
- All colours and fonts bind to your existing `--tht-*` custom properties, so
  retheming `tht-base.css` retints the chatbot automatically.

> On fonts: DESIGN.md specifies *EB Garamond*, but your live theme and
> `code.html` both use **Cormorant Garamond**, and `tht-base.css` imports it.
> The chatbot binds to `var(--tht-font-display)` and so follows the theme,
> whatever you set it to.

## Known limitations

- Rate limiting is a fixed window (not a sliding one), so a burst can straddle a
  window boundary. Fine at this scale; move to Upstash Redis if traffic grows.
- The rate limiter **fails open** if Supabase is unreachable — a limiter outage
  should not take the chat down. The CORS allow-list still applies.
- Name extraction favours precision over recall: it requires a capitalised name
  after a phrase like "my name is", so `my name is priya` is missed. This is
  deliberate — it prevents "I am confused about my career" being stored as a
  name.
- The frontend was verified by static analysis and unit tests, not in a real
  browser (this build environment has no network access for a headless browser).
  Please walk the storefront checklist above on the duplicated theme before
  publishing.
