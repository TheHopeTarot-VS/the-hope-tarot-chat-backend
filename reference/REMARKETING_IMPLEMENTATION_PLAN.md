# Remarketing Service: Step-by-Step Implementation Plan

**Prepared:** 1 October 2026 (Asia/Calcutta)
**Companion to:** [REMARKETING_SERVICE_PROJECT_PLAN.md](REMARKETING_SERVICE_PROJECT_PLAN.md) (the "source plan": goal, architecture, rules)
**Projects inspected:** `D:/Work/workspace/the-hope-tarot-chat-backend` (chatbot) and `D:/Work/workspace/crystal-and-more-stite` (Crystals And More storefront)
**Status:** Plan only. Nothing in either project, database, or provider account was changed while preparing it.

The source plan says *what* to build. This document says *in which order*, *exactly where each change lands*, and *how each step is done without disturbing the live reading funnel or the live store*.

---

## Part A. Findings from inspection that shape the plan

These were found in local files. Items marked **(verify live)** must be confirmed against the live dashboards in Phase 0/1 before anyone relies on them.

### A1. Chatbot backend

| # | Finding | Evidence | Consequence for the plan |
|---|---|---|---|
| 1 | Deploys are made with the Vercel CLI **from the local working tree**, not from Git. The working tree has ~30 modified files and several **untracked files that active code imports** (`lib/intakeResolver.js`, `lib/reminders.js`, `lib/reviewImages.js`, `lib/tarotDeck.js`). | `CLAUDE.md`, `git status` | Any deploy ships everything on disk. Phase 0 must freeze and commit a baseline that matches production before a single line changes. |
| 2 | No database transaction API is used (supabase-js single calls). The lead insert in `api/chat.js` is one statement. | `api/chat.js`, `lib/waDirectIntake.js` | The "outbox in the same transaction" requirement is best met by **Postgres triggers** on the chatbot tables, which needs no change to the live JS code paths. |
| 3 | Almost every event the service needs is already written to the chatbot DB: lead rows, `star_matches.selected_concern`, `reading_status`, `chat_events` (`whatsapp_status_delivered/read/failed`, `aisensy_chat_intervened/closed`, `reading_cancelled_agent_intervened`, `safety_blocked`), and `wa_direct_sessions.chat_state`. | `lib/whatsappIncomingHandler.js:451-500`, `lib/dispatchReadings.js` | Lead, concern, reading-delivery, and agent-pause events can be captured by triggers alone. |
| 4 | **There is no opt-out handling anywhere.** | grep of handler and intake modules | Opt-out capture is a required new chatbot change (Phase 8). |
| 5 | The `consent` flag is **not** marketing permission: the website JS hard-codes `consent: true`, and `validate.js:115` sets it true whenever any contact field is present. | `tht-tarot-intake.js:304`, `validate.js:115` | Historical leads have no recorded marketing opt-in. This is a business/legal gate before any real send (Phase 1). |
| 6 | **Reply collision risk.** A customer who replies to a marketing message reaches `handleInboundUser`. For a phone with a completed reading this goes to the repeat path and can send `already_asked_question`; for an unknown phone the direct-intake classifier could turn "I want this crystal for my career" into a new free-reading lead. | `lib/whatsappIncomingHandler.js` repeat/direct paths | Must be fixed (Phase 8.1) **before the first live marketing send**. |
| 7 | Star tags (`1-star`/`2-star`/`3-star`) are applied as AiSensy contact tags on every thank-you and reading send. City is no longer collected, so 3-star is effectively unreachable. | `lib/aisensy.js` (`tags: [\`${starRating}-star\`]`), `lib/starClassify.js` | Concern tags can be added alongside star tags first (dual-write), and star tags retired only after AiSensy rules move. |
| 8 | Concern sources disagree with the proposed taxonomy. Website options: *Love/Relationships and Marriage, Career and Finance, Divorce, Visa, Family, Others* (no Health/Pregnancy). Direct-WhatsApp concerns are **free-text classifier labels** (`career`, `child`, `general future`, `child behaviour and education`, ...). | `tht-tarot-reading.liquid:146-151`, `lib/intakeResolver.js` | A normalisation table plus a fallback classifier is needed. Note the source plan's tag `concern_pragnancy` is misspelled; fix it before tags are created in AiSensy, because tag names become permanent identifiers. |
| 9 | Review images and the 1-hour reminder are built but switched off (env-gated: `AISENSY_CAMPAIGN_NAME_REVIEWS`, `AISENSY_CAMPAIGN_NAME_REMINDER`). | `lib/reviewImages.js`, `lib/reminders.js`, `reference/reviews-workflow.md` | Keep review images off until they run under the service's frequency caps (source plan §10). |
| 10 | Message-status webhooks are attributed to a lead by `whatsapp_msg_id`, falling back to the phone's latest lead, and the FAILED branch only reacts to reading/thank-you/already-asked campaign names. | `handleMessageStatus` | Marketing template statuses will already land in `chat_events` (with campaign name and msg id) **without corrupting lead state**. The service correlates them by provider message ID. |
| 11 | Scheduling relies on Supabase `pg_cron` + `pg_net` calling a Vercel endpoint every 5 minutes (Vercel Hobby crons are daily only). | `supabase/migrations/20260731_pgcron_dispatch.sql` | Reuse this proven pattern for the new service's worker. |
| 12 | Leads blocked by the safety gate (self-harm, abuse, death prediction, etc.) remain as rows. | `lib/safety.js`, `api/chat.js` | They must be permanently excluded from marketing. |

