// lib/waDirect.js
//
// DIRECT-CONTACT WhatsApp flow — a person who messages the business number
// WITHOUT ever touching the website.
//
// How it fits the existing system:
//   • AiSensy's native "Welcome Message" (Live Chat Settings) already asks a
//     brand-new contact for Name / DOB / one free question on their FIRST inbound
//     message. We do NOT duplicate that — no template, no send, no backend action
//     on a bare greeting.
//   • When their details arrive we parse them with one LLM call, draw three
//     RANDOM cards, and hand a normal `leads` row to the SAME pipeline the
//     website uses: the dispatcher (pg_cron) generates + sends the reading via
//     reading_ready_v*, and the thank-you goes out via thank_you_reply_v1 with a
//     backend queue number — identical templates to the website flow.
//
// This module runs ONLY for numbers with NO existing website lead (the caller
// checks that first) and it deliberately ignores the website's own wa.me
// redirect message, so a website visitor is never processed twice.

import {
  db,
  insertLead,
  updateLead,
  insertEvent,
  insertMessages,
} from './supabase.js';
import { askLLM } from './claude.js';
import { sendThankYouTemplate } from './aisensy.js';
import { classifyStars } from './starClassify.js';
import { last10 } from './phone.js';
import { isQuietHours, releaseTime } from './quietHours.js';
import { screenQuestion } from './safety.js';
import {
  isIgnoredIntakeMessage,
  selectUsableQuestion,
} from './intakeQuestion.js';
import { randomBytes, randomInt } from 'crypto';

const INTAKE_BUFFER_MAX_CHARS = 6000;

/**
 * Direct WhatsApp messages often arrive as several separate bubbles. Keep a
 * durable debounce window so Name / DOB / question can be interpreted together
 * instead of treating the first useful-looking bubble as the complete form.
 */
export function directIntakeWaitMs() {
  const configured = Number(process.env.WHATSAPP_INTAKE_WAIT_MINUTES ?? 5);
  const minutes = Number.isFinite(configured) ? Math.min(30, Math.max(1, configured)) : 5;
  return Math.round(minutes * 60_000);
}

/** A human-owned or resolved chat is never eligible for automatic templates. */
export function isDirectAutomationPaused(session) {
  return Boolean(session && session.chat_state && session.chat_state !== 'bot');
}

// Cards are drawn randomly for direct contacts (they have no deck to pick from,
// unlike website visitors — whose card mechanism is untouched). Standard Major
// Arcana, the same family the reading prompt already understands.
const MAJOR_ARCANA = [
  'The Fool', 'The Magician', 'The High Priestess', 'The Empress', 'The Emperor',
  'The Hierophant', 'The Lovers', 'The Chariot', 'Strength', 'The Hermit',
  'Wheel of Fortune', 'Justice', 'The Hanged Man', 'Death', 'Temperance',
  'The Devil', 'The Tower', 'The Star', 'The Moon', 'The Sun',
  'Judgement', 'The World',
];

/** Three distinct random Major Arcana. */
export function drawThreeCards() {
  const pool = MAJOR_ARCANA.slice();
  const out = [];
  for (let i = 0; i < 3 && pool.length; i++) {
    out.push(pool.splice(randomInt(pool.length), 1)[0]);
  }
  return out;
}

// The website's OWN wa.me redirect message (built by the storefront) must never
// be treated as a direct contact — its lead is created by api/chat.js and handled
// by the lead path. This signature matches that message and the older lead-note
// shape so a race (message arriving a beat before the lead row) can't spawn a
// duplicate direct lead.
const WEBSITE_REDIRECT_RE =
  /here'?s my information for the one free question|free question lead submission|cards? drew|card\s*1\s*[-:]/i;

export function isWebsiteRedirect(text) {
  return WEBSITE_REDIRECT_RE.test(String(text || ''));
}

// A bare greeting → AiSensy's native Welcome sends the "share your details" prompt.
// We record that we're waiting and send NOTHING ourselves.
const GREETING_RE =
  /^(hi+|hey+|hello+|helo+|hii+|namaste|namaskar|start|menu|good\s*(morning|afternoon|evening|night))[\s!.,]*$/i;

export function looksLikeGreeting(text) {
  const t = String(text || '').trim();
  return t.length <= 20 && GREETING_RE.test(t);
}

