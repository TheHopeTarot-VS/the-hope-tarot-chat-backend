# AiSensy Project Webhook: Setup and Implementation Plan

**Prepared:** 2026-08-17
**Scope:** direct WhatsApp messages, delivery-status visibility, and human handoff
**Website boundary:** the Shopify form, `/api/chat` request contract, Supabase website writes, card-selection UI, and existing website-to-WhatsApp behavior are unchanged.

## 1. Validated facts

The implementation was checked against AiSensy's current official Project API documentation before code changes were made.

- Webhook notifications are HTTP `POST` JSON requests.
- AiSensy expects a `2xx` response within five seconds and recommends acknowledging within 500–1000 ms.
- Delivery is at least once; repeated and out-of-order notifications are possible.
- The notification envelope contains `id`, `topic`, `delivery_attempt`, `project_id`, and `data`.
- `message.sender.user` exists and is specifically triggered when a user sends a message to the business.
- `message.created` is broader: it also fires for assistant, agent, API, and broadcast messages. It must not independently trigger an automated customer response.
- The official Message object uses `phone_number`, `sender`, `message_content.text`, `status`, `campaign.name`, `submitted_message_id`, and `messageId`.
- Official webhook authentication uses `X-AiSensy-Signature`, an HMAC-SHA256 signature of the raw body using the Custom App shared secret.

Official references:

