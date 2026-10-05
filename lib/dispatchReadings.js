/**
 * Drains scheduled readings that are now due and sends them via AiSensy.
 *
 * Called from two places:
 *   1. api/dispatch-readings.js — the cron/webhook endpoint (larger batch).
 *   2. api/chat.js background work — an opportunistic drain on each new
 *      submission (small batch). This is what makes delivery work WITHOUT any
 *      external scheduler: traffic to the site keeps the queue moving.
 *
 * Safe to run concurrently: each row is claimed atomically (pending → sending),
 * so a reading can never be sent twice even if the cron and a live request
 * overlap.
 */

import { db, updateLead, insertEvent, insertMessages } from './supabase.js';
import { sendReadingTemplate, sendThankYouTemplate } from './aisensy.js';
import { generateReading, prepareReadingText, GRACEFUL_FALLBACK } from './reading.js';
import { sendReviewImages } from './reviewImages.js';
import { isQuietHours } from './quietHours.js';
import {
  isBannedReadingQuestion,
  isHardRejectedIntakeQuestion,
  sanitizeQuestionCandidate,
} from './intakeQuestion.js';
import { getDirectSessionStrict, isDirectAutomationPaused } from './waDirect.js';
import { finalizeDueDirectIntakes } from './waDirectIntake.js';

// A reading whose send is overdue by more than this, and which still cannot be
// generated, is sent with the graceful wording rather than left pending
// forever. Bounded so a prolonged LLM outage never strands a customer.
const GRACEFUL_AFTER_MS = 3 * 60 * 60 * 1000; // 3 hours past due

// A 'sending' claim older than this is assumed abandoned (the run that claimed
// it was killed) and is returned to the queue by the next dispatch.
const STUCK_CLAIM_MS = 8 * 60 * 1000; // 8 minutes

// When the dispatcher sends the thank-you ITSELF (a lead whose thank-you was not
// already delivered by the incoming-message webhook — typically the morning
// drain of night submissions, where the thank-you and reading would otherwise go
// out together), the reading is pushed this far into the future so the two
// WhatsApp messages don't arrive in the same minute. A later dispatch tick then
// delivers the reading. Override with MORNING_THANKYOU_READING_GAP_MIN (minutes).
const THANK_YOU_READING_GAP_MS = Math.max(
  60_000,
  Math.round(Number(process.env.MORNING_THANKYOU_READING_GAP_MIN ?? 5) * 60_000)
); // default 5 minutes

// The reading is gated behind a delivered thank-you. Transient send failures
// (AiSensy plan lapse / webhook expiry, brief provider outages) are RETRIED so a
// lead recovers automatically once the account is restored — a thank-you that
// succeeds at ANY age still delivers the reading. But once a lead has been unable
// to get its thank-you out for longer than this cap, stop retrying and mark it
// failed, so a permanently-unreachable number can never loop forever (the runaway
// that logged thousands of "Invalid Number" attempts). Generous by default so a
// multi-hour outage always recovers.
const THANK_YOU_MAX_RETRY_MS = (Number(process.env.THANK_YOU_MAX_RETRY_HOURS) || 72) * 60 * 60 * 1000;

// Regeneration is only attempted when at least this much of the run's budget
// remains, so a row can never be claimed and then abandoned mid-generation.
const REGEN_MIN_BUDGET_MS = 22_000;

// Nobody is waiting on a dispatch run — the reading is already late by design —
// so generation here gets far longer than at submit time, where the visitor is
// watching a loading screen. This is what makes a slow LLM a non-issue.
const REGEN_MAX_TIMEOUT_MS = 22_000; // per attempt; two attempts are made
const REGEN_SEND_RESERVE_MS = 8_000;

// Hard ceiling on how many times a single lead's reading may be regenerated
// across cron passes. Each regen is 2 Sonnet calls; without this a lead whose
// output never satisfies the quality gate would be regenerated every 5 minutes
// for the full GRACEFUL_AFTER_MS window (~dozens of wasted calls). Once hit, we
// stop generating and send the graceful fallback instead. Counter lives in
// leads.star_matches.regen_count.
const REGEN_MAX_ATTEMPTS = Number(process.env.READING_REGEN_MAX_ATTEMPTS) || 3;

