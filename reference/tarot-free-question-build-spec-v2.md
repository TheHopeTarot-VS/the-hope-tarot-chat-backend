# Build Spec — "One Free Question" Tarot Chat (The Hope Tarot) — Shopify Modularity Update


## 0. Current state (don't rebuild what already exists)

- **Live page**: https://thehopetarot.in/pages/chat — a Shopify page for "The Hope Tarot" (Dr. Sneha Jain), already has its own hero, nav, and branding built in the theme.
- **Visual/interaction design is already built.** Do not redesign it. This pass is about architecture and content-editability, not aesthetics.
- **Backend is partly built and the backend portion works on its own**; the piece that still needs finishing is the frontend↔backend connection (the on-page widget successfully calling the working backend end‑to‑end) — check CORS config on the backend and confirm the endpoint URLs the frontend calls actually match what's deployed, since that's the most common reason "backend works, frontend doesn't."

## 1. What's new in this pass

1. **Exact final-screen copy**, replacing whatever placeholder confirmation text exists:
   > "Thank you for your question, you will get your personalized answer on your whatsapp"
2. **A new button at the end of that message**: "Explore Our services" — both the label and the destination link need to be editable later without a developer, so this must be a theme-editor setting, not a hardcoded string/href.
3. **Modularity via the Shopify theme editor**: content that's reasonably going to change (suggested questions, page copy, the new button) should be editable from Shopify admin → Customize, going forward. Anything backend-related (API endpoints, card/reading logic, WhatsApp send logic) must stay out of that editable surface entirely, so a future content edit can never accidentally break the integration.

## 2. User flow (unchanged)

```
[Entry CTA] → [1. Chat intake] → [2. Shuffle] → [3. Pick 3 cards] → [4. Reveal]
→ [5. "Preparing your reading" transition] → [6. Final confirmation — NO reading text shown]
```

Nothing in steps 4–6 ever renders the actual reading — WhatsApp is the only delivery channel.

## 3. Screen-by-screen spec

### Screen 1 — Chat intake
Fields, in order: name, DOB, place of birth, time of birth (optional), phone number, question.
Suggested questions (the tappable quick-reply chips that populate the question field) should come from **theme-editor-defined blocks**, not a hardcoded array in the JS — see §4 for the schema. This is the main piece of "content someone will want to tweak often" from the original ask.
After the question field, keep the existing review/confirm bubble ("Here's what I've got… Correct?") before advancing — it's the cheapest catch for a typo'd phone number.

### Screen 2 — Shuffle / Screen 3 — Selection / Screen 4 — Reveal
Unchanged — these already exist in the live build. Just confirm they're wired to actually call `/api/lead` and `/api/reading` at the right points rather than only simulating success client-side.

### Screen 5 — Transition
"Your reading is being prepared and will arrive on WhatsApp shortly" (or whatever variant already exists) while the backend calls resolve: create lead → generate reading → send via WhatsApp.

### Screen 6 — Final confirmation (the part that's changing)
Renders, from theme-editor settings, not hardcoded text:
- **Message** (default): "Thank you for your question, you will get your personalized answer on your whatsapp"
- **Button** (default label "Explore Our services", default link `https://thehopetarot.in/pages/services`) — rendered as a standard link/button styled to match the existing page, opening in the same tab unless you'd rather it open in a new one.

No reading text, no back-button into the flow. This is the end state.

## 4. Shopify theme-editor modularity — architecture

The cleanest way to get "edit content later without touching backend logic" is to build the widget as a **Shopify section** with a `{% schema %}` block, and have the section pass its settings into the JS widget as a small JSON config at page-load — the JS never reads content from its own hardcoded strings, only from this config.

**Two layers, kept strictly separate:**

- **Content layer — lives in the section schema, safe for the theme editor:**
  - Suggested questions → a repeatable **block type** (e.g. `suggested_question`, one `text` setting each), so questions can be added/removed/reordered without code.
  - Page copy — headline, subheadline, any intro/disclaimer text already on the page.
  - Final-screen message → `text` or `textarea` setting, default the exact copy from §3.
  - Services button → two settings: `services_button_text` (text), `services_button_link` (`url` type) — Shopify's `url` setting type gives a native link picker in the editor, so it can point at any page/product without hand-typing a URL.

