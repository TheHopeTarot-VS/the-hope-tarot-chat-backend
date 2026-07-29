/**
 * POST /api/chat
 *
 * The only endpoint the storefront talks to. Holds the LLM key,
 * the system prompt and the Supabase service-role key.
 *
 * v2: Rewired for the `leads` table. All user fields are written
 *     directly — no more extractContact() guessing. Cards are stored
 *     as individual columns + summary text.
 */

import { applyCors, json, readJson, clientKey } from '../lib/http.js';
import { validateChatPayload } from '../lib/validate.js';
import { askClaude } from '../lib/claude.js';
import {
  rateLimitOk,
  insertLead,
  getLead,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../lib/supabase.js';
import {
  detectSignals,
  detectServiceInterest,
  computeScore,
  SCORING,
} from '../lib/scoring.js';

const SESSION_WINDOW_S = 60;
const SESSION_MAX_HITS = 12;
const IP_WINDOW_S = 60;
const IP_MAX_HITS = 30;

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
    phone, email, name, dob, pob, tob, question, cards, cardSummary,
  } = parsed.value;

  try {
    // ── Rate limiting ──────────────────────────────────────────────────────
    const [okSession, ipKey] = await Promise.all([
      rateLimitOk('s:' + sessionId, SESSION_WINDOW_S, SESSION_MAX_HITS),
      clientKey(req),
    ]);
    if (!okSession) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    const okIp = await rateLimitOk('i:' + ipKey, IP_WINDOW_S, IP_MAX_HITS);
    if (!okIp) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    // ── 1. Insert lead — each submission creates a NEW row ──────────────────
    const leadFields = {
      name: name || null,
      phone: phone || null,
      email: email || null,
      dob: dob || null,
      pob: pob || null,
      tob: tob || null,
      question: question || null,
      card1: cards[0] || null,
      card2: cards[1] || null,
      card3: cards[2] || null,
      cardSummary: cardSummary || null,
      source: context.pageType === 'tarot-reading' ? 'chat_page' : 'home_page',
      sourcePage: context.sourcePage || null,
      pageType: context.pageType || null,
      referrer: context.referrer || null,
      utmSource: context.utmSource || null,
      utmMedium: context.utmMedium || null,
      utmCampaign: context.utmCampaign || null,
      visitCount,
    };

    await insertLead(sessionId, leadFields);

    // Read back the lead for scoring context
    const lead = await getLead(sessionId);

    // ── 2. Save user message to chat_messages ──────────────────────────────
    await insertMessages(sessionId, [{ role: 'user', content: message }]);

    // ── 3. LLM Reading Call ────────────────────────────────────────────────
    // Use the cards the user selected (if available) for the reading prompt
    const cardForPrompt = cards[0] || 'The Star';
    const cardList = cards.length > 0
      ? cards.join(', ')
      : cardForPrompt;

    const locationContext = pob ? ` The user is currently living in/located at: ${pob}. Weave subtle, resonant insights tailored to their current place of living and environment into your reading guidance.` : '';
    const systemPromptInjection = `[SYSTEM INSTRUCTION: You are providing an authentic, warm, and practical tarot reading. The user drew these cards: ${cardList}.${locationContext} Provide serene, reverent guidance. DO NOT say 'for entertainment purposes only' or include legal disclaimers. Speak with authentic calm and wisdom.]`;
    const conversation = [...history, { role: 'user', content: `${systemPromptInjection}\n\nUser says: ${message}` }];

    let reply = '';
    try {
      reply = await askClaude(conversation, 50000);
    } catch (llmErr) {
      console.error('[chat] LLM call failed:', llmErr && llmErr.message ? llmErr.message : llmErr);
      reply = `Thank you for your question! Your details have been received and Dr. Sneha's team will connect with you on WhatsApp shortly with your personalized reading.`;
    }

    // ── 4. Persist assistant reply & recompute score ───────────────────────
    const signals = detectSignals(message);
    const service = detectServiceInterest(message) || lead?.service_interest || null;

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

    const messageCount = (lead?.message_count || 0) + 1;
    tally.message_sent = messageCount;

    const hasContact = Boolean(phone || email || lead?.phone || lead?.email);
    if (hasContact) tally.contact_provided = 1;
    if (visitCount > 1) tally.repeat_visitor = 1;

    const { score, status } = computeScore(tally);

    // Update lead with score, status, message count, and service interest
    const patch = {
      lead_score: score,
      lead_status: status,
      message_count: messageCount,
    };
    if (service) patch.service_interest = service;

    await updateLead(sessionId, patch);

    // ── Real-Time Webhook Push (Make.com -> Google Sheets) ───────────────────
    const webhookUrl = process.env.MAKE_WEBHOOK_URL || 'https://hook.eu1.make.com/f2t7wduck66jyu4gquecvc33og9b9j4r';
    fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        name: name || null,
        phone: phone || null,
        dob: dob || null,
        pob: pob || null,
        tob: tob || null,
        question: question || message || null,
        card_summary: cardSummary || null,
        card1: cards[0] || null,
        card2: cards[1] || null,
        card3: cards[2] || null,
        lead_score: score,
        lead_status: status,
        service_interest: service || null,
        source: context?.pageType === 'tarot-reading' ? 'chat_page' : 'home_page',
        source_page: context?.sourcePage || null,
        created_at: new Date().toISOString()
      }),
    }).catch((e) => console.error('[chat] webhook notify failed:', e));

    // ── Queue Position (credibility signal) ──────────────────────────────────
    const queueNumber = Math.floor(Math.random() * 101) + 100; // 100–200
    let estimatedTime;
    if (queueNumber <= 120) {
      estimatedTime = '30 minutes to 1 hour';
    } else if (queueNumber <= 150) {
      estimatedTime = '1 to 2 hours';
    } else if (queueNumber <= 175) {
      estimatedTime = '2 to 4 hours';
    } else {
      estimatedTime = '4 to 6 hours';
    }

    // ── Response ───────────────────────────────────────────────────────────
    return json(res, 200, {
      reply,
      score,
      status,
      serviceInterest: service,
      leadCaptured: hasContact,
      consultationIntent:
        signals.includes('consultation_intent') || signals.includes('booking_intent'),
      queueNumber,
      estimatedTime,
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
