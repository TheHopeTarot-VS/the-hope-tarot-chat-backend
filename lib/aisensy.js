// lib/aisensy.js
//
// AiSensy API-campaign client. Sends a pre-approved WhatsApp template via the
// Campaign API Key, auto-creating/tagging the contact. This alone is enough for
// outbound delivery — agent routing/restrictions are configured in the AiSensy
// dashboard, not here (see aisensy-integration-guide.md §4).
import { digitsOnly, maskPhone } from './phone.js';
import { applyIstGreeting } from './readingGreeting.js';

const ENDPOINT = process.env.AISENSY_ENDPOINT
  || 'https://backend.aisensy.com/campaign/t1/api/v2';

/**
 * Builds the AiSensy destination from whatever shape the form captured.
 *
 * Learned the hard way: AiSensy's campaign API answers 200 "success" for ANY
 * destination — including numbers that cannot exist — and delivery then fails
 * silently at Meta. So every malformed number we can catch HERE is the
 * difference between a visible 'failed' status and a customer who quietly
 * never receives anything.
 *
 * Indian mobiles are 10 digits starting 6-9. Handled shapes:
 *   '9064639436'      → 919064639436
 *   '09064639436'     → 919064639436   (leading trunk zero)
 *   '+91 90646 39436' → 919064639436
 *   '919064639436'    → 919064639436
 * Anything 11+ digits that is not an Indian shape passes through untouched
 * (foreign numbers); anything unmappable returns null.
 */
export function toDestination(phone) {
  const d = digitsOnly(phone);
  if (d.length === 10) return /^[6-9]/.test(d) ? `91${d}` : null;
  if (d.length === 11 && d.startsWith('0')) {
    const t = d.slice(1);
    return /^[6-9]/.test(t) ? `91${t}` : null;
  }
  if (d.length === 12 && d.startsWith('91')) {
    return /^[6-9]/.test(d.slice(2)) ? d : null;
  }
  if (d.length >= 11) return d; // non-Indian formats: send as given
  return null;
}

/**
 * Send a template message via AiSensy API campaign.
 * @param {Object} p
 * @param {string} p.phone       - E.164 without '+', e.g. '9198XXXXXXXX'
 * @param {string} p.name        - user display name (used by AiSensy as userName)
 * @param {string[]} p.params    - ordered template variable values ({{1}}, {{2}}, …)
 * @param {string[]} p.tags      - AiSensy tags to apply on the contact (must exist in project)
 * @param {Object} [p.attributes]
 * @param {string} [p.campaign]  - override campaign name if needed
 */