- **Logic layer — stays in code, never exposed as a schema setting:**
  - Backend base URL / API endpoint paths — hardcode as a constant in the JS asset, not a theme setting, so a merchant editing content in Customize can't accidentally point the widget at a broken URL.
  - Card deck data, spread-position meanings, the LLM prompt template, WhatsApp send logic, phone validation/rate-limiting rules.
  - Any credential or key — never belongs in a Liquid section setting; those render into page source and are not a secrets store.

**Example schema** (trim to whatever fields your actual section already has, keep the pattern, and adjust it accordingly):

```json
{% schema %}
{
  "name": "Tarot Chat — One Free Question",
  "settings": [
    { "type": "text", "id": "headline", "label": "Headline", "default": "Your question, answered" },
    { "type": "textarea", "id": "thank_you_message", "label": "Final confirmation message",
      "default": "Thank you for your question, you will get your personalized answer on your whatsapp" },
    { "type": "text", "id": "services_button_text", "label": "Services button label", "default": "Explore Our services" },
    { "type": "url", "id": "services_button_link", "label": "Services button link" }
  ],
  "blocks": [
    {
      "type": "suggested_question",
      "name": "Suggested question",
      "settings": [
        { "type": "text", "id": "question_text", "label": "Question text" }
      ]
    }
  ],
  "max_blocks": 8
}
{% endschema %}
```

**Wiring pattern**: in the section's Liquid, emit a small JSON blob the JS reads on init, e.g.:

```liquid
<script type="application/json" id="tarot-chat-config">
{
  "headline": {{ section.settings.headline | json }},
  "thankYouMessage": {{ section.settings.thank_you_message | json }},
  "servicesButton": {
    "text": {{ section.settings.services_button_text | json }},
    "link": {{ section.settings.services_button_link | json }}
  },
  "suggestedQuestions": [
    {% for block in section.blocks %}
      {% if block.type == 'suggested_question' %}{{ block.settings.question_text | json }},{% endif %}
    {% endfor %}
  ]
}
</script>
```

The widget's JS reads `#tarot-chat-config` once at startup and uses those values wherever it currently has hardcoded strings — that's the whole modularity mechanism. API endpoint constants and card/prompt logic live in the JS file itself, completely separate from this config, so there's no path from "merchant edits a button label" to "integration breaks."

## 5. Data model (unchanged)

```json
{
  "lead": { "lead_id": "uuid", "name": "string", "dob": "YYYY-MM-DD", "birth_place": "string",
            "birth_time": "HH:MM | null", "phone": "+E164 string", "question": "string", "created_at": "iso8601" },
  "cards_selected": [ { "position": "past|present|future", "card_name": "string", "reversed": "boolean" } ],
  "reading": { "reading_id": "uuid", "lead_id": "uuid", "generated_text": "string",
               "generated_at": "iso8601", "delivery_status": "pending|sent|failed" }
}
```

## 6. API contract (Vercel — confirm what's already deployed matches this)

- `POST /api/lead` → `{ lead_id }`
- `POST /api/reading` → `{ reading_id }` (never returns `generated_text` to the client)
- `POST /api/whatsapp/send` (stub) → `{ status: "sent" }`, logs `{ to, message }` instead of calling Meta; leave one clearly-commented block marking where the real Meta WhatsApp Business API call goes in later.

**Since the frontend now runs on `thehopetarot.in` and the backend is a separate Vercel deployment, confirm CORS is configured on all three endpoints to allow the Shopify storefront domain** — this is the single most likely reason "backend works in isolation, frontend doesn't."

## 7. LLM reading-generation prompt (unchanged in design)

Persona should stay consistent with what's already on the live page (Dr. Sneha Jain as the named guide, explicitly framed as an AI assistant giving guidance, not the real person) — keep that same framing in the generated reading's voice. No medical/legal/financial guarantees, no fear-based language on any card drawn.

## 8. Anti-junk-lead checks (unchanged)

Server-side phone validation, one-submission-per-phone-per-24h, the confirm-before-continue step in Screen 1, and leaving room for an OTP step later without re-architecting the phone field now.

## 9. Explicitly out of scope for this pass

- Redesigning the existing visual/interaction design — it's already built; this pass is architecture and content-editability only.
- Real Meta WhatsApp Business API credentials/webhook — stub only.
- Exposing any API endpoint, key, or backend logic as a Shopify theme-editor setting — the content/logic separation in §4 is non-negotiable, not a nice-to-have.
- OTP phone verification, natal-chart computation — same as before, deferred.