async function cancelIfAgentIntervened(supabase, lead, reason, stage) {
  const session = await getDirectSessionStrict(lead.phone);
  if (!isDirectAutomationPaused(session)) return false;

  const { data, error } = await supabase
    .from('leads')
    .update({ reading_status: 'failed' })
    .eq('session_id', lead.session_id)
    .eq('whatsapp_sent', false)
    .in('reading_status', ['pending', 'sending'])
    .select('session_id');
  if (error) throw new Error('agent_reading_cancel_failed: ' + error.message);

  if (data && data.length) {
    await insertEvent(lead.session_id, 'reading_cancelled_agent_intervened', 0, {
      via: `dispatch:${reason}`,
      stage,
      chat_state: session.chat_state,
    }).catch(() => {});
  }
  console.warn(`[dispatch:${reason}] AGENT_INTERVENED session=${lead.session_id} stage=${stage}`);
  return true;
}

async function claimIsStillActive(supabase, sessionId) {
  const { data, error } = await supabase
    .from('leads')
    .select('reading_status, whatsapp_sent')
    .eq('session_id', sessionId)
    .maybeSingle();
  if (error) throw new Error('reading_claim_check_failed: ' + error.message);
  return Boolean(data && data.reading_status === 'sending' && !data.whatsapp_sent);
}

async function outboundClaimGuard(supabase, lead, reason, stage) {
  if (await cancelIfAgentIntervened(supabase, lead, reason, stage)) return false;
  return claimIsStillActive(supabase, lead.session_id);
}

/** Never let a dispatcher retry overwrite an intervention cancellation. */
async function releaseActiveClaim(supabase, sessionId, patch) {
  const { data, error } = await supabase
    .from('leads')
    .update(patch)
    .eq('session_id', sessionId)
    .eq('reading_status', 'sending')
    .select('session_id');
  if (error) throw new Error('reading_claim_release_failed: ' + error.message);
  return Boolean(data && data.length);
}

/**
 * @param {Object}  [opts]
 * @param {number}  [opts.limit=15]   max readings to send in this run
 * @param {string}  [opts.reason]     label for logs ('cron' | 'piggyback')
 * @param {number}  [opts.budgetMs]   stop starting new sends after this long
 */