### A2. Storefront (Crystals And More, store `qn8yzg-1k`)

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| 1 | Local theme folders are **stale**. The merchant edits the live theme directly; live is v18 and a v19 "leads + zodiac" draft (`188588425398`) awaited publishing on 30 Sep **(verify live)**. | session memory, many backup folders | Always pull the current live theme fresh; never push a local folder. |
| 2 | Magic Checkout has been live since 29 Sep 2026. The `razorpay-magic-checkout` snippet is injected by the Razorpay app (hence absent locally); `layout/theme.liquid` renders it, and `theme.js` closes open `<dialog>`s when `.razorpay-container` appears. | `layout/theme.liquid:62`, `theme.js` | Any theme copy must carry both. Do not touch checkout code. |
| 3 | Cart operations are inside minified `theme.js` (`cartAdd`, `cart/change`, `cart/update`, gift `syncGifts`). There is no custom "cart changed" event. | `shopify-theme/assets/theme.js:93-171` | Editing `theme.js` is risky. Prefer a Shopify **custom pixel** (sandboxed, cannot break the UI) for cart events, and a small separate asset only for link attribution. |
| 4 | The account popup already writes the visitor's phone into a cart attribute (`Mobile number`) and to `popup_leads` in Supabase project `qecrhtdfxwfvyzcwcrwz` through the `cam-forms` Edge Function. | `cam-account-login.js`, memory | Useful identity *hint* for cart/order association (low trust; never proof of who paid). Using popup phones as a marketing audience needs its own permission decision. |
| 5 | Cart attributes flow into the Shopify order's `note_attributes` on normal checkout. Whether Magic Checkout preserves them is **unknown**. | Shopify behaviour, outstanding item 4 of source plan | A `_cam_ref` cart attribute is the preferred campaign-to-order link; verify with a test order. Phone match remains the fallback. |
| 6 | `pixels/meta-pixel-custom-pixel.js` is prepared but **not installed**. | file header | It is not an existing event pipeline. |
| 7 | Concern collections already exist: `love-marriage`, `motivation-growth`, `travel-new-beginnings`, `balance-wellbeing`, `calm-mindfulness`, `daily-rituals-grounding`. | `templates/index.json` | Starting candidates for concern-to-product mapping (owner approves the actual products/variants). |
| 8 | Merchant rules: everything visible must be editable in the theme editor; never change the UI unrequested; theme changes go to a duplicate theme that the merchant publishes. Endpoint names should avoid the word "track" (ad blockers). | memory | Applied to Phase 6. |

### A3. Cross-system risks to the live business

1. **WhatsApp quality rating.** Marketing sends from the same number that delivers readings can raise block/report rates and lower Meta's quality rating or messaging limit, which would hurt the free-reading funnel itself. Decide whether marketing uses the same number (Phase 1), and use small cohorts with automatic stop thresholds (Phase 10).
2. **Overlapping automations.** Razorpay Magic Checkout and Shopify may already run their own abandoned-cart messages; AiSensy may have broadcasts and star-tag rules.
3. **Cross-brand permission.** Leads came to *The Hope Tarot*; offers are for *Crystals And More*.

---

## Part B. Non-negotiable live-safety rules

Every step below follows these rules. A step that cannot satisfy them stops and is escalated.

1. **Additive only.** New tables, new endpoints, new files. No existing column, endpoint contract, template variable order, queue state, or theme behaviour changes unless the step says so explicitly.
2. **Off by default.** Every change that can affect a customer ships behind a flag or setting that defaults to off: env var for the chatbot, theme setting for the storefront, `SEND_MODE` and a global stop switch for the new service.
3. **The new service is never on the critical path.** If it is down, slow, or wrong, lead capture, thank-you, reading delivery, cart and checkout continue exactly as today. Chatbot code never waits on the service.
4. **Read-only first.** Shopify and Razorpay are only read (webhooks + read APIs). Nothing writes to orders, checkout, or the payment configuration.
5. **Preview before production.** Chatbot: Vercel preview deployment, then production. Storefront: duplicate theme, preview, then the merchant publishes. DB: rehearse SQL on a scratch database first.
6. **Every production change has a written, tested rollback** (Part E) and a named person who can run it.
7. **No real customer message** until Phase 10, and then only after the reply-collision fix, opt-out capture, permission decision, and dry-run review are complete.
8. **No secrets in code, docs, logs or the theme.** Phones masked in logs (reuse `maskPhone`).