export async function sendWhatsAppTemplate({
  phone,
  name,
  params = [],
  tags = [],
  attributes = {},
  campaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY || 'reading_ready_v4'
}) {
  // No key configured yet (dashboard setup pending) → skip the network call
  // rather than fire a guaranteed-failing request.
  if (!process.env.AISENSY_CAMPAIGN_API_KEY) {
    console.error('[aisensy] AISENSY_CAMPAIGN_API_KEY is not set — skipping send');
    return { ok: false, error: 'aisensy_not_configured' };
  }
  if (!campaign) {
    console.error('[aisensy] campaign name env var is empty — skipping send');
    return { ok: false, error: 'campaign_name_not_configured' };
  }

  const destination = toDestination(phone);
  if (!destination) {
    console.error(`[aisensy] invalid phone (${maskPhone(phone)}) — not a deliverable mobile number, skipping send`);
    return { ok: false, error: 'invalid_phone' };
  }

  const body = {
    apiKey: process.env.AISENSY_CAMPAIGN_API_KEY,
    campaignName: campaign,
    destination,
    userName: name || 'Seeker',
    source: 'thehopetarot-backend',
    templateParams: params.map(String),
    tags,
    attributes
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    clearTimeout(timer);
    const data = await res.json().catch(() => ({}));

    // AiSensy can answer HTTP 200 with a failure in the body — treat that as a
    // failure too, not just non-2xx statuses.
    const bodyFailed = data && (
      data.success === false || data.success === 'false' ||
      data.status === 'error' || data.errorMessage
    );

    if (!res.ok || bodyFailed) {
      // Safe to log: status + AiSensy's own message. Never logs the API key.
      const msg = String(data?.message || data?.errorMessage || '').slice(0, 200);
      console.error(
        `[aisensy] send failed campaign=${campaign} dest=${maskPhone(destination)} httpStatus=${res.status} message=${msg}`
      );
      return { ok: false, status: res.status, error: msg || `http_${res.status}`, dest: destination, raw: data };
    }

    // NOTE: ok here means AiSensy ACCEPTED the request. It does not confirm
    // WhatsApp delivery — the campaign API has no delivery feedback; that needs
    // an AiSensy webhook (Project API key). Log the destination so a "sent but
    // never arrived" report can be traced from the logs alone.
    // Log AiSensy's FULL response body (not sensitive — no API key in it) so a
    // "accepted but never delivered" case can be diagnosed from the logs: it may
    // reveal a low-balance note, a queue id, or that "success" carries no real
    // delivery guarantee.
    console.log(`[aisensy] accepted campaign=${campaign} dest=${maskPhone(destination)} httpStatus=${res.status} raw=${JSON.stringify(data).slice(0, 400)}`);
    // AiSensy returns the queued message id as `submitted_message_id` (not
    // `messageId`). Capture it so whatsapp_msg_id in the DB is the real id you
    // can look up in the AiSensy dashboard to see the delivered/failed status.
    const msgId = data?.submitted_message_id || data?.messageId || null;
    return { ok: true, status: res.status, msgId, dest: destination, raw: data };
  } catch (err) {
    clearTimeout(timer);
    const reason = err.name === 'AbortError' ? 'timeout' : err.message;
    console.error(`[aisensy] send error campaign=${campaign} reason=${reason}`);
    return { ok: false, error: reason };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared message builders — used by api/chat.js (confirmation) and
// api/dispatch-readings.js (reading). WhatsApp template variables must be a
// SINGLE line (no newlines/tabs) and NON-EMPTY (empty values are rejected), so
// every value is flattened and every builder applies a fallback.
// ─────────────────────────────────────────────────────────────────────────────

/** Flattens a value into a WhatsApp-safe template variable. '' means "empty". */
export function waVar(value, maxLen = 1000) {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

/** Builds a "1. X, 2. Y, 3. Z" line from the drawn cards. */
export function buildCardSummary(cards = []) {
  if (!Array.isArray(cards) || cards.length === 0) return '';
  return cards
    .filter(Boolean)
    .map((c, i) => `${i + 1}. ${c}`)
    .join(', ');
}

/**
 * Message 1 — instant confirmation / heads-up. Echoes the submitted details and
 * creates + tags the contact. Params map to lead_confirmation_v1:
 * {{1}} name · {{2}} phone · {{3}} city · {{4}} question.
 */
export async function sendConfirmationTemplate({
  phone, name, city, question,
  starRating, leadScore, leadStatus, source, concern,
}) {
  const nameVar     = waVar(name, 60) || 'Seeker';
  const phoneVar    = waVar(phone, 32) || 'Not provided';
  const cityVar     = waVar(city, 80) || 'Not provided';
  const questionVar = waVar(question, 300) || 'Your One Free Question';

  // The number and ORDER of params must match the approved template exactly, or
  // AiSensy rejects the send with 400 "Template params does not match the
  // campaign". Editing the template (e.g. dropping the Phone row) changes that
  // count, so the mapping is configurable via AISENSY_CONFIRMATION_PARAMS —
  // a comma-separated list of field names, e.g. "name,city,question" for a
  // 3-variable template. No redeploy needed to re-align.
  const fields = { name: nameVar, phone: phoneVar, city: cityVar, question: questionVar };
  const spec = String(process.env.AISENSY_CONFIRMATION_PARAMS || 'name,phone,city,question')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // Unknown field names fall back to '-' rather than '' (empty values are rejected).
  const params = spec.map((key) => fields[key] || '-');

  return sendWhatsAppTemplate({
    phone,
    name,
    campaign: process.env.AISENSY_CAMPAIGN_NAME_CONFIRMATION,
    params,
    tags: starRating ? [`${starRating}-star`] : [],
    attributes: {
      lead_score: String(leadScore ?? ''),
      lead_status: leadStatus || '',
      star_rating: String(starRating || ''),
      source_page: source || '',
      concern: concern || '',
      city: cityVar,
      question: questionVar,
    },
  });
}

/**
 * Immediate thank-you / queue confirmation — sent right after the visitor
 * submits (their web form + wa.me message). Maps to thank_you_reply_v1
 * (1 variable): {{1}} queue number. The body/greeting is baked into the
 * template, so `name` is only the AiSensy contact display name (userName).
 */
export async function sendThankYouTemplate({ phone, name, queueNo, starRating }) {
  const queueVar = waVar(queueNo, 12) || '—';
  return sendWhatsAppTemplate({
    phone,
    name,
    campaign: process.env.AISENSY_CAMPAIGN_NAME_THANK_YOU || 'thank_you_reply_v1',
    params: [queueVar],
    tags: starRating ? [`${starRating}-star`] : [],
    attributes: { queue_no: queueVar },
  });
}

/** Static one-free-question reminder for a completed/repeat lead. */
export async function sendAlreadyAskedTemplate({ phone, name }) {
  return sendWhatsAppTemplate({
    phone,
    name,
    campaign: process.env.AISENSY_CAMPAIGN_NAME_ALREADY_ASKED || 'already_asked_question',
    params: [],
    tags: [],
    attributes: {},
  });
}

/**
 * Message 2 — the full reading, delivered inside WhatsApp (no link). Params map
 * to reading_ready_v4 (3 variables): {{1}} question · {{2}} cards · {{3}} reading.
 * v4 replaced v3 — SAME three variables, updated body copy — so only the campaign
 * NAME changes. It is read from AISENSY_CAMPAIGN_NAME_READING_READY (set that env
 * var to reading_ready_v4 in Vercel); the default below is the fallback. Used for
 * BOTH website and direct-WhatsApp leads.
 * The greeting/name is baked into the template body now, so `name` is passed to
 * AiSensy only as the contact display name (userName), NOT as a template param.
 * The reading's " ||| " part separators are flattened so it lands as one block.
 */
export async function sendReadingTemplate({
  phone, name, question, cardSummary, cards, readingText, starRating,
}) {
  const questionVar = waVar(question, 300) || 'Your tarot reading';
  const cardsVar    = waVar(cardSummary || buildCardSummary(cards), 300) || 'Your three cards';
  // The reading is written as 2 paragraphs separated by " ||| ". WhatsApp
  // REJECTS newlines inside a template variable, so they are joined with a
  // single space and arrive as one flowing block.
  // Apply the greeting here, at the final outbound boundary, rather than only
  // when Claude generates the text. A queued reading may be generated before
  // noon and sent after noon; the customer should see the greeting for the
  // actual send time in India.
  const baseReading = readingText
    || 'Your detailed reading is ready - our team will share the full guidance with you shortly.';
  const greetedReading = applyIstGreeting(baseReading, { name });
  const readingVar  = waVar(greetedReading.replace(/\s*\|\|\|\s*/g, ' '), 1500)
    || 'Your detailed reading is ready - our team will share the full guidance with you shortly.';

  return sendWhatsAppTemplate({
    phone,
    name,
    campaign: process.env.AISENSY_CAMPAIGN_NAME_READING_READY || 'reading_ready_v4',
    params: [questionVar, cardsVar, readingVar],
    tags: starRating ? [`${starRating}-star`] : [],
    attributes: {
      star_rating: String(starRating || ''),
      concern: '',
      question: questionVar,
      cards: cardsVar,
    },
  });
}
