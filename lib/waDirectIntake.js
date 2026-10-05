/**
 * Durable direct-WhatsApp intake window.
 *
 * AiSensy emits each user bubble separately. This module buffers authoritative
 * message.sender.user payloads in wa_direct_sessions and finalizes them only
 * after the user has been quiet for five minutes. No serverless request sleeps;
 * the existing five-minute dispatcher cron claims due sessions safely.
 */

import {
  db,
  findLeadByPhone,
  getLead,
  insertEvent,
  insertLead,
  insertMessages,
  updateLead,
} from './supabase.js';
import { sendThankYouTemplate } from './aisensy.js';
import { generateReading } from './reading.js';
import { classifyStars } from './starClassify.js';
import { last10 } from './phone.js';
import { isQuietHours } from './quietHours.js';
import { screenQuestion } from './safety.js';
import {
  isOnlyIgnoredIntakeContent,
} from './intakeQuestion.js';
import {
  computeReadingSendAt,
  directIntakeWaitMs,
  drawThreeCards,
  extractFields,
  getDirectSession,
  getDirectSessionStrict,
  isDirectAutomationPaused,
  isWebsiteRedirect,
  looksLikeGreeting,
  updateDirectSession,
} from './waDirect.js';
import { randomBytes } from 'crypto';

const INTAKE_BUFFER_MAX_CHARS = 6000;
const FINALIZE_MIN_BUDGET_MS = 8_000;

function appendIntakeMessage(previous, current) {
  const parts = [String(previous || '').trim(), String(current || '').trim()].filter(Boolean);
  return parts.join('\n').slice(-INTAKE_BUFFER_MAX_CHARS);
}

