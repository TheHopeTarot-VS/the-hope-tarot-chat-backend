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
  findLeadByPhone,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../lib/supabase.js';
import { maskPhone } from '../lib/phone.js';
import { screenQuestion } from '../lib/safety.js';
import {
  detectSignals,
  detectServiceInterest,
  computeScore,
  SCORING,
} from '../lib/scoring.js';
import { classifyStars } from '../lib/starClassify.js';
import { sendConfirmationTemplate } from '../lib/aisensy.js';
import { runAfterResponse } from '../lib/background.js';
import { dispatchDueReadings } from '../lib/dispatchReadings.js';
import { randomBytes } from 'crypto';

const SESSION_WINDOW_S = 60;
const SESSION_MAX_HITS = 12;
const IP_WINDOW_S = 60;
const IP_MAX_HITS = 30;

const SAFE_ERROR = 'Something went wrong on our side. Please try again in a moment.';

// ── Background-work timeout budget ─────────────────────────────────────────
// vercel.json sets maxDuration 60s for this function; Vercel hard-kills the
// instance at that point, taking any unfinished background work with it.
// We aim to finish comfortably inside it.
const BG_BUDGET_MS = 52_000;        // total background allowance (8s under the wall)
const POST_LLM_RESERVE_MS = 14_000; // reserved for saving the reply + draining the queue
const LLM_MAX_TIMEOUT_MS = 32_000;  // never wait longer than this on the LLM
const LLM_MIN_TIMEOUT_MS = 12_000;  // ...but always give it a fair chance

