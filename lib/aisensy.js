// lib/aisensy.js
//
// AiSensy API-campaign client. Sends a pre-approved WhatsApp template via the
// Campaign API Key, auto-creating/tagging the contact. This alone is enough for
// outbound delivery — agent routing/restrictions are configured in the AiSensy
// dashboard, not here (see aisensy-integration-guide.md §4).
import { digitsOnly, maskPhone } from './phone.js';
import { stripReadingGreeting } from './readingText.js';
import { routingTags } from './concernTags.js';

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
  campaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY || 'reading_ready_v7',
  media = null, // { url, filename } for an image/media-header template
  buttons = null, // Meta-style button components, e.g. a dynamic URL suffix
  beforeSend,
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

  // Image/media-header template: AiSensy's Campaign API carries the per-send
  // header media, but the exact field name varies by account/API version. Send
  // the documented `media: { url, filename }` object PLUS the common string
  // alternates. AiSensy ignores keys it does not use, so whichever one this
  // account expects will render the image. A text template simply omits all of it.
  if (media && media.url) {
    const mUrl = String(media.url);
    const mName = String(media.filename || 'image');
    body.media = { url: mUrl, filename: mName };
    body.mediaUrl = mUrl;   // alternate: some accounts expect a top-level string
    body.media_url = mUrl;  // alternate: snake_case variant
  }

  // Dynamic URL button (paid follow-up "Pay now"): passed through in the
  // Meta component shape AiSensy's Campaign API forwards. Omitted otherwise.
  if (Array.isArray(buttons) && buttons.length) body.buttons = buttons;

  // A human may take over while a reading is being generated. Let callers
  // perform one final, fail-closed state check at the last possible point before
  // the external campaign request. This narrows the webhook/send race to the
  // network call itself; a rejected guard never consumes a template send.
  if (typeof beforeSend === 'function') {
    try {
      if (!(await beforeSend())) {
        console.warn(`[aisensy] send cancelled by guard campaign=${campaign} dest=${maskPhone(destination)}`);
        return { ok: false, error: 'send_cancelled_by_guard', dest: destination };
      }
    } catch (error) {
      console.error(`[aisensy] send guard failed campaign=${campaign} reason=${error?.message || error}`);
      return { ok: false, error: 'send_guard_failed', dest: destination };
    }
  }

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

// Thank-you templates that carry the queue number as {{1}}. Newer ones
// (thank_you_reply_v2) have no variables at all.
const QUEUE_THANK_YOU_CAMPAIGNS = new Set(['thank_you_reply_v1']);

/**
 * Immediate thank-you — sent right after the visitor submits (their web form +
 * wa.me message). thank_you_reply_v1 has 1 variable ({{1}} queue number);
 * thank_you_reply_v2 has none. The body is baked into the template, so `name`
 * is only the AiSensy contact display name (userName).
 */
export async function sendThankYouTemplate({ phone, name, queueNo, starRating, concern, beforeSend }) {
  const queueVar = waVar(queueNo, 12) || '—';
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_THANK_YOU || 'thank_you_reply_v1';
  return sendWhatsAppTemplate({
    phone,
    name,
    campaign,
    params: QUEUE_THANK_YOU_CAMPAIGNS.has(campaign) ? [queueVar] : [],
    tags: routingTags({ starRating, concern }),
    attributes: { queue_no: queueVar },
    beforeSend,
  });
}

/**
 * Accepts only a public YouTube video URL for reading_ready_v7/v8 {{5}}.
 * Rejecting placeholders and channel/playlist pages prevents a successfully
 * accepted WhatsApp campaign from delivering a broken monthly-horoscope link.
 */
export function normalizeYouTubeVideoUrl(value) {
  const raw = waVar(value, 500);
  if (!raw || /video_id/i.test(raw) || /[\[\]{}]/.test(raw)) return '';

  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:') return '';

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let videoId = '';
  if (host === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0] || '';
  } else if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (url.pathname === '/watch') {
      videoId = url.searchParams.get('v') || '';
    } else {
      const match = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/);
      videoId = match ? match[1] : '';
    }
  }

  return /^[A-Za-z0-9_-]{11}$/.test(videoId) ? raw : '';
}

/**
 * already_asked_question is ON. Set ALREADY_ASKED_PAUSED=true in Vercel and
 * redeploy to pause it on both the website and WhatsApp repeat paths.
 */
export function alreadyAskedEnabled() {
  return String(process.env.ALREADY_ASKED_PAUSED || '').toLowerCase() !== 'true';
}

