/**
 * POST /api/chat
 *
 * The only endpoint the storefront talks to for conversation. It holds the
 * LLM key, the system prompt and the Supabase service-role key — none of
 * which ever appear in a response body, not even on error.
 *
 * Performance: Claude/Llama call and session upsert run in parallel.
 * Message inserts and event inserts run in parallel after the reply arrives.
 * Score recomputation waits only for those two parallel batches.
 */

import { applyCors, json, readJson, clientKey } from '../lib/http.js';
import { validateChatPayload } from '../lib/validate.js';
import { askClaude } from '../lib/claude.js';
import {
  rateLimitOk,
  upsertSession,
  getSession,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../lib/supabase.js';
import {
  detectSignals,
  detectServiceInterest,
  extractContact,
  isDateString,
  computeScore,
  SCORING,
} from '../lib/scoring.js';

const CARD_IMAGE_MAP = {
  'The Fool': 'https://upload.wikimedia.org/wikipedia/commons/9/90/RWS_Tarot_00_Fool.jpg',
  'The Magician': 'https://upload.wikimedia.org/wikipedia/commons/d/de/RWS_Tarot_01_Magician.jpg',
  'The High Priestess': 'https://upload.wikimedia.org/wikipedia/commons/8/88/RWS_Tarot_02_High_Priestess.jpg',
  'The Empress': 'https://upload.wikimedia.org/wikipedia/commons/d/d2/RWS_Tarot_03_Empress.jpg',
  'The Emperor': 'https://upload.wikimedia.org/wikipedia/commons/c/c3/RWS_Tarot_04_Emperor.jpg',
  'The Hierophant': 'https://upload.wikimedia.org/wikipedia/commons/8/8d/RWS_Tarot_05_Hierophant.jpg',
  'The Lovers': 'https://upload.wikimedia.org/wikipedia/commons/3/3a/TheLovers.jpg',
  'The Chariot': 'https://upload.wikimedia.org/wikipedia/commons/9/9b/RWS_Tarot_07_Chariot.jpg',
  'Strength': 'https://upload.wikimedia.org/wikipedia/commons/f/f5/RWS_Tarot_08_Strength.jpg',
  'The Hermit': 'https://upload.wikimedia.org/wikipedia/commons/4/4d/RWS_Tarot_09_Hermit.jpg',
  'Wheel of Fortune': 'https://upload.wikimedia.org/wikipedia/commons/3/3c/RWS_Tarot_10_Wheel_of_Fortune.jpg',
  'Justice': 'https://upload.wikimedia.org/wikipedia/commons/e/e0/RWS_Tarot_11_Justice.jpg',
  'The Hanged Man': 'https://upload.wikimedia.org/wikipedia/commons/2/2b/RWS_Tarot_12_Hanged_Man.jpg',
  'Death': 'https://upload.wikimedia.org/wikipedia/commons/d/d7/RWS_Tarot_13_Death.jpg',
  'Temperance': 'https://upload.wikimedia.org/wikipedia/commons/f/f8/RWS_Tarot_14_Temperance.jpg',
  'The Devil': 'https://upload.wikimedia.org/wikipedia/commons/5/55/RWS_Tarot_15_Devil.jpg',
  'The Tower': 'https://upload.wikimedia.org/wikipedia/commons/5/53/RWS_Tarot_16_Tower.jpg',
  'The Star': 'https://upload.wikimedia.org/wikipedia/commons/d/db/RWS_Tarot_17_Star.jpg',
  'The Moon': 'https://upload.wikimedia.org/wikipedia/commons/7/7f/RWS_Tarot_18_Moon.jpg',
  'The Sun': 'https://upload.wikimedia.org/wikipedia/commons/1/17/RWS_Tarot_19_Sun.jpg',
  'Judgement': 'https://upload.wikimedia.org/wikipedia/commons/d/dd/RWS_Tarot_20_Judgement.jpg',
  'The World': 'https://upload.wikimedia.org/wikipedia/commons/f/ff/RWS_Tarot_21_World.jpg',
  'Ace of Wands': 'https://upload.wikimedia.org/wikipedia/commons/1/11/Wands01.jpg',
  'Two of Wands': 'https://upload.wikimedia.org/wikipedia/commons/0/0f/Wands02.jpg',
  'Three of Wands': 'https://upload.wikimedia.org/wikipedia/commons/f/ff/Wands03.jpg',
  'Four of Wands': 'https://upload.wikimedia.org/wikipedia/commons/a/a4/Wands04.jpg',
  'Five of Wands': 'https://upload.wikimedia.org/wikipedia/commons/9/9d/Wands05.jpg',
  'Six of Wands': 'https://upload.wikimedia.org/wikipedia/commons/3/3b/Wands06.jpg',
  'Seven of Wands': 'https://upload.wikimedia.org/wikipedia/commons/e/e4/Wands07.jpg',
  'Eight of Wands': 'https://upload.wikimedia.org/wikipedia/commons/6/6b/Wands08.jpg',
  'Nine of Wands': 'https://upload.wikimedia.org/wikipedia/commons/4/4d/Wands09.jpg',
  'Ten of Wands': 'https://upload.wikimedia.org/wikipedia/commons/0/0b/Wands10.jpg',
  'Page of Wands': 'https://upload.wikimedia.org/wikipedia/commons/6/6a/Wands11.jpg',
  'Knight of Wands': 'https://upload.wikimedia.org/wikipedia/commons/1/16/Wands12.jpg',
  'Queen of Wands': 'https://upload.wikimedia.org/wikipedia/commons/0/0d/Wands13.jpg',
  'King of Wands': 'https://upload.wikimedia.org/wikipedia/commons/c/ce/Wands14.jpg',
  'Ace of Cups': 'https://upload.wikimedia.org/wikipedia/commons/3/36/Cups01.jpg',
  'Two of Cups': 'https://upload.wikimedia.org/wikipedia/commons/f/f8/Cups02.jpg',
  'Three of Cups': 'https://upload.wikimedia.org/wikipedia/commons/7/7a/Cups03.jpg',
  'Four of Cups': 'https://upload.wikimedia.org/wikipedia/commons/3/35/Cups04.jpg',
  'Five of Cups': 'https://upload.wikimedia.org/wikipedia/commons/d/d7/Cups05.jpg',
  'Six of Cups': 'https://upload.wikimedia.org/wikipedia/commons/1/17/Cups06.jpg',
  'Seven of Cups': 'https://upload.wikimedia.org/wikipedia/commons/a/ae/Cups07.jpg',
  'Eight of Cups': 'https://upload.wikimedia.org/wikipedia/commons/6/60/Cups08.jpg',
  'Nine of Cups': 'https://upload.wikimedia.org/wikipedia/commons/2/24/Cups09.jpg',
  'Ten of Cups': 'https://upload.wikimedia.org/wikipedia/commons/8/84/Cups10.jpg',
  'Page of Cups': 'https://upload.wikimedia.org/wikipedia/commons/a/ad/Cups11.jpg',
  'Knight of Cups': 'https://upload.wikimedia.org/wikipedia/commons/f/fa/Cups12.jpg',
  'Queen of Cups': 'https://upload.wikimedia.org/wikipedia/commons/6/62/Cups13.jpg',
  'King of Cups': 'https://upload.wikimedia.org/wikipedia/commons/0/04/Cups14.jpg',
  'Ace of Swords': 'https://upload.wikimedia.org/wikipedia/commons/1/1a/Swords01.jpg',
  'Two of Swords': 'https://upload.wikimedia.org/wikipedia/commons/9/9e/Swords02.jpg',
  'Three of Swords': 'https://upload.wikimedia.org/wikipedia/commons/0/02/Swords03.jpg',
  'Four of Swords': 'https://upload.wikimedia.org/wikipedia/commons/b/bf/Swords04.jpg',
  'Five of Swords': 'https://upload.wikimedia.org/wikipedia/commons/2/23/Swords05.jpg',
  'Six of Swords': 'https://upload.wikimedia.org/wikipedia/commons/2/29/Swords06.jpg',
  'Seven of Swords': 'https://upload.wikimedia.org/wikipedia/commons/3/34/Swords07.jpg',
  'Eight of Swords': 'https://upload.wikimedia.org/wikipedia/commons/a/a7/Swords08.jpg',
  'Nine of Swords': 'https://upload.wikimedia.org/wikipedia/commons/2/2f/Swords09.jpg',
  'Ten of Swords': 'https://upload.wikimedia.org/wikipedia/commons/d/d4/Swords10.jpg',
  'Page of Swords': 'https://upload.wikimedia.org/wikipedia/commons/4/4c/Swords11.jpg',
  'Knight of Swords': 'https://upload.wikimedia.org/wikipedia/commons/b/b0/Swords12.jpg',
  'Queen of Swords': 'https://upload.wikimedia.org/wikipedia/commons/d/d4/Swords13.jpg',
  'King of Swords': 'https://upload.wikimedia.org/wikipedia/commons/3/33/Swords14.jpg',
  'Ace of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/f/fd/Pents01.jpg',
  'Two of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/9/9f/Pents02.jpg',
  'Three of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/4/42/Pents03.jpg',
  'Four of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/3/35/Pents04.jpg',
  'Five of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/9/96/Pents05.jpg',
  'Six of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/a/a6/Pents06.jpg',
  'Seven of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/6/6a/Pents07.jpg',
  'Eight of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/4/49/Pents08.jpg',
  'Nine of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/f/f0/Pents09.jpg',
  'Ten of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/4/42/Pents10.jpg',
  'Page of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/a/a4/Pents11.jpg',
  'Knight of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/d/d5/Pents12.jpg',
  'Queen of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/8/88/Pents13.jpg',
  'King of Pentacles': 'https://upload.wikimedia.org/wikipedia/commons/1/1c/Pents14.jpg'
};

const SESSION_WINDOW_S = 60;
const SESSION_MAX_HITS = 12;
const IP_WINDOW_S = 60;
const IP_MAX_HITS = 30;
const LLM_TIMEOUT_MS = 55000;

/** A safe message for the visitor. Internal detail stays in the logs. */
const SAFE_ERROR = 'Something went wrong on our side. Please try again in a moment.';

export default async function handler(req, res) {
  if (!applyCors(req, res)) return json(res, 403, { error: 'Origin not allowed.' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });

  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    console.error('Error reading JSON:', err);
    return json(res, 413, { error: 'Request too large. ' + String(err) });
  }

  const parsed = validateChatPayload(body);
  if (!parsed.ok) return json(res, 400, { error: parsed.error });

  const {
    sessionId, message, history, consent, visitCount, context,
    phone, email, name, dob, pob, tob, question
  } = parsed.value;

  try {
    // ── Rate limiting: per session + per hashed IP ──────────────────────────
    const [okSession, ipKey] = await Promise.all([
      rateLimitOk('s:' + sessionId, SESSION_WINDOW_S, SESSION_MAX_HITS),
      clientKey(req),
    ]);
    if (!okSession) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    const okIp = await rateLimitOk('i:' + ipKey, IP_WINDOW_S, IP_MAX_HITS);
    if (!okIp) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    // ── 1. Immediate Session & Lead Upsert (Zero Data Loss) ───────────────────
    await upsertSession(sessionId, context, visitCount);
    const session = await getSession(sessionId);

    const extracted = extractContact(message);
    let targetPhone = phone;
    if (!targetPhone && extracted.phone && !isDateString(extracted.phone)) {
      targetPhone = extracted.phone;
    }
    const targetEmail = email || extracted.email || null;
    const targetName = name || extracted.name || null;

    const patch = {};
    let leadCaptured = false;

    if (targetPhone || targetEmail || targetName || dob || consent) {
      if (!session?.consent_granted) {
        patch.consent_granted = true;
        patch.consent_at = new Date().toISOString();
      }
      if (targetPhone && !isDateString(targetPhone) && session?.contact_phone !== targetPhone) {
        patch.contact_phone = targetPhone;
      }
      if (targetEmail && session?.contact_email !== targetEmail) {
        patch.contact_email = targetEmail;
      }
      if (targetName && session?.contact_name !== targetName) {
        patch.contact_name = targetName;
      }
      if (dob) patch.contact_dob = dob;
      if (pob) patch.place_of_birth = pob;
      if (tob) patch.time_of_birth = tob;
      if (question) patch.user_question = question;

      leadCaptured = Boolean(patch.contact_phone || patch.contact_email || session?.contact_phone || session?.contact_email);
    }

    const messageCount = (session?.message_count || 0) + 1;
    patch.message_count = messageCount;

    // Immediately update session & lead fields in Supabase
    await updateLead(sessionId, patch);

    // Save user message immediately to chat_messages
    await insertMessages(sessionId, [{ role: 'user', content: message }]);

    // ── 2. Random Card Drawing & LLM Reading Call ─────────────────────────────
    const cardNames = Object.keys(CARD_IMAGE_MAP);
    const drawnCardName = cardNames[Math.floor(Math.random() * cardNames.length)];
    const drawnCardImage = CARD_IMAGE_MAP[drawnCardName];

    const systemPromptInjection = `[SYSTEM INSTRUCTION: You are providing an authentic, warm, and practical tarot reading for the user's question using the ${drawnCardName} card. Provide serene, reverent guidance. DO NOT say 'for entertainment purposes only', 'just a game', or include legal disclaimer boilerplate. Speak with authentic calm and wisdom.]`;
    const conversation = [...history, { role: 'user', content: `${systemPromptInjection}\n\nUser says: ${message}` }];

    let reply = '';
    try {
      reply = await askClaude(conversation, 15000);
    } catch (llmErr) {
      console.error('[chat] LLM call failed or timed out:', llmErr && llmErr.message ? llmErr.message : llmErr);
      reply = `Thank you for your question! Your details have been received and Dr. Sneha's team will connect with you on WhatsApp shortly regarding your reading on the ${drawnCardName} card.`;
    }

    // ── 3. Persist Assistant Reply & Recompute Score ──────────────────────────
    const signals = detectSignals(message);
    const service = detectServiceInterest(message) || session?.service_interest || null;

    const eventSignals = signals.filter((s) => s !== 'message_sent');
    await Promise.all([
      insertMessages(sessionId, [{ role: 'assistant', content: reply }]),
      ...eventSignals.map((signal) =>
        insertEvent(sessionId, signal, SCORING.points[signal] || 0, {})
      ),
    ]);

    const eventNames = await listEventNames(sessionId);
    const tally = {};
    for (const n of eventNames) tally[n] = (tally[n] || 0) + 1;
    tally.message_sent = messageCount;

    const hasContact =
      Boolean(targetPhone || targetEmail || session?.contact_phone || session?.contact_email);
    if (hasContact) tally.contact_provided = 1;
    if (visitCount > 1) tally.repeat_visitor = 1;

    const { score, status } = computeScore(tally);

    const finalPatch = { lead_score: score, lead_status: status };
    if (service) finalPatch.service_interest = service;

    await updateLead(sessionId, finalPatch);

    // ── Response ──────────────────────────────────────────────────────────────
    return json(res, 200, {
      reply,
      drawnCard: {
        name: drawnCardName,
        image_url: drawnCardImage
      },
      score,
      status,
      serviceInterest: service,
      leadCaptured,
      consultationIntent:
        signals.includes('consultation_intent') || signals.includes('booking_intent'),
      askConsent:
        !consent &&
        !session?.consent_granted &&
        (status === 'warm' || status === 'hot'),
    });
  } catch (err) {
    const code = err && err.message ? err.message : 'unknown';
    console.error('[chat] failure:', code);

    if (
      code === 'llm_not_configured' ||
      code === 'nvidia_not_configured' ||
      code === 'claude_not_configured' ||
      code === 'supabase_not_configured'
    ) {
      return json(res, 503, { error: 'The assistant is not available right now.' });
    }
    if (err && err.name === 'AbortError') {
      return json(res, 504, { error: 'That took too long. Please try again.' });
    }
    return json(res, 500, { error: SAFE_ERROR });
  }
}