function normalizeDob(value) {
  const dob = String(value || '').trim();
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
 * Buffer one authoritative inbound user message. Generic ad defaults, "sent",
 * "done", and greetings are deliberately excluded from the candidate details.
 */
export async function bufferDirectContact({
  phone,
  text,
  messageId = '',
  existingLeadSessionId = '',
}) {
  const tail = last10(phone);
  if (!tail) return { action: 'bad_phone' };
  if (isWebsiteRedirect(text)) return { action: 'website_redirect_ignored' };

  const session = await getDirectSession(phone);
  if (isDirectAutomationPaused(session)) return { action: 'agent_intervened' };
  if (messageId && session?.last_inbound_message_id === messageId) {
    return { action: 'duplicate_message' };
  }
  if (session?.status === 'processed' && !existingLeadSessionId) {
    return { action: 'direct_already_processed' };
  }

  const collecting = Boolean(session && ['collecting', 'finalizing'].includes(session.status));
  const ignored = isOnlyIgnoredIntakeContent(text);
  const greeting = looksLikeGreeting(text);
  const linkedId = existingLeadSessionId || session?.lead_session_id || null;

  // Noise does not become part of the extraction buffer. If details are already
  // collecting, updating the row also invalidates an in-flight finalizer claim.
  if (ignored || greeting) {
    const stored = await updateDirectSession(phone, {
      status: collecting ? 'collecting' : 'awaiting_info',
      raw_message: collecting
        ? String(session.raw_message || '').slice(-INTAKE_BUFFER_MAX_CHARS)
        : String(text || '').slice(0, 2000),
      lead_session_id: linkedId,
      last_inbound_message_id: messageId || null,
    });
    if (!stored) return { action: 'intake_storage_failed' };
    return { action: ignored ? 'entry_message_ignored' : 'awaiting_info' };
  }

  const rawMessage = appendIntakeMessage(collecting ? session.raw_message : '', text);
  const stored = await updateDirectSession(phone, {
    status: 'collecting',
    raw_message: rawMessage,
    lead_session_id: linkedId,
    processed_at: null,
    last_inbound_message_id: messageId || null,
  });
  if (!stored) return { action: 'intake_storage_failed' };

  return {
    action: 'intake_collecting',
    ready_after_ms: directIntakeWaitMs(),
  };
}

async function claimDirectIntake(session) {
  const claimedAt = new Date().toISOString();
  let query = db()
    .from('wa_direct_sessions')
    .update({ status: 'finalizing', updated_at: claimedAt })
    .eq('phone_tail', session.phone_tail)
    .eq('status', 'collecting');
  if (session.updated_at) query = query.eq('updated_at', session.updated_at);
  const { data, error } = await query.select('*');
  if (error) throw new Error('direct_intake_claim_failed: ' + error.message);
  return (data && data[0]) || null;
}

async function patchActiveClaim(claim, patch) {
  let query = db()
    .from('wa_direct_sessions')
    .update(patch)
    .eq('phone_tail', claim.phone_tail)
    .eq('status', 'finalizing');
  if (claim.updated_at) query = query.eq('updated_at', claim.updated_at);
  const { data, error } = await query.select('*');
  if (error) throw new Error('direct_intake_patch_failed: ' + error.message);
  return (data && data[0]) || null;
}

async function intakeClaimIsActive(claim) {
  const current = await getDirectSessionStrict(claim.phone);
  return Boolean(
    current &&
    current.status === 'finalizing' &&
    !isDirectAutomationPaused(current) &&
    (!claim.updated_at || current.updated_at === claim.updated_at)
  );
}

export async function directLeadCanAutomate(phone, sessionId) {
  const session = await getDirectSessionStrict(phone);
  return Boolean(
    session &&
    session.status === 'processed' &&
    session.lead_session_id === sessionId &&
    !isDirectAutomationPaused(session)
  );
}

async function cancelLeadAfterHandoff(sessionId, phone, stage) {
  const session = await getDirectSessionStrict(phone);
  if (!isDirectAutomationPaused(session)) return false;

  const { data, error } = await db()
    .from('leads')
    .update({ reading_status: 'failed' })
    .eq('session_id', sessionId)
    .eq('whatsapp_sent', false)
    .in('reading_status', ['pending', 'sending'])
    .select('session_id');
  if (error) throw new Error('direct_handoff_cancel_failed: ' + error.message);

  if (data && data.length) {
    await insertEvent(sessionId, 'reading_cancelled_agent_intervened', 0, {
      via: 'wa_direct_finalize',
      stage,
      chat_state: session.chat_state,
    }).catch(() => {});
  }
  return true;
}

async function finalizeClaimedIntake(claim, { deadline, reason }) {
  const rawMessage = String(claim.raw_message || '').slice(-INTAKE_BUFFER_MAX_CHARS);
  const extractionBudget = Math.max(4_000, Math.min(15_000, deadline - Date.now() - 5_000));
  const parsed = await extractFields(rawMessage, { timeoutMs: extractionBudget });

  // A new bubble or a human handoff during extraction invalidates this claim.
  if (!(await intakeClaimIsActive(claim))) {
    console.warn(`[wa-direct:${reason}] FINALIZE_ABORTED tail=${claim.phone_tail} state_changed_during_extract`);
    return { action: 'state_changed_during_extract' };
  }

  // A provider outage or malformed classification is not the same as "the user
  // asked no question". Return the intact buffer to collecting so a later cron
  // pass retries it. Fail closed: no lead, cards, thank-you or reading is made.
  if (parsed.ok === false || !parsed.authoritative) {
    const released = await patchActiveClaim(claim, {
      status: 'collecting',
      updated_at: new Date().toISOString(),
    });
    console.warn(`[wa-direct:${reason}] RESOLVER_RETRY tail=${claim.phone_tail}`);
    return { action: released ? 'resolver_failed_retry' : 'state_changed_before_resolver_retry' };
  }

  const fields = {
    name: parsed.name || claim.extracted_name || '',
    dob: normalizeDob(parsed.dob) || normalizeDob(claim.extracted_dob) || '',
    // The structured classifier owns semantic eligibility. A no_question
    // decision is final and must never be revived by punctuation/keyword rules.
    question: parsed.decision === 'no_question' ? '' : parsed.question,
    concern: parsed.concern || '',
    subject: parsed.subject || '',
    direction: parsed.direction || '',
    excludedConcerns: parsed.excludedConcerns || [],
  };

  // Name and DOB remain optional; a verified real question is mandatory.
  if (!fields.question) {
    const released = await patchActiveClaim(claim, {
      status: 'awaiting_info',
      extracted_name: fields.name || null,
      extracted_dob: fields.dob || null,
      extracted_question: null,
      updated_at: new Date().toISOString(),
    });
    console.log(`[wa-direct:${reason}] NO_VERIFIED_QUESTION tail=${claim.phone_tail}`);
    return { action: released ? 'awaiting_real_question' : 'state_changed_before_release' };
  }

  let linkedLead = claim.lead_session_id
    ? await getLead(claim.lead_session_id).catch(() => null)
    : null;

  // Re-check the duplicate guard at finalization time. A website submission may
  // have created a lead during the five-minute intake window.
  if (!linkedLead) {
    const existingLead = await findLeadByPhone(claim.phone);
    if (existingLead) {
      await patchActiveClaim(claim, {
        status: 'processed',
        lead_session_id: existingLead.session_id,
        extracted_name: fields.name || existingLead.full_name || null,
        extracted_dob: fields.dob || null,
        extracted_question: fields.question,
        processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      console.warn(`[wa-direct:${reason}] EXISTING_LEAD_FOUND tail=${claim.phone_tail}`);
      return { action: 'existing_lead_found', session_id: existingLead.session_id };
    }
  }

  if (linkedLead?.whatsapp_sent) {
    await patchActiveClaim(claim, {
      status: 'processed',
      processed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    return { action: 'completed_lead_ignored', session_id: linkedLead.session_id };
  }

  // Safety applies to the complete intake, not only the selected free concern.
  // A dangerous secondary question must never be discarded by concern routing.
  const fullIntakeScreen = screenQuestion(rawMessage);
  const screened = fullIntakeScreen.blocked
    ? fullIntakeScreen
    : screenQuestion(fields.question);
  const sessionId = linkedLead?.session_id
    || 'wadirect-' + randomBytes(6).toString('hex') + Date.now().toString(36);

  // Reserve/link the lead id before insertion. A message racing this step keeps
  // that id in its newer collecting row, so the next pass repairs instead of
  // creating a second lead.
  const attached = await patchActiveClaim(claim, { lead_session_id: sessionId });
  if (!attached || isDirectAutomationPaused(attached)) {
    return { action: 'state_changed_before_lead' };
  }
  claim = attached;

  if (!linkedLead) {
    await insertLead(sessionId, {
      name: fields.name,
      phone: claim.phone,
      dob: fields.dob || null,
      question: fields.question,
      source: 'wa_direct',
      pageType: 'wa_direct',
      visitCount: 1,
    });
    linkedLead = {
      session_id: sessionId,
      full_name: fields.name,
      dob: fields.dob || null,
      star_matches: {},
      whatsapp_sent: false,
    };
  }

  if (!(await intakeClaimIsActive(claim))) {
    await updateLead(sessionId, { reading_status: 'failed' });
    return { action: 'state_changed_after_lead', session_id: sessionId };
  }

  if (screened.blocked) {
    await updateLead(sessionId, {
      full_name: fields.name || linkedLead.full_name || null,
      dob: fields.dob || linkedLead.dob || null,
      question: fields.question,
      reading_status: 'failed',
      lead_status: 'new',
    });
    await insertMessages(sessionId, [
      { role: 'user', content: rawMessage },
      { role: 'assistant', content: screened.response },
    ]).catch(() => {});
    await insertEvent(sessionId, 'safety_blocked', 0, {
      category: screened.category,
      via: 'wa_direct',
    }).catch(() => {});
    await patchActiveClaim(claim, {
      status: 'processed',
      extracted_name: fields.name || null,
      extracted_dob: fields.dob || null,
      extracted_question: fields.question,
      processed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    console.warn(`[wa-direct:${reason}] SAFETY_BLOCKED session=${sessionId} category=${screened.category}`);
    return { action: 'direct_safety_blocked', session_id: sessionId };
  }

  const cards = drawThreeCards();
  const cardSummary = cards.map((card, index) => `${index + 1}. ${card}`).join(', ');
  const queueNumber = Number(linkedLead.star_matches?.queue_number)
    || 90 + Math.floor(Math.random() * 61);
  const stars = classifyStars({ question: fields.question, dob: fields.dob, place_of_birth: '' });
  const readingSendAt = computeReadingSendAt();
  const starMatches = {
    ...stars.matches,
    queue_number: queueNumber,
    source: 'wa_direct',
    intake_validated: true,
    resolver_decision: parsed.decision,
    ...(fields.concern ? { selected_concern: fields.concern } : {}),
    ...(fields.direction ? { selected_direction: fields.direction } : {}),
    ...(fields.excludedConcerns.length ? { excluded_concerns: fields.excludedConcerns } : {}),
    ...(linkedLead.star_matches?.thank_you_sent ? { thank_you_sent: true } : {}),
  };

  await updateLead(sessionId, {
    full_name: fields.name || linkedLead.full_name || null,
    dob: fields.dob || linkedLead.dob || null,
    question: fields.question,
    card_1: cards[0],
    card_2: cards[1],
    card_3: cards[2],
    card_summary: cardSummary,
    star_rating: stars.stars,
    star_matches: starMatches,
    reading_send_at: readingSendAt,
    reading_status: 'pending',
    whatsapp_sent: false,
  });
  await insertEvent(sessionId, 'direct_question_resolved', 0, {
    decision: parsed.decision || 'one_concern',
    concern: fields.concern || null,
    direction: fields.direction || null,
    excluded_count: fields.excludedConcerns.length,
    resolver_version: 2,
  }).catch(() => {});
  await insertMessages(sessionId, [{ role: 'user', content: rawMessage }]).catch(() => {});

  const processed = await patchActiveClaim(claim, {
    status: 'processed',
    extracted_name: fields.name || null,
    extracted_dob: fields.dob || null,
    extracted_question: fields.question,
    queue_number: queueNumber,
    processed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (!processed) {
    await updateLead(sessionId, { reading_status: 'failed' });
    return { action: 'state_changed_before_schedule', session_id: sessionId };
  }

  console.log(
    `[wa-direct:${reason}] NEW_LEAD session=${sessionId} tail=${claim.phone_tail} ` +
    `queue=${queueNumber} send_at=${readingSendAt}`,
  );

  if (await cancelLeadAfterHandoff(sessionId, claim.phone, 'before_thank_you')) {
    return { action: 'agent_intervened', session_id: sessionId };
  }

  const held = new Date(readingSendAt).getTime() - Date.now() > 45 * 60 * 1000 || isQuietHours();
  let action = 'direct_processed_deferred';
  if (held) {
    await insertEvent(sessionId, 'thank_you_deferred', 0, {
      queue_no: queueNumber,
      reading_send_at: readingSendAt,
      via: 'wa_direct',
    }).catch(() => {});
  } else if (!linkedLead.star_matches?.thank_you_sent) {
    const thankYou = await sendThankYouTemplate({
      phone: claim.phone,
      name: fields.name,
      queueNo: queueNumber,
      starRating: stars.stars,
      concern: fields.concern,
      beforeSend: () => directLeadCanAutomate(claim.phone, sessionId),
    });
    if (thankYou.ok) {
      starMatches.thank_you_sent = true;
      await updateLead(sessionId, { star_matches: starMatches });
    }
    await insertEvent(sessionId, thankYou.ok ? 'thank_you_sent' : 'thank_you_failed', 0, {
      error: thankYou.error || null,
      dest: thankYou.dest || null,
      msg_id: thankYou.msgId || null,
      queue_no: queueNumber,
      via: 'wa_direct',
    }).catch(() => {});
    action = thankYou.ok ? 'direct_processed_sent' : 'direct_processed_ty_failed';
  } else {
    action = 'direct_processed_thank_you_already_sent';
  }

  // Best-effort generation starts after the collection window. Delivery remains
  // scheduled for reading_send_at. The dispatcher regenerates later if needed.
  const generationBudget = deadline - Date.now() - 2_000;
  if (generationBudget >= FINALIZE_MIN_BUDGET_MS) {
    if (await cancelLeadAfterHandoff(sessionId, claim.phone, 'before_intake_generation')) {
      return { action: 'agent_intervened', session_id: sessionId };
    }
    const reading = await generateReading(
      {
        name: fields.name,
        dob: fields.dob,
        pob: '',
        question: fields.question,
        concern: fields.concern,
        cards,
      },
      {
        timeoutMs: Math.min(18_000, generationBudget),
        attempts: 1,
        label: `wa-direct:${reason}:${sessionId}`,
      },
    );
    if (reading && !(await cancelLeadAfterHandoff(sessionId, claim.phone, 'after_intake_generation'))) {
      await insertMessages(sessionId, [{ role: 'assistant', content: reading }]).catch(() => {});
      await insertEvent(sessionId, 'direct_reading_generated', 0, {
        via: `wa_direct:${reason}`,
      }).catch(() => {});
    }
  }

  return { action, session_id: sessionId };
}

/** Finalize direct intakes whose most recent useful inbound is at least 5m old. */
export async function finalizeDueDirectIntakes({
  limit = 1,
  reason = 'cron',
  budgetMs = 38_000,
} = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(FINALIZE_MIN_BUDGET_MS, budgetMs);
  const cutoff = new Date(startedAt - directIntakeWaitMs()).toISOString();

  // RECOVERY — a run killed mid-finalize leaves a row stuck in 'finalizing', and
  // the due query below only looks at 'collecting', so it would strand forever.
  // Return any claim older than 3 minutes (far longer than a finalize can take)
  // to 'collecting'. updated_at is left untouched so it stays immediately due.
  await db()
    .from('wa_direct_sessions')
    .update({ status: 'collecting' })
    .eq('status', 'finalizing')
    .lt('updated_at', new Date(startedAt - 3 * 60 * 1000).toISOString())
    .then(() => {}, (e) => console.error(`[wa-direct:${reason}] stale finalizing recovery failed: ${e?.message || e}`));

  const { data: due, error } = await db()
    .from('wa_direct_sessions')
    .select('*')
    .eq('status', 'collecting')
    .eq('chat_state', 'bot')
    .lte('updated_at', cutoff)
    .order('updated_at', { ascending: true })
    .limit(limit);

  if (error) {
    console.error(`[wa-direct:${reason}] intake query failed: ${error.message}`);
    return { ok: false, error: 'intake_query_failed', due: 0, finalized: 0, skipped: 0 };
  }

  let finalized = 0;
  let skipped = 0;
  const actions = [];
  for (const candidate of due || []) {
    if (deadline - Date.now() < FINALIZE_MIN_BUDGET_MS) {
      skipped++;
      break;
    }
    if (isDirectAutomationPaused(candidate)) {
      skipped++;
      actions.push('agent_intervened');
      continue;
    }

    const claim = await claimDirectIntake(candidate);
    if (!claim) {
      skipped++;
      continue;
    }
    try {
      const result = await finalizeClaimedIntake(claim, { deadline, reason });
      actions.push(result.action);
      if (
        result.action.startsWith('direct_processed') ||
        result.action === 'direct_safety_blocked'
      ) finalized++;
      else skipped++;
    } catch (error) {
      skipped++;
      actions.push('finalize_failed');
      console.error(
        `[wa-direct:${reason}] FINALIZE_FAILED tail=${claim.phone_tail} error=${error.message}`,
      );
      await patchActiveClaim(claim, {
        status: 'collecting',
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }
  }

  return {
    ok: true,
    due: (due || []).length,
    finalized,
    skipped,
    actions,
    ms: Date.now() - startedAt,
  };
}
