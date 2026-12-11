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
import {
  db,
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
import { isUsableQuestion, sanitizeQuestionCandidate } from '../lib/intakeQuestion.js';
import { generateReading } from '../lib/reading.js';
import { sendReviewImages } from '../lib/reviewImages.js';
import { sendDueReminders } from '../lib/reminders.js';
import { activeProvider } from '../lib/claude.js';
import {
  detectSignals,
  detectServiceInterest,
  computeScore,
  SCORING,
} from '../lib/scoring.js';
import { classifyStars } from '../lib/starClassify.js';
// The thank-you (thank_you_reply_v1) is NOT sent from here — api/whatsapp-incoming.js
// sends it when the visitor's own WhatsApp message arrives, so it lands AFTER
// their message instead of before it. sendConfirmationTemplate/sendThankYouTemplate
// are intentionally not imported here.
import { alreadyAskedEnabled, sendAlreadyAskedTemplate, sendReadingTemplate } from '../lib/aisensy.js';
import { runAfterResponse } from '../lib/background.js';
import { dispatchDueReadings } from '../lib/dispatchReadings.js';
import { releaseTime } from '../lib/quietHours.js';
import { hasOpenPaidOrder } from '../lib/paidFollowup.js';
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
const BG_BUDGET_MS = 53_000;        // total background allowance (7s under the wall)
// The piggyback drain is now only a backstop — pg_cron dispatches every 5 min —
// so most of the budget goes to the LLM. If generation still fails here, the
// dispatcher regenerates before sending, so nothing is lost.
const POST_LLM_RESERVE_MS = 9_000;  // reserved for saving the reply + a short drain
const LLM_MAX_TIMEOUT_MS = 40_000;  // never wait longer than this on the LLM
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
    phone, email, name, dob, pob, tob, question, concern,
    queueNumber: clientQueueNumber,
  } = parsed.value;
  // The free reading uses ONE card (owner decision 2026-12-11), whatever the
  // storefront sent: keep the first card only.
  const cards = Array.isArray(parsed.value.cards) ? parsed.value.cards.filter(Boolean).slice(0, 1) : [];
  const cardSummary = cards[0] || null;

  // Fail closed before phone de-duplication, database writes, Claude or any
  // WhatsApp template. Punctuation alone must never turn greetings such as
  // "?Hii" into a free-reading request.
  const verifiedQuestion = sanitizeQuestionCandidate(question || message);
  if (!isUsableQuestion(verifiedQuestion)) {
    return json(res, 400, {
      error: 'Please enter one clear question before submitting.',
      code: 'question_required',
    });
  }

  try {
    // ── Rate limiting (parallel) ───────────────────────────────────────────
    const ipKeyPromise = clientKey(req);
    const okSession = await rateLimitOk('s:' + sessionId, SESSION_WINDOW_S, SESSION_MAX_HITS);
    if (!okSession) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    const ipKey = await ipKeyPromise;
    const okIp = await rateLimitOk('i:' + ipKey, IP_WINDOW_S, IP_MAX_HITS);
    if (!okIp) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    // ── One free question per phone number ──────────────────────────────────
    // The free reading is once-per-person (matched on the last 10 digits, so
    // '7017647487' and '+917017647487' are the same number). The WEB is no
    // longer blocked — a repeat visitor sees the normal thank-you screen. We
    // instead notify them on WhatsApp with the static 'already_asked_question'
    // template, create NO new lead, and generate NO reading. Fails OPEN on a DB
    // error — a lookup outage must never block a genuine first-time lead.
    if (phone) {
      const priorLead = await findLeadByPhone(phone);
      if (priorLead && priorLead.session_id !== sessionId) {
        console.log(
          `[chat] DUPLICATE session=${sessionId} phone=${maskPhone(phone)} firstSession=${priorLead.session_id} — sending already-asked notice`
        );
        // Send the static "you already asked" template off the response path.
        // The event is logged against the ORIGINAL lead (this session has no row).
        // Skipped only when ALREADY_ASKED_PAUSED=true (see lib/aisensy.js).
        if (alreadyAskedEnabled()) runAfterResponse(async () => {
          // Mid paid-follow-up (feedback, offer, payment, answer pending): an
          // "already asked" template would cross those messages in one chat.
          if (await hasOpenPaidOrder(phone)) {
            await insertEvent(priorLead.session_id, 'already_asked_notice_skipped', 0, { reason: 'open_paid_order', repeat_session: sessionId }).catch(() => {});
            return;
          }
          const waResult = await sendAlreadyAskedTemplate({ phone, name });
          await insertEvent(
            priorLead.session_id,
            waResult.ok ? 'already_asked_notice_sent' : 'already_asked_notice_failed',
            0,
            { error: waResult.error || null, dest: waResult.dest || null, repeat_session: sessionId }
          ).catch(() => {});
        }, `dup:${sessionId}`);

        // Same thank-you the frontend shows for a normal submission.
        return json(res, 200, {
          reply: `Namaskar ${name || ''}! Thank you for your question. You will get your personalized answer from Dr. Sneha Jain on your WhatsApp.`.replace(/\s+/g, ' ').trim(),
          leadCaptured: true,
        });
      }
    }

    // ── Insert lead (the ONE critical await before responding) ──────────────
    // Establish the delivery state in the same critical write as the lead. A
    // fast visitor can send the pre-filled WhatsApp message before background
    // enrichment runs; the inbound webhook must already see the queue number
    // and reading schedule so it can send the immediate thank-you.
    const screened = screenQuestion(verifiedQuestion);
    const queueNumber = screened.blocked
      ? null
      : (clientQueueNumber || (Math.floor(Math.random() * 61) + 90));
    const readingSendAt = screened.blocked ? null : computeReadingSendAt();

    const leadFields = {
      name: name || null,
      phone: phone || null,
      email: email || null,
      dob: dob || null,
      pob: pob || null,
      tob: tob || null,
      question: verifiedQuestion,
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
      readingSendAt,
      readingStatus: readingSendAt ? 'pending' : null,
      starMatches: readingSendAt ? { queue_number: queueNumber } : null,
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
    // The queue number is cosmetic; the promise is the same for everyone —
    // every reading is delivered inside half an hour, whatever position is shown.
    // (The frontend renders its own 90–150 number on the thank-you screen; this
    // is kept for the response payload + logs.)
    // Prefer the queue number the web thank-you screen already showed the
    // visitor, so the WhatsApp thank-you (thank_you_reply_v1) displays the SAME
    // number. Falls back to a fresh 90–150 if the client didn't send one.
    const estimatedTime = '15 to 30 minutes';

    // When the reading WhatsApp becomes due — a random moment inside the same
    // queue window the user is shown. The dispatcher (api/dispatch-readings.js)
    // sends it then, so delivery matches the promised ETA instead of arriving
    // instantly. Independent of any "YES" reply — the reading always goes out.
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
        name, phone, dob, pob, tob, question: verifiedQuestion, concern, cards, cardSummary,
        message, history, signals, service, score, status,
        hasContact, visitCount, context, readingSendAt, queueNumber,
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
    name, phone, dob, pob, tob, question: verifiedQuestion, concern, cards, cardSummary,
    message, history, signals, service, score, status,
    hasContact, visitCount, context, readingSendAt, queueNumber,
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
      question: verifiedQuestion,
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

  // ── 2.5 Classify the lead (1★/2★/3★) and schedule the reading ─────────────
  // NO confirmation WhatsApp is sent from here any more. In the current flow the
  // visitor sends the FIRST WhatsApp message themselves (the web redirects them
  // to wa.me with a pre-filled form). Their message opens the 24h WhatsApp
  // window, which is what makes the scheduled reading reply deliver reliably.
  // The reading is SCHEDULED for later (reading_send_at, 15–30 min) and
  // dispatched by api/dispatch-readings.js; the star tag is applied on that send.
  // Star rating is additive and independent of the 0–100 lead score.
  const stars = classifyStars({ question: verifiedQuestion, dob, place_of_birth: pob });
  console.log(
    `[chat:bg] CLASSIFIED session=${sessionId} stars=${stars.stars} concern=${stars.detected.concern || 'none'} matches=${JSON.stringify(stars.matches)}`
  );

  const readingSlug = randomBytes(6).toString('hex');
  await updateLead(sessionId, {
    star_rating: stars.stars,
    // queue_number rides inside star_matches so api/whatsapp-incoming.js can echo
    // the SAME number the web thank-you screen showed — no schema change needed.
    star_matches: {
      ...stars.matches,
      queue_number: queueNumber,
      ...(concern ? { selected_concern: concern } : {}),
    },
    reading_page_slug: readingSlug,
    reading_send_at: readingSendAt,
    reading_status: 'pending',
  });
  console.log(
    `[chat:bg] SCHEDULED session=${sessionId} reading_send_at=${readingSendAt} status=pending`
  );

  // NOTE: the thank-you (thank_you_reply_v1) is NOT sent here any more. It is
  // sent by api/whatsapp-incoming.js when the visitor's own WhatsApp message
  // arrives, so it lands AFTER their message. The queue number was stored in
  // star_matches (above) so that webhook can echo the same one.

  // ── 3. Generate the reading ──────────────────────────────────────────────
  // On failure NOTHING is stored. The old code saved a placeholder ("your cards
  // have been drawn, I am reviewing them") which the dispatcher then delivered
  // as the reading — the customer got a card list and no answer. Storing nothing
  // makes the dispatcher regenerate it when the send falls due, so a transient
  // LLM timeout here repairs itself before anything reaches WhatsApp.
  //
  // TIMEOUT BUDGET — the function is hard-killed at maxDuration (60s). The LLM
  // gets only what is actually left, capped, leaving room to save the reply and
  // drain the queue afterwards.
  // Two attempts inside the window rather than one long wait: successful
  // generations return in 6-24s, while failures stall to the full timeout, so a
  // quick retry beats waiting longer on a stalled request.
  const elapsed = Date.now() - t0;
  const llmWindow = Math.max(
    LLM_MIN_TIMEOUT_MS * 2,
    Math.min(LLM_MAX_TIMEOUT_MS, BG_BUDGET_MS - elapsed - POST_LLM_RESERVE_MS)
  );
  const llmTimeout = Math.max(LLM_MIN_TIMEOUT_MS, Math.floor(llmWindow / 2));
  const provider = activeProvider();
  console.log(`[chat:bg] LLM_START session=${sessionId} provider=${provider} perAttemptMs=${llmTimeout} windowMs=${llmWindow} elapsedMs=${elapsed}`);

  const reading = await generateReading(
    { name, dob, pob, question: verifiedQuestion, concern, cards },
    { timeoutMs: llmTimeout, attempts: 2, label: `chat:bg:${sessionId}` }
  );

  if (reading) {
    await insertMessages(sessionId, [{ role: 'assistant', content: reading }]);
    console.log(`[chat:bg] READING_STORED session=${sessionId} chars=${reading.length}`);

    // TESTING (READING_DELAY_MODE=instant): deliver THIS lead's reading right
    // here, in the same run, instead of leaving it for the dispatcher (which
    // could be ~2 min behind on a slow LLM). Atomic claim (pending → sending)
    // means the cron/piggyback can never also send it. Production (env unset)
    // skips this and uses the normal scheduled dispatch.
    if (process.env.READING_DELAY_MODE === 'instant') {
      try {
        const { data: claimed } = await db()
          .from('leads')
          .update({ reading_status: 'sending' })
          .eq('session_id', sessionId)
          .eq('reading_status', 'pending')
          .select('session_id, star_matches');
        if (claimed && claimed.length) {
          const waRes = await sendReadingTemplate({
            phone,
            name,
            question: verifiedQuestion,
            cardSummary,
            cards,
            readingText: reading,
            starRating: stars.stars,
            concern,
          });
          const retryableConfigError = [
            'aisensy_not_configured',
            'monthly_horoscope_url_not_configured',
            'campaign_name_not_configured',
          ].includes(waRes.error);
          await updateLead(sessionId, {
            reading_status: waRes.ok ? 'sent' : (retryableConfigError ? 'pending' : 'failed'),
            whatsapp_sent: Boolean(waRes.ok),
            whatsapp_msg_id: waRes.msgId || null,
          });
          await insertEvent(
            sessionId,
            waRes.ok ? 'whatsapp_reading_delivered' : 'whatsapp_reading_failed',
            0,
            { error: waRes.error || null, dest: waRes.dest || null, via: 'instant' }
          ).catch(() => {});
          console.log(`[chat:bg] INSTANT_SEND session=${sessionId} ok=${waRes.ok} err=${waRes.error || 'none'} dest=${waRes.dest || '-'}`);

          // Concern-matched review images (no-op unless the reviews campaign env
          // is set). Best-effort, only after the reading itself was accepted.
          // The reviews_sent flag is set on success so a later reprocess/reset can
          // never re-send them — the same idempotency guard the dispatcher uses.
          // Since 28 Oct the images go 30 min later, with reading_suggestion; set
          // REVIEWS_WITH_READING=true to send them with the reading again.
          if (waRes.ok && process.env.AISENSY_CAMPAIGN_NAME_REVIEWS && process.env.REVIEWS_WITH_READING === 'true' && !claimed[0]?.star_matches?.reviews_sent) {
            const rev = await sendReviewImages({ phone, name, concern, question: verifiedQuestion }).catch(() => ({ ok: false }));
            if (rev.ok) {
              const { data: L } = await db().from('leads').select('star_matches').eq('session_id', sessionId).maybeSingle();
              await updateLead(sessionId, { star_matches: { ...(L?.star_matches || {}), reviews_sent: true } }).catch(() => {});
            }
          }
        }
      } catch (instErr) {
        // Fall back to the dispatcher — the row stays claimable / regenerable.
        console.error(`[chat:bg] INSTANT_SEND_ERROR session=${sessionId} reason=${instErr?.message || instErr}`);
        await updateLead(sessionId, { reading_status: 'pending' }).catch(() => {});
      }
    }
  } else {
    console.warn(`[chat:bg] READING_DEFERRED session=${sessionId} — dispatcher will regenerate at send time`);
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
    // Opportunistic 1-hour reminder pass (no-op unless the reminder campaign env
    // is set). Small batch; never allowed to affect this lead's own flow.
    await sendDueReminders({ limit: 5, reason: 'piggyback' }).catch((remErr) => {
      console.error(`[chat:bg] REMINDER_ERROR session=${sessionId} reason=${remErr?.message || remErr}`);
    });
  }

  console.log(`[chat:bg] DONE session=${sessionId} totalMs=${Date.now() - t0}`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// NOTE: the outbound "confirmation / heads-up" WhatsApp was REMOVED. The visitor
// now sends the first WhatsApp message themselves (the web redirects them to
// wa.me with a pre-filled form). Only the reading (api/dispatch-readings.js) is
// sent by us, 15–30 min later, once their message has opened the 24h window.
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Picks when the reading becomes due to send — a random moment INSIDE the same
 * queue window shown to the user, so delivery matches the promised ETA. Returns
 * an ISO timestamp. Buckets mirror the estimatedTime strings in the handler.
 */
function computeReadingSendAt() {
  // TESTING SWITCH: READING_DELAY_MODE=instant makes the reading due right now,
  // so the piggyback drain (end of this same background run) sends it within
  // seconds. NOTE for the current flow: instant mode sends the reading before
  // the visitor has messaged our number, so the 24h window is not open yet and
  // the template can silently fail to deliver — leave this UNSET in production
  // so the 15–30 min delay gives them time to send their message first.
  if (process.env.READING_DELAY_MODE === 'instant') {
    return new Date(Date.now() - 1000).toISOString();
  }

  const loMin = 15;
  const hiMin = 30; // every reading is promised inside half an hour

  // The dispatcher only runs every few minutes, so a reading scheduled at the
  // very top of the window would be SENT after the half hour had already passed.
  // Reserve that lag so actual delivery still lands inside the promise.
  const usableHi = Math.max(loMin + 1, hiMin - DISPATCH_LAG_MARGIN_MIN);
  const minutes = loMin + Math.random() * (usableHi - loMin);
  const candidate = new Date(Date.now() + Math.round(minutes * 60_000));

  // Quiet hours: if the reading would fall due at night (8 PM–8 AM IST), hold it
  // to a staggered ~8 AM IST release, so it reads as Dr. Sneha answering in the
  // morning. Daytime submissions are returned unchanged. See lib/quietHours.js.
  return releaseTime(candidate).toISOString();
}
