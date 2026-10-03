# Meta WhatsApp Cloud API Migration Guide

**Project:** The Hope Tarot
**Prepared:** 13 August 2026
**Purpose:** Decision and implementation guide for moving from AiSensy to a Meta-owned WhatsApp Business Platform (Cloud API) setup.

---

## Executive decision

**Yes, Meta WhatsApp Cloud API can support the complete current business workflow.** It can also receive and automate replies to people who message the business WhatsApp number directly, not only people who arrive from the Shopify form.

The recommended target is:

```text
Shopify website and direct WhatsApp users
                |
                v
Meta WhatsApp Cloud API (owned by The Hope Tarot's Meta Business Portfolio)
                |
                v
One secure webhook/integration layer
                |
        +-------+--------+
        |                |
        v                v
Vercel + Claude      Shared agent inbox
lead/reading logic   (for example, Chatwoot)
        |                |
        +-------+--------+
                |
                v
           Meta sends reply
```

This removes AiSensy as the API provider and avoids paying a provider merely to let the backend receive webhooks. It does **not** remove Meta's message charges, and it does not eliminate the need for an agent inbox if several people need to take over conversations.

**Recommended operating model:** own the Meta Business Portfolio, WhatsApp Business Account (WABA), phone number, templates, billing method, Meta app, and system-user token. Use Meta Cloud API directly for messaging; use a ready-made shared inbox rather than building an AiSensy-style dashboard from scratch. Chatwoot is one viable option because it can connect directly to a Meta-owned Cloud API number using the WABA ID, Phone Number ID, and Meta token. [Chatwoot's current direct setup guide](https://chatwoot.help/hc/user-guide/articles/1756799850-how-to-setup-a-whats_app-channel-manual-flow)

---

## 1. What Meta Cloud API is—and what it is not

Meta Cloud API is the official, Meta-hosted WhatsApp Business Platform API. It lets a business send approved templates, send free-form replies during the customer-service window, receive inbound messages and delivery events through webhooks, and integrate bots, CRMs, and agent systems. Meta describes the platform as usable for both programmatic and manual communication. [Meta's Cloud API documentation collection](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api?entity=folder-c4f0f9be-ddf1-4d2b-8bdc-d97f00ae4e34)

It is **not** a full customer-support dashboard. Meta provides account administration and template management through WhatsApp Manager/Business Manager, but not the complete shared-inbox, assignment, note-taking, automation-builder, analytics, and campaign UI that AiSensy sells. Those capabilities must be handled by:

1. your existing backend and database;
2. a separate inbox/CRM such as Chatwoot; or
3. a custom internal dashboard built later.

For The Hope Tarot, option 2 is the fastest practical choice. Building a dashboard first would delay the migration without improving the core tarot-reading flow.

---

## 2. Can it replace the current AiSensy workflow?

Yes. The existing application already has most of the difficult business logic outside AiSensy:

| Current function | Current project component | Direct Meta Cloud API equivalent |
|---|---|---|
| Capture web lead and cards | Shopify sections + `POST /api/chat` | No change |
| Store lead, transcript, score, schedule | Supabase + Vercel | No change |
| Generate reading | Claude/NVIDIA abstraction + `lib/reading.js` | No change |
| Send reading/template | `lib/aisensy.js` | Replace with a small Meta Graph API adapter |
| Receive WhatsApp replies | `api/whatsapp-incoming.js` (currently AiSensy-shaped payload) | Replace verification and parser with Meta webhook handling |
| Scheduled delivery | Supabase pg_cron + `/api/dispatch-readings` | No change; change only the sender adapter |
| Team replies and routing | AiSensy Live Chat | Shared inbox connected to the Meta account, or a custom agent console |
| Broadcasts | AiSensy campaign dashboard | Meta-approved marketing templates sent from a campaign/queue service or inbox/CRM |

The business flow remains sound:

```text
Website visitor
  -> submits reading form
  -> Vercel validates, deduplicates, safety-screens and stores lead
  -> Claude generates reading in background
  -> scheduler sends approved Meta template at the planned time

Direct WhatsApp visitor
  -> Meta webhook reaches the chosen ingress
  -> backend creates/finds a contact and stores inbound message
  -> Claude sends a contextual reply during the open 24-hour service window
  -> bot collects the same intake fields/cards when needed
  -> lead follows the same scoring, reading and human hand-off flow
```

---

## 3. Direct WhatsApp messages and Claude automation

### Short answer

**Yes.** A user who messages the business number directly can trigger a Meta webhook to the backend. The backend can identify or create the contact, save the inbound message, call Claude, and reply automatically. No website form is required.

### The important 24-hour rule

When a customer messages the business, a 24-hour customer-service window opens and resets on each further user message. During that window, the business may use normal free-form service messages—including replies from a human agent or conversational AI. Outside it, the business can initiate contact only with an approved message template. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

Meta currently states that service messages and utility messages sent in response to a user are not charged; its pricing page also states that the service window opens after a user message. [Meta/WhatsApp platform pricing](https://whatsappbusiness.com/products/platform-pricing/)

### Direct-message automation flow

1. Meta receives a WhatsApp message sent to the business number.
2. Meta posts the inbound event to the configured HTTPS webhook.
3. The webhook verifies Meta's signature, stores the raw inbound event idempotently, and extracts sender, message text, media reference, and timestamp.
4. The backend looks up the person by normalized phone number in Supabase.
5. If it is a new person, the bot asks for consent and gathers the minimum intake fields required for a reading (for example, name, concern/question, cards or a card-selection link).
6. If it is an existing lead, the bot loads safe conversation context and responds via Claude.
7. If the conversation is assigned to an agent or the person requests a human, bot output stops and the agent replies from the shared inbox.
8. Every inbound/outbound event and assignment is stored so that the system can resume correctly after retries.

### Safety and brand controls

The direct channel must use the same controls as the website:

- keep the pre-LLM safety gate for self-harm, violence, child safety, death-prediction, and sex-selection content;
- keep visible disclosure/consent and PII handling appropriate to the business;
- do not let the bot make medical, legal, financial, visa, or guaranteed-outcome claims;
- offer a clear human escalation route; Meta's policy requires automation to have a prompt, clear escalation path such as in-chat agent transfer, phone, email, or web support. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

The project currently contains a direct-contact concept in `api/whatsapp-incoming.js` and `lib/waDirect.js`; moving providers changes the webhook and sender plumbing, not the desired product behavior.

---

## 4. Costs and plans

### 4.1 Meta Cloud API platform fees

Meta does **not** sell Cloud API in monthly or yearly plans. There is no Meta platform subscription, no webhook subscription, and no per-webhook-event fee. Billing is based on **messages Meta delivers**, classified as marketing, utility, authentication, or service. Rates vary by recipient market and category. [Meta/WhatsApp platform pricing](https://whatsappbusiness.com/products/platform-pricing/)

| Cost item | Direct Meta Cloud API | Notes |
|---|---:|---|
| Cloud API access | ₹0/month from Meta | Requires Meta business assets and setup, not a SaaS plan |
| Webhook delivery | ₹0 from Meta | You pay only your own hosting/logging/monitoring cost |
| Inbound user message | ₹0 from Meta | It opens/resets the service window |
| Service reply in open window | ₹0 currently | Includes human or bot free-form service replies |
| Utility template in open window | ₹0 currently | Must genuinely be utility, not promotional |
| Marketing template | charged per delivered message | Requires a compliant approved template and opt-in |
| Utility template outside the open window | charged per delivered message | Must be an approved template |
| Authentication/OTP template | charged per delivered message | Not needed for the normal tarot flow |
| Shared inbox | optional | Chatwoot cloud, self-hosted infrastructure, or another tool |
| Vercel/Supabase/Claude | existing or increased usage cost | Unrelated to Meta's API charge |

### 4.2 India planning rates

The exact Meta rate card is dynamic and must be checked in WhatsApp Manager immediately before budgeting or launch. As a practical **planning** figure for Indian recipients, independent 2026 rate-card summaries report approximately:

| Category | Planning rate per delivered message | Use in this project |
|---|---:|---|
| Marketing | ₹0.8631 | Broadcasts, promotions, paid-reading offers, re-engagement |
| Utility | ₹0.1150 | Transactional reading-ready/reminder templates outside the service window |
| Authentication | ₹0.1150 | OTP/verification only |
| Service | ₹0 | Claude or human replies within 24 hours of the customer's message |

These figures are reported as current 2026 India rates by [WatEase](https://watease.com/whatsapp-business-api-pricing-india) and [ChatMaxima](https://chatmaxima.com/whatsapp-api-pricing/india/); Meta's own rate card is the source of truth and can change by date, message volume, destination, and tax treatment. The official pricing page confirms per-delivered-message billing, four message categories, market-based rates, and volume tiers for utility/authentication messages. [Meta/WhatsApp platform pricing](https://whatsappbusiness.com/products/platform-pricing/)

**Example monthly Meta-only spend:**

```text
10,000 marketing broadcasts x ₹0.8631      = ₹8,631.00
2,000 utility templates outside the window x ₹0.1150 = ₹230.00
20,000 Claude/human replies within open windows      = ₹0.00
                                                      ---------
Estimated Meta charges before taxes                   = ₹8,861.00
```

The key cost discipline is to avoid using an unnecessarily expensive marketing template when a person has just messaged you and can receive a useful service response for free.

### 4.3 Comparison with the current AiSensy price page

AiSensy's public India page currently lists **Basic at ₹1,500/month** and **Pro at ₹3,200/month**, plus Indian per-message charges listed as **₹1.09 marketing** and **₹0.145 utility/authentication**. It includes its own inbox, broadcast UI, tags, and automation features. [AiSensy India pricing](https://aisensy.com/pricing/)

Using the planning Meta figures above, the public AiSensy per-message pricing is roughly:

- ₹0.2269 more per marketing delivery (about 26% above ₹0.8631);
- ₹0.0300 more per utility/authentication delivery (about 26% above ₹0.1150);
- plus the ₹3,200/month Pro subscription.

This is an indicative comparison, not an invoice audit: confirm the rates, tax, prepaid-credit rules, account country, and contractual add-ons in the actual AiSensy account before cancelling anything.

### 4.4 The webhook add-on issue

Meta does **not** charge separately for a webhook. A Meta webhook is simply an HTTPS endpoint that Meta calls for events. The charges in a direct setup are therefore:

1. existing Vercel/server hosting and observability;
2. developer time to implement and maintain it;
3. optional shared-inbox/CRM cost;
4. Meta's delivered-message charges.

AiSensy's public documentation advertises webhook/API capabilities but the exact entitlement and price for a particular existing Pro subscription is not clearly published in the material reviewed. Its public pricing page lists a number of webhooks only on the higher Unlimited plan in one locale, while the API documentation says its API can emit delivery, read, and incoming-message events. Confirm the current contract/add-on amount directly in the account or with AiSensy support; do not assume an old plan includes the required inbound webhook. [AiSensy API documentation](https://aisensy.io/api-docs) | [AiSensy pricing](https://aisensy.com/pricing/)

---

## 5. Broadcasting: possible, but policy-bound

**Yes, broadcasts are possible through Meta Cloud API.** A broadcast is not a special API plan: it is a controlled campaign that sends an approved **marketing** template to a list of opted-in recipients.

### Requirements

- Obtain and retain a valid opt-in before initiating messages.
- Tell people what type of messages they will receive.
- Provide an obvious opt-out path and honor it.
- Use a Meta-approved marketing template outside the 24-hour service window.
- Send at a pace and frequency that maintains quality; negative feedback, blocks, reports, poor template quality, or policy violations can reduce message capacity or result in enforcement.

WhatsApp's policy requires both the customer's number and opt-in permission for subsequent messages, requires opt-out requests to be honored, and permits only approved templates to initiate conversations. It also states that sustained low quality can limit message sending. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

### What needs to be built without AiSensy

AiSensy's campaign screen becomes a small campaign system, either in Chatwoot/another CRM or in the project:

```text
Segment in Supabase
  -> verify stored marketing opt-in and opt-out status
  -> select approved marketing template
  -> schedule/batch sends with rate limits
  -> send through Meta Graph API
  -> receive sent/delivered/read/failed status webhooks
  -> suppress opt-outs, failures, blocks, and low-quality segments
```

This is straightforward engineering, but it must not be a blind "send to all contacts" script. For the tarot business, broadcasts should be limited to people who explicitly opted in to promotional messages and should use careful, non-deceptive language. The Business Messaging Policy prohibits misleading or exploitative activity and authorizes enforcement for poor quality or policy violations. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

### Suggested broadcast categories for this business

| Campaign | Category | Consent requirement | Risk level |
|---|---|---|---|
| Reading is ready / requested appointment reminder | Utility if strictly transactional | service/request context | low if truthful |
| A direct answer while the person is chatting | Service | user has messaged within 24h | low |
| Paid consultation offer / festival promotion | Marketing | explicit marketing opt-in | medium; template and copy require care |
| "We predict your future / guaranteed results" mass message | Marketing | even with opt-in | high; avoid deceptive claims |

---

## 6. Agent intervention and human hand-off

You can combine automation and human agents. The reliable rule is: **the bot must know when not to reply.**

### Required conversation state

Add or maintain these fields per contact/conversation:

| Field | Purpose |
|---|---|
| `mode` | `bot`, `agent`, `closed`, or `waiting_for_customer` |
| `assigned_agent_id` | Who owns the conversation |
| `human_requested_at` | Explicit hand-off audit trail |
| `service_window_expires_at` | Determines whether free-form replies are allowed |
| `marketing_opt_in_at` / `marketing_opt_out_at` | Broadcast compliance |
| `last_inbound_message_at` | Context and service-window calculation |
| `provider_message_id` | Idempotency and delivery-status reconciliation |

### Hand-off rules

1. The bot immediately pauses when a user asks for a human, uses a configured escalation keyword, is safety-screened, or meets a high-value/complex-lead rule.
2. An agent can manually assign the conversation to themselves; this changes `mode` to `agent`.
3. While `mode=agent`, incoming messages reach the agent inbox and no Claude response is sent.
4. The agent can return the chat to the bot only deliberately.
5. A time-out can return an abandoned conversation to `waiting_for_customer`, never automatically back to an aggressive bot.

This meets Meta's requirement that automated messaging include a clear escalation path. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

### Fastest inbox options

| Option | Cost/effort | Recommendation |
|---|---|---|
| Meta Cloud API + no inbox | lowest software cost; agents need a custom tool | only for a single owner with very low manual-chat volume |
| Meta Cloud API + Chatwoot | fast; optional cloud fee or self-hosting | **recommended** for this project |
| Meta Cloud API + paid CRM/helpdesk | recurring cost; polished reporting/workflows | suitable if sales team needs CRM features now |
| Custom inbox/dashboard | highest build and maintenance effort | build later only after real requirements are known |

Chatwoot can connect to an account through Meta's Cloud API, manage conversations, and sync templates; it supports both cloud and self-hosted installations. [Chatwoot WhatsApp documentation](https://www.chatwoot.com/hc/user-guide/en/) | [Chatwoot API overview](https://developers.chatwoot.com/api-reference/introduction)

### One webhook ingress—do not split ownership carelessly

A Meta app has one callback endpoint for its WhatsApp webhook configuration. Choose a single inbound authority:

**Option A — recommended for fastest agent operations**

```text
Meta -> Chatwoot -> Chatwoot automation/webhook -> Vercel/Claude
                                    ^                 |
                                    +---- reply API ---+
```

Chatwoot owns the Meta channel and agent UI. Vercel receives its automation events, calls Claude/Supabase, and sends bot replies back through the inbox API. This keeps agent and bot history in one place.

**Option B — recommended for maximum backend control**

```text
Meta -> Vercel webhook -> Claude/Supabase -> Meta
                         |
                         +-> mirror/agent-console integration
```

Vercel is the authoritative integration. A custom or API-connected inbox is added for agents. This is more flexible but more work.

Do not configure Meta to send independent duplicate streams to an uncoordinated bot and inbox. It causes duplicate replies, inconsistent transcript state, and unsafe hand-offs.

---

## 7. Direct Meta Cloud API versus AiSensy

| Topic | Direct Meta Cloud API | AiSensy |
|---|---|---|
| Account ownership | Can be entirely owned by The Hope Tarot's Meta Business Portfolio | Must verify whether the current WABA/number is owned by the business or provider arrangement |
| Monthly API platform fee | none from Meta | paid plan for dashboard/features (public Pro: ₹3,200/month) |
| Webhook for backend | native capability; no Meta webhook fee | current subscription/add-on terms may limit it |
| Inbound direct WhatsApp bot | fully possible with own webhook + Claude | possible if the required inbound/API feature is enabled |
| Template/broadcast UI | WhatsApp Manager plus code/CRM | built-in campaign UI |
| Shared agent inbox | must add or build | included in plan |
| Campaign segmentation/scheduling | must add or use CRM/inbox | built-in, plan-dependent |
| Delivery evidence | Meta message-status webhooks directly to your system | provider abstraction/logs; current project reports acceptance but lacks usable downstream visibility |
| Provider lock-in | low | higher; API, webhooks, dashboard and billing are provider-specific |
| Support/onboarding | Meta documentation/support; less hand-holding | provider onboarding/support |
| Engineering ownership | higher | lower |

### Main advantages of moving

- **No webhook gatekeeper:** inbound events and delivery status go directly to a secure endpoint owned by the business.
- **Better observability:** store Meta message IDs plus sent, delivered, read, failed, and inbound events in Supabase.
- **No mandatory SaaS plan:** avoid monthly plan and possible per-message provider markup if a ready-made dashboard is not needed.
- **Full Claude control:** direct messages can use the existing safety, lead-scoring, scheduling, and reading workflow rather than a provider's no-code bot limitations.
- **Portability:** business owns the assets and can choose its inbox/CRM independently.
- **One data model:** website leads and direct WhatsApp users can use one phone-based record and one consent model.

### Trade-offs

- You own security, token rotation, webhook reliability, retries, logging, template operations, and support.
- A shared inbox is still needed for multiple agents unless you build one.
- Broadcast UI/analytics/segmentation need to be provided by a third-party inbox/CRM or built.
- Meta's policies still apply; direct API does not make broadcasting unrestricted.
- Template approval and account-quality enforcement remain Meta-controlled.

---

## 8. Limitations and policy obligations

### Messaging restrictions

| Situation | Allowed message type |
|---|---|
| Customer messaged within last 24 hours | free-form service reply, agent or bot; suitable utility response |
| Customer has not messaged in 24 hours | approved template only |
| New campaign/broadcast | approved marketing template and prior opt-in |
| OTP/verification | approved authentication template |

The 24-hour boundary is not optional. Use an approved template after it expires. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

### Policy requirements that matter here

- Maintain accurate business/support contact details and a privacy policy.
- Do not impersonate or mislead users about the business or who is replying.
- Obtain phone number and opt-in before initiating subsequent messages.
- Respect `STOP`, opt-out, block, and discontinuation requests immediately.
- Do not run spam, deceptive, exploitative, or high-pressure campaigns.
- Implement human escalation for automated responses.

The tarot service should be especially conservative: do not present readings as guarantees; do not make medical/legal/financial predictions; do not exploit crisis or vulnerability; keep the existing safety gate. The WhatsApp policy permits Meta to restrict or remove access for violations, negative feedback, or sustained low quality. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

### Technical limits to plan for

- **Webhook delivery is at-least-once:** duplicate event delivery must be harmless; store event/message IDs and make processing idempotent.
- **Webhook endpoint:** requires public HTTPS, fast acknowledgement, signature verification, and background processing. Do not call Claude before returning a successful webhook acknowledgement.
- **Single ingress:** use one webhook owner/router per Meta app and phone number integration.
- **Template approval:** Meta can approve, pause, or reject templates; do not make business-critical flows depend on an unapproved replacement.
- **Quality/messaging capacity:** send slowly at first, protect opt-in quality, and monitor blocks/reports/statuses.
- **Chat history:** prior provider dashboard history is not automatically a Meta API transcript; export/archive it before migration.
- **Number migration:** do not assume a simple plan cancellation moves the number. Asset ownership and 2FA must be checked first.

---

## 9. Migration plan for this project

### Phase 0 — ownership and migration audit (no production change)

1. In Meta Business Settings, verify which Business Portfolio owns the WABA and the production phone number.
2. Confirm The Hope Tarot has at least two trusted business admins, not only an AiSensy-managed invitation.
3. Record: WABA ID, phone number ID, display name, quality rating, verified status, template names/languages/categories, billing arrangement, current 2FA state, and any current webhook URL.
4. Export/download AiSensy contacts, tags, custom attributes, templates, campaign history, agent notes, and available delivery reports.
5. Check whether `AISENSY_CAMPAIGN_NAME_*` templates have corresponding approved templates in the business-owned WABA.
6. Ask AiSensy in writing what is required to release/migrate the number and whether it owns any critical business assets.

AiSensy's own migration guidance says a provider change requires phone verification availability and 2FA handling; its account-cancellation guide says cancelling a subscription does not by itself delete the WABA. [AiSensy provider migration guidance](https://faq.aisensy.com/how-to-migrate-to-aisensy-from-your-existing-whatsapp-api-provider/) | [AiSensy cancellation guidance](https://wiki.aisensy.com/en/articles/11502751-how-to-delete-your-aisensy-account)

### Phase 1 — establish Meta-owned assets

1. Create or verify The Hope Tarot's Meta Business Portfolio.
2. Complete business verification and add a business payment method/credit arrangement as Meta requires.
3. Create a Meta developer app under that Business Portfolio and add the WhatsApp product.
4. Create a permanent system-user token with the minimum WhatsApp permissions required; keep it only in Vercel environment variables.
5. Register a **separate test number** first. Do not begin with the production number.
6. Build, verify, and load-test webhook handling against the test number.

### Phase 2 — implement the provider adapter and webhook

The code change is a focused integration migration, not a rewrite.

| Area | Required change |
|---|---|
| Outbound sender | Add a Meta Graph API sender for templates, text, interactive messages, media, and status IDs; replace calls from `lib/aisensy.js` behind a stable interface |
| Inbound webhook | Replace AiSensy query-secret/payload parsing in `api/whatsapp-incoming.js` with Meta GET verification, signature validation, Meta event parsing, and idempotency |
| Status handling | Store `sent`, `delivered`, `read`, and `failed` status events against provider message IDs |
| Environment | Replace AiSensy keys/endpoints/campaign variables with `META_WABA_ID`, `META_PHONE_NUMBER_ID`, `META_ACCESS_TOKEN`, `META_APP_SECRET`, and `META_WEBHOOK_VERIFY_TOKEN` (names may be finalized during implementation) |
| Templates | Use approved Meta templates by name/language/component parameters; recreate/migrate only after verifying ownership and approval status |
| Dispatch | Keep `dispatchDueReadings.js`, Supabase scheduling, atomic claims, and safety logic; change only `sendReadingTemplate` implementation |
| Direct contact | Route direct inbound messages into the same lead/conversation state machine; invoke Claude only when bot mode is active |
| Agent hand-off | Integrate chosen inbox or build an assignment API before enabling automated direct replies |

### Phase 3 — test the full system

Use only test numbers and a staging environment first.

- inbound direct WhatsApp message -> Vercel receives it -> Claude reply;
- website form -> stored lead -> delayed reading template;
- status webhook shows delivery or failure;
- duplicate webhook event does not duplicate a reply;
- customer asks for a human -> bot pauses -> agent replies;
- agent releases chat -> bot resumes only when permitted;
- opt-out blocks future broadcast selection;
- 24-hour expiry correctly changes a reply to an approved template requirement;
- blocked/safety questions never get marketing or reading messages;
- Meta template parameter validation never receives blank/newline-containing fields.

### Phase 4 — production cutover

1. Schedule a low-traffic cutover window.
2. Confirm number ownership/migration prerequisites with AiSensy before switching anything.
3. Change the Meta webhook to the new ingress; verify both GET verification and signed POST delivery.
4. Move/attach the production phone number to the Meta-owned Cloud API arrangement using the applicable Meta/AiSensy process.
5. Send one controlled real test to an internal number and verify every event in Supabase.
6. Leave AiSensy active only for the agreed rollback period; do not send duplicate automated messages from both systems.
7. Export final AiSensy data, remove credentials, rotate any exposed/shared secrets, then cancel the plan.

### Likely downtime and migration behavior

The exact number-transfer path depends on whether AiSensy provisioned the number in a business-owned WABA, whether it is Cloud API or an older arrangement, and whether the number also runs in WhatsApp Business App/coexistence mode. Do not promise zero downtime until that audit is complete. Provider migration guides generally preserve number/display name/quality/messaging limits and often preserve approved high-quality templates, but agent history and provider-specific contacts/automation do not transfer automatically. [AiSensy migration guide](https://faq.aisensy.com/how-to-migrate-to-aisensy-from-your-existing-whatsapp-api-provider/) | [Meta's on-premise-to-Cloud migration reference](https://www.postman.com/meta/whatsapp-business-platform/folder/mgc4ney/onprem-account-migration)

---

## 10. Recommended final architecture

### Recommended: Meta Cloud API + Chatwoot + Vercel

```text
                         Meta WhatsApp Cloud API
                                  |
                              Webhook
                                  v
                         Chatwoot shared inbox
                        /           |           \
                  agents       hand-off state    bot-event webhook
                                                    |
                                                    v
Shopify -> Vercel /api/chat -> Supabase <-> Claude / reading logic
                                  |
                              reply through
                            Chatwoot/API layer
                                  |
                                  v
                         Meta WhatsApp Cloud API
```

**Why this is recommended:** it gives agents a familiar inbox and assignment workflow now, keeps the existing Vercel/Supabase/Claude logic as the business brain, retains a single coherent transcript, and avoids building a dashboard before there is evidence it is needed.

### Lowest monthly software cost: Meta Cloud API + Vercel only

This removes AiSensy and any inbox subscription, but agents would need a new internal console to read and send chats. It is appropriate only if one person handles a small number of chats and is willing to invest in the custom console soon.

### Do not choose by default: a new BSP

Switching from AiSensy to another BSP may improve the dashboard, but does not solve the central ownership and paid-webhook concern. It substitutes one provider dependency for another. It makes sense only if the chosen tool's team-inbox/CRM/campaign capabilities are worth the recurring fee and the business still owns the WABA and phone assets.

---

## 11. Decision checklist

Move to direct Meta Cloud API if these statements are true:

- [ ] The Hope Tarot can own and administer its own Meta Business Portfolio/WABA/number.
- [ ] The business wants direct backend webhooks for Claude and delivery tracking.
- [ ] The team is comfortable maintaining a small production integration.
- [ ] The business will use a shared inbox/CRM or fund a future agent console.
- [ ] Opt-in, opt-out, privacy, safety, and human escalation can be enforced.
- [ ] There is a test number and a safe migration window.

Remain with AiSensy temporarily if these statements are true:

- [ ] The immediate priority is a no-code campaign/dashboard workflow and no technical owner is available.
- [ ] AiSensy can enable the exact inbound webhook at an acceptable cost and the business can verify WABA ownership.
- [ ] The sales team depends heavily on existing AiSensy campaign/routing UI and cannot transition to a new inbox yet.

---

## 12. Sources and research notes

Primary sources used for policy and billing model:

- [WhatsApp Business Platform pricing](https://whatsappbusiness.com/products/platform-pricing/) — current category, delivery-billing, service-window, utility-response, and free entry-point details.
- [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/) — opt-in, templates, 24-hour rule, automation/human escalation, quality, and enforcement requirements.
- [Meta WhatsApp Cloud API documentation collection](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api?entity=folder-c4f0f9be-ddf1-4d2b-8bdc-d97f00ae4e34) — Cloud API prerequisites and webhook/API operations.
- [Meta on-premise account migration reference](https://www.postman.com/meta/whatsapp-business-platform/folder/mgc4ney/onprem-account-migration) — official migration reference for relevant legacy arrangements.

Provider and independent sources used to compare current implementation options and public rates:

- [AiSensy India pricing](https://aisensy.com/pricing/) and [AiSensy API documentation](https://aisensy.io/api-docs) — public plan, price, and API/webhook claims.
- [AiSensy provider migration guide](https://faq.aisensy.com/how-to-migrate-to-aisensy-from-your-existing-whatsapp-api-provider/) and [cancellation guide](https://wiki.aisensy.com/en/articles/11502751-how-to-delete-your-aisensy-account) — provider-side migration cautions.
- [Chatwoot direct Meta Cloud API setup](https://chatwoot.help/hc/user-guide/articles/1756799850-how-to-setup-a-whats_app-channel-manual-flow) and [Chatwoot API overview](https://developers.chatwoot.com/api-reference/introduction) — shared-inbox option that preserves direct Meta ownership.
- [WatEase India 2026 pricing summary](https://watease.com/whatsapp-business-api-pricing-india) and [ChatMaxima India 2026 pricing summary](https://chatmaxima.com/whatsapp-api-pricing/india/) — cross-checked planning rates only; always re-check Meta's official live rate card before committing spend.

**Research limitation:** Meta's live rate card is interactive and rates/taxes can change. The India amounts above are budgeting figures, not a contractual quote. The existing AiSensy plan's exact webhook entitlement/add-on price was not publicly verifiable; obtain it from the account agreement or AiSensy support before using it in a cost comparison.
