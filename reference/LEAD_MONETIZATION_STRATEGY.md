# Lead Monetization Strategy: Turning Free-Question Leads into Revenue

**Project:** The Hope Tarot (readings, reports) and Crystals And More (crystal products)
**Prepared:** 22 October 2026 (Asia/Calcutta)
**Status:** Proposal. Nothing in this document has been switched on.
**Relationship to other plans:** [REMARKETING_SERVICE_PROJECT_PLAN.md](REMARKETING_SERVICE_PROJECT_PLAN.md) and [REMARKETING_IMPLEMENTATION_PLAN.md](REMARKETING_IMPLEMENTATION_PLAN.md) describe the *delivery engine* (concern tags, crystal campaigns, cart and checkout recovery). This document decides **who gets which offer, in what order, and how we know it worked**, and adds the revenue lines that the remarketing plan does not cover: paid follow-up questions, live expert readings, and paid reports.

All figures below come from the live Supabase database (read-only aggregate queries, 22 Oct 2026) unless marked as an external benchmark or an assumption.

---

## Contents

1. [Executive summary](#1-executive-summary)
2. [What the data says](#2-what-the-data-says)
3. [What we already have to sell](#3-what-we-already-have-to-sell)
4. [Segmentation model: genuine, needs, intent](#4-segmentation-model-genuine-needs-intent)
5. [Segment-to-product matrix](#5-segment-to-product-matrix)
6. [The plays, ranked](#6-the-plays-ranked)
7. [Economics and revenue model](#7-economics-and-revenue-model)
8. [Roadmap](#8-roadmap)
9. [Data and code changes required](#9-data-and-code-changes-required)
10. [Guardrails and compliance](#10-guardrails-and-compliance)
11. [Measurement](#11-measurement)
12. [Decisions needed from the owner](#12-decisions-needed-from-the-owner)
13. [Sources](#13-sources)

---

## 1. Executive summary

**The asset.** 11,394 leads who received a free tarot reading on WhatsApp, plus 5,376 people who messaged the WhatsApp number but never finished the intake. 83% of leads gave a date of birth, and 91% of leads have a WhatsApp read receipt. The audience is mostly Hindi/Hinglish-speaking, 25–44 years old, and mostly asks *when* something will happen in love or marriage.

**The problem.** After the free reading, a lead gets one "talk to a Tarot Expert?" message (since 1 Oct) and nothing else. The answer to that message is not recorded, nothing links a later purchase back to the lead, and replies after the reading are not stored in our database. The data is not being used because **we do not currently capture the signals that would tell us who wants what.**

**The key insight.** Lead questions almost never mention products: only about 1% mention crystals, stones or remedies, and about 0.4% mention kundli or reports. **We cannot find "crystal buyers" or "report buyers" by querying the question text.** Intent has to be *revealed*. We make a relevant offer, let the person tap a button, and record the answer. Segmentation is a loop, not a one-off query.

**The plan in five moves (in order):**

1. **Instrument first (week 1).** Record button taps, replies after the reading, opt-ins and opt-outs, and the ad click ID. Without this, every later step is guesswork.
2. **Monetize the people already asking for more.** 1,555 leads (13.6%) tried to ask a second question and hit a dead end. Replace the dead end with a paid follow-up question or a paid expert reading. It is sent inside the 24-hour reply window, so Meta charges nothing for the message.
3. **Send a preference message to the back catalog.** Send one message to Hot and Warm leads asking what would help next: *Talk to an expert / Detailed report / Crystal guidance / Stop messages*. In one send it collects marketing opt-in, records opt-outs, and sorts people by product interest.
4. **Route each self-identified lead to the matching product.** Reports go through the existing Razorpay report checkout, crystals through the planned remarketing service, and expert readings through AiSensy agents with payment links. Use concern-specific offers, not broadcasts.
5. **Close the loop with ads.** Send purchase events back to Meta (Conversions API for Click-to-WhatsApp), exclude existing leads from acquisition ads, and build lookalikes of buyers. Weekly lead volume has fallen by about half since September, so lead quality matters more than lead count.

**Seasonal window right now:** Karwa Chauth (29 Oct), Dhanteras (6 Nov), Diwali (8 Nov), and the 2027 Yearly Horoscope report (₹299) for December–January.

---

## 2. What the data says

### 2.1 Volume and reach

| Metric | Value |
|---|---|
| Leads (one per phone number) | 11,394 |
| Source | 97.5% WhatsApp-direct (`wa_direct`); 2.5% website chat page |
| WhatsApp contacts who never finished intake (`wa_direct_sessions` with no lead) | 5,376 (897 from the last 7 days, 1,830 from 7–30 days, 2,703 older) |
| Readings delivered (`whatsapp_reading_delivered`) | 11,096 |
| Leads with any read receipt | 10,407 (91%) |
| Peak week | 1,599 leads (week of 31 Aug) |
| Last 4 full weeks | 1,230, 1,152, 1,248, 804, so about 4,400 per month and falling |
| Ad attribution captured (`utm_*`) | 0 leads |
| Email collected | 0 leads |
| City collected | 1% of leads |

The weekly decline (1,599 at the peak, about 660 per week at the current pace) suggests ad spend or ad performance has dropped. Revenue per lead becomes the metric that justifies spending on ads again.

### 2.2 Who the audience is

- **Age** (9,501 valid dates of birth): 10–17: 176 (198 leads are under 18 once implausible dates are included; all are excluded in §4.1) · 18–24: 704 · **25–34: 5,168 (54%)** · **35–44: 2,489 (26%)** · 45–54: 794 · 55+: 170.
- **Gender (inferred, not collected):** among questions that contain a gendered Hindi verb form ("karti hu" vs "karta hu" and similar), about 75% use the feminine form (1,582 vs 541). This is an estimate from grammar, not a recorded field. Do not store or target on inferred gender. Use it only to shape creative and product choice.
- **Language:** mostly Romanized Hindi (Hinglish). Devanagari appears in 3.7% of questions. Every offer should be written in Hinglish first.
- **Question length:** median 11 words (10th percentile 4, 90th percentile 31). Most people write a real, personal question.
- **Activity by time of day (IST):** submissions rise from 9 am, peak 1–4 pm (about 800 per hour-slot across the dataset), and peak again 9–11 pm. Avoid sending between 1 and 7 am.
- **Birth months** are spread evenly (631–962 per month), so a birthday programme reaches about 790 people a month.

### 2.3 What they ask about

Primary topic of each question (keyword classification on the question text, with the AI classifier's `selected_concern` as a fallback):

| Concern | Leads | Share |
|---|---|---|
| Relationship / love / marriage | 6,639 | 58% |
| Career / job / money / study | 2,343 | 21% |
| Pregnancy / child | 709 | 6% |
| Health | 197 | 2% |
| Family | 192 | 2% |
| Travel / visa | 129 | 1% |
| Other / general future | 1,185 | 10% |

Top classifier labels (`star_matches.selected_concern`): marriage 1,567 · **relationship reconciliation 1,374** · relationship 1,263 · career 763 · general future 247 · property 158 · employment 138 · business 113.

Question *type* is as useful as topic:

| Pattern | Leads | What it tells us |
|---|---|---|
| "When…" (kab) | 3,956 (35%) | Timing questions suit timing reports and yearly forecasts |
| "Will…" (hoga / milega) | 3,753 (33%) | Yes/no outcome questions suit a follow-up reading |
| Mentions a specific other person (he / she / vo) | 1,283 (11%) | Suits compatibility / Couple Kundli |
| Reconciliation (wapas / come back / patch up) | 584 (5%) | Emotional and urgent; suits a live expert reading |
| Marriage timing ("shaadi kab") | 492 | Suits the Love Report and the 2027 Yearly Horoscope |
| Government job | 396 | Suits the Career Report |

### 2.4 Intent signals we already have

| Signal | Leads | Note |
|---|---|---|
| Tried to ask a second question (`already_asked_notice_sent`) | **1,555 (13.6%)** | The strongest existing purchase-intent signal |
| Second-attempt rate by topic | Pregnancy 17.4% · Relationship 14.8% · Study 14.6% · Career 11.2% · Money 10.2% · Health 6.9% | |
| Received the expert-reading offer (`reading_suggestion_sent`) | 2,881 | Live since 1 Oct. Taps on "Yes, please" are **not recorded** |
| Website "service interest" selected | 264 | Website path only |
| AiSensy chat marked "intervened" | 9,992 | Mostly automatic assignment, so not a real human-intent signal |
| Chat closed by agent | 1,868 sessions | Hold these from marketing until reviewed |

### 2.5 Blind spots that block monetization

1. **Replies after the reading are not stored.** `handleMessageCreated` ignores USER messages, and repeat-lead replies are only logged as event names. What people say after their reading ("how much?", "how do I book?", "it was right!") exists only in AiSensy.
2. **Button taps on `reading_suggestion_v1` are not recorded,** so the expert-reading conversion rate is unknown.
3. **No purchase link.** Shopify (Crystals And More), the report checkout (the-hope-tarot-services, Razorpay) and live-reading payments are never joined to a lead by phone number.
4. **No ad attribution.** `utm_*` is empty on every lead, and the Click-to-WhatsApp click ID (`ctwa_clid`) is not stored.
5. **No marketing consent and no opt-out handling** (see finding A1 #4–5 in the implementation plan).
6. **Delivery health:** since 15 Sep there were 8,859 `thank_you_failed` events against 10,390 `thank_you_sent`, and 6,726 `whatsapp_status_failed`. Investigate the failure codes before adding marketing volume.

---

## 3. What we already have to sell

| Line | Where it lives | Price | Fulfilment status |
|---|---|---|---|
| **Live expert tarot reading** | AiSensy inbox agents, offered by `reading_suggestion_v1` | Not standardised | Manual; not tracked |
| **Paid reports** (8 on sale) | the-hope-tarot-services, own Razorpay checkout | 2027 Yearly Horoscope ₹299 · Dhanyog ₹299 · Career ₹499 · Lal Kitab ₹499 · Premium Kundli ₹499 · Love ₹699 · Couple Kundli ₹699 · Fortune ₹799 | **Manual.** Paid orders are database rows with no alert or generator yet (see `the-hope-tarot-services/PENDING-PLAN-2026-10-21.md`). The 2027 Yearly Horoscope has no prompt yet |
| **Crystals** | Crystals And More (Shopify `qn8yzg-1k`, Razorpay Magic Checkout) | Store prices | Live store; concern collections exist (`love-marriage`, `motivation-growth`, `travel-new-beginnings`, `balance-wellbeing`, `calm-mindfulness`, `daily-rituals-grounding`) |
| **Paid follow-up question** | Does not exist yet; the reading pipeline can produce it | Proposed ₹99–149 | Automatable with the existing `lib/reading.js` |

**Capacity constraint:** do not push report volume until the report "order desk" (Phase A of the services pending plan) exists. Otherwise each sale becomes manual work with a 48-hour promise attached. Likewise, confirm how many live readings per day the agents can handle before scaling expert offers.

---

## 4. Segmentation model: genuine, needs, intent

Each contact gets three independent labels. Store them in the remarketing service's own database or in a read-only view. **Do not change `lib/scoring*.js` or the existing 0–100 `lead_score`.** The project guardrails forbid it, and this model serves a different purpose.

### 4.1 Layer 1: Genuineness and eligibility (gate)

**Exclude permanently:**
- Safety-blocked leads (`safety_blocked`): **70**
- Under 18 by date of birth: **198**. Children's data needs verifiable parental consent under the DPDP Act, and marketing tarot to minors is an ethical line.
- Reading undelivered or failed: **383**
- Anyone who opts out (once opt-out handling exists)

**Hold until a human reviews:** chats an agent has closed, and leads with an open complaint.

**Marketing engagement score (0–100, separate from `lead_score`).** These are the signals available today; more are added once instrumentation lands:

| Signal | Points |
|---|---|
| Question of 6 or more words with a recognised concern | +15 |
| Valid date of birth, age 18–70 | +10 |
| Read receipt on the reading | +15 |
| Tried to ask a second question | +35 |
| Lead created in the last 14 days / 15–45 days | +20 / +10 |
| Chat closed by an agent | −20 |
| *After instrumentation:* tapped "Yes, please" on the expert offer | +30 |
| *After instrumentation:* text reply after the reading | +15 |
| *After instrumentation:* clicked any offer link | +20 |
| *After instrumentation:* any purchase | Moves to the Customer segment |

**Current tier sizes** (computed 22 Oct with the signals available today):

| Tier | Rule | Leads |
|---|---|---|
| **A: Hot** | score ≥ 60 | **2,326** |
| **B: Warm** | 40–59 | **5,567** |
| **C: Cold** | < 40 | **2,850** |
| X: Excluded | safety / minor / undelivered | 651 |

### 4.2 Layer 2: Need (what problem they have)

Use the concern tags already built in `lib/concernTags.js` (on `feat/marketing-feed`) so the chatbot and cam-remarketing stay consistent, and add a **sub-type** that drives product choice:

| Concern tag | Sub-types to record |
|---|---|
| `concern_relationship` | marriage timing · reconciliation / ex · specific person / compatibility · marital conflict / affair · divorce |
| `concern_career_finance` | job search · government job · business · money / debt · property · study / exam |
| `concern_pregnancy` | conception timing · second child |
| `concern_family` | child's marriage · family conflict |
| `concern_travel_visa` | visa · settling abroad |
| `concern_health` | (no product sub-types; see guardrails) |
| `concern_other` | general future |

Concern × tier (leads):

| Concern | Hot | Warm | Cold | Excluded |
|---|---|---|---|---|
| Relationship | 1,476 | 3,323 | 1,475 | 365 |
| Career / money | 417 | 1,165 | 651 | 110 |
| Pregnancy | 139 | 279 | 229 | 62 |
| Other / general | 197 | 540 | 383 | 65 |
| Family | 34 | 102 | 36 | 20 |
| Health | 43 | 85 | 50 | 19 |
| Travel | 20 | 73 | 26 | 10 |

The sub-types can be produced in bulk with the existing Haiku classifier pattern. One run over 11k short questions costs roughly a few US dollars. Run it once for the back catalog, then on every new lead.

### 4.3 Layer 3: Intent ladder (behaviour, updated continuously)

| Level | Meaning | How we know |
|---|---|---|
| L0 | Reading delivered | `whatsapp_reading_delivered` |
| L1 | Reading read | `whatsapp_status_read` |
| L2 | Engaged | Text reply or any button tap (needs instrumentation) |
| L3 | Asked for more | Second-question attempt, or "Yes, please" to the expert offer |
| L4 | Product interest | Chose "Report" / "Crystal" / "Expert" in the preference message, or clicked an offer link |
| L5 | Checkout started | Shopify cart/checkout or Razorpay report order created but not paid |
| L6 | Customer | Paid (any line). From here, the product affinity is known |

**Product affinity** (reading / report / crystal) is set by the *first* L4 choice and refined by purchases. This answers "which leads want readings, reports, or crystals": we ask them, and record what they choose and what they buy.

---

## 5. Segment-to-product matrix

| Segment (sub-type) | Approx. leads | Lead offer | Report | Crystal collection | Notes |
|---|---|---|---|---|---|
| Marriage timing | ~1,600–2,000 | Love Report | Love ₹699; 2027 Yearly Horoscope ₹299 | `love-marriage` (rose quartz) | Largest segment. Strongest "when" demand |
| Reconciliation / ex | ~1,400 | **Live expert reading** | Couple Kundli ₹699 if partner details given | `love-marriage` | High emotion. Never promise a partner will return. No fear copy |
| Specific person / compatibility | ~1,300 | Couple Kundli | Couple Kundli ₹699 (needs both birth details) | `love-marriage` | Collect partner date of birth in the order flow |
| Marital conflict / affair / divorce | part of relationship | Live expert reading | Love ₹699 | `calm-mindfulness` | Sensitive. Agent-led, not automated pushing |
| Career / government job | ~1,500 | Career Report | Career ₹499 | `motivation-growth` | Exam and recruitment calendars are good triggers |
| Money / property / business | ~600 | Dhanyog Report | Dhanyog ₹299 | Prosperity items for Dhanteras / Diwali | Dhanteras (6 Nov) is the natural moment |
| Pregnancy | ~709 | Gentle live reading only | None at first | **No fertility claims** | Highest second-attempt rate (17.4%), but very sensitive. See guardrails |
| Travel / visa | ~130 | Live reading | Career ₹499 | `travel-new-beginnings` | Small segment |
| General future / other | ~1,185 | 2027 Yearly Horoscope | Yearly ₹299; Fortune ₹799 | `daily-rituals-grounding` | Needs only name and date of birth (verify each report's inputs) |
| Health | ~197 | **No product marketing** | None | None | Drugs and Magic Remedies Act risk |

**Input gap:** Kundli-type reports need exact birth time and place. We hold date of birth for 83% of leads but time and place for almost none, so the purchase flow must collect them. Prefer reports that need only name and date of birth (yearly horoscope, numerology-based Fortune) for one-tap offers.

---

## 6. The plays, ranked

Ranked by expected revenue relative to effort and risk. P1 is a prerequisite for measuring everything else.

### P1. Instrument the funnel (week 1, prerequisite)

- Log taps on `reading_suggestion_v1` buttons as `reading_suggestion_reply` (`yes` / `later`) in `chat_events`.
- Log replies after the reading as `post_reading_reply` with a classified intent label (`price_question`, `booking`, `thanks`, `accuracy_feedback`, `new_question`, `other`). Store the raw text only if the owner approves; otherwise store just the label.
- Store the Click-to-WhatsApp `ctwa_clid` / ad `source_id` from the inbound webhook referral on the lead.
- Add marketing opt-in and opt-out capture (`STOP`, "band karo", button). This is already required by the remarketing plan.
- Join purchases by phone (last 10 digits) from Shopify, the report-orders database and live-reading payment links into one `purchases` view in the remarketing service.

### P2. Paid follow-up for people asking a second question (fastest revenue)

Today, a second question gets `already_asked_question`: a dead end. Instead:

> "Aapka free question use ho chuka hai 🙏 Aap yeh question ₹99 mein pooch sakte hain, ya Tarot Expert se seedha baat kar sakte hain." [Ask for ₹99] [Talk to Expert] [No thanks]

- The person messaged us first, so we are inside the 24-hour customer-service window. **Free-form and template replies cost nothing from Meta** inside that window.
- Payment: a Razorpay payment link (or WhatsApp in-chat payments via Razorpay). On the `payment.captured` webhook, run the existing reading pipeline on the new question.
- Volume: about 13.6% of new leads, roughly 600 a month at the current pace, plus 1,555 historical askers who can be offered it once (that offer is a marketing template, so it costs per message).
- Fix the reply-collision risk first (implementation plan A1 #6): a payment-related reply must not trigger a new free reading or another `already_asked` notice.

### P3. Make the expert-reading upsell measurable and priced

- Record taps (P1). Give agents a fixed price card (for example 15 min ₹299 / 30 min ₹499; owner decides) and a payment link template. Log every sale against the lead.
- `reading_suggestion_v1` currently goes only to leads within 6 hours of their reading (`READING_SUGGESTION_MAX_AGE_HOURS=6`), which covers 2,881 leads since 1 Oct. Keep that for new leads. Older leads are reached through P4 instead.
- Track the conversion rate per agent and per concern. Reconciliation and marriage are likely the best converters for live readings.

### P4. Preference message to the back catalog (opt-in + self-segmentation)

One marketing template to Hot first, then Warm, in cohorts of about 500 a day:

> "Namaste {{1}} 🙏 Aapki tarot reading ke baad, aage kis cheez mein madad chahiye?" [Expert se baat] [Detailed report] [Crystal guidance] [Aur message nahi]

- One send gives **opt-in evidence** (a tap on any of the first three buttons), **an opt-out** (the last button, honoured immediately) and **product affinity** (which button).
- Only people who tapped one of the first three buttons enter product journeys. Non-responders get at most one more touch (a seasonal offer) and then rest.
- Cost: Hot + Warm = 7,893 messages × about ₹1.02 (₹0.86 + 18% GST) ≈ **₹8,000**, plus the AiSensy markup.
- Check how many buttons AiSensy allows on a template; WhatsApp shows more than 3 quick-reply buttons as a list.

### P5. Concern-matched report journeys

For leads who chose "Detailed report", or whose segment strongly maps to a report:
- Day 0: the matching report (section 5), with a short personalised hook from their original question (concern only, never quoting sensitive text).
- Day 3: one reminder with a sample page image.
- Stop on purchase, opt-out or reply. Follow the frequency caps in the remarketing plan (§10).
- **Gate:** the order desk exists and the report's prompt passes its checks. Start with Career and Couple Kundli (prompts marked ready) and the Love Report once v12 is done.
- **2027 Yearly Horoscope (₹299)** is the best fit for the whole back catalog in December and January because it needs only name and date of birth. Its prompt must be written first.

### P6. Crystal journeys (the existing remarketing plan)

The remarketing service plan already covers mechanics: concern → collection → template → "I'm interested" → cart and checkout recovery → purchase suppression. This strategy adds the **targeting order**:
1. People who tapped "Crystal guidance" in P4.
2. Buyers of a report or reading (cross-sell after a 14-day cooldown).
3. Hot leads in relationship and career concerns.

Never pair crystals with health or fertility outcomes.

### P7. Seasonal and birthday moments

| Moment | Date | Segment | Offer |
|---|---|---|---|
| Karwa Chauth | 29 Oct 2026 | Married women with relationship concerns (marital sub-type) | Love / relationship reading, `love-marriage` crystals. Only feasible if a template is approved within days; otherwise skip this year |
| Dhanteras | 6 Nov 2026 | Money / property / business; career | Dhanyog ₹299, prosperity crystals |
| Diwali | 8 Nov 2026 | All opted-in Hot / Warm | Festive bundle / discount code |
| New Year | Dec 2026 – Jan 2027 | All opted-in | 2027 Yearly Horoscope ₹299 |
| Valentine's | 14 Feb 2027 | Relationship | Love Report, Couple Kundli |
| Birthday month | Rolling, about 790 a month | Valid date of birth, opted in | "Your year ahead" reading or report, birthday discount |

India D2C data shows broadcast click-through rates rising from about 2.6% to about 3.0% in the October–December festive peak (GoKwik). Festive timing helps, but automated journeys still beat broadcasts by about 4×.

### P8. Recover unfinished intakes (5,376 contacts)

- **New ones:** turn on the 1-hour intake reminder that is already built (`lib/reminders.js`, env-gated). It goes out inside the 24-hour window, so Meta charges nothing.
- **Older ones (30+ days, 2,703):** low priority. Many only sent the ad's default text ("Hello! Can I get more info on this?"). Include them only in a single seasonal invite after opt-in rules are settled.
- Some unfinished contacts asked whether readings cost money ("Paisy bhi layti hai"). Make the intake prompt state clearly that the first question is free.

### P9. Feed results back into ads

- Send `Purchase` and `LeadSubmitted` events with the `ctwa_clid` through Meta's Conversions API for Business Messaging. AiSensy offers a CAPI integration for Click-to-WhatsApp ads. Ads can then optimise for leads that pay, not just leads that message.
- Upload hashed phones as a Custom Audience to **exclude existing leads** from acquisition ads (stop paying twice), and build **lookalikes of buyers and second-question askers**.
- Use the aggregate question insights (section 2.3) for creative: marriage timing and reconciliation hooks in Hinglish, aimed at women aged 25–44.

### P10. Outcome check-in and testimonials (trust engine)

About 30 days after the reading (opted-in leads only): "Kya aapki reading sach hui?" [Haan] [Abhi nahi] [Pata nahi].
- "Haan" leads to a testimonial request (with consent) and a referral link ("gift a free question to a friend").
- "Abhi nahi" leads to a follow-up reading offer.
- Testimonials address the trust gap that holds back spiritual e-commerce (Inc42).

### P11. Later: subscription

A weekly WhatsApp guidance subscription (₹149–199 a month). Test this only after P2 and P3 show that people will pay, because a subscription needs operational reliability.

### What not to do

- Do not sell, rent or share the lead list. It is illegal under the DPDP Act and destroys trust.
- Do not message the whole list at once. Readings and marketing share one WhatsApp number, so blocks and reports from a blast can restrict the free-reading funnel itself.
- Do not market to minors, safety-blocked leads, or health concerns.
- Do not promise outcomes ("your ex will return", "you will conceive").
- Do not use fear copy (curses, nazar, black magic) to sell crystals or rituals.

---

## 7. Economics and revenue model

### 7.1 Message costs

| Message | Meta charge (India) | Note |
|---|---|---|
| Marketing template | about ₹0.86 + 18% GST ≈ ₹1.02 | No volume discount; AiSensy may add a markup |
| Utility template | about ₹0.115 | Free inside an open 24-hour window |
| Any reply inside the 24-hour customer-service window | Free | P2, P3 and P8 use this |

**Break-even:** one ₹699 report pays for about 680 marketing messages. One ₹299 report pays for about 290. Gross margin on generated reports is high once fulfilment is automated, so even a 0.5% purchase rate on a marketing send is profitable.

### 7.2 Illustrative revenue per 1,000 new leads

**These are assumptions, not forecasts.** Replace every assumption with measured numbers after the first cohort. The external benchmark used is GoKwik's India network data: broadcast CTR about 2.6–3%, automated journeys about 11%.

| Play | Conservative | Base | Assumptions |
|---|---|---|---|
| P2 paid follow-up (₹99) | ₹1,300 | ₹2,700 | 136 second-question askers per 1,000; 10% / 20% pay |
| P3 expert reading (avg ₹399) | ₹4,000 | ₹12,000 | 1% / 3% of leads buy a session |
| P5 report journey (avg ₹550) | ₹1,400 | ₹6,000 | CTR 5% / 11%; 5% / 10% of clickers buy |
| P6 crystal journey (AOV ₹800, **placeholder**) | ₹1,200 | ₹5,300 | CTR 5% / 11%; 3% / 6% of clickers buy |
| **Total per 1,000 leads** | **≈ ₹8,000** | **≈ ₹26,000** | Before product and agent costs |

At the current pace of about 4,400 leads a month, this suggests roughly **₹35,000 (conservative) to ₹1.1 lakh (base) a month** from new leads, plus a one-time back-catalog pass (P4 to P7) over 7,893 Hot and Warm leads. The biggest unknown is the live-reading conversion rate, which P1 will measure within two weeks.

---

## 8. Roadmap

| When | Work | Live risk |
|---|---|---|
| **Week 1** | P1 instrumentation; segment view (read-only); investigate `thank_you_failed` and `whatsapp_status_failed` codes; owner decisions (section 12); submit templates for approval (preference message, paid follow-up, Dhanteras) | Low (logging only) |
| **Week 2** | P2 paid follow-up live for new second-question askers; P3 price card and payment links for agents; turn on the P8 intake reminder | Medium (changes the repeat-lead reply) |
| **Week 2–3** | P4 preference message to 500 Hot leads → measure → expand to all Hot, then Warm; Dhanteras / Diwali offer to opted-in money and career segments | Medium (first marketing sends; watch quality rating) |
| **Week 3–6** | P5 report journeys (after the order desk); P6 crystal journeys through cam-remarketing; P9 CAPI and custom audiences | Medium |
| **Month 2–3** | 2027 Yearly Horoscope December push; birthday programme; P10 check-in and testimonials; review subscription test (P11) | Low–medium |

**Stop rules for every marketing cohort:** pause automatically if the opt-out / "Aur message nahi" rate exceeds about 3%, if the quality rating drops from Green, or if 131049 (per-user marketing limit) errors spike. Expand only when the previous cohort is clean.

---

## 9. Data and code changes required

All schema changes are pasted manually into the Supabase SQL Editor (the service key cannot run DDL).

**Chatbot backend (this repo):**
- `lib/whatsappIncomingHandler.js`: record button replies and post-reading replies as events (P1); route opt-out keywords before any reading or repeat logic; route payment-related replies so they never trigger a free reading.
- `lib/whatsappIncomingHandler.js` / repeat path: replace the `already_asked_question` dead end with the paid-follow-up offer (P2), behind an env flag.
- Store `ctwa_clid` / referral `source_id` on the lead from the inbound webhook (new nullable columns).
- New nullable lead columns or a `marketing_contacts` table in the remarketing database: `marketing_consent_at`, `consent_source`, `opted_out_at`, `concern_subtype`, `intent_level`, `product_affinity`, `engagement_score`.
- A Razorpay webhook endpoint for paid follow-up questions that queues the reading through the existing pipeline.
- **Unchanged:** `lib/scoring*.js`, rate limiting, and the existing reading flow and templates.

**Remarketing service (cam-remarketing):** consume the new events through `/api/marketing-feed`; own the segments, journeys, caps and the purchase join.

**Report service (the-hope-tarot-services):** order desk (Phase A), then expose paid orders by phone to the purchase join.

---

## 10. Guardrails and compliance

- **Marketing permission.** Historical leads have no recorded marketing opt-in (`consent` is hard-coded true). Meta's policy expects opt-in per message category, and blocks and reports lower the quality rating and messaging limits. The P4 preference message is the opt-in step for the back catalog. Add an explicit opt-in line to both intake paths now.
- **DPDP Act.** The DPDP Rules were notified on 13 Nov 2025. Consent and notice obligations (Rule 3 and others) apply from **13 May 2027**, and consent-manager registration from 13 Nov 2026. Building proper consent records now avoids a rebuild later. Data minimisation: the marketing feed already excludes question text, date of birth and readings, so keep it that way.
- **Minors.** Exclude anyone under 18 from all marketing.
- **Health and pregnancy.** The Drugs and Magic Remedies (Objectionable Advertisements) Act, 1954 prohibits advertising charms or "magic remedies" as curing or preventing disease. Never market crystals, rituals or readings as affecting health, fertility or disease. Pregnancy leads get only a gentle, agent-led reading offer.
- **Vulnerable users.** Reconciliation, affair and divorce questions often come from distressed people. Use no countdowns, no "only today" pressure, and no outcome guarantees.
- **Frequency.** Follow the remarketing plan's caps (at least 48 hours between promotional sends, at most 3 in 7 days, 30-day rest after an unanswered sequence). Meta also applies an undisclosed per-user marketing limit (error 131049); wait at least 24 hours before retrying.
- **Number strategy.** Consider a separate WhatsApp number for Crystals And More marketing so a quality hit never throttles reading delivery (implementation plan Part F #2).
- **MM API.** Meta's Marketing Messages API (generally available since Feb 2026) claims up to 9% higher delivery for high-engagement marketing sends. Ask AiSensy whether it supports it, and A/B test before relying on the claim.

---

## 11. Measurement

**Per play, per cohort:** sent · delivered · read · tapped / clicked · checkout started · paid · revenue · message cost · revenue ÷ cost · opt-out rate · block / quality signals.

**Headline business metrics:**
- **Revenue per lead (RPL)**, by concern, by source ad, by lead month
- **Lead → customer conversion** within 30 and 90 days
- **Customer repeat rate.** Astrotalk's store reports a 24% repeat rate as a reference point.
- **Ad cost per paying customer** (after P9)

**Weekly review:** a short report from the remarketing database (or a Supabase view) showing these numbers per play. Turn off anything with revenue ÷ cost below 1 after two clean cohorts.

---

## 12. Decisions needed from the owner

1. Price of the paid follow-up question (₹99 / ₹149) and the live-reading price card.
2. Agent capacity for live readings per day, which caps how hard P3 can be pushed.
3. Approval of the preference message wording and buttons (P4), and whether its "Talk to expert" option is offered when agents are offline.
4. Which reports to push first, given fulfilment is manual (recommended: Career, Couple Kundli; Yearly Horoscope once its prompt exists).
5. Whether to store raw post-reading reply text or only an intent label.
6. Same WhatsApp number or a separate one for crystal marketing.
7. Budget for the back-catalog pass (about ₹8,000 in Meta fees plus the AiSensy markup) and for template approvals.
8. Whether to attempt Karwa Chauth (29 Oct) or start with Dhanteras / Diwali.

---

## 13. Sources

**Internal (22 Oct 2026):** live Supabase aggregates (`leads`, `chat_events`, `wa_direct_sessions`); `reference/REMARKETING_SERVICE_PROJECT_PLAN.md`; `reference/REMARKETING_IMPLEMENTATION_PLAN.md`; `the-hope-tarot-services/backend/lib/report-catalog.json`; `the-hope-tarot-services/PENDING-PLAN-2026-10-21.md`; `lib/readingSuggestion.js`; `lib/whatsappIncomingHandler.js`.

**External:**
- WhatsApp API pricing in India (marketing about ₹0.86, utility about ₹0.115, free service window, GST): [baat.ai](https://baat.ai/blog/whatsapp-api-pricing-india), [Monty Mobile](https://montymobile.com/blogs/whatsapp-business-api-pricing-in-india-inr-rates-gst-and-the-2026-currency-migration-deadline), [Hyperleap calculator](https://hyperleap.ai/whatsapp-pricing-calculator-india). Third-party; confirm against Meta's rate card.
- Per-user marketing limits and error 131049: [Meta developer docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/per-user-limits/), [YCloud](https://www.ycloud.com/blog/what-is-meta-frequency-capping)
- Opt-in and quality rating: [Meta: getting opt-in](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in), [Rasayel policy summary](https://learn.rasayel.io/en/books/whatsapp/whatsapp-business/whatsapp-business-messaging-policy)
- Marketing Messages API: [Meta overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/overview), [8x8](https://cpaas.8x8.com/en/blog/whatsapp-mm-lite-vs-cloud-api-the-future-of-smarter-messaging/)
- DPDP Rules 2025 timeline: [Mondaq](https://www.mondaq.com/india/data-protection/1708164/digital-personal-data-protection-rules-2025-notified), [EY](https://www.ey.com/content/dam/ey-unified-site/ey-com/en-in/pdf/2025/11/dpdp-act-and-rules.pdf), [Hogan Lovells](https://www.hlc.com/en/publications/indias-digital-personal-data-protection-act-2023-brought-into-force-)
- Drugs and Magic Remedies Act: [India Code](https://www.indiacode.nic.in/handle/123456789/1412), [Medical Dialogues (ASCI 2024–25)](https://medicaldialogues.in/news/industry/pharma/asci-flags-233-health-ads-for-dmr-act-violation-reports-to-ayush-ministry-149226)
- India WhatsApp D2C benchmarks (broadcast vs automated CTR): [GoKwik via MediaNews4U](https://www.medianews4u.com/eight-in-ten-whatsapp-orders-placed-during-indias-festive-season-last-year-came-from-new-customers-gokwik-data/)
- Astrology market reference: [Outlook Business (Astrotalk FY25)](https://www.outlookbusiness.com/technology/astrotalk-reports-85-revenue-growth-in-fy25-as-tier-i-cities-boost-platform-activity), [Entrackr (Astrotalk store ₹140 Cr, 24% repeat)](https://entrackr.com/news/astrotalks-e-commerce-vertical-posts-rs-140-cr-revenue-in-2025-hits-rs-200-cr-arr-11004745), [Inc42 (faith commerce, trust gap)](https://inc42.com/features/the-next-frontier-for-faith-commerce/)
- Click-to-WhatsApp Conversions API: [AiSensy wiki](https://wiki.aisensy.com/en/articles/11502783-how-to-use-meta-conversions-api-capi-in-click-to-whatsapp-ads), [360dialog](https://docs.360dialog.com/docs/whatsapp-marketing/conversions-api-capi), [Interakt](https://www.interakt.shop/resource-center/conversions-api)
- WhatsApp in-chat payments via Razorpay: [Razorpay docs](https://razorpay.com/docs/payments/whatsapp.md), [Meta payments docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/payments/payments-in/pg)
- Lead re-engagement / RFM practice: [CampaignHQ](https://blog.campaignhq.co/?p=4309), [RevBoss](https://revboss.com/blog/database-re-engagement-wake-up-old-leads)
- Festival dates 2026: [SmartPuja (Karwa Chauth)](https://www.smartpuja.com/blog/karwa-chauth/), [HappyFares (Dhanteras, Diwali)](https://happyfares.in/blog/?p=12763)