---

## Part C. Integration decisions (recommended)

| Concern | Decision | Why |
|---|---|---|
| Chatbot → service events | **Trigger-fed outbox table in the chatbot DB** + a new read-only, bearer-protected chatbot endpoint `GET /api/marketing-feed?after=<id>` that the service **pulls** every minute. The service keeps its own cursor. | Atomic with the lead write, no change to live JS paths, chatbot never depends on the service, replay is trivial (re-read from a cursor). |
| Historical export | Same feed endpoint with a paged `mode=leads` backfill. | One controlled read interface, minimal fields. |
| AiSensy ingress | Keep the existing single webhook in the chatbot. Its existing writes (`chat_events`, `wa_direct_sessions`) reach the service through the outbox. | No AiSensy reconfiguration, no assumption about multiple webhook URLs. |
| Service → chatbot | Small authenticated endpoint `POST /api/marketing-sync` that writes a chatbot-owned table `marketing_recent_contacts` (phone tail, last marketing send, opt-out flag). | Lets the chatbot's reply guard decide locally without calling the service at message time. |
| Storefront cart events | Shopify **custom pixel** posting to the service (`product_added_to_cart`, `product_removed_from_cart`, `cart_viewed`, `checkout_started`). | Runs in Shopify's sandbox; cannot break the theme UI or checkout. |
| Campaign attribution | Tracked redirect `/r/{token}` on the service → product URL with `cam_ref=<opaque>`. A small theme asset stores it first-party and sets a `_cam_ref` cart attribute. | Survives into Shopify orders (if Magic Checkout keeps attributes); no personal data in URLs. |
| Commerce data | Shopify custom app (read scopes) webhooks + periodic reconciliation; Razorpay payment webhooks; Magic Checkout abandonment webhook once its contract is verified. | Read-only; signature-verified. |
| New service stack | Node 20 + TypeScript on a **new Vercel project**; **new Supabase project** for its DB; Postgres job table claimed with `FOR UPDATE SKIP LOCKED`; `pg_cron` + `pg_net` ticks the worker every minute. | Same tools the team already operates; separate data ownership as the source plan requires. |
| Sending | AiSensy Campaign API with the existing account, through one sender module with modes `off` / `dry_run` / `allowlist` / `live` and a DB-level global stop. | Gradual, reversible go-live. |

---

## Part D. Step-by-step plan

Each phase ends with a **gate**. Do not start the next phase's production steps until the gate passes. Phases 2, 4, 5 and 7 can be built in parallel once their inputs exist; production touches happen strictly in order.

### Phase 0 — Freeze the baseline (no live change)

**0.1 Match chatbot code to production.**
- Read the current production deployment in Vercel (deployment ID, created time, source files). Compare its `api/` and `lib/` files with the local tree.
- If they differ, stop and decide with the owner which is correct. Do not deploy anything until local == intended production.
- Record the production deployment ID as **rollback target R0**.

**0.2 Commit the baseline.**
- In the chatbot repo, create branch `baseline/2026-10-01` and commit the entire current working tree, including the untracked imported `lib/` files and tests. Tag it.
- All remarketing work branches from this tag. Only files listed in a step are added or changed.

**0.3 Record the test baseline.** Run `npm test` and record the pass count. Note that `CLAUDE.md` saying "No unit tests" is stale; the suite exists and is the regression gate.

**0.4 Snapshot the chatbot database contract (read-only).**
- List tables, columns, indexes, triggers and functions; confirm all migrations in `supabase/migrations/` are applied and whether `wa_direct_sessions.reminder_sent_at` exists.
- Confirm the `dispatch-tarot-readings` cron is active and recent `net._http_response` rows are 200.
- Confirm there are **no existing triggers** on `leads`, `chat_events`, `wa_direct_sessions` other than `leads_touch`.
- Save the dump as rollback reference **R0-DB**.

**0.5 Record live env var names** (names only) in Vercel: confirm `READING_DELAY_MODE` is unset in production, and whether `AISENSY_CAMPAIGN_NAME_REVIEWS` / `_REMINDER` are set.