export async function dispatchDueReadings({ limit = 15, reason = 'cron', budgetMs = 52_000 } = {}) {
  const startedAt = Date.now();
  let supabase;
  try {
    supabase = db();
  } catch {
    return { ok: false, error: 'supabase_not_configured', due: 0, sent: 0, failed: 0, skipped: 0 };
  }

  // Finalize at most one direct-WhatsApp intake that has been quiet for five
  // minutes. The row itself is the durable timer; no webhook request sleeps.
  // Reserve enough of this run for already-due readings so website delivery is
  // not starved by the additional intake work.
  let intake = { ok: true, due: 0, finalized: 0, skipped: 0 };
  const intakeBudgetMs = Math.min(38_000, Math.max(0, budgetMs - 12_000));
  // How many due direct intakes one run may finalize. The per-run time budget
  // still bounds the real count (each finalize does a Haiku classify + a
  // best-effort reading gen), but a limit of 1 throttled the pipeline to one
  // intake per cron tick and let bursts of ad traffic back up for hours. Tune
  // with WHATSAPP_INTAKE_FINALIZE_LIMIT without a redeploy.
  const finalizeLimit = Math.max(1, Math.min(30, Number(process.env.WHATSAPP_INTAKE_FINALIZE_LIMIT ?? 10)));
  if (intakeBudgetMs >= 8_000) {
    try {
      intake = await finalizeDueDirectIntakes({
        limit: finalizeLimit,
        reason,
        budgetMs: intakeBudgetMs,
      });
    } catch (error) {
      intake = { ok: false, error: error?.message || 'intake_finalize_failed', due: 0, finalized: 0, skipped: 0 };
      console.error(`[dispatch:${reason}] direct intake finalizer failed: ${intake.error}`);
    }
  }

  // QUIET HOURS — nothing is delivered at night (8 PM–8 AM IST). Held readings
  // become due at ~8 AM and drain then; until the window closes the dispatcher
  // sends nothing. This is the authoritative pause (belt-and-braces beyond the
  // reading_send_at scheduling), so pre-existing/edge rows are held too.
  if (isQuietHours()) {
    console.log(`[dispatch:${reason}] quiet hours (IST) - holding all sends until ~8 AM`);
    return { ok: true, quiet: true, due: 0, sent: 0, failed: 0, skipped: 0, intake };
  }

  const nowIso = new Date().toISOString();

  // RECOVERY — a row claimed as 'sending' whose run then died (function killed
  // mid-regeneration, for instance) would otherwise sit stranded forever. Any
  // claim older than STUCK_CLAIM_MS goes back in the queue. Safe: a claim only
  // lives this long if the run that made it never finished.
  const staleBefore = new Date(Date.now() - STUCK_CLAIM_MS).toISOString();
  const { data: recovered } = await supabase
    .from('leads')
    .update({ reading_status: 'pending' })
    .eq('reading_status', 'sending')
    .lt('updated_at', staleBefore)
    .select('session_id');
  if (recovered && recovered.length) {
    console.warn(`[dispatch:${reason}] RECOVERED ${recovered.length} stuck claim(s): ${recovered.map(r => r.session_id).join(', ')}`);
  }

  const { data: due, error } = await supabase
    .from('leads')
    .select('session_id, full_name, phone, dob, place_of_birth, question, card_summary, card_1, card_2, card_3, star_rating, star_matches, reading_send_at, created_at')
    .eq('reading_status', 'pending')
    .lte('reading_send_at', nowIso)
    .order('reading_send_at', { ascending: true })
    .limit(limit);

  if (error) {
    console.error(`[dispatch:${reason}] query failed:`, error.message);
    return { ok: false, error: 'query_failed', due: 0, sent: 0, failed: 0, skipped: 0, intake };
  }

  const dueCount = (due || []).length;
  if (dueCount === 0) return { ok: true, due: 0, sent: 0, failed: 0, skipped: 0, intake };

  console.log(`[dispatch:${reason}] ${dueCount} reading(s) due`);

  let sent = 0, failed = 0, skipped = 0;

  for (const lead of due) {
    if (Date.now() - startedAt > budgetMs) {
      skipped += 1;
      console.warn(`[dispatch:${reason}] time budget reached — leaving the rest pending`);
      break;
    }

    const sid = lead.session_id;
    const resolvedQuestion = sanitizeQuestionCandidate(lead.question);

    // A scheduled reading belongs to the bot only while no human owns the
    // conversation. Check before claiming so a known intervention consumes no
    // template or LLM credit.
    if (await cancelIfAgentIntervened(supabase, lead, reason, 'before_claim')) {
      skipped++;
      continue;
    }

    // Last line of defence: a Click-to-WhatsApp ad placeholder ("Can I get
    // more info on this?", "sent", "done", etc.) must never spend an LLM call
    // or become a reading template. Intake rejects these first; this guard also
    // protects any contaminated row created before that fix was deployed.
    const classifierValidated = lead.star_matches?.intake_validated === true
      && ['one_concern', 'multiple_concerns'].includes(lead.star_matches?.resolver_decision)
      && Boolean(lead.star_matches?.selected_concern);
    const invalidQuestion = isHardRejectedIntakeQuestion(resolvedQuestion)
      || (!classifierValidated && isBannedReadingQuestion(resolvedQuestion));
    if (invalidQuestion) {
      await updateLead(sid, { reading_status: 'failed' });
      await insertEvent(sid, 'reading_blocked_invalid_question', 0, {
        via: `dispatch:${reason}`,
      }).catch(() => {});
      failed++;
      console.error(`[dispatch:${reason}] INVALID_QUESTION_BLOCKED session=${sid}`);
      continue;
    }

    // Atomic claim: only one runner can flip pending → sending.
    const { data: claimed } = await supabase
      .from('leads')
      .update({ reading_status: 'sending' })
      .eq('session_id', sid)
      .eq('reading_status', 'pending')
      .select('session_id');
    if (!claimed || claimed.length === 0) { skipped++; continue; }

    // The intervention webhook may race the due-row query/claim. Re-check after
    // the atomic claim and before either outbound message.
    if (await cancelIfAgentIntervened(supabase, lead, reason, 'after_claim')) {
      skipped++;
      continue;
    }

    // Deferred thank-you: when the thank-you has NOT already gone out via the
    // incoming-message webhook, this lead is being released with its thank-you and
    // reading TOGETHER — the classic case being a night submission held through
    // quiet hours and drained the next morning. Sending both back-to-back is what
    // made them land in the same minute (the ~8:05 AM collision). So send the
    // thank-you now, then push the reading a few minutes out (below) instead of
    // sending it in this same pass. Daytime leads whose visitor already messaged
    // skip this block entirely (flag set by the webhook) and are unaffected.
    if (!(lead.star_matches && lead.star_matches.thank_you_sent)) {
      let tyRes;
      try {
        tyRes = await sendThankYouTemplate({
          phone: lead.phone,
          name: lead.full_name,
          queueNo: lead.star_matches && lead.star_matches.queue_number,
          starRating: lead.star_rating,
          concern: lead.star_matches?.selected_concern,
          beforeSend: () => outboundClaimGuard(
            supabase,
            lead,
            reason,
            'thank_you_external_send_guard',
          ),
        });
      } catch (tyErr) {
        tyRes = { ok: false, error: tyErr?.message || String(tyErr) };
      }

      if (tyRes.ok) {
        await updateLead(sid, { star_matches: { ...(lead.star_matches || {}), thank_you_sent: true } });
      }
      await insertEvent(
        sid,
        tyRes.ok ? 'thank_you_sent' : 'thank_you_failed',
        0,
        { error: tyRes.error || null, dest: tyRes.dest || null, msg_id: tyRes.msgId || null, queue_no: (lead.star_matches && lead.star_matches.queue_number) || null, via: `dispatch:${reason}` }
      ).catch(() => {});
      console.log(`[dispatch:${reason}] THANK_YOU session=${sid} ok=${tyRes.ok} queue=${(lead.star_matches && lead.star_matches.queue_number) || '-'} err=${tyRes.error || 'none'}`);

      // Message 2 must never overtake message 1. If the thank-you was not
      // accepted, release the reading claim and retry the thank-you on a later
      // dispatcher tick. A permanently invalid phone cannot recover.
      if (!tyRes.ok) {
        if (tyRes.error === 'invalid_phone') {
          await updateLead(sid, { reading_status: 'failed' });
          failed++;
          continue;
        }
        // Bounded retry: give up only after the cap, so transient provider
        // outages recover automatically but a permanently-failing lead cannot
        // loop for weeks.
        const ageMs = Date.now() - new Date(lead.created_at).getTime();
        if (ageMs > THANK_YOU_MAX_RETRY_MS) {
          await updateLead(sid, { reading_status: 'failed' });
          await insertEvent(sid, 'reading_failed_thank_you_expired', 0, {
            error: tyRes.error || null, age_hours: Math.round(ageMs / 3_600_000),
          }).catch(() => {});
          failed++;
          console.warn(`[dispatch:${reason}] THANK_YOU_GIVE_UP session=${sid} age_h=${Math.round(ageMs / 3_600_000)} err=${tyRes.error || 'none'}`);
          continue;
        }
        const retryAt = new Date(Date.now() + THANK_YOU_READING_GAP_MS).toISOString();
        const released = await releaseActiveClaim(supabase, sid, {
          reading_status: 'pending',
          reading_send_at: retryAt,
        });
        skipped++;
        if (released) {
          console.warn(`[dispatch:${reason}] THANK_YOU_RETRY session=${sid} next_attempt_at=${retryAt}`);
        } else {
          console.warn(`[dispatch:${reason}] THANK_YOU_RETRY_ABORTED session=${sid} claim no longer active`);
        }
        if (tyRes.error === 'aisensy_not_configured') break;
        continue;
      }

      // …then space the reading apart from the thank-you just sent. Re-schedule it
      // THANK_YOU_READING_GAP_MS out and release the claim (back to 'pending'); a
      // later dispatch tick — pg_cron every 5 min, or a piggyback drain — delivers
      // the reading then. thank_you_sent is now set, so that pass skips this block
      // and goes straight to the reading. Net effect: the thank-you and the reading
      // arrive ≥5 min apart instead of in the same minute. Only leads whose two
      // messages would otherwise go out together are touched; every other lead
      // (thank-you already sent) is completely unaffected.
      const nextSendAt = new Date(Date.now() + THANK_YOU_READING_GAP_MS).toISOString();
      const released = await releaseActiveClaim(supabase, sid, {
        reading_status: 'pending',
        reading_send_at: nextSendAt,
      });
      if (released) {
        console.log(`[dispatch:${reason}] READING_SPACED session=${sid} next_send_at=${nextSendAt} gapMs=${THANK_YOU_READING_GAP_MS}`);
      } else {
        console.warn(`[dispatch:${reason}] READING_SPACING_ABORTED session=${sid} claim no longer active`);
      }
      continue;
    }

    // The reading text was stored at submission time.
    const { data: msg } = await supabase
      .from('chat_messages')
      .select('content')
      .eq('session_id', sid)
      .eq('role', 'assistant')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const cards = [lead.card_1, lead.card_2, lead.card_3].filter(Boolean);
    const stored = prepareReadingText(msg?.content || '', {
      name: lead.full_name,
      cards,
    });
    let readingText = stored.text;

    // SELF-HEAL: regenerate missing, placeholder, overlong or old-format text.
    // This also prevents readings queued before v5 from bypassing the new
    // 40-55-word, useful-but-bounded, no-greeting and no-card-name contract.
    const regenCount = Number(lead.star_matches?.regen_count || 0);
    if (!stored.usable && regenCount >= REGEN_MAX_ATTEMPTS) {
      // Cap reached: stop burning Sonnet calls on a lead whose output never
      // passes the quality gate. Send the graceful fallback and let the row
      // proceed to the normal send path below.
      readingText = GRACEFUL_FALLBACK;
      console.warn(`[dispatch:${reason}] REGEN_CAP_HIT session=${sid} count=${regenCount} — sending graceful fallback`);
    } else if (!stored.usable) {
      // Only start generating if there is genuinely time to finish AND send.
      // Otherwise hand the row straight back — a claim abandoned mid-generation
      // is what strands a reading in 'sending'.
      const budgetLeft = budgetMs - (Date.now() - startedAt);
      if (budgetLeft < REGEN_MIN_BUDGET_MS) {
        await releaseActiveClaim(supabase, sid, { reading_status: 'pending' });
        skipped++;
        console.warn(`[dispatch:${reason}] REGEN_DEFERRED session=${sid} budgetLeftMs=${budgetLeft}`);
        continue;
      }

      console.log(`[dispatch:${reason}] REGENERATING session=${sid} storedProblems=${stored.quality.problems.join(',') || 'missing_or_placeholder'}`);
      const fresh = await generateReading(
        {
          name: lead.full_name,
          dob: lead.dob,
          pob: lead.place_of_birth,
          question: resolvedQuestion,
          concern: lead.star_matches?.selected_concern || '',
          cards,
        },
        // TWO attempts rather than one long one. Successful generations return
        // in 6-24s; failures stall to the full timeout instead of nearly
        // finishing, so a second shorter try beats waiting longer on a stall.
        {
          timeoutMs: Math.min(REGEN_MAX_TIMEOUT_MS, Math.floor((budgetLeft - REGEN_SEND_RESERVE_MS) / 2)),
          attempts: 2,
          label: `dispatch:${reason}:${sid}`,
        }
      );

      if (fresh) {
        readingText = fresh;
        await insertMessages(sid, [{ role: 'assistant', content: fresh }]).catch(() => {});
        console.log(`[dispatch:${reason}] REGENERATED session=${sid} chars=${fresh.length}`);
      } else {
        // This regen produced nothing usable. Persist the incremented count so
        // REGEN_MAX_ATTEMPTS eventually stops the loop even before the 3h window.
        await updateLead(sid, {
          star_matches: { ...(lead.star_matches || {}), regen_count: regenCount + 1 },
        }).catch(() => {});
        const overdueMs = Date.now() - new Date(lead.reading_send_at).getTime();
        if (overdueMs < GRACEFUL_AFTER_MS) {
          // Put it back and try again on the next tick — better a short delay
          // than delivering a reading with no answer in it.
          await releaseActiveClaim(supabase, sid, { reading_status: 'pending' });
          skipped++;
          console.warn(`[dispatch:${reason}] REQUEUED session=${sid} regenCount=${regenCount + 1}/${REGEN_MAX_ATTEMPTS} (generation failed, ${Math.round(overdueMs / 60000)}min overdue)`);
          continue;
        }
        readingText = GRACEFUL_FALLBACK;
        console.warn(`[dispatch:${reason}] GRACEFUL_SEND session=${sid} (still failing after 3h overdue)`);
      }
    }

    // Final handoff/race barrier. Generation can take several seconds; an agent
    // may intervene while it is running. The intervention handler flips the
    // claimed row to failed, and these two checks prevent the external send.
    if (await cancelIfAgentIntervened(supabase, lead, reason, 'before_reading_send')) {
      skipped++;
      continue;
    }
    if (!(await claimIsStillActive(supabase, sid))) {
      skipped++;
      console.warn(`[dispatch:${reason}] READING_SEND_ABORTED session=${sid} claim no longer active`);
      continue;
    }

    const waResult = await sendReadingTemplate({
      phone: lead.phone,
      name: lead.full_name,
      question: resolvedQuestion,
      cardSummary: lead.card_summary,
      cards,
      readingText,
      starRating: lead.star_rating,
      concern: lead.star_matches?.selected_concern,
      beforeSend: () => outboundClaimGuard(
        supabase,
        lead,
        reason,
        'reading_external_send_guard',
      ),
    });

    if (waResult.ok) {
      await updateLead(sid, {
        reading_status: 'sent',
        whatsapp_sent: true,
        whatsapp_msg_id: waResult.msgId || null,
      });
      // "delivered" = AiSensy accepted the send; WhatsApp-level delivery has no
      // feedback on the campaign API. dest records the exact number targeted.
      await insertEvent(sid, 'whatsapp_reading_delivered', 0, { msg_id: waResult.msgId || null, dest: waResult.dest || null });
      sent++;
      console.log(`[dispatch:${reason}] READING_SENT session=${sid} msgId=${waResult.msgId || 'none'}`);

      // Concern-matched social-proof review images. No-op unless the reviews
      // campaign env is set; best-effort and once per lead, AFTER the reading is
      // safely sent so it can never disturb the reading itself. Skipped when the
      // "reading" was the graceful-fallback placeholder — reviews must follow a
      // REAL reading, not a "needs more time" holding message.
      if (process.env.AISENSY_CAMPAIGN_NAME_REVIEWS
        && !lead.star_matches?.reviews_sent
        && readingText !== GRACEFUL_FALLBACK) {
        const rev = await sendReviewImages({
          phone: lead.phone,
          name: lead.full_name,
          concern: lead.star_matches?.selected_concern || '',
          question: resolvedQuestion,
        }).catch(() => ({ ok: false }));
        if (rev.ok) {
          await updateLead(sid, {
            star_matches: { ...(lead.star_matches || {}), reviews_sent: true },
          }).catch(() => {});
        }
      }
    } else if (['send_cancelled_by_guard', 'send_guard_failed'].includes(waResult.error)) {
      // The external API was never called. A takeover handler may already have
      // changed the row to failed; otherwise return a transient guard-check
      // failure to pending so a later run can safely re-evaluate it.
      if (await claimIsStillActive(supabase, sid)) {
        await releaseActiveClaim(supabase, sid, { reading_status: 'pending' });
      }
      await insertEvent(sid, 'whatsapp_reading_blocked_by_send_guard', 0, {
        error: waResult.error,
        via: `dispatch:${reason}`,
      }).catch(() => {});
      skipped++;
      console.warn(`[dispatch:${reason}] READING_GUARD_BLOCKED session=${sid} error=${waResult.error}`);
    } else if (
      waResult.error === 'aisensy_not_configured'
      || waResult.error === 'monthly_horoscope_url_not_configured'
      || waResult.error === 'campaign_name_not_configured'
      || /template params does not match the campaign/i.test(String(waResult.error || ''))
    ) {
      // Shared configuration problem - un-claim and stop. Marking the lead as
      // failed here would lose a valid reading for an operator-fixable setting.
      await releaseActiveClaim(supabase, sid, { reading_status: 'pending' });
      skipped++;
      console.warn(`[dispatch:${reason}] OUTBOUND_CONFIG_ERROR error=${waResult.error} - leaving readings pending`);
      break;
    } else {
      await updateLead(sid, { reading_status: 'failed' });
      await insertEvent(sid, 'whatsapp_reading_failed', 0, { error: waResult.error || null, dest: waResult.dest || null });
      failed++;
      console.error(
        `[dispatch:${reason}] READING_FAILED session=${sid} error=${waResult.error || 'unknown'} httpStatus=${waResult.status ?? 'n/a'}`
      );
    }
  }

  const summary = { ok: true, due: dueCount, sent, failed, skipped, intake, ms: Date.now() - startedAt };
  console.log(`[dispatch:${reason}]`, JSON.stringify(summary));
  return summary;
}