/** Static one-free-question reminder for a completed/repeat lead. */
export async function sendAlreadyAskedTemplate({ phone, name, beforeSend }) {
  if (!alreadyAskedEnabled()) return { ok: false, error: 'already_asked_paused' };
  return sendWhatsAppTemplate({
    phone,
    name,
    campaign: process.env.AISENSY_CAMPAIGN_NAME_ALREADY_ASKED || 'already_asked_question',
    params: [],
    tags: [],
    attributes: {},
    beforeSend,
  });
}

/**
 * Message 2 - the full reading plus monthly YouTube link, delivered inside
 * WhatsApp. Params map
 * to reading_ready_v7/v8: {{1}} first name/Dear, {{2}} question, {{3}} cards,
 * {{4}} reading, {{5}} current monthly-horoscope YouTube URL. Used for BOTH
 * website and direct-WhatsApp leads.
 *
 * v8 owns the "Hi {{1}}" greeting. The generated reading must therefore contain
 * no second greeting or repeated name. Old queued readings are cleaned again
 * here at the final outbound boundary before they can reach the new template.
 */
export function readingRecipientName(name) {
  const clean = waVar(name, 100);
  const firstName = clean.split(/\s+/)[0] || '';
  if (!firstName || /^(?:dear|there|unknown|customer|user|null|undefined|n\/a|-+)$/i.test(firstName)) {
    return 'Dear';
  }
  return firstName;
}

export async function sendReadingTemplate({
  phone, name, question, cardSummary, cards, readingText, starRating, concern,
  monthlyHoroscopeUrl = process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL,
  beforeSend,
}) {
  const nameVar     = readingRecipientName(name);
  // The template ({{3}}) lists the cards; the free reading also walks through
  // them, one paragraph per card.
  const cardsVar    = waVar(cardSummary || buildCardSummary(cards), 300) || 'Your three cards';
  // WhatsApp rejects newlines inside a template variable, so the reading's
  // paragraphs (and any old " ||| " separator) are flattened to one line.
  const baseReading = readingText
    || 'Your detailed reading is ready - our team will share the full guidance with you shortly.';
  const cleanReading = stripReadingGreeting(baseReading, { name });
  const readingVar  = waVar(cleanReading.replace(/\s*\|\|\|\s*/g, ' '), 1500)
    || 'Your detailed reading is ready - our team will share the full guidance with you shortly.';
  let campaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY || 'reading_ready_v7';
  const horoscopeVar = normalizeYouTubeVideoUrl(monthlyHoroscopeUrl);
  // WhatsApp caps the filled template body (fixed text + variables) at 1024
  // characters; a longer message is accepted by AiSensy but never delivered.
  // reading_ready_v13's fixed text is 130 characters. The reading is never cut,
  // so the echoed question gives way instead.
  const varsBudget  = Number(process.env.READING_TEMPLATE_VARS_MAX_CHARS) || (1024 - 130 - 14);
  const questionRoom = varsBudget - nameVar.length - cardsVar.length - readingVar.length - (horoscopeVar || '').length;
  const questionMax = Math.max(40, Math.min(300, questionRoom));
  const fullQuestion = waVar(question, 300);
  const questionVar = (fullQuestion.length > questionMax
    ? `${fullQuestion.slice(0, questionMax - 3).trim()}...`
    : fullQuestion) || 'Your tarot reading';
  const params = [nameVar, questionVar, cardsVar, readingVar];

  // v7, v8, v10, v11 and v13 share the same five-variable contract: {{1}} name,
  // {{2}} question, {{3}} cards, {{4}} reading, {{5}} monthly-horoscope URL.
  // The monthly video URL is mandatory for these.
  const FIVE_VAR_READING_CAMPAIGNS = new Set(['reading_ready_v7', 'reading_ready_v8', 'reading_ready_v10', 'reading_ready_v11', 'reading_ready_v13']);
  if (FIVE_VAR_READING_CAMPAIGNS.has(campaign)) {
    const requestedCampaign = campaign;
    if (!horoscopeVar) {
      // Do not interrupt live readings while the five-variable template is being configured. v5 is the
      // known-live four-variable campaign and remains the safe transition path.
      campaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK || 'reading_ready_v5';
      console.warn(`[aisensy] ${requestedCampaign} monthly YouTube URL is not configured - using fallback campaign=${campaign}`);
    } else {
      params.push(horoscopeVar);
    }
  }

  return sendWhatsAppTemplate({
    phone,
    name,
    campaign,
    params,
    tags: routingTags({ starRating, concern }),
    attributes: {
      star_rating: String(starRating || ''),
      concern: '',
      question: questionVar,
      cards: cardsVar,
    },
    beforeSend,
  });
}