**0.6 Storefront snapshot.**
- Identify the live theme ID and any pending draft. Pull `layout/theme.liquid`, `assets/theme.js`, `snippets/razorpay-magic-checkout.liquid`, `config/settings_schema.json` from live and checksum them.
- List installed apps and existing custom pixels (Settings > Customer events).

**0.7 Inventory overlapping automations** (owner + admins): AiSensy broadcasts, tag-based rules (star routing), native welcome flow, any opt-out keyword setting; Razorpay Magic Checkout abandoned-cart recovery; Shopify abandoned-checkout emails; the Make webhook mirror.

**Gate 0:** baseline tag exists; R0 and R0-DB recorded; test count recorded; live theme files pulled; automation inventory written.

### Phase 1 — Business inputs and external verifications

Building can start before this phase finishes; **sending cannot**.

**1.1 Concern taxonomy and mapping table** (owner signs off). Proposed starting map:

| Source value | Tag |
|---|---|
| Website "Love/Relationships and Marriage", "Divorce"; classifier labels love/marriage/relationship/partner/ex/divorce | `concern_relationship` (owner to confirm Divorce) |
| "Career and Finance"; career/job/business/money/finance/debt/study labels | `concern_career_finance` |
| "Visa"; visa/travel/abroad/foreign/settlement labels | `concern_travel_visa` |
| pregnancy/conceive/IVF/baby labels | `concern_pregnancy` (fix the spelling from the source plan) |
| "Family"; child/son/daughter/parents labels | `concern_family` |
| health/illness/wellbeing labels | `concern_health` |
| "Others", "general future", unclear | `concern_other` |

**1.2 Product mapping.** For each tag that will run a campaign: Shopify product + variant IDs, priority, language. Candidates from existing collections: relationship → `love-marriage`; career_finance → `motivation-growth`; travel_visa → `travel-new-beginnings`; health → `balance-wellbeing` / `calm-mindfulness`. Tags with no approved product get no campaign.

**1.3 Templates.** Approved AiSensy/Meta **marketing-category** templates: concern offer, concern reminder(s), cart recovery, checkout recovery. Each with a URL button whose dynamic suffix is the tracked token (`https://<service-domain>/r/{{1}}`). Record exact campaign names and variable counts.

