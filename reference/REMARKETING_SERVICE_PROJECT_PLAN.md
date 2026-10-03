# Remarketing Service: Project Plan, Proposed Architecture, and Workflow

**Project:** Concern-based remarketing for The Hope Tarot and Crystals And More  
**Prepared:** 1 October 2026 (Asia/Calcutta)  
**Status:** Proposed implementation plan, consolidating the requirements and architecture discussed with the project owner  
**Document purpose:** A self-contained handoff for the owner, developers, and operations team  
**Implementation status:** No application code, database records, integrations, or live settings have been changed as part of preparing this report.

> This document preserves the agreed goal and architecture. It does not authorize implementation or introduce a database merger. Suggested timings remain configurable proposals; account-specific integration details remain subject to verification.

## Contents

1. [Goal and intended outcome](#1-goal-and-intended-outcome)
2. [Scope and constraints](#2-scope-and-constraints)
3. [Current systems and evidence](#3-current-systems-and-evidence)
4. [System ownership and final architecture](#4-system-ownership-and-final-architecture)
5. [Remarketing service components](#5-remarketing-service-components)
6. [Integration and event contracts](#6-integration-and-event-contracts)
7. [Customer association and data model](#7-customer-association-and-data-model)
8. [Concern tags and product mapping](#8-concern-tags-and-product-mapping)
9. [End-to-end workflows](#9-end-to-end-workflows)
10. [Campaign rules and proposed timings](#10-campaign-rules-and-proposed-timings)
11. [Reliability, security, and failure handling](#11-reliability-security-and-failure-handling)
12. [Requirements and inputs needed](#12-requirements-and-inputs-needed)
13. [Changes required in each system](#13-changes-required-in-each-system)
14. [Implementation plan and delivery gates](#14-implementation-plan-and-delivery-gates)
15. [Acceptance criteria](#15-acceptance-criteria)
16. [Operations and reporting](#16-operations-and-reporting)
17. [Outstanding verification items](#17-outstanding-verification-items)
18. [References and terminology](#18-references-and-terminology)

## 1. Goal and intended outcome

Create a **separate remarketing backend service**, with its own database and deployment, that coordinates concern-based WhatsApp marketing across the existing chatbot, AiSensy, the Crystals And More website, Shopify, and Razorpay Magic Checkout.

The required business behavior is:

1. Replace operational 1-star, 2-star, and 3-star lead tags with concern-based tags.
2. Support both historical leads and new/current leads.
3. Select approved product-message templates according to the customer's concern.
4. Send eligible messages periodically using configurable schedules.
5. Let the customer click **"I'm interested"** to visit the relevant product website.
6. Detect the difference between a visit, an inactive cart, an abandoned checkout, and a purchase.
7. Send relevant, limited reminders when the customer has not purchased.
8. Stop the active concern-acquisition and recovery sequence after a confirmed purchase.
9. Allow other eligible promotional messages after a purchase cooldown.
10. Coordinate messaging so customers do not receive overlapping concern, cart, and checkout reminders.

**The databases will not be merged.** Existing systems continue to own their original records. The new service stores the selected information and associations needed to make marketing decisions.

The default purchase rule from the agreed plan is: **any confirmed purchase ends the customer's current concern-acquisition sequence**. Confirmed COD orders also stop acquisition/recovery reminders, while remaining distinguishable from fully paid orders.

### Expected result

For each customer, the business should be able to explain:

- What concern is recorded and where it came from.
- Which product/campaign applies.
- What shopping and purchase activity is known.
- Which message was sent and why.
- What is scheduled next.
- Why marketing is paused, completed, or suppressed.

## 2. Scope and constraints

### In scope

- A new independently deployable remarketing project.
- A separate remarketing database.
- Concern normalization and concern-to-product/template configuration.
- Events from existing lead capture and reading delivery.
- Campaign attribution, cart tracking, and Magic Checkout abandonment.
- Shopify order and Razorpay payment integration.
- Purchase suppression, reminders, cooldowns, opt-outs, and human-agent pauses.
- Historical imports, reconciliation, controlled rollout, and operator reporting.

### Existing responsibilities that remain with their current owners

- Chatbot conversations, lead capture, and reading generation remain in the chatbot backend.
- Products, variants, inventory, orders, and fulfillment remain managed by Shopify.
- Checkout/payment processing remains with Shopify and Razorpay Magic Checkout.
- WhatsApp transport and provider-side templates remain with AiSensy.
- The service does not require direct access to AiSensy's internal database.

### Architectural boundary

Start with **one remarketing service**, internally divided into modules. Its HTTP API and background worker may run separately from the same project. Further splitting is not a prerequisite for this workflow.

The existing chatbot backend and new service exchange events or use controlled read interfaces. They do not perform cross-database joins or share database ownership.

Future implementation requires limited integration changes to the existing projects. This document is a plan for those changes; it does not make them.

## 3. Current systems and evidence

The following observations come from local files reviewed during planning. They are not proof of the currently deployed configuration.

| System | Observed foundation | Implication |
|---|---|---|
| The Hope Tarot backend | Node.js/Vercel, Supabase lead storage, website intake, direct WhatsApp intake, reading scheduling | Existing lead and reading events can feed the new service. |
| Concern capture | Website selection and WhatsApp extraction; selected concern is currently stored within star-related metadata | Normalize the concern into the marketing model rather than relying on star tags. |
| AiSensy integration | Campaign API sender and incoming webhook handling, including agent activity | Reuse the provider integration boundary and coordinate callbacks. |
| Existing messaging | Reading/thank-you flows, intake reminders, and concern-related review images | Promotional review sends must participate in shared marketing controls. |
| Product website | Shopify theme cart operations exist in the inspected files | Successful cart changes can be reported to the new service. |
| Magic Checkout | Theme layout references a Razorpay snippet; that snippet is absent from the inspected local copy | Confirm the live integration before implementation. |
| Website analytics | A custom pixel file sends shopping events to Meta/Facebook | It is not currently the event connection to the proposed remarketing backend. |
| Website workspace | Multiple theme copies and a static preview are present | Identify the active deployed theme before making future changes. |

Relevant project locations:

- Chatbot: `D:/Work/workspace/the-hope-tarot-chat-backend`
- Product website: `D:/Work/workspace/crystal-and-more-stite`

The product website has no custom application backend, but **Shopify already supplies its commerce backend**. The proposed service does not rebuild that functionality.

The active chatbot data contract identified during review is the root `schema.sql` and applicable migrations. The older `supabase/schema.sql` represents a different schema; implementation must verify the live database contract.

## 4. System ownership and final architecture

| System | Authoritative data/responsibility | Information shared with remarketing |
|---|---|---|
| Chatbot backend/database | Original lead submissions, conversations, readings, original concern capture | Lead/concern changes, reading delivery, relevant permission and agent-pause events |
| Shopify | Catalog, customer records, orders, fulfillment | Selected product details, order status, line items, cancellations/refunds |
| Razorpay/Magic Checkout | Checkout and payment processing | Abandonment data and payment evidence |
| AiSensy | Provider contacts, templates, message transport, agent interactions | Replies, delivery updates, opt-outs and agent activity through supported interfaces |
| Remarketing Service | Campaign decisions, associations, eligibility, schedules, suppression, marketing history | Template-send requests, selected tag/status updates, operator reports |

The new service's commerce records are **local summaries of external records**, not replacement order or payment databases.

```mermaid
flowchart TB
    subgraph Existing["Existing chatbot system"]
        CB[Chatbot backend]
        LDB[(Existing lead database)]
        OUT[Durable outgoing events]
        CB --> LDB
        LDB --> OUT
    end

    subgraph Commerce["Product website and commerce"]
        WEB[Crystals And More storefront]
        SH[Shopify products and orders]
        RZ[Razorpay Magic Checkout]
        WEB --> SH
        WEB --> RZ
    end

    AI[AiSensy]

    subgraph Marketing["New independent Remarketing Service"]
        IN[Authenticated event receivers]
        DB[(Separate remarketing database)]
        RULES[Concern and campaign engine]
        QUEUE[Durable scheduled jobs]
        SEND[Eligibility check and sender]
        SYNC[Reconciliation]
        ADMIN[Operator controls]

        IN --> DB
        DB --> RULES
        RULES --> QUEUE
        QUEUE --> SEND
        SEND --> DB
        SYNC --> DB
        ADMIN --> RULES
    end

    OUT --> IN
    WEB -->|Visit and cart events| IN
    SH -->|Catalog and order events| IN
    RZ -->|Abandonment and payment events| IN
    AI -->|Existing webhook entry point| CB
    CB -->|Durable forwarding of relevant events| IN
    SEND -->|Approved templates| AI
    AI --> CUSTOMER[Customer]
    CUSTOMER -->|Tracked offer link| WEB
    SYNC -->|Read APIs| SH
    SYNC -->|Read APIs| RZ
```

If a Markdown viewer does not render Mermaid, the ownership table and workflows below describe the same architecture.

## 5. Remarketing service components

| Component | Responsibility |
|---|---|
| Event receivers/adapters | Authenticate incoming requests, validate data, normalize provider payloads, persist events, acknowledge receipt |
| Identity association | Connect external identifiers to a marketing contact; flag conflicts |
| Concern processor | Normalize existing labels, classify historical/unclear questions where needed, record source/confidence |
| Catalog adapter | Maintain only the product details required for mappings, availability, and message decisions |
| Campaign engine | Apply concern, eligibility, purchase, frequency, and campaign rules |
| Shopping-state processor | Maintain current cart, checkout, order, and payment summaries |
| Scheduler/worker | Claim due jobs, recheck eligibility, send templates, record results |
| Reconciliation | Recover missed updates and resolve inconsistent or unmatched records |
| Operator controls | Configure campaigns, pause sends, correct concerns/associations, inspect history and exceptions |

### Proposed deployment

- A new Node.js/TypeScript project.
- Its own HTTP API deployment.
- Its own background worker and recurring scheduler.
- A separate PostgreSQL database; a separate Supabase project is a suitable option.
- A durable PostgreSQL-backed job queue.
- Separate development/test and production configuration and credentials.

The scheduler wakes the worker. Scheduled times and job state live in the database; no long-running timer inside a web request is required. Hosting capacity and dispatch frequency depend on volume and acceptable delay.

## 6. Integration and event contracts

### Communication pattern

Use **events for changes** and **read APIs/controlled exports for initial imports and reconciliation**.

For chatbot changes, use a durable outgoing-event record, commonly called an outbox:

1. Save the relevant lead change and outgoing event in one database transaction.
2. A publisher sends the event to the Remarketing Service.
3. The new service acknowledges only after durable receipt.
4. The publisher retries unsuccessful delivery using the same event ID.

This keeps lead capture independent of the new service's availability. The new service does not receive direct write access to the chatbot database.

### Internal event names

These are proposed internal names, not claims about provider webhook names.

| Internal event | Producer | Effect |
|---|---|---|
| `lead.created` / `lead.updated` | Chatbot adapter | Create/update the lead association |
| `concern.updated` | Chatbot or approved correction | Reevaluate campaign suitability |
| `reading.delivered` | Reading-delivery integration | Establish acquisition eligibility timing |
| `cart.updated` | Storefront integration | Update cart and inactivity timing |
| `checkout.abandoned` | Magic Checkout adapter | Evaluate checkout recovery |
| `order.updated` | Shopify adapter | Update order, purchased items, and suppression |
| `payment.updated` | Razorpay adapter | Update payment evidence and reconciliation |
| `marketing.opted_out` | Supported customer/operator channel | Suppress marketing and cancel jobs |
| `agent.intervened` | AiSensy integration | Pause marketing |
| `message.status.updated` | AiSensy integration | Update the individual message's status |

Every event carries an event ID, schema version, source account/store, source record ID, occurrence time, receipt time, and minimum relevant payload. Preserve provider identifiers for traceability.

### AiSensy ingress

Initially retain the existing AiSensy webhook endpoint. It continues chatbot handling and durably forwards relevant marketing events. This avoids assuming that the account supports multiple independent webhook destinations.

- Correlate status events by provider message ID.
- Distinguish reading messages from marketing messages.
- Process opt-outs before ordinary intake/repeat-reading logic.
- Persist and reliably forward opt-outs and human-agent pauses.
- Use a defined release rule for paused marketing; closing a chat is not automatically permission to resume.

### Browser events

Website tracking is a lower-trust engagement source. It may report shopping behavior, but cannot declare a paid purchase, grant marketing permission, or read another contact's records. Provider secrets never enter the storefront.

## 7. Customer association and data model

### Marketing contact

Create a service-local `marketing_contact_id`. Associate it with chatbot references, AiSensy/WhatsApp identities, Shopify customer IDs, shopping sessions, and verified commerce links.

Do not merge original source records. Maintain a mapping to them.

- Normalize phone/email formats.
- Prefer established source/customer links and unambiguous contact matches.
- Do not match by name alone.
- Review conflicts, shared contact details, and ambiguous orders.
- Namespace IDs by source and account/store.
- Keep campaign attribution separate from buyer identity.
- Do not treat a forwarded campaign link as proof of who paid.
- Detect identifiable direct/cross-device purchases even without a campaign click.
- If contact details differ with no established association, retain an unmatched record for review rather than guessing.

### Proposed record groups

| Group | Records/purpose |
|---|---|
| Contacts and associations | Marketing contacts, external identities, source-lead links |
| Concerns and permissions | Concern history, classification source/confidence, overrides, permission grants/withdrawals |
| Catalog/configuration | Product summaries, concern-product mappings, campaigns, versioned steps, templates |
| Campaign execution | Enrollments, next action, completion/suppression reasons, limits |
| Shopping state | Visits, cart snapshots, checkout attempts, recovery references |
| Commerce summaries | Orders, line items, payment evidence, fulfillment/suppression state |
| Messaging | Jobs, send attempts, provider IDs, acceptance/delivery/failure events |
| Operations | Event inbox, checkpoints, retries, exceptions, audit history |

Store only necessary data. Full transcripts, birth details, full addresses, and payment credentials are not required for normal remarketing decisions. If historical classification needs original questions, limit access and retained copies to that purpose.

Permission records include source, timestamp, scope, and wording/version. An old import or delayed grant must not overwrite a newer withdrawal.

## 8. Concern tags and product mapping

Use the existing concern categories as the initial taxonomy:

| Proposed tag | Concern |
|---|---|
| `concern_relationship` | Relationship/Love and marriage |
| `concern_career_finance` | Career and finance |
| `concern_travel_visa` | Travel & Visa |
| `concern_pragnancy` | Pragnancy |
| `concern_family` | Family |
| `concern_health` | Health and Wellbeing |
| `concern_other` | Other/unclear |  

These labels do not establish that a suitable product exists for every category. A campaign requires an explicit approved product mapping.

**Mapping:** concern -> eligible Shopify product/variant IDs -> approved template sequence -> timing and stopping rules.

Record language, campaign/template identifiers, product priority, and availability. Prefer explicit customer concern selections. Classify customer-authored questions when necessary; do not infer concerns from generated tarot readings.

Start with one active acquisition campaign per contact. Preserve secondary concerns without launching parallel offer sequences.

Retain old star values for history where needed. Stop using stars for operational campaign/agent routing once the replacement has been validated. Existing AiSensy rules that depend on stars must be updated during rollout.

## 9. End-to-end workflows

### 9.1 New/current lead

1. Chatbot saves the lead in its existing database.
2. A durable event informs the Remarketing Service.
3. The service associates the contact and normalizes the concern.
4. The existing chatbot completes its reading journey.
5. Reading delivery makes the contact eligible for campaign evaluation.
6. Check permission, purchases, pauses, contact validity, and available product/template mapping.
7. Enroll once in the applicable campaign version.
8. Schedule the first offer.
9. Recheck all eligibility conditions immediately before sending.
10. Record AiSensy acceptance and later delivery events separately.

An API-accepted reading send is not automatically proof of delivery. The implementation must use the verified delivery signal where available and hold unresolved cases rather than silently equating the two.

### 9.2 Customer clicks "I'm interested"

1. Open a tracked link associated with the campaign/message.
2. Record the visit and redirect to the relevant product page.
3. Associate the storefront session using an opaque reference and permitted first-party storage.
4. Report relevant successful cart activity to the new service.

Do not expose names, phone numbers, or concern text in the URL. Do not rely on cookies being shared across the two websites.

### 9.3 Customer adds products but never starts checkout

1. After a successful cart operation, send the latest cart contents, item IDs/quantities, session association, event ID, and time.
2. Store the newest cart snapshot.
3. New activity resets the inactivity timer.
4. A nonempty cart with sufficient inactivity becomes a recovery candidate.
5. Before sending, check for orders/payments, pauses, permission, frequency limits, and newer activity.
6. Send the eligible cart template with a validated restoration/product link.
7. Removing all items cancels cart recovery.

Browser closure does not need to produce an event; the backend evaluates inactivity. Missing tracking means unknown activity, not proof of abandonment.

### 9.4 Customer starts Magic Checkout and leaves

1. Receive the Magic Checkout abandonment notification.
2. Authenticate/validate it using the verified supported mechanism.
3. Store checkout identifiers, relevant contact association, line items, and supported recovery URL.
4. Replace lower-priority cart/concern recovery with checkout recovery.
5. Schedule an eligibility evaluation rather than immediately sending.
6. Recheck purchase/order state and message limits before sending.

The recovery template refers to the actual checkout items. Verify availability/current pricing and avoid promising outdated cart totals.

### 9.5 Customer places an order or pays

1. Receive Shopify order and Razorpay payment notifications.
2. Authenticate and durably store them.
3. Associate Shopify orders, Razorpay orders/payments, and the customer without confusing their IDs.
4. Update commerce state and suppress relevant queued messages.
5. Reconcile incomplete or inconsistent records through read APIs.

| Commerce state | Required behavior |
|---|---|
| Order created, payment unresolved | Hold recovery temporarily while resolving the order |
| Payment authorized | Keep pending; authorization is not final capture |
| Payment captured | Suppress recovery and reconcile the payment against the relevant order/amount |
| Confirmed paid order | Complete current acquisition, cancel remaining reminders, begin cooldown |
| Confirmed COD order | Stop acquisition/recovery; track fulfillment separately from payment |
| Partial payment | Track remaining balance; do not label fully paid |
| Pending beyond deadline | Reconcile/escalate with a recorded reason |
| Cancelled/refunded/disputed | Service/review handling; no automatic restart of the sales sequence |

A verified payment with a delayed Shopify update must hold recovery. A later abandonment or failed-attempt event cannot downgrade an already confirmed purchase.

### 9.6 Later promotions

After the purchase cooldown, evaluate a separate promotion against permission, frequency limits, purchase history, fulfillment, and unresolved service issues. Do not automatically replay the completed concern sequence or immediately promote the same purchased product.

### 9.7 Reply, opt-out, and human takeover

- A customer reply pauses the automated sequence for handling.
- Human takeover pauses marketing.
- An opt-out cancels pending marketing across eligible campaign types.
- Process suppression before ordinary bot/repeat-reading responses.
- Resume only under a defined release rule; a new lead submission or campaign version must not bypass suppression.

### 9.8 Historical leads

Run with sending disabled initially:

1. Establish a synchronization checkpoint and capture new incoming changes.
2. Import historical purchase summaries, permission evidence, and opt-outs.
3. Import minimum necessary lead information using a controlled export/read interface.
4. Normalize identities and recover concerns.
5. Review ambiguous identities and stale/unclear concerns.
6. Replay overlapping events using duplicate protection.
7. Produce an eligibility report.
8. Enroll an initial small cohort, then expand.

Start schedules from the new enrollment date. Do not replay readings, send accumulated overdue reminders, or assume phone-number possession proves marketing permission.

## 10. Campaign rules and proposed timings

### Decision priority

| Priority | Current condition | Action |
|---|---|---|
| 1 | Opt-out or insufficient permission | Suppress marketing |
| 2 | Human handling or unresolved order/payment issue | Pause |
| 3 | Purchase suppression/cooldown | Stop or defer acquisition |
| 4 | Eligible abandoned checkout | Checkout recovery |
| 5 | Eligible inactive cart | Cart recovery |
| 6 | Eligible concern campaign | Concern offer/reminder |
| 7 | Eligible customer after cooldown | Other promotion |

Only one next marketing action is selected. Higher-priority recovery replaces lower-priority offers.

### Suggested starting settings, not final business commitments

| Setting | Proposal from the architecture discussion |
|---|---|
| First concern offer | Approximately 24 hours after reading delivery |
| Cart/checkout recovery | Next eligible window after approximately 24 hours of inactivity |
| Further recovery reminder | Approximately 3 days later |
| Recovery limit | At most 2 reminders per abandonment episode |
| Concern sequence limit | Initial offer plus at most 2 reminders |
| Global promotional cap | At least 48 hours between sends; at most 3 within 7 days |
| No-purchase rest period | Approximately 30 days after unsuccessful sequence completion |
| Purchase cooldown | At least approximately 14 days, also considering fulfillment and service issues |
| Send windows | Configurable quiet hours and customer timezone handling |

Frequency caps and suppression take precedence over a step's nominal due time. Store timestamps consistently and apply configured local send windows.

Repeated events/visits must not restart completed sequences or reset limits indefinitely. Delivery failures use a delivery-recovery policy, not the "customer ignored offer" branch.

The existing concern-related review images must either move under this service's promotional scheduling or use the same eligibility/frequency controls. Other AiSensy broadcasts and external recovery automations must be coordinated to prevent overlapping sends.

## 11. Reliability, security, and failure handling

| Failure/risk | Required handling |
|---|---|
| Remarketing service unavailable | Chatbot retains outgoing events and retries; lead capture continues |
| Duplicate webhook | Deduplicate by source/account/event ID and make state updates repeat-safe |
| Out-of-order events | Preserve source versions/times; confirmed purchase cannot be reopened by older abandonment |
| Missed commerce event | Periodic API reconciliation using stored checkpoints |
| Multiple workers | Atomic job claims and unique campaign-step/send keys |
| Worker interruption | Durable attempt state; recover according to whether provider submission is known |
| Ambiguous provider timeout | Mark uncertain and reconcile; do not blindly resend |
| Delayed payment/order association | Hold reminders, resolve or escalate |
| Stale integration or unresolved suppression backlog | Hold affected marketing sends |
| Invalid/unavailable template or product | Pause affected campaign/step and expose reason |
| Unmatched customer/order | Review queue; no guessed identity merge |
| Purchase immediately before send | Final eligibility check and cancellation of queued jobs |
| Purchase after provider acceptance | Record the race; an accepted message may not be retractable |

Webhook receivers acknowledge only after durable storage, then process asynchronously. Shopify and standard Razorpay payment webhooks require signature verification. Confirm the separate Magic Checkout abandonment authentication contract before implementation.

Additional requirements:

- Authenticate internal event publishers and protect operator access.
- Keep secrets server-side and use separate environment credentials.
- Restrict source access to the required data and operations.
- Validate browser events, limit abuse, and never trust them as payment or consent evidence.
- Treat recovery links as sensitive; restrict access and avoid exposing them in logs.
- Retain only necessary personal data with defined access and retention controls.
- Provide campaign-level and global stop controls.

Do not promise exactly-once external message delivery. Internal duplicate prevention, provider correlation, and reconciliation reduce risk but cannot undo every accepted send.

## 12. Requirements and inputs needed

| Input/access | Needed from | Why |
|---|---|---|
| Final concern taxonomy and product mappings | Business owner | Determine appropriate offers |
| Approved templates, languages, CTA format, campaign identifiers | Business/AiSensy owner | Deliver the intended messages |
| Final cadence, limits, cooldown and pause-release rules | Business/operations | Configure campaign behavior |
| Marketing permission evidence and scope | Existing collection flows/owner | Decide eligibility, including cross-brand promotions |
| Historical lead export/read interface | Chatbot owner | Import existing leads safely |
| Historical order access/export | Shopify owner | Exclude prior purchasers correctly |
| Shopify read scopes and webhook setup | Shopify administrator | Catalog and order synchronization |
| Razorpay payment and abandonment integration access | Razorpay administrator | Payment suppression and checkout recovery |
| AiSensy webhook/contact capabilities | AiSensy administrator | Replies, handoff, delivery, tags and suppression |
| Live theme identification and checkout flow | Website owner | Add tracking in the deployed flow |
| Expected lead/event/message volume | Business/operations | Size worker, scheduler, imports and monitoring |
| New project hosting/database and operational owner | Technical owner | Deploy and operate independently |

Older Shopify order history may require additional access or a suitable export. Verify that sufficient history is available before declaring historical contacts eligible.

No product IDs, template approvals, permissions, or account capabilities should be invented to fill missing inputs.

## 13. Changes required in each system

These are future implementation changes, not work already performed.

| System | Required changes |
|---|---|
| Existing chatbot backend | Durable event publication; controlled historical export/read interface; forward relevant AiSensy events; coordinate opt-outs/pauses; remove operational dependence on star tags during rollout |
| Existing chatbot database | Source-owned outgoing-event records as needed; existing lead records remain owned here |
| Product storefront | Campaign/session association and reporting after successful cart changes; tracking compatible with the live checkout |
| Shopify configuration | Required read access and order/catalog notifications |
| Razorpay configuration | Payment and Magic Checkout abandonment notifications |
| AiSensy configuration | Concern tags/attributes, approved campaigns, replacement routing rules, coordination of overlapping automations |
| New Remarketing Service | All marketing decisions, commerce summaries, scheduling, suppression, reconciliation, reports, and its own database |

Useful existing integration locations reviewed:

- Chatbot: `api/chat.js`, `lib/waDirectIntake.js`, `lib/dispatchReadings.js`, `lib/aisensy.js`, `lib/whatsappIncomingHandler.js`, and `lib/starClassify.js`.
- Product website: `shopify-theme/assets/theme.js`, `shopify-theme/layout/theme.liquid`, and `pixels/meta-pixel-custom-pixel.js`.

Verify active/deployed versions before editing. Historical tag cleanup must use a supported management operation/import, not an unnecessary customer message.

## 14. Implementation plan and delivery gates

| Phase | Work | Required output/gate |
|---|---|---|
| 1. Verify integrations and business configuration | Identify live theme, accounts, identifiers, permissions, templates, existing automations, expected volume | Documented integration contracts and approved configuration inputs; unresolved blockers listed |
| 2. Establish independent service | Create new project, database, event inbox, associations, durable jobs, authentication and environment separation | Service receives/replays test events without sending marketing |
| 3. Connect leads and commerce | Add source event publication, historical read path, Shopify/Razorpay adapters and reconciliation | Correct lead/order/payment association and purchase suppression demonstrated |
| 4. Connect shopping behavior | Implement tracked links, session association, cart changes and checkout abandonment | Visit/cart/checkout paths independently observable; unresolved identity handled safely |
| 5. Implement campaign engine | Configure concerns/products/templates; add priority, limits, cooldown, opt-out and handoff rules; coordinate review sends | One selected next action per contact and explainable decisions |
| 6. Validate one complete campaign | Exercise positive, negative, duplicate, delayed and failure scenarios | Acceptance criteria below pass before real cohort expansion |
| 7. Historical preview and controlled rollout | Import purchases/permissions/leads, review exclusions, enable small cohort | No duplicate enrollment or historical message flood; suppression verified |
| 8. Expand and retire star routing | Add other mapped concerns; replace star-dependent rules; monitor operations | Concern-based routing and campaigns operate without overlapping legacy automation |

A calendar estimate depends on account access, template readiness, data quality, and volume. Phase gates define completion more accurately than assuming those dependencies are already resolved.

## 15. Acceptance criteria

The implementation is ready for controlled production rollout only when the following are demonstrated.

| Scenario | Expected result |
|---|---|
| New eligible lead with reading delivered | One correctly mapped campaign enrollment and first scheduled step |
| Historical eligible lead | One enrollment after import; no replayed reading or overdue message flood |
| Historical buyer | Correct purchase-based exclusion/cooldown |
| Duplicate lead submission | Association to the correct contact without duplicate campaign sends |
| Customer only visits | No invented cart/checkout state |
| Successful add to cart, then inactivity | Eligible cart reminder with current relevant items |
| Cart emptied | Pending cart recovery cancelled |
| Cart changes or checkout starts | Newer state replaces obsolete recovery intent |
| Magic Checkout abandoned | Checkout recovery supersedes generic/cart reminder |
| Payment/order confirmed before reminder | Pending acquisition/recovery messages cancelled |
| Direct purchase without campaign click | Suppression occurs when identity is reliably associated |
| COD or partial payment | Correct order/fulfillment treatment without incorrectly declaring full payment |
| Captured payment, Shopify update delayed | Recovery held and reconciliation started |
| Duplicate or late abandonment event after purchase | No reopened acquisition sequence |
| Failed payment followed by success | Success wins; no later payment-retry reminder |
| Opt-out during agent handling | Opt-out recorded and marketing stopped before normal bot handling |
| Human takeover/customer reply | Marketing paused with explicit reason and controlled release |
| Global message limit reached | Due step deferred; no parallel recovery/offer send |
| Provider timeout with uncertain acceptance | No blind duplicate send |
| Worker interruption or overlapping dispatch | Durable recovery and duplicate prevention |
| Forwarded link/conflicting checkout identity | Attribution separated from identity; ambiguity reviewed |
| Missing/stale purchase integration | Affected recovery held rather than sent using unreliable state |
| Product unavailable/template unusable | Affected message paused with operator-visible reason |
| Cooldown ends | Only a separately eligible promotion can proceed; old sequence is not automatically replayed |

Run integration checks in test/staging with sending controlled. Verify both state changes and the selected template/recipient; do not rely solely on HTTP success responses.

## 16. Operations and reporting

The operator view should display:

- Concern and its source/confidence.
- Contact associations and identity conflicts.
- Permission state and source.
- Current cart/checkout/order/payment summary.
- Active campaign, last message, next action, and due time.
- Suppression/pause reason and release conditions.
- Provider acceptance, delivery, read status when available, and failures.
- Reconciliation status and unresolved exceptions.

Required controls: concern correction, association review, campaign pause/resume, contact pause, and global marketing stop. Resuming a campaign must still apply current eligibility rules.

Report delivery, observed engagement, recovery outcomes, purchases, attributed revenue, and opt-outs by concern/campaign. Keep confirmed purchases separate from attributed purchases; a valid order does not prove that a particular message caused it.

Monitor event/queue age, failed webhooks, stale integrations, unmatched orders, uncertain sends, and prolonged pauses. The operational owner should be able to replay safe failed events without bypassing duplicate protection.

## 17. Outstanding verification items

These are implementation prerequisites, not changes to the goal:

1. Which Shopify theme is deployed and contains the active Magic Checkout integration.
2. The complete installed Razorpay snippet/app configuration and checkout behavior.
3. Which identifiers connect storefront cart, Magic Checkout, Shopify order, and Razorpay payment.
4. Whether campaign/session references survive the actual checkout path.
5. Magic Checkout abandonment delivery timing and authentication mechanism.
6. AiSensy contact-management/tag-removal capabilities, callback fields, and routing configuration.
7. Current Shopify/Razorpay/AiSensy recovery or broadcast automations that could overlap.
8. Available historical order coverage and contact-matching quality.
9. Permission scope for the intended Hope Tarot/Crystals And More promotions.
10. Actual message/event volume, dispatch delay requirements, and operational ownership.
11. How reading delivery is established in the deployed integration.
12. Product mappings, approved templates, and final configurable timing rules.

The local code review does not establish these live facts. Resolve them through targeted read-only inspection and controlled integration testing during implementation.

## 18. References and terminology

### Local context

- [Current chatbot architecture context](CURRENT_PROJECT_ARCHITECTURE_AND_WORKFLOW_CONTEXT.md)
- Chatbot workspace: `D:/Work/workspace/the-hope-tarot-chat-backend`
- Product website workspace: `D:/Work/workspace/crystal-and-more-stite`

### Official integration references

References support provider capabilities; they do not confirm that the features are enabled on the project's live accounts.

- Shopify signature verification, duplicate handling, acknowledgement, and reconciliation: [Verify webhook deliveries](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries).
- Shopify order data and historical access limitations: [Order API documentation](https://shopify.dev/docs/api/admin-graphql/latest/objects/Order).
- Shopify cart operations: [Cart API reference](https://shopify.dev/docs/api/ajax/reference/cart).
- Magic Checkout abandonment scope and payload: [Abandoned Cart Webhook](https://razorpay.com/docs/payments/magic-checkout/abandoned-cart/).
- Razorpay payment states/events: [Payments Webhook Events](https://razorpay.com/docs/webhooks/payments/).
- Razorpay signature verification, duplicates, and event ordering: [Validate and Test Webhooks](https://razorpay.com/docs/webhooks/validate-test/).
- AiSensy campaign requests, tags, and attributes: [API Reference Docs](https://wiki.aisensy.com/en/articles/11501889-api-reference-docs).
- Messaging permission, opt-outs, and approved templates: [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/).

### Plain-language terminology

| Term | Meaning in this project |
|---|---|
| Microservice | The independently deployed remarketing backend with its own data ownership |
| Event | A recorded notification that something happened in another system |
| Webhook | A provider's server-to-server delivery of an event |
| Outbox | A saved outgoing-event list that enables reliable delivery and retry |
| Campaign enrollment | One customer's participation and progress in a campaign |
| Suppression | A rule that prevents a marketing message from being sent |
| Reconciliation | Comparing local summaries with provider records to recover missed or inconsistent updates |
| Idempotent processing | Reprocessing the same event without creating duplicate business effects |
| Attribution | Associating an observed visit/order with a campaign, separately from proving customer identity |
| Cooldown | A period after a purchase or completed sequence during which relevant marketing is held |
