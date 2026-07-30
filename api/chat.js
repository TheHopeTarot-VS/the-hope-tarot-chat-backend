/**
 * POST /api/chat
 *
 * v3 Architecture — SPEED OPTIMIZED:
 *   1. Validate & parse input
 *   2. Rate limit (parallel)
 *   3. Insert lead to Supabase + compute queue (parallel)
 *   4. Return HTTP 200 IMMEDIATELY (~2-3s)
 *   5. Background: save messages, compute score, fire webhook, generate LLM reading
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
    // ── Rate limiting (parallel) ───────────────────────────────────────────
    const ipKeyPromise = clientKey(req);
    const okSession = await rateLimitOk('s:' + sessionId, SESSION_WINDOW_S, SESSION_MAX_HITS);
    if (!okSession) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    const ipKey = await ipKeyPromise;
    const okIp = await rateLimitOk('i:' + ipKey, IP_WINDOW_S, IP_MAX_HITS);
    if (!okIp) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    // ── Insert lead (the ONE critical await before responding) ──────────────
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

    // ── Queue Position (instant, sync, no DB) ──────────────────────────────
    const queueNumber = Math.floor(Math.random() * 101) + 100;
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

    // ── Quick scoring (sync computation, no DB) ─────────────────────────────
    const signals = detectSignals(message);
    const service = detectServiceInterest(message) || null;
    const hasContact = Boolean(phone || email);

    // Approximate score without reading back from DB (faster)
    const approxTally = { message_sent: 1 };
    for (const s of signals) approxTally[s] = 1;
    if (hasContact) approxTally.contact_provided = 1;
    if (visitCount > 1) approxTally.repeat_visitor = 1;
    const { score, status } = computeScore(approxTally);

    // ════════════════════════════════════════════════════════════════════════
    // RETURN IMMEDIATELY — user sees queue info in ~2-3 seconds
    // ════════════════════════════════════════════════════════════════════════
    json(res, 200, {
      reply: `Namaskar ${name || ''}! Thank you for sharing your question with me. I am personally reviewing your cards right now. Your detailed reading will be delivered to your WhatsApp within ${estimatedTime}. I can already see something interesting in your cards, stay tuned!`.trim(),
      score,
      status,
      serviceInterest: service,
      leadCaptured: hasContact,
      consultationIntent:
        signals.includes('consultation_intent') || signals.includes('booking_intent'),
      queueNumber,
      estimatedTime,
    });

    // ════════════════════════════════════════════════════════════════════════
    // BACKGROUND WORK — runs AFTER the HTTP response is already sent
    // ════════════════════════════════════════════════════════════════════════
    doBackgroundWork(sessionId, {
      name, dob, pob, tob, question, cards, cardSummary,
      message, history, signals, service, score, status,
      hasContact, visitCount, context,
    }).catch((err) => console.error('[chat] background work failed:', err?.message || err));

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

// ═══════════════════════════════════════════════════════════════════════════════
// Background work — all non-critical operations
// ═══════════════════════════════════════════════════════════════════════════════

async function doBackgroundWork(sessionId, ctx) {
  const {
    name, dob, pob, tob, question, cards, cardSummary,
    message, history, signals, service, score, status,
    hasContact, visitCount, context,
  } = ctx;

  // ── 1. Save user message + events + update lead score (parallel) ─────────
  const eventSignals = signals.filter((s) => s !== 'message_sent');

  const patch = {
    lead_score: score,
    lead_status: status,
    message_count: 1,
  };
  if (service) patch.service_interest = service;

  await Promise.all([
    insertMessages(sessionId, [{ role: 'user', content: message }]),
    ...eventSignals.map((s) => insertEvent(sessionId, s, SCORING.points[s] || 0, {})),
    updateLead(sessionId, patch),
  ]);

  // ── 2. Fire webhook to Make.com → Google Sheets ──────────────────────────
  const webhookUrl = process.env.MAKE_WEBHOOK_URL || 'https://hook.eu1.make.com/f2t7wduck66jyu4gquecvc33og9b9j4r';
  fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      name: name || null,
      phone: ctx.phone || null,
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
      created_at: new Date().toISOString(),
    }),
  }).catch((e) => console.error('[chat] webhook failed:', e));

  // ── 3. Generate LLM reading ──────────────────────────────────────────────
  const cardList = cards.length > 0 ? cards.join(', ') : 'The Star';

  const userPromptParts = [];
  userPromptParts.push(`=== THE PERSON ===`);
  userPromptParts.push(`${name || 'Someone'}${dob ? ', born ' + dob : ''}${pob ? ' currently living in ' + pob : ''}${tob ? ', time of birth: ' + tob : ''}.`);
  userPromptParts.push(`\n=== THEIR QUESTION (answer ONLY this) ===`);
  userPromptParts.push(`"${question || message}"`);
  userPromptParts.push(`\n=== THE THREE DRAWN CARDS — USE ONLY THESE ===`);
  userPromptParts.push(`Cards: ${cardList}`);
  userPromptParts.push(`Do NOT invent or substitute any other card.`);
  if (cardSummary) userPromptParts.push(`Card positions: ${cardSummary}`);
  userPromptParts.push(`\n=== HOW TO WRITE EACH PART ===`);
  userPromptParts.push(`Each part = MAX 2-3 short sentences. No paragraphs. No lists.`);
  userPromptParts.push(`Part 1: Open with a warm hook + greeting + zodiac mention based on DOB. About Card 1: what it means for THIS question.`);
  userPromptParts.push(`Part 2: About Card 2: add one clear point about the question, timing, caution, or boost. Plain language.`);
  userPromptParts.push(`Part 3: Card 3 + overall summary. If positive: be enthusiastic, timing window, ask a follow-up. If mixed/negative: do/don't, affirmation, warm CTA.`);
  userPromptParts.push(`\n=== OUTPUT FORMAT ===`);
  userPromptParts.push(`Write exactly 3 messages separated by " ||| " (space + three pipes + space).`);
  userPromptParts.push(`Do NOT write labels like "Part 1:", "Part 2:", "Part 3:".`);
  userPromptParts.push(`Max 60 words per part. Address ${name || 'the user'} directly, never in third person.`);

  const enrichedMessage = userPromptParts.join('\n');
  const conversation = [...history, { role: 'user', content: enrichedMessage }];

  try {
    const reply = await askClaude(conversation, 55000);
    await insertMessages(sessionId, [{ role: 'assistant', content: reply }]);
    console.log('[chat] LLM reading saved for session:', sessionId);
  } catch (llmErr) {
    console.error('[chat] LLM failed for session:', sessionId, llmErr?.message || llmErr);
    const fallback = `Namaskar ${name || ''}! Your cards ${cardList} have been drawn and I am personally reviewing them for your question. I will send your detailed personalized reading to your WhatsApp very soon. Thank you for your patience, beta.`.trim();
    await insertMessages(sessionId, [{ role: 'assistant', content: fallback }]).catch(() => {});
  }
}