function firstJsonObject(s) {
  const m = String(s || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

const clean = (v) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

/**
 * LLM extraction — read the three fields out of a free-form reply, however the
 * person wrote it. This is an internal understand-only step: it NEVER sends
 * anything to the user and never throws (a failure returns empty fields, which
 * the caller treats as "not enough info yet").
 *
 * @returns {Promise<{name:string, dob:string, question:string}>}
 */
export async function extractFields(rawText, { timeoutMs = 15_000 } = {}) {
  const prompt = [
    'You are parsing one or more consecutive WhatsApp messages sent by the SAME person to a tarot reader.',
    'Return ONLY a compact JSON object, nothing else, exactly these keys:',
    '{"name": "", "dob": "", "question": ""}',
    '- name: the person\'s name if stated, otherwise "".',
    '- dob: date of birth as YYYY-MM-DD if one can be understood (accept 20 Aug 1984, 20/08/1984, 1984-08-20, etc.), otherwise "".',
    '- question: the single question they want answered, otherwise "".',
    '- Name and DOB are optional. A genuine question can appear by itself, in any language, and does not need a question mark.',
    '- "Can I get more info on this?", misspelled/edited versions such as "Can I get more inhaifo on this?", "sent", "done", and similar ad-entry acknowledgements are NOT tarot questions. Return question as "" for them.',
    '- A name, date, location, screenshot acknowledgement, form labels, or contact details without a real question are NOT a question. Never infer or invent one.',
    'Do NOT invent anything. If a field is missing, use "". Output JSON only, no prose.',
    '',
    'MESSAGE:',
    '"""',
    String(rawText || '').slice(0, INTAKE_BUFFER_MAX_CHARS),
    '"""',
  ].join('\n');

  try {
    const raw = await askLLM([{ role: 'user', content: prompt }], timeoutMs);
    const obj = firstJsonObject(raw) || {};
    return {
      name: clean(obj.name).slice(0, 80),
      dob: clean(obj.dob).slice(0, 20),
      question: clean(obj.question).slice(0, 500),
    };
  } catch (e) {
    console.error('[wa-direct] extract failed:', (e && e.message) || e);
    return { name: '', dob: '', question: '' };
  }
}

async function getSession(tail) {
  try {
    const { data } = await db()
      .from('wa_direct_sessions')
      .select('*')
      .eq('phone_tail', tail)
      .order('created_at', { ascending: false })
      .limit(1);
    return (data && data[0]) || null;
  } catch (e) {
    console.error('[wa-direct] session lookup failed:', (e && e.message) || e);
    return null;
  }
}

async function upsertSession(tail, phone, patch) {
  try {
    const { error } = await db()
      .from('wa_direct_sessions')
      .upsert(
        { phone_tail: tail, phone, updated_at: new Date().toISOString(), ...patch },
        { onConflict: 'phone_tail' }
      );
    if (error) throw new Error(error.message);
    return true;
  } catch (e) {
    console.error('[wa-direct] session upsert failed:', (e && e.message) || e);
    return false;
  }
}

/** Read direct-WhatsApp state for any valid phone shape. */
export async function getDirectSession(phone) {
  const tail = last10(phone);
  return tail ? getSession(tail) : null;
}

/**
 * State lookup for final outbound guards. Unlike the ordinary intake lookup,
 * this throws on a database error so an uncertain handoff state fails closed
 * and no template is sent while ownership cannot be verified.
 */
export async function getDirectSessionStrict(phone) {
  const tail = last10(phone);
  if (!tail) return null;
  const { data, error } = await db()
    .from('wa_direct_sessions')
    .select('*')
    .eq('phone_tail', tail)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('direct_session_lookup_failed: ' + error.message);
  return (data && data[0]) || null;
}

/** Patch direct-WhatsApp state without duplicating phone matching in callers. */
export async function updateDirectSession(phone, patch) {
  const tail = last10(phone);
  if (!tail) return;
  return upsertSession(tail, phone, patch);
}

function normalizeDob(value) {
  const dob = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return '';
  const [year, month, day] = dob.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    parsed.getTime() > Date.now()
  ) return '';
  return dob;
}

/**
 * When the reading becomes due — mirrors api/chat.js computeReadingSendAt():
 * a random moment inside the promised 15–30 min window, pushed to a staggered
 * ~8 AM IST release if it would fall in quiet hours. READING_DELAY_MODE=instant
 * makes it due immediately (testing).
 */
export function computeReadingSendAt() {
  if (process.env.READING_DELAY_MODE === 'instant') return new Date(Date.now() - 1000).toISOString();
  const loMin = 15;
  const hiMin = 30;
  const lagMargin = 8; // dispatcher runs every ~5 min; keep delivery inside the promise
  const usableHi = Math.max(loMin + 1, hiMin - lagMargin);
  const minutes = loMin + Math.random() * (usableHi - loMin);
  return releaseTime(new Date(Date.now() + Math.round(minutes * 60_000))).toISOString();
}

/**
 * Handle one inbound WhatsApp message from a number that has NO website lead.
 * The caller (api/whatsapp-incoming.js) has already ACK'd AiSensy with 200 and
 * runs this in the background.
 *
 * @param {{phone:string, text:string, messageId?:string}} p
 * @returns {Promise<{action:string, session_id?:string}>}
 */
export async function handleDirectContact({ phone, text, messageId = '' }) {
  const tail = last10(phone);
  if (!tail) return { action: 'bad_phone' };

  // 1) The website's own redirect message is NOT a direct contact.
  if (isWebsiteRedirect(text)) return { action: 'website_redirect_ignored' };

  // 2) Already processed once → their free question is used. Send nothing; the
  //    leads-table path also guards this on later messages. NEVER re-send.
  const session = await getSession(tail);
  if (session && session.chat_state === 'intervened') return { action: 'agent_intervened' };
  if (messageId && session && session.last_inbound_message_id === messageId) {
    return { action: 'duplicate_message' };
  }
  if (session && session.status === 'processed') return { action: 'direct_already_processed' };

  // 3) Click-to-WhatsApp ads often open with a pre-filled generic message, or
  //    the person replaces it with a one-word acknowledgement such as "sent" /
  //    "done". These open the conversation so AiSensy's native Welcome can ask
  //    for the actual question; they must never become the reading question.
  if (isIgnoredIntakeMessage(text)) {
    await upsertSession(tail, phone, {
      status: 'awaiting_info',
      raw_message: String(text || '').slice(0, 2000),
      last_inbound_message_id: messageId || null,
    });
    return { action: 'entry_message_ignored' };
  }

  // 4) Bare greeting → AiSensy's native Welcome sends the prompt. We just wait.
  if (looksLikeGreeting(text)) {
    await upsertSession(tail, phone, {
      status: 'awaiting_info',
      raw_message: String(text || '').slice(0, 2000),
      last_inbound_message_id: messageId || null,
    });
    return { action: 'awaiting_info' };
  }

  // 5) Parse the reply and MERGE with anything captured on earlier messages.
  //    A valid QUESTION is the only required field. Name and DOB improve the
  //    reading when supplied, but a person who asks a complete question directly
  //    from the ad must not be blocked by an incomplete form. A later valid
  //    question overrides an earlier one; known ad defaults are invalid both when
  //    newly extracted and when left behind in an older session row.
  const parsed = await extractFields(text);
  const fields = {
    name: parsed.name || (session && session.extracted_name) || '',
    dob: normalizeDob(parsed.dob) || normalizeDob(session && session.extracted_dob) || '',
    question: selectUsableQuestion({
      extracted: parsed.question,
      raw: text,
      stored: session && session.extracted_question,
    }),
  };
  if (!fields.question) {
    await upsertSession(tail, phone, {
      status: 'awaiting_info',
      raw_message: String(text || '').slice(0, 2000),
      extracted_name: fields.name || null,
      extracted_dob: fields.dob || null,
      extracted_question: fields.question || null,
      last_inbound_message_id: messageId || null,
    });
    return { action: 'insufficient_info' };
  }

  // 6) Genuine new direct lead → reuse the website reading pipeline end-to-end.
  // Apply the same hard safety gate used by the website before a question can
  // reach the reading LLM. Keep the lead for audit, but schedule no tarot
  // reading and send no misleading "reading is coming" template.
  const screened = screenQuestion(fields.question);
  if (screened.blocked) {
    const blockedSessionId = 'wadirect-' + randomBytes(6).toString('hex') + Date.now().toString(36);
    await insertLead(blockedSessionId, {
      name: fields.name,
      phone,
      dob: fields.dob,
      question: fields.question,
      source: 'wa_direct',
      pageType: 'wa_direct',
      visitCount: 1,
    });
    await updateLead(blockedSessionId, { reading_status: 'sent', lead_status: 'new' });
    await insertMessages(blockedSessionId, [
      { role: 'user', content: String(text || '').slice(0, 2000) },
      { role: 'assistant', content: screened.response },
    ]).catch(() => {});
    await insertEvent(blockedSessionId, 'safety_blocked', 0, {
      category: screened.category,
      via: 'wa_direct',
    }).catch(() => {});
    await upsertSession(tail, phone, {
      status: 'processed',
      raw_message: String(text || '').slice(0, 2000),
      extracted_name: fields.name,
      extracted_dob: fields.dob,
      extracted_question: fields.question,
      lead_session_id: blockedSessionId,
      processed_at: new Date().toISOString(),
      last_inbound_message_id: messageId || null,
    });
    console.warn(`[wa-direct] SAFETY_BLOCKED session=${blockedSessionId} category=${screened.category}`);
    return { action: 'direct_safety_blocked', session_id: blockedSessionId };
  }

  const cards = drawThreeCards();
  const cardSummary = cards.map((c, i) => `${i + 1}. ${c}`).join(', ');
  const sessionId = 'wadirect-' + randomBytes(6).toString('hex') + Date.now().toString(36);
  const queueNumber = 90 + Math.floor(Math.random() * 61);
  const stars = classifyStars({ question: fields.question, dob: fields.dob, place_of_birth: '' });
  const readingSendAt = computeReadingSendAt();

  // Create the lead. The dispatcher (pg_cron) will GENERATE the reading from the
  // question + these cards at send time and deliver it via reading_ready_v*, so
  // no reading is generated here — identical to a website lead whose LLM step
  // is deferred to dispatch.
  await insertLead(sessionId, {
    name: fields.name,
    phone,
    dob: fields.dob || null,
    pob: null,
    tob: null,
    question: fields.question,
    card1: cards[0],
    card2: cards[1],
    card3: cards[2],
    cardSummary,
    source: 'wa_direct',
    pageType: 'wa_direct',
    visitCount: 1,
  });
  await updateLead(sessionId, {
    star_rating: stars.stars,
    star_matches: { ...stars.matches, queue_number: queueNumber, source: 'wa_direct' },
    reading_send_at: readingSendAt,
    reading_status: 'pending',
  });
  await insertMessages(sessionId, [{ role: 'user', content: String(text || '').slice(0, 2000) }]).catch(() => {});
  await upsertSession(tail, phone, {
    status: 'processed',
    raw_message: String(text || '').slice(0, 2000),
    extracted_name: fields.name,
    extracted_dob: fields.dob || null,
    extracted_question: fields.question,
    lead_session_id: sessionId,
    queue_number: queueNumber,
    processed_at: new Date().toISOString(),
    last_inbound_message_id: messageId || null,
  });
  console.log(`[wa-direct] NEW_LEAD session=${sessionId} tail=${tail} queue=${queueNumber} send_at=${readingSendAt}`);

  // Thank-you now (prompt), UNLESS the reading is held for the morning — then the
  // dispatcher sends the thank-you and the (spaced) reading together at ~8 AM,
  // exactly like the website flow. "Held" = reading scheduled well beyond the
  // normal window, or we are inside quiet hours right now.
  const held =
    (new Date(readingSendAt).getTime() - Date.now() > 45 * 60 * 1000) || isQuietHours();
  if (held) {
    await insertEvent(sessionId, 'thank_you_deferred', 0, {
      queue_no: queueNumber, reading_send_at: readingSendAt, via: 'wa_direct',
    }).catch(() => {});
    console.log(`[wa-direct] DEFERRED session=${sessionId} (quiet hours) — dispatcher sends thank-you + reading in the morning`);
    return { action: 'direct_processed_deferred', session_id: sessionId };
  }

  const ty = await sendThankYouTemplate({ phone, name: fields.name, queueNo: queueNumber, starRating: stars.stars });
  if (ty.ok) {
    await updateLead(sessionId, {
      star_matches: { ...stars.matches, queue_number: queueNumber, source: 'wa_direct', thank_you_sent: true },
    });
  }
  await insertEvent(sessionId, ty.ok ? 'thank_you_sent' : 'thank_you_failed', 0, {
    error: ty.error || null, dest: ty.dest || null, msg_id: ty.msgId || null, queue_no: queueNumber, via: 'wa_direct',
  }).catch(() => {});
  console.log(`[wa-direct] THANK_YOU session=${sessionId} ok=${ty.ok} queue=${queueNumber} err=${ty.error || 'none'}`);

  return { action: ty.ok ? 'direct_processed_sent' : 'direct_processed_ty_failed', session_id: sessionId };
}