- [AiSensy Project Webhook](https://aisensy.stoplight.io/docs/project-api/56ea5a8f1cc9a-project-webhook)
- [AiSensy Message schema](https://aisensy.stoplight.io/docs/project-api/b0a159f38c6ab-message)

## 2. Selected topics and responsibilities

| Topic | Implementation responsibility |
| --- | --- |
| `message.sender.user` | The only authoritative trigger for incoming-user automation. Extract phone and text, then run the website-match or direct-contact workflow. |
| `message.created` | Observability only. User-sender events are ignored here to prevent duplicate processing; agent/API/system message creation may be recorded. |
| `message.status.updated` | Record `SENT`, `DELIVERED`, `READ`, and `FAILED`, including campaign and failure details. Reconcile a failed reading or thank-you with the lead record. |
| `contact.chat.intervened` | Mark the number as human-controlled and suppress subsequent backend automation while the agent is intervening. |
| `contact.chat.closed` | Record that the agent closed the intervention and release the human-control suppression. |

These topics report actions. `contact.chat.intervened` does **not** make an agent intervene automatically; the agent still intervenes from AiSensy's inbox unless a separate supported handoff action is configured in AiSensy.

## 3. Authentication setup

### Transitional setup already created

- Vercel variable: `WHATSAPP_INBOUND_SECRET`
- Callback: `https://api.thehopetarot.in/api/whatsapp-incoming?token=<private value>`

The backend continues accepting this URL so the current setup is not interrupted.

### Preferred official setup

1. In AiSensy, create or open the Custom App associated with the webhook.
2. Copy its **Shared Secret**. This is not the Campaign API key and not the random URL token.
3. Add it in Vercel as `AISENSY_WEBHOOK_SHARED_SECRET` for Production.
4. Optionally add the project id as `AISENSY_PROJECT_ID`.
5. After a successful signed test, change the callback to the clean endpoint:

   `https://api.thehopetarot.in/api/whatsapp-incoming`

6. Redeploy Production after changing Vercel environment variables.

Both methods are supported during transition. The endpoint fails closed when neither method authenticates.

## 4. Runtime workflows

### Website-originated user

```text
Shopify form -> POST /api/chat -> existing website lead and reading schedule
     -> user sends the pre-filled WhatsApp message
     -> message.sender.user
     -> match latest lead by phone
     -> send thank_you_reply_v1 once
     -> existing dispatcher sends reading_ready_v4
```

The webhook does not change `/api/chat`, the form payload, card selection, lead creation, or the dispatcher.

### New direct WhatsApp user

```text
User messages business directly
     -> AiSensy welcome/intake asks for Name + DOB + one question
     -> message.sender.user
     -> no existing lead found
     -> accumulate and parse Name + DOB + question
     -> apply the same safety screen used by the website
     -> draw three distinct cards from the 77-card, Death-free deck
     -> create source=wa_direct lead
     -> send thank_you_reply_v1 once
     -> schedule reading inside the existing 15–30 minute/quiet-hours rules
     -> existing dispatcher generates with the configured LLM and sends reading_ready_v4
     -> agent may intervene in AiSensy
```

The AiSensy welcome/intake message must ask the user to provide all three required values. The backend waits without sending templates until Name, valid DOB, and question have been collected.

### Existing/completed lead messaging directly

```text
message.sender.user
     -> completed lead found by phone
     -> if agent is already intervening: backend sends nothing
     -> otherwise send already_asked_question once
     -> record result
     -> agent intervenes manually in AiSensy
```

A repeat website redirect is excluded because `/api/chat` already starts that template; this prevents the same `already_asked_question` message from being sent twice.

## 5. Reliability controls

- `wa_webhook_events.notification_id` provides durable idempotency for AiSensy retries.
- `message.created` cannot re-enter the inbound-user path.
- AiSensy message ids provide a second per-conversation duplicate guard.
- The raw request is used for constant-time HMAC verification.
- Webhook contents are not written to logs; only notification metadata and masked phone numbers are logged.
- Processing continues through Vercel `waitUntil` after the immediate `200` acknowledgement.
- Human intervention state suppresses automation until `contact.chat.closed` is received.
- Failed campaign delivery is recorded with AiSensy's failure code/reason.
- A failed thank-you is made eligible for the dispatcher's existing fallback attempt.
- A failed reading changes the lead from falsely accepted/sent to `failed` for diagnosis.

## 6. Deployment order

1. Apply `supabase/migrations/20260817_aisensy_project_webhooks.sql` in Supabase.
2. Confirm the existing earlier `wa_direct_sessions` migration is already applied.
3. Configure the five topics against the callback URL.
4. Keep `WHATSAPP_INBOUND_SECRET` active for the first deployment.
5. Deploy the backend.
6. Send one controlled test for each test case below.
7. Configure `AISENSY_WEBHOOK_SHARED_SECRET` and verify signed delivery.
8. Remove the query token from the AiSensy callback only after signed delivery is confirmed.

## 7. Acceptance tests

| Test | Expected result |
| --- | --- |
| `GET /api/whatsapp-incoming` | `200` health response; no workflow runs. |
| POST with no valid token/signature | `401`; no database or WhatsApp action. |
| Signed `message.sender.user` payload | Immediate `200`; exactly one background action. |
| Same notification delivered twice | Second delivery is recorded as duplicate; no second template/lead. |
| Same inbound message under `message.created` | Ignored as a duplicate topic; no response loop. |
| Website lead sends its pre-filled message | One thank-you; existing scheduled reading remains intact. |
| New direct user sends complete details | One direct lead, one thank-you, one scheduled reading. |
| Direct user omits Name/DOB/question | Session remains `awaiting_info`; no reading/template is falsely scheduled. |
| Completed lead messages directly | One `already_asked_question`; later messages do not resend it. |
| Agent intervenes, then user messages | No backend automation while intervened. |
| Agent closes chat | Closed state is recorded; human-control suppression is released. |
| Reading status becomes `FAILED` | Failure event contains campaign/message/reason; lead shows failed delivery. |
| Website form regression | `/api/chat` syntax/contract and Shopify files show no changes from this implementation. |

## 8. Rollback

If inbound behavior is incorrect, disable the AiSensy webhook subscription first. This stops new direct-message automation without changing the website. The database migration is additive and can remain in place. The previous backend deployment can then be restored from Vercel while `/api/chat` and the website continue operating independently.