// The pg_cron dispatcher runs every 5 minutes (see
// supabase/migrations/20260731_pgcron_dispatch.sql). Readings are scheduled far
// enough inside their window that this lag cannot push delivery past the ETA
// the customer was quoted.
const DISPATCH_LAG_MARGIN_MIN = 8;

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

    // ── One free question per phone number ──────────────────────────────────
    // The free reading is once-per-person. Matching is on the last 10 digits, so
    // '7017647487' and '+917017647487' count as the same number. Clearing cookies
    // or using a new browser does not get around this. Fails OPEN on a DB error —
    // a lookup outage must never block a genuine first-time lead.
    if (phone) {
      const priorLead = await findLeadByPhone(phone);
      if (priorLead && priorLead.session_id !== sessionId) {
        console.log(
          `[chat] DUPLICATE_BLOCKED session=${sessionId} phone=${maskPhone(phone)} firstSession=${priorLead.session_id} firstSeen=${priorLead.created_at}`
        );
        return json(res, 200, {
          reply: `Namaste ${name || ''}! Our records show this WhatsApp number has already claimed its One Free Question, and Dr. Sneha Jain's reading was sent there. 🔮 We would love to go deeper with you — reply to us on WhatsApp and our team will arrange a detailed personal consultation.`.replace(/\s+/g, ' ').trim(),
          duplicate: true,
          alreadyClaimed: true,
          leadCaptured: true,
        });
      }
    }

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

    // ── Safety gate ─────────────────────────────────────────────────────────
    // Runs BEFORE the LLM, so the outcome never depends on the model behaving.
    // Self-harm, violence toward others, child-safety disclosures, death
    // prediction and sex-selection questions get a written response instead of
    // a reading: no LLM call, no reading scheduled, and NO WhatsApp messages —
    // someone in crisis must not receive "your reading is being prepared"
    // followed by a sales follow-up. The lead row is still kept so the team can
    // see what happened. See lib/safety.js.
    const screened = screenQuestion(question || message);
    if (screened.blocked) {
      console.warn(`[chat] SAFETY_BLOCKED session=${sessionId} category=${screened.category}`);

      await updateLead(sessionId, {
        reading_status: 'sent',   // keeps the dispatcher from ever picking it up
        lead_status: 'new',
      }).catch(() => {});
      await insertMessages(sessionId, [
        { role: 'user', content: message },
        { role: 'assistant', content: screened.response },
      ]).catch(() => {});
      await insertEvent(sessionId, 'safety_blocked', 0, { category: screened.category }).catch(() => {});

      return json(res, 200, {
        reply: screened.response,
        blocked: true,
        safetyCategory: screened.category,
        leadCaptured: true,
      });
    }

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

    // When the reading WhatsApp becomes due — a random moment inside the same
    // queue window the user is shown. The dispatcher (api/dispatch-readings.js)
    // sends it then, so delivery matches the promised ETA instead of arriving
    // instantly. Independent of any "YES" reply — the reading always goes out.
    const readingSendAt = computeReadingSendAt(queueNumber);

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
    // BACKGROUND WORK — runs AFTER the HTTP response is already sent.
    // MUST go through runAfterResponse(): a bare fire-and-forget call is frozen
    // by the Vercel serverless lifecycle the instant this handler returns, which
    // silently killed the LLM + AiSensy work. See lib/background.js.
    // ════════════════════════════════════════════════════════════════════════
    await runAfterResponse(
      () => doBackgroundWork(sessionId, {
        name, phone, dob, pob, tob, question, cards, cardSummary,
        message, history, signals, service, score, status,
        hasContact, visitCount, context, readingSendAt,
      }),
      `chat:bg:${sessionId}`
    );

  } catch (err) {
    const code = err && err.message ? err.message : 'unknown';
    console.error('[chat] failure:', code);

    // The 200 may already be on the wire (background stage). Never try to write
    // a second response — that throws ERR_HTTP_HEADERS_SENT and masks the real error.
    if (res.headersSent) return;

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
    name, phone, dob, pob, tob, question, cards, cardSummary,
    message, history, signals, service, score, status,
    hasContact, visitCount, context, readingSendAt,
  } = ctx;

  const t0 = Date.now();
  console.log(`[chat:bg] START session=${sessionId} phone=${maskPhone(phone)} hasPhone=${Boolean(phone)}`);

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

  // ── 2.5 Classify the lead (1★/2★/3★), schedule the reading, send heads-up ──
  // The confirmation (heads-up) fires now. The reading is SCHEDULED for later
  // (reading_send_at, within the queue window) and dispatched by
  // api/dispatch-readings.js — it is NOT sent here and does NOT depend on a reply.
  // Star rating is additive and independent of the 0–100 lead score.
  const stars = classifyStars({ question, dob, place_of_birth: pob });
  console.log(
    `[chat:bg] CLASSIFIED session=${sessionId} stars=${stars.stars} concern=${stars.detected.concern || 'none'} matches=${JSON.stringify(stars.matches)}`
  );

  const readingSlug = randomBytes(6).toString('hex');
  await updateLead(sessionId, {
    star_rating: stars.stars,
    star_matches: stars.matches,
    reading_page_slug: readingSlug,
    reading_send_at: readingSendAt,
    reading_status: 'pending',
  });
  console.log(
    `[chat:bg] SCHEDULED session=${sessionId} reading_send_at=${readingSendAt} status=pending`
  );

  await sendConfirmationToWhatsApp(sessionId, {
    name, phone, pob, question, stars, score, status, context,
  });

  // ── 3. Generate LLM reading ──────────────────────────────────────────────
  const cardList = cards.length > 0 ? cards.join(', ') : 'The Star';

  // NOTE: card POSITIONS (Past/Present/Future) are deliberately NOT sent to the
  // LLM — feeding them in made every reading a card-by-card walkthrough instead
  // of an answer. cardSummary is still stored and still shown in the WhatsApp
  // message; it just no longer shapes the reading.
  const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';

  const userPromptParts = [];
  userPromptParts.push(`=== THE PERSON ===`);
  userPromptParts.push(`Name: ${firstName}${dob ? ` (born ${dob})` : ''}${pob ? `, living in ${pob}` : ''}.`);
  userPromptParts.push(`\n=== THEIR QUESTION — THIS IS WHAT YOU MUST ANSWER ===`);
  userPromptParts.push(`"${question || message}"`);
  userPromptParts.push(`\n=== CARDS DRAWN (use ONLY these, never invent another) ===`);
  userPromptParts.push(cardList);
  userPromptParts.push(`\n=== WRITE THE READING ===`);
  userPromptParts.push(`Write EXACTLY 2 short paragraphs separated by " ||| " (space + three pipes + space). 90-130 words in total.`);
  userPromptParts.push(`Paragraph 1 — Start with "Hi ${firstName}," then immediately give the ANSWER with genuine feeling:`);
  userPromptParts.push(`  • If the outlook is good: open like "I am really happy to share some wonderful news with you."`);
  userPromptParts.push(`  • If the outlook is difficult: open like "I am sorry to share that ..." — kind and honest, never blunt.`);
  userPromptParts.push(`  Then name the ONE card that most decides the answer and say what it means for THIS question — how likely it is, and a timing window if the cards suggest one.`);
  userPromptParts.push(`Paragraph 2 — Give the cause the cards point to (why it is likely to go this way), ONE piece of practical guidance, and a warm close.`);
  userPromptParts.push(`\n=== RULES (follow every one) ===`);
  userPromptParts.push(`1. Answer THEIR question. Never give a general life reading.`);
  userPromptParts.push(`2. Never label a card by position and never structure the reading as past → then → next. Do not write "Past:", "Present:" or "Future:" anywhere. (Ordinary phrasing such as "in the near future" is perfectly fine.)`);
  userPromptParts.push(`3. Do NOT explain what the cards mean in general. Mention at most 2 cards, and only where they carry the answer. The cards are the reason, not the subject.`);
  userPromptParts.push(`4. Use their name ONCE, in the opening. Never write it again.`);
  userPromptParts.push(`5. Put the emotion on the OVERALL outcome — one clear feeling for the reading as a whole, not a reaction to each card.`);
  userPromptParts.push(`6. Be direct and concrete. No mystical filler, no lists, no headings, no labels like "Paragraph 1".`);
  userPromptParts.push(`7. Do not mention zodiac signs or nakshatras.`);
  userPromptParts.push(`8. Write in the first person, as the reader personally sharing the result.`);
  userPromptParts.push(`\n=== TONE EXAMPLES ===`);
  userPromptParts.push(`Match the SHAPE and warmth of these. Do NOT copy their sentences or their details — write fresh for this person's own question and cards.`);
  userPromptParts.push(`"Hi Renu, I am really happy to share some wonderful news with you. The Knight of Wands came up in your reading, which shows a strong chance of a government job in the next 3 to 6 months. ||| This card points to ambition and swift progress, so your persistence is what turns the corner here. Keep applying steadily and prepare thoroughly for the interviews — the momentum is with you."`);
  userPromptParts.push(`"Hi Kavita, I am sorry to share that the Five of Pentacles came up in your reading, which suggests the property dispute is unlikely to settle in your favour this year. ||| It points to a stretch where support feels thin and costs keep rising, so leaning on one adviser alone may cost you time. Get a second opinion on the paperwork before the next hearing, and pace yourself — this is a long road rather than a closed door."`);

  const enrichedMessage = userPromptParts.join('\n');
  const conversation = [...history, { role: 'user', content: enrichedMessage }];

  // The reading is stored in chat_messages; the dispatcher reads it back when the
  // scheduled send falls due (step 2.5). No WhatsApp send happens here.
  //
  // TIMEOUT BUDGET — the function is hard-killed at maxDuration (60s), which
  // previously destroyed the whole background job mid-flight: a 55s LLM timeout
  // plus ~4s of prior work blew past the wall, so the reading was never stored
  // and the piggyback dispatch never ran. The LLM now gets only what is actually
  // left, capped, leaving room to save the reply and drain the queue afterwards.
  const llmStart = Date.now();
  const elapsed = llmStart - t0;
  const llmTimeout = Math.max(
    LLM_MIN_TIMEOUT_MS,
    Math.min(LLM_MAX_TIMEOUT_MS, BG_BUDGET_MS - elapsed - POST_LLM_RESERVE_MS)
  );
  const provider = process.env.NVIDIA_API_KEY ? 'nvidia' : (process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'NONE_CONFIGURED');
  console.log(`[chat:bg] LLM_START session=${sessionId} provider=${provider} timeoutMs=${llmTimeout} elapsedMs=${elapsed}`);

  try {
    const raw = await askClaude(conversation, llmTimeout);
    const reply = normalizeReading(raw);
    await insertMessages(sessionId, [{ role: 'assistant', content: reply }]);
    console.log(
      `[chat:bg] LLM_OK session=${sessionId} chars=${reply.length} ms=${Date.now() - llmStart}`
    );
  } catch (llmErr) {
    // e.g. nvidia_http_401 / nvidia_not_configured / AbortError (timeout)
    console.error(
      `[chat:bg] LLM_FAIL session=${sessionId} provider=${provider} ms=${Date.now() - llmStart} reason=${llmErr?.name === 'AbortError' ? 'timeout' : (llmErr?.message || 'unknown')}`
    );
    const fallback = `Namaskar ${name || ''}! Your cards ${cardList} have been drawn and I am personally reviewing them for your question. I will send your detailed personalized reading to your WhatsApp very soon. Thank you for your patience, beta.`.trim();
    await insertMessages(sessionId, [{ role: 'assistant', content: fallback }]).catch(() => {});
    console.log(`[chat:bg] LLM_FALLBACK_STORED session=${sessionId}`);
  }

  // ── 4. Opportunistic drain of OTHER leads' due readings ───────────────────
  // Vercel Cron only runs once a day on the Hobby plan, so site traffic is what
  // keeps the reading queue moving: each new submission also sends up to 3
  // readings that have come due. Small batch to stay inside maxDuration; rows
  // are claimed atomically so this can never double-send. Never allowed to
  // affect this lead's own flow.
  const remainingMs = BG_BUDGET_MS - (Date.now() - t0);
  if (remainingMs < 4_000) {
    console.warn(`[chat:bg] DISPATCH_SKIPPED session=${sessionId} remainingMs=${remainingMs} (no time left in budget)`);
  } else {
    try {
      await dispatchDueReadings({ limit: 3, reason: 'piggyback', budgetMs: remainingMs });
    } catch (dispatchErr) {
      console.error(`[chat:bg] DISPATCH_ERROR session=${sessionId} reason=${dispatchErr?.message || dispatchErr}`);
    }
  }

  console.log(`[chat:bg] DONE session=${sessionId} totalMs=${Date.now() - t0}`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// AiSensy — instant confirmation (heads-up). The reading itself is sent LATER by
// api/dispatch-readings.js when reading_send_at falls due (30 min–6 hr).
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Message 1 — instant confirmation / heads-up. Echoes the submitted details,
 * creates + tags the contact (so it routes to the right agent) and invites an
 * optional YES/correction. It does NOT gate the reading — that goes out on a timer.
 */
async function sendConfirmationToWhatsApp(
  sessionId,
  { name, phone, pob, question, stars, score, status, context }
) {
  try {
    const source = context?.pageType === 'tarot-reading' ? 'chat_page' : 'home_page';
    console.log(
      `[chat:bg] CONFIRM_SEND_ATTEMPT session=${sessionId} campaign=${process.env.AISENSY_CAMPAIGN_NAME_CONFIRMATION || 'UNSET'} keyConfigured=${Boolean(process.env.AISENSY_CAMPAIGN_API_KEY)} tag=${stars.stars}-star`
    );

    const waResult = await sendConfirmationTemplate({
      phone,
      name,
      city: pob,
      question,
      starRating: stars.stars,
      leadScore: score,
      leadStatus: status,
      source,
      concern: stars.detected.concern,
    });

    await insertEvent(
      sessionId,
      waResult.ok ? 'whatsapp_confirmation_sent' : 'whatsapp_confirmation_failed',
      0,
      { error: waResult.error || null, msg_id: waResult.msgId || null }
    );

    if (waResult.ok) {
      console.log(
        `[chat:bg] CONFIRM_SENT session=${sessionId} stars=${stars.stars} msgId=${waResult.msgId || 'none'}`
      );
    } else {
      console.error(
        `[chat:bg] CONFIRM_FAILED session=${sessionId} stars=${stars.stars} error=${waResult.error || 'unknown'} httpStatus=${waResult.status ?? 'n/a'}`
      );
    }
  } catch (err) {
    console.error(`[chat:bg] CONFIRM_ERROR session=${sessionId} reason=${err?.message || String(err)}`);
  }
}

/**
 * Normalises the LLM reading into exactly 2 parts joined by " ||| ".
 *
 * The model mostly obeys the separator, but occasionally writes a blank line
 * instead — which would arrive on WhatsApp as one undivided wall of text. This
 * makes the shape a guarantee of the code rather than of the model:
 *   • blank-line paragraphs are converted to the separator
 *   • 3+ parts are merged down into 2
 *   • stray "Paragraph 1:" / "Part 2:" labels are stripped
 */
function normalizeReading(text) {
  let s = String(text || '').trim();
  if (!s) return s;

  // Drop any label the model may have prefixed. Horizontal whitespace only —
  // \s* here would swallow the blank line that separates the paragraphs and
  // collapse the whole reading into one block.
  s = s.replace(/^[ \t]*(paragraph|part)[ \t]*\d[ \t]*[:.\-—][ \t]*/gim, '');

  let parts = s.includes('|||')
    ? s.split(/\s*\|\|\|\s*/)
    : s.split(/\n{2,}/);

  parts = parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (parts.length === 0) return s;

  // Collapse to at most 2 paragraphs — everything after the first joins part 2.
  if (parts.length > 2) parts = [parts[0], parts.slice(1).join(' ')];

  return parts.join(' ||| ');
}

/**
 * Picks when the reading becomes due to send — a random moment INSIDE the same
 * queue window shown to the user, so delivery matches the promised ETA. Returns
 * an ISO timestamp. Buckets mirror the estimatedTime strings in the handler.
 */
function computeReadingSendAt(queueNumber) {
  let loMin, hiMin;
  if (queueNumber <= 120)      { loMin = 30;  hiMin = 60;  }  // "30 minutes to 1 hour"
  else if (queueNumber <= 150) { loMin = 60;  hiMin = 120; }  // "1 to 2 hours"
  else if (queueNumber <= 175) { loMin = 120; hiMin = 240; }  // "2 to 4 hours"
  else                         { loMin = 240; hiMin = 360; }  // "4 to 6 hours"

  // The dispatcher only runs every DISPATCH_INTERVAL_MIN minutes, so a reading
  // scheduled at the very top of the window would be SENT after the window has
  // already closed — i.e. later than the ETA the customer was quoted. Reserve
  // that lag (plus a little slack) so the actual delivery still lands inside
  // the promised range.
  const usableHi = Math.max(loMin + 1, hiMin - DISPATCH_LAG_MARGIN_MIN);
  const minutes = loMin + Math.random() * (usableHi - loMin);
  return new Date(Date.now() + Math.round(minutes * 60_000)).toISOString();
}