**1.4 Permission decision** (owner + legal). Current data has no explicit marketing opt-in (A1 #5). Options: (a) add an explicit, recorded opt-in to the website form and direct intake going forward and market only to opted-in contacts; (b) another basis the owner documents. Also decide cross-brand scope and whether popup-phone visitors are ever eligible.

**1.5 Sending number decision.** Same WhatsApp number as readings, or a separate Crystals And More number. If the same number: agree the stop thresholds in Phase 10.4.

**1.6 Timing rules** (owner): confirm or change the source plan §10 defaults; quiet hours default to the chatbot's IST window (22:00–07:00).

**1.7 Shopify access.** Create a custom app (Dev Dashboard) with `read_orders`, `read_products`, `read_customers` (+ `read_all_orders` only if older history matters). Record the API secret for webhook HMAC. Confirm how far back orders exist.

**1.8 Razorpay.** Confirm: payment webhook support (`payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, refunds) and that adding a new webhook URL does **not** replace any existing one; the Magic Checkout abandoned-cart webhook (availability, payload, delivery delay, authentication); whether Magic Checkout already sends its own recovery messages.

**1.9 Magic Checkout identity test.** One test order from a cart that carries a test cart attribute: does it appear in the Shopify order's `note_attributes`? Does the order carry the phone entered at Magic Checkout? Does the Razorpay payment reference the Shopify order?

**1.10 AiSensy capabilities.** Can tags be removed or contact attributes updated via API? Does the inbound webhook payload identify which template a reply or button press relates to? Is there a native opt-out keyword feature, and what does it do? Are URL-button click events reported (usually not)?

**1.11 Volume estimate.** Leads/day, expected sends/day, to size worker batch and AiSensy spend.

**Gate 1:** signed configuration sheet (concern map, product map, templates, timings, permission basis, sending number); verification notes for 1.7–1.10; unresolved items listed with an owner.

### Phase 2 — Build the independent service skeleton (no live contact)

**2.1 Repository.** New repo `cam-remarketing` (Node 20, TypeScript, `node:test` or Vitest). Modules: `ingest/`, `identity/`, `concern/`, `catalog/`, `commerce/`, `campaign/`, `scheduler/`, `sender/`, `reconcile/`, `admin/`.

**2.2 Databases.** New Supabase project (separate from the chatbot DB and from the storefront-leads project). Two environments: staging and production. RLS on every table, no `anon`/`authenticated` grants (same model as chatbot `schema.sql`).

**2.3 Schema v1** (migrations in repo, applied to staging first):
- `contacts`, `contact_identities` (source, account, external_id, normalised phone/email, confidence), `source_links` (chatbot session IDs)
- `concern_history` (tag, source, confidence, overridden_by), `permissions` (scope, source, wording version, granted/withdrawn at)
- `catalog_products`, `concern_product_map`, `campaigns`, `campaign_versions`, `campaign_steps`, `templates`
- `enrollments` (contact, campaign version, state, next_action_at, stop reason)
- `shopping_sessions`, `cart_snapshots`, `checkout_attempts`
- `orders`, `order_lines`, `payments` (local summaries only)
- `jobs` (unique `job_key`, `run_at`, `status`, attempts), `send_attempts` (unique per enrollment-step, provider msg id, state incl. `uncertain`), `message_status_events`, `link_tokens`
- `inbox_events` (unique `source, account, event_id`), `sync_checkpoints`, `exceptions`, `audit_log`, `settings` (global stop, send mode)

**2.4 Ingest.** `POST /v1/ingest/:source` with per-source authentication; validate; insert into `inbox_events`; return 200 only after the insert; duplicates return 200 without effect. A processor job turns inbox rows into state changes, repeat-safe.

**2.5 Worker and scheduler.** `POST /v1/worker/tick` (bearer secret) claims due jobs atomically and stays within a time budget. `pg_cron` + `pg_net` in the service DB calls it every minute, secret read from Vault — copy the pattern from `supabase/migrations/20260731_pgcron_dispatch.sql`.

**2.6 Sender (stubbed).** One module that every send goes through: checks `settings.global_stop`, `SEND_MODE` (`off` default), allowlist, and runs the full eligibility recheck. In `off`/`dry_run` it writes a "would send" record and makes no network call.

**2.7 Operator API** (protected): contact timeline, why-not-sent explanation, pause/resume contact or campaign, global stop. A simple admin page can come later; the API and SQL views are enough for the gates.

**Gate 2:** fixture events replayed twice produce identical state; worker overlap test (two ticks at once) produces no duplicate jobs; no AiSensy call possible in `off`/`dry_run` (unit test asserts it).

### Phase 3 — Connect the chatbot event feed (first production touch)

**3.1 Outbox migration (chatbot DB, additive).**
- New table `public.marketing_outbox` (`id bigint identity`, `event_type`, `source_table`, `source_key`, `phone_tail`, `payload jsonb` with minimal fields — no question text, no DOB, no reading — `created_at`). RLS on, revoke from `anon`/`authenticated`, index on `id`.
- Trigger functions, each wrapped in `BEGIN ... EXCEPTION WHEN OTHERS THEN RAISE WARNING ...; END` so a trigger failure can **never** fail the lead write:
  - `leads` AFTER INSERT → `lead.created`
  - `leads` AFTER UPDATE when `phone`, `full_name`, `star_matches->>'selected_concern'`, or `reading_status` changed → `lead.updated` / `concern.updated` / `reading.status_changed`
  - `chat_events` AFTER INSERT when `event_name` in (`whatsapp_status_sent/delivered/read/failed`, `aisensy_chat_intervened`, `aisensy_chat_closed`, `reading_cancelled_agent_intervened`, `safety_blocked`, and later `marketing_opted_out`, `marketing_reply`) → matching event
  - `wa_direct_sessions` AFTER UPDATE OF `chat_state` → `agent.intervened` / `agent.closed`
- Daily `pg_cron` purge of outbox rows older than 30 days.
- **Rehearse** on a scratch database built from `schema.sql` + all migrations; run inserts/updates matching `api/chat.js` and `waDirectIntake.js` patterns; force the trigger function to raise and prove the lead write still succeeds.
- Apply to production in a low-traffic window (DDL is applied manually in the SQL editor, per `CLAUDE.md`). Rollback R3-DB: `DROP TRIGGER ...` (instant), then `DROP TABLE marketing_outbox`.

**3.2 Feed endpoint (chatbot, one new file).**
- `api/marketing-feed.js`: `GET`, `Authorization: Bearer <MARKETING_FEED_SECRET>`, returns 404 when the secret is unset (inert). `?after=<id>&limit<=500` returns outbox rows joined to minimal lead fields (session id, phone, first name, source/page type, selected concern, reading status, created at). `?mode=leads&after=<created_at,id>` pages historical leads; `include=question` is allowed only for concern classification of rows with no concern.
- Tests in `tests/marketing-feed.test.js` (auth, paging, field minimisation).
- No edits to existing files. Leave `vercel.json` unchanged (default function limits suffice).
- Deploy: branch from baseline tag → `npm test` (baseline count + new tests) → Vercel **preview** deploy → call preview feed with a test secret → production deploy → verify `GET /api/whatsapp-incoming` health, `GET /api/dispatch-readings` without auth returns 401, and a test website lead still flows end to end. Rollback R3-APP: promote R0.

**3.3 Service puller.** Worker job `pull-chatbot-feed` every minute: fetch after checkpoint → insert into `inbox_events` (dedupe by outbox id) → advance checkpoint only after commit.

**Gate 3 (run 7 days):** every new production lead appears in the service within ~2 minutes; daily count reconciliation (chatbot leads vs service source links) differs by zero; no trigger warnings in Postgres logs; reading funnel metrics (thank-you sent, reading sent, delivery statuses) unchanged versus the week before.

### Phase 4 — Concern normalisation and identity

**4.1 Normaliser.** Deterministic map from Phase 1.1 for website labels and known classifier labels. Unknown labels or missing concern → classify the **customer's own question** with a small model (same approach as `lib/intakeResolver.js`: strict JSON, fail closed to `concern_other` with low confidence). Never classify from the generated reading. Store source and confidence in `concern_history`.

**4.2 Phone/identity.** Port the chatbot's `toDestination` rules (`lib/aisensy.js`) and `digitsOnly`/last-10 logic into the service with the same tests, so both systems produce identical destinations. Contact key = normalised phone; chatbot sessions linked via `source_links`. No name-only matching.

**4.3 Review queue.** Conflicts (same phone, different people; shared numbers; low-confidence concern) go to `exceptions` for an operator.

**Gate 4:** concern distribution report over all leads received so far; owner spot-checks 50 random contacts and accepts the error rate.

### Phase 5 — Commerce integrations (read-only)

**5.1 Shopify webhooks** from the custom app: `orders/create`, `orders/updated`, `orders/paid`, `orders/cancelled`, `refunds/create`, `products/update`. Verify HMAC on the raw body, insert to inbox, 200. Nothing in the theme or checkout changes.

**5.2 Catalog sync** for mapped products only (title, handle, variant IDs, availability, price), refreshed on `products/update` and nightly.

**5.3 Razorpay payment webhooks** (new URL in the dashboard, added alongside any existing ones): verify `X-Razorpay-Signature`, store, associate by Razorpay order ↔ Shopify order reference found in 1.9.

**5.4 Magic Checkout abandonment webhook** — only after 1.8 confirms its authentication; store checkout ID, contact, line items, recovery URL (treated as sensitive, never logged).

**5.5 Association rules** (in order of trust): established Shopify customer link → `_cam_ref` note attribute (attribution only) → order phone last-10 matching exactly one contact → order email → popup `Mobile number` attribute (hint only, review if it conflicts). Ambiguous → review queue, never guessed.

**5.6 Purchase state machine** exactly as source plan §9.5, including "a later abandonment cannot downgrade a confirmed purchase" and COD tracked separately from paid.

**5.7 Reconciliation job** every 30–60 minutes: Shopify orders `updated_at > checkpoint`, Razorpay payments for unresolved orders; stale-integration detector that holds recovery sends if a source has been silent too long.

**5.8 Historical orders import** (whatever history 1.7 confirmed) so prior buyers are excluded or put in cooldown.

**Gate 5:** test identity places one prepaid and one COD order through Magic Checkout; service shows correct order/payment state, association, and suppression; a cancelled test order goes to service/review handling; the store's checkout behaved exactly as before (nothing in it was changed).

### Phase 6 — Storefront tracking (highest UI risk; merchant publishes)

**6.1 Tracked link service.** `GET /r/{token}`: look up `link_tokens`, record click (with token only, no personal data), 302 to the mapped product URL with `cam_ref=<opaque>` and UTM tags. Unknown/expired token → 302 to the store home page. Path names avoid "track".

**6.2 Custom pixel** (Shopify admin > Customer events, new pixel; does not touch the theme): reads `cam_ref` and the Shopify cart token from the pixel API, posts `cart.updated` snapshots (line variant IDs + quantities), `cart.viewed` and `checkout_started` to `POST /v1/ingest/storefront`. Sends only when a `cam_ref` or known popup phone exists, to avoid collecting anonymous browsing. The endpoint validates origin, rate-limits per IP hash, and treats everything as low-trust engagement data.

**6.3 Theme attribution asset** (the only theme change):
- New `assets/cam-ref.js` + `snippets/cam-ref.liquid`, rendered once from `layout/theme.liquid`.
- Behaviour: if the URL has `cam_ref`, store it in first-party storage with an expiry; when a cart exists, set cart attribute `_cam_ref` once via `/cart/update.js`. Nothing visible, no change to `theme.js`, cart drawer, gifts sync, or the Razorpay snippet.
- Theme settings group "Remarketing" with `remarketing_enabled` (**default off**) and `remarketing_endpoint`, so the merchant controls it from the theme editor (memory rule). Disabled in the theme editor preview.
- Push using the established pipeline: duplicate the **current live** theme → `themeFilesCopy` to create new files → staged upload overwrite → verify checksums → test in preview → merchant publishes. Confirm the Razorpay snippet and render line are still present after duplication.
- With the setting off, publishing changes nothing. Then turn it on in the editor.

**6.4 Storefront regression checklist** (before and after enabling): add to bag, quantity change, remove, gift tier add/swap/remove, discount code, cart note, open Magic Checkout from drawer and cart page, dialog-close observer, popup save, zodiac calculator, mobile 375px and desktop; no console errors.

**6.5 Attribution test.** Click a test tracked link → add product → Magic Checkout test order → order has `_cam_ref` (or, if 1.9 showed Magic drops attributes, association falls back to phone and this is documented).

**Gate 6:** visit, cart, checkout start, abandonment and order are each independently observable for the test identity; regression checklist passes; rollback R6 (turn setting off; remove pixel; republish previous theme) tested in preview.

### Phase 7 — Campaign engine in dry-run

**7.1 Load configuration** from Gate 1 into `campaigns`, `campaign_versions`, `campaign_steps`, `templates`, `concern_product_map`.

**7.2 Decision function** `nextAction(contactState, now)` as a pure function implementing the source plan's priority table (§10): opt-out → pause → purchase cooldown → checkout recovery → cart recovery → concern offer → other promotion. One action per contact. Exhaustive unit tests, one per row of source plan §15.

**7.3 Enrollment trigger.** Reading delivery = `whatsapp_status_delivered` (or `read`) for a reading campaign name. If only API acceptance exists after a configurable wait, mark "delivery unverified" and hold, per source plan §9.1. Exclusions at enrollment: safety-blocked leads, invalid phones, opted-out, human-owned chats, prior buyers in cooldown, no permission, no mapped product.

**7.4 Scheduling rules.** Quiet hours (IST, same defaults as chatbot), send windows, 48-hour gap, max 3 in 7 days, sequence limits, 30-day rest, 14-day purchase cooldown — all from config, never hard-coded.

**7.5 Real sender (still not enabled).** AiSensy Campaign API call through the Phase 2.6 gate: final eligibility recheck inside the claim, `waVar`-style single-line variables, concern tag on the contact, store `submitted_message_id`; timeout → `uncertain` (no automatic resend), resolved by status events. Delivery failures (including Meta marketing-limit errors) follow a delivery-failure policy, not the "ignored offer" branch.

**7.6 Replies, opt-outs, agents.** Consume `agent.intervened/closed`, `marketing_reply`, `marketing_opted_out` from the feed: pause/suppress with explicit reasons; release rule from Gate 1 (closing a chat is not a release).

**7.7 Dry-run on live data for at least 7 days** with `SEND_MODE=dry_run`. Daily "would send" report: recipient (masked), template, reason, next action.

**Gate 7:** owner reviews the dry-run report and accepts it; every "would send" can be explained from the contact timeline; zero would-sends violate a cap, quiet hour, or exclusion.

### Phase 8 — Chatbot coordination changes (behaviour-affecting, flagged)

Each change: feature branch from the current production tag → tests added under `tests/` → `npm test` → preview deploy → production with flag **off** → switch flag on → watch 24–48 hours → rollback = unset flag (no redeploy needed if read at runtime) or promote previous deployment.

**8.1 Marketing-reply guard** (`MARKETING_REPLY_GUARD`, must be on before any live send).
- New table `marketing_recent_contacts` (phone tail, last marketing send at, opted_out) written only by new endpoint `api/marketing-sync.js` (bearer secret) called by the service after each accepted send and each opt-out.
- In `lib/whatsappIncomingHandler.js`, before the repeat-lead and direct-intake branches: if the phone has a marketing send within the configured window, record a `marketing_reply` event (reaches the service via the outbox) and **skip** `already_asked_question` and direct-intake buffering for that message. All other paths unchanged.
- Tests: reply after marketing send → no already-asked, no new lead; normal repeat lead without marketing send → unchanged behaviour; direct new contact → unchanged.

**8.2 Opt-out capture** (`MARKETING_OPTOUT_CAPTURE`).
- Detect opt-out keywords (STOP, UNSUBSCRIBE, and agreed Hindi/Hinglish forms) at the start of `handleInboundUser`, record `marketing_opted_out` (outbox forwards it; the service also pushes it into `marketing_recent_contacts`). Do not otherwise change the bot flow; these texts are already non-questions.
- Align with AiSensy's native opt-out behaviour found in 1.10 so the two do not conflict.

**8.3 Concern tags dual-write** (`CONCERN_TAGS_ENABLED`). Add the normalised `concern_*` tag next to the existing `N-star` tag in `sendThankYouTemplate` and `sendReadingTemplate`. Template params and their order stay identical (covered by `tests/aisensy-messages.test.js`).

**8.4 Review images.** Leave `AISENSY_CAMPAIGN_NAME_REVIEWS` unset. If wanted later, move the review-image send into the service as a post-reading step under the shared caps.

**Gate 8:** full test suite green; 48 hours in production with flags on shows no change in thank-you count, reading count, reading delivery rate, or already-asked count for non-marketed phones.

### Phase 9 — Historical import and eligibility (sending still off)

**9.1** The live feed has run since Phase 3, so new changes are already captured; now backfill older leads through `mode=leads` paging (duplicate-safe against outbox events).
**9.2** Import historical orders (5.8), permission evidence (from 1.4), and any opt-outs.
**9.3** Normalise identities and concerns; clear the review queue.
**9.4** Eligibility report by concern: eligible, excluded (with reason counts: no permission, buyer/cooldown, safety-blocked, invalid phone, human-owned, unmapped concern, ambiguous identity).
**9.5** Run the full source plan §15 acceptance matrix in staging with `SEND_MODE=allowlist` and test phones only.

**Gate 9:** acceptance matrix passes; eligibility report approved; schedules start from enrollment date (no backlog flood, no replayed readings).

### Phase 10 — Controlled go-live

**10.1 Allowlist live.** `SEND_MODE=allowlist` in production with internal phones: concern offer → click → cart → abandonment → recovery → purchase → suppression, plus opt-out and agent takeover. Verify the chatbot reply guard on these phones.

**10.2 Canary.** `SEND_MODE=live`, one concern campaign, new leads only, a daily cap (e.g. 20–50 sends/day).

**10.3 Expand** in steps: more volume → historical cohorts in batches → further mapped concerns → cart and checkout recovery.

**10.4 Automatic stop thresholds** (values agreed in Phase 1): opt-out rate, block/report signals, failure rate, quality-rating drop, AiSensy wallet low, stale integration. Crossing one sets `global_stop` and alerts the operator. The free-reading funnel's own metrics are watched every day of the rollout.

**Gate 10:** two weeks at target volume with thresholds respected and no regression in the reading funnel.

### Phase 11 — Retire star routing

**11.1** Move AiSensy agent-routing rules from star tags to concern tags.
**11.2** Then stop sending star tags (`STAR_TAGS_ENABLED=false`); keep `star_rating`/`star_matches` columns for history. The 0–100 lead score is untouched (existing guardrail).
**11.3** Remove star tags from contacts only through a supported AiSensy bulk operation — never by sending a message.
**11.4** Cleanup: remove obsolete flags, update `CURRENT_PROJECT_ARCHITECTURE_AND_WORKFLOW_CONTEXT.md` and both projects' docs.

---

## Part E. Rollback matrix

| Change | Rollback | Time to effect |
|---|---|---|
| Any service misbehaviour | `settings.global_stop = true` (DB) or `SEND_MODE=off` | Next send attempt |
| Chatbot outbox triggers (3.1) | `DROP TRIGGER` on the three tables; optionally drop `marketing_outbox` | Immediate |
| Chatbot feed/sync endpoints (3.2, 8.1) | Unset the endpoint secret (endpoint becomes inert) or promote previous deployment (R0 or later tag) | Minutes |
| Chatbot behaviour flags (8.1–8.3) | Unset the flag; promote previous deployment if needed | Minutes |
| Storefront attribution asset (6.3) | Theme setting `remarketing_enabled` off; or republish previous theme | Immediate |
| Custom pixel (6.2) | Disconnect the pixel in Customer events | Immediate |
| Shopify/Razorpay webhooks (5.x) | Delete the webhook subscription; read-only, so no store state to undo | Immediate |

---

## Part F. Decisions needed from the owner before sending

1. Marketing permission basis and whether to add an explicit opt-in to both intake paths now (recommended, since collection takes time).
2. Same WhatsApp number or separate number for Crystals And More marketing.
3. Final concern taxonomy (including Divorce placement and the `concern_pregnancy` spelling) and product mappings.
4. Approved templates and URL-button format.
5. Timing, caps, cooldowns, pause-release rule, stop thresholds.
6. Whether popup-phone storefront visitors are ever a marketing audience.
7. Who operates the service (alerts, review queue, rollback authority).
8. Hosting/budget for the new Vercel project and Supabase project.

## Part G. Critical path

Phase 0 → Gate 1 inputs (permission, templates, Shopify/Razorpay access are usually the slowest) → Phase 3 feed live → Phases 4, 5, 6 → Phase 7 dry-run → Phase 8 chatbot guards → Phase 9 → Phase 10. Phase 2 can start immediately after Phase 0; it touches nothing live.
