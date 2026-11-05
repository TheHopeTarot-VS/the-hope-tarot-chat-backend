/**
 * AiSensy Project Webhook handler.
 *
 * Website submissions continue to use /api/chat unchanged. This handler only
 * reacts to authenticated AiSensy notifications received by the existing
 * /api/whatsapp-incoming route.
 */
import { db, updateLead, insertEvent } from './supabase.js';
import { json } from './http.js';
import { alreadyAskedEnabled, sendAlreadyAskedTemplate, sendThankYouTemplate, sendWhatsAppTemplate } from './aisensy.js';
import { last10, maskPhone } from './phone.js';
import { isQuietHours } from './quietHours.js';
import { runAfterResponse } from './background.js';
import {
  getDirectSession,
  getDirectSessionStrict,
  isDirectAutomationPaused,
  isWebsiteRedirect,
  updateDirectSession,
} from './waDirect.js';
import { bufferDirectContact } from './waDirectIntake.js';
import {
  isBannedReadingQuestion,
  isIgnoredIntakeMessage,
  isUsableQuestion,
} from './intakeQuestion.js';
import {
  AISENSY_TOPICS,
  authenticateAiSensyWebhook,
  isInboundUserNotification,
  parseAiSensyNotification,
  webhookEventKey,
} from './aisensyWebhook.js';

import { createHash, createHmac } from 'crypto';
import { isSuggestionButtonReply, sendReviewsAfterSuggestionReply } from './readingSuggestion.js';
import { recordInboundSignals } from './funnelSignals.js';
import { onReadingRead, routePaidFollowup } from './paidFollowup.js';

export const config = { api: { bodyParser: false } };

const MAX_WEBHOOK_BYTES = 128 * 1024;

/** Short, non-reversible fingerprint for safe log comparison (never the value). */
function fp(value) {
  const s = String(value || '');
  if (!s) return '-';
  return createHash('sha256').update(s).digest('hex').slice(0, 10);
}

/**
 * Diagnose a 401 without leaking secrets. Logs presence, lengths and short
 * fingerprints so we can tell WHY AiSensy is being rejected: token drift,
 * a switch to HMAC signatures, or missing/wrong signing secret.
 */
function logAuthFailure({ reason, rawBody, signatureHeader, providedToken, projectHeader, topic }) {
  const tokenSecret = process.env.WHATSAPP_INBOUND_SECRET || '';
  const sigSecret = process.env.AISENSY_WEBHOOK_SHARED_SECRET || '';
  const recvSig = String(signatureHeader || '').replace(/^sha256=/i, '').toLowerCase();
  const expectedSig = sigSecret
    ? createHmac('sha256', sigSecret).update(Buffer.from(String(rawBody || ''), 'utf8')).digest('hex')
    : '';
  console.error('[wa-incoming] AUTH_FAIL ' + JSON.stringify({
    reason,
    topic: topic || '-',
    sig_present: Boolean(recvSig),
    sig_len: recvSig.length,
    sig_fp: fp(recvSig),
    expected_sig_fp: fp(expectedSig),
    sig_secret_set: Boolean(sigSecret),
    sig_would_match: Boolean(recvSig && expectedSig && recvSig === expectedSig),
    token_present: Boolean(providedToken),
    token_len: String(providedToken || '').length,
    token_fp: fp(providedToken),
    token_secret_fp: fp(tokenSecret),
    token_secret_set: Boolean(tokenSecret),
    token_would_match: Boolean(tokenSecret && providedToken && String(providedToken) === tokenSecret),
    project_header: projectHeader || '-',
  }));
}

function headerValue(req, name) {
  const value = req.headers && req.headers[name.toLowerCase()];
  return String(Array.isArray(value) ? (value[0] || '') : (value || '')).trim();
}

function parseJsonText(raw) {
  if (!raw) throw new Error('empty_body');
  try { return JSON.parse(raw); } catch { throw new Error('invalid_json'); }
}

/** Read the original bytes for official HMAC verification. */
async function readRawNotification(req) {
  const contentLength = Number(headerValue(req, 'content-length') || 0);
  if (contentLength > MAX_WEBHOOK_BYTES) throw new Error('payload_too_large');

  if (typeof req[Symbol.asyncIterator] === 'function' && !req.readableEnded) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_WEBHOOK_BYTES) throw new Error('payload_too_large');
      chunks.push(buffer);
    }
    if (chunks.length) {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      return { rawBody, body: parseJsonText(rawBody) };
    }
  }

  // Test/local compatibility. Production takes the raw-stream path above.
  let supplied;
  try { supplied = req.body; } catch { throw new Error('invalid_json'); }
  if (Buffer.isBuffer(supplied)) {
    const rawBody = supplied.toString('utf8');
    return { rawBody, body: parseJsonText(rawBody) };
  }
  if (typeof supplied === 'string') return { rawBody: supplied, body: parseJsonText(supplied) };
  if (supplied && typeof supplied === 'object') {
    const rawBody = JSON.stringify(supplied);
    return { rawBody, body: supplied };
  }
  throw new Error('empty_body');
}

async function findLatestLead(phone) {
  const tail = last10(phone);
  if (!tail) return null;
  const { data, error } = await db()
    .from('leads')
    .select('session_id, full_name, phone, dob, question, source, page_type, star_rating, star_matches, reading_send_at, reading_status, whatsapp_sent, whatsapp_msg_id, created_at')
    .like('phone', `%${tail}`)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('lead_lookup_failed: ' + error.message);
  return (data && data[0]) || null;
}

async function findLeadForStatus(notification) {
  for (const id of notification.messageIds || []) {
    const { data, error } = await db()
      .from('leads')
      .select('session_id, full_name, phone, dob, question, source, page_type, star_rating, star_matches, reading_send_at, reading_status, whatsapp_sent, whatsapp_msg_id, created_at')
      .eq('whatsapp_msg_id', id)
      .limit(1);
    if (!error && data && data[0]) return data[0];
  }
  return findLatestLead(notification.phone);
}

async function claimNotification(notification, eventKey) {
  try {
    const { error } = await db().from('wa_webhook_events').insert({
      notification_id: eventKey,
      topic: notification.topic || 'legacy',
      message_id: notification.messageId || null,
      phone_tail: last10(notification.phone) || null,
      delivery_attempt: notification.deliveryAttempt,
      status: 'processing',
    });
    if (!error) return true;
    if (error.code === '23505') {
      const { data } = await db()
        .from('wa_webhook_events')
        .select('status, delivery_attempt, updated_at')
        .eq('notification_id', eventKey)
        .maybeSingle();
      const staleProcessing = data && data.status === 'processing' &&
        Date.parse(data.updated_at || 0) < Date.now() - 5 * 60 * 1000;
      const retryableFailure = data && data.status === 'failed' &&
        notification.deliveryAttempt > Number(data.delivery_attempt || 0);
      if (staleProcessing || retryableFailure) {
        const { data: reclaimed } = await db()
          .from('wa_webhook_events')
          .update({
            status: 'processing',
            delivery_attempt: notification.deliveryAttempt,
            last_error: null,
            updated_at: new Date().toISOString(),
          })
          .eq('notification_id', eventKey)
          .eq('status', data.status)
          .eq('updated_at', data.updated_at)
          .select('notification_id');
        return Boolean(reclaimed && reclaimed.length);
      }
      return false;
    }
    // Fail open during a staged deployment so a missing audit table cannot
    // block real customer messages. Apply the migration before production use.
    console.error('[wa-incoming] idempotency claim failed open:', error.message);
    return true;
  } catch (error) {
    console.error('[wa-incoming] idempotency unavailable, processing once:', error.message);
    return true;
  }
}

async function finishNotification(eventKey, result, error = null) {
  try {
    const { error: updateError } = await db()
      .from('wa_webhook_events')
      .update({
        status: error ? 'failed' : 'processed',
        result: result || {},
        last_error: error ? String(error.message || error).slice(0, 500) : null,
        processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('notification_id', eventKey);
    if (updateError) throw new Error(updateError.message);
  } catch (completionError) {
    console.error('[wa-incoming] idempotency completion failed:', completionError.message);
  }
}

async function recordLeadEvent(lead, name, meta) {
  if (!lead || !lead.session_id) return;
  await insertEvent(lead.session_id, name, 0, meta).catch(() => {});
}

async function phoneAutomationAllowed(phone) {
  const session = await getDirectSessionStrict(phone);
  return !isDirectAutomationPaused(session);
}

/**
 * Human takeover is authoritative. Cancel every unsent queued/claimed reading
 * for this number so neither cron nor a concurrent piggyback drain can deliver
 * after an agent has started talking to the customer.
 */
async function cancelUnsentReadingsForPhone(phone, trigger) {
  const tail = last10(phone);
  if (!tail) return [];

  const { data, error } = await db()
    .from('leads')
    .update({ reading_status: 'failed' })
    .like('phone', `%${tail}`)
    .eq('whatsapp_sent', false)
    .in('reading_status', ['pending', 'sending'])
    .select('session_id');
  if (error) throw new Error('agent_reading_cancel_failed: ' + error.message);

  const cancelled = data || [];
  await Promise.all(cancelled.map((lead) => insertEvent(
    lead.session_id,
    'reading_cancelled_agent_intervened',
    0,
    { trigger }
  ).catch(() => {})));
  return cancelled;
}

async function handleRepeatLead(notification, lead, session) {
  // A repeat website form already sends this template from /api/chat. Its wa.me
  // redirect must not cause the webhook to send the same template a second time.
  if (isWebsiteRedirect(notification.text)) return { action: 'repeat_website_redirect_ignored' };
  if (isDirectAutomationPaused(session)) return { action: 'agent_intervened' };
  if (session && session.repeat_notice_sent_at) return { action: 'repeat_notice_already_sent' };
  if (!alreadyAskedEnabled()) return { action: 'already_asked_paused' };

  const result = await sendAlreadyAskedTemplate({
    phone: notification.phone,
    name: lead.full_name || notification.contactName,
    beforeSend: () => phoneAutomationAllowed(notification.phone),
  });
  if (result.ok) {
    await updateDirectSession(notification.phone, {
      status: 'processed',
      lead_session_id: lead.session_id,
      last_inbound_message_id: notification.messageId || null,
      repeat_notice_sent_at: new Date().toISOString(),
    });
  }
  await recordLeadEvent(
    lead,
    result.ok ? 'already_asked_notice_sent' : 'already_asked_notice_failed',
    {
      via: 'incoming_webhook',
      error: result.error || null,
      dest: result.dest || null,
      msg_id: result.msgId || null,
    }
  );
  return { action: result.ok ? 'repeat_notice_sent' : 'repeat_notice_failed' };
}

export async function handleExistingLead(notification, lead) {
  const session = await getDirectSession(notification.phone);
  if (isDirectAutomationPaused(session)) return { action: 'agent_intervened' };
  if (isIgnoredIntakeMessage(notification.text)) return { action: 'entry_message_ignored' };

  // A used-up lead must not receive an "already asked" template merely for a
  // greeting, punctuation, name, date, or incomplete fragment. Only a verified
  // new question may reach the repeat-lead response path.
  if (
    lead.whatsapp_sent &&
    !isWebsiteRedirect(notification.text) &&
    !isUsableQuestion(notification.text)
  ) return { action: 'repeat_non_question_ignored' };

  if (lead.whatsapp_sent) return handleRepeatLead(notification, lead, session);
  // For direct-WhatsApp leads, the five-minute finalizer owns the first
  // thank-you. A late extra user bubble must not race that worker and send the
  // same template a second time; the dispatcher remains its retry fallback.
  if (isDirectLead(lead)) return { action: 'direct_thank_you_managed_by_finalizer' };
  // Never thank someone for a question that was not actually captured. This is
  // a second boundary behind direct-intake validation and also protects legacy
  // or manually-created rows containing blank/form/ad-default text.
  if (!isUsableQuestion(lead.question)) {
    await recordLeadEvent(lead, 'thank_you_blocked_no_verified_question', {
      via: 'incoming_webhook',
      inbound_message_id: notification.messageId || null,
    });
    return { action: 'no_verified_question' };
  }
  // A pending website row is matched by phone number, so an unrelated later ad
  // greeting/acknowledgement could otherwise release its thank-you. Require the
  // current inbound message to be either the website's recognisable wa.me form
  // or a substantive question in its own right.
  if (!isWebsiteRedirect(notification.text) && !isUsableQuestion(notification.text)) {
    await recordLeadEvent(lead, 'thank_you_blocked_inbound_without_question', {
      via: 'incoming_webhook',
      inbound_message_id: notification.messageId || null,
    });
    return { action: 'awaiting_question_message' };
  }
  if (lead.star_matches && lead.star_matches.thank_you_sent) return { action: 'thank_you_already_sent' };
  if (!lead.reading_send_at) return { action: 'no_reading_scheduled' };

  const readingHeld =
    new Date(lead.reading_send_at).getTime() - Date.now() > 45 * 60 * 1000 ||
    isQuietHours();
  if (readingHeld) {
    await recordLeadEvent(lead, 'thank_you_deferred', {
      queue_no: lead.star_matches && lead.star_matches.queue_number,
      reading_send_at: lead.reading_send_at,
      via: 'incoming_webhook',
    });
    return { action: 'thank_you_deferred' };
  }

  const queueNo = (lead.star_matches && lead.star_matches.queue_number) || null;
  const result = await sendThankYouTemplate({
    phone: notification.phone,
    name: lead.full_name || notification.contactName,
    queueNo,
    starRating: lead.star_rating,
    concern: lead.star_matches?.selected_concern,
    beforeSend: () => phoneAutomationAllowed(notification.phone),
  });
  if (result.ok) {
    await updateLead(lead.session_id, {
      star_matches: { ...(lead.star_matches || {}), thank_you_sent: true },
    });
  }
  await recordLeadEvent(lead, result.ok ? 'thank_you_sent' : 'thank_you_failed', {
    error: result.error || null,
    dest: result.dest || null,
    msg_id: result.msgId || null,
    queue_no: queueNo,
    via: 'incoming_webhook',
  });
  return { action: result.ok ? 'thank_you_sent' : 'thank_you_failed' };
}

function isDirectLead(lead) {
  return Boolean(lead && (lead.source === 'wa_direct' || lead.page_type === 'wa_direct'));
}

/**
 * Recover a pending direct lead created before ad-entry filtering existed.
 * Only rows whose stored question is itself invalid are eligible, and a reading
 * that was already sent is never rewritten or resent automatically.
 */
export async function recoverInvalidDirectQuestion(notification, lead) {
  // Legacy rows that captured a Meta default are repaired through the same
  // five-minute buffer. This prevents the first follow-up bubble from being
  // mistaken for the person's complete question and never repeats a prior send.
  return bufferDirectContact({
    phone: notification.phone,
    text: notification.text,
    messageId: notification.messageId,
    existingLeadSessionId: lead.session_id,
  });
}

/**
 * free_question_form (API campaign, replaces AiSensy's welcome message): sent to
 * a brand-new contact once, ever. "Brand new" = no intake session existed before
 * this message and the number has never had a lead. The send is claimed by
 * flipping wa_direct_sessions.form_sent_at from NULL (one row per phone), so a
 * repeated webhook, a second bubble or a later visit can never resend it.
 * No-op unless AISENSY_CAMPAIGN_NAME_FREE_QUESTION_FORM is set. Never throws.
 */
async function sendFreeQuestionFormOnce(notification, priorSession) {
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_FREE_QUESTION_FORM;
  const tail = last10(notification.phone);
  if (!campaign || !tail || priorSession) return;
  try {
    if (isWebsiteRedirect(notification.text)) return;
    if (await findLatestLead(notification.phone)) return;
    // Re-check with the strict lookup: the row must have been created by this
    // very message. A missed read above can then never mail an old contact.
    const current = await getDirectSessionStrict(notification.phone);
    if (!current || Date.parse(current.created_at || 0) < Date.now() - 10 * 60 * 1000) return;
    const { data: claimed, error } = await db()
      .from('wa_direct_sessions')
      .update({ form_sent_at: new Date().toISOString() })
      .eq('phone_tail', tail)
      .is('form_sent_at', null)
      .select('id');
    if (error || !claimed || !claimed.length) return;
    const result = await sendWhatsAppTemplate({
      phone: notification.phone,
      name: notification.contactName || 'Seeker',
      campaign,
      params: [],
      tags: [],
      attributes: {},
      beforeSend: () => phoneAutomationAllowed(notification.phone),
    });
    // A failed send keeps the claim: never retried, so it can never repeat.
    console.log(`[form] free_question_form ok=${Boolean(result.ok)} dest=${maskPhone(notification.phone)} err=${result.error || 'none'}`);
  } catch (err) {
    console.warn(`[form] free_question_form failed dest=${maskPhone(notification.phone)} err=${err?.message || err}`);
  }
}

async function handleInboundUser(notification) {
  if (!notification.phone) return { action: 'no_phone' };
  if (!notification.text) return { action: 'unsupported_or_empty_message' };

  // A tap on a reading_suggestion_v1 button releases the review images. This
  // runs before the agent-pause check because most chats are auto-assigned to
  // an agent by then; only a closed chat is skipped (inside the helper).
  if (isSuggestionButtonReply(notification.text)) {
    const reply = await sendReviewsAfterSuggestionReply({ phone: notification.phone, text: notification.text });
    if (reply.handled) return { action: reply.action };
  }

  // Paid follow-up questions. No-op (no database query) unless
  // PAID_FOLLOWUP_ENABLED=true; any error falls through to the flow below.
  const paid = await routePaidFollowup(notification);
  if (paid.handled) return { action: paid.action };

  const session = await getDirectSession(notification.phone);
  if (isDirectAutomationPaused(session)) return { action: 'agent_intervened' };
  if (notification.messageId && session && session.last_inbound_message_id === notification.messageId) {
    return { action: 'duplicate_message' };
  }

  // Apply the no-action rule before looking up an old/completed lead. Without
  // this boundary, a Meta ad default could enter handleRepeatLead and send the
  // already_asked_question template even though no genuine question was asked.
  if (isIgnoredIntakeMessage(notification.text)) {
    const buffered = await bufferDirectContact({
      phone: notification.phone,
      text: notification.text,
      messageId: notification.messageId,
    });
    await sendFreeQuestionFormOnce(notification, session);
    return buffered;
  }

  const lead = await findLatestLead(notification.phone);
  if (
    lead &&
    isDirectLead(lead) &&
    !lead.whatsapp_sent &&
    isBannedReadingQuestion(lead.question)
  ) {
    return recoverInvalidDirectQuestion(notification, lead);
  }
  if (lead) return handleExistingLead(notification, lead);

  const buffered = await bufferDirectContact({
    phone: notification.phone,
    text: notification.text,
    messageId: notification.messageId,
  });
  await sendFreeQuestionFormOnce(notification, session);
  return buffered;
}

export async function handleMessageCreated(notification) {
  // `message.created` fires for USER, AGENT, API, SYSTEM and broadcasts. USER
  // notifications are deliberately ignored here because message.sender.user is
  // the one authoritative automation trigger.
  if (notification.sender === 'USER') return { action: 'user_message_duplicate_topic_ignored' };
  const lead = await findLatestLead(notification.phone);
  await recordLeadEvent(lead, 'aisensy_message_created', {
    sender: notification.sender || null,
    status: notification.status || null,
    campaign: notification.campaignName || null,
    msg_id: notification.messageId || null,
  });

  // AiSensy does not consistently emit contact.chat.intervened. A real
  // message.created notification whose sender is AGENT is independent proof
  // that a human has taken control, so persist the handoff and cancel queued
  // automation immediately. API/ASSISTANT/SYSTEM messages do not enter here.
  if (notification.sender === 'AGENT') {
    return handleChatState(notification, 'intervened', 'message.created:AGENT');
  }
  return { action: 'message_created_recorded' };
}

async function handleMessageStatus(notification) {
  const lead = await findLeadForStatus(notification);
  const status = notification.status || 'UNKNOWN';
  const campaign = notification.campaignName || '';

  await recordLeadEvent(lead, `whatsapp_status_${status.toLowerCase()}`, {
    campaign: campaign || null,
    msg_id: notification.messageId || null,
    failure_code: notification.failureCode ?? null,
    failure_reason: notification.failureReason || null,
  });

  // Read receipt of the free reading -> queue the post-reading feedback.
  // No-op (no database query) unless the paid follow-up feedback entry is on.
  if (lead && status === 'READ') {
    await onReadingRead({ lead, messageIds: notification.messageIds || [] });
  }

  if (lead && status === 'FAILED') {
    const readingCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY || 'reading_ready_v7';
    const readingCampaigns = new Set([readingCampaign]);
    if (readingCampaign === 'reading_ready_v7' || readingCampaign === 'reading_ready_v8') {
      readingCampaigns.add(process.env.AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK || 'reading_ready_v5');
    }
    const thankYouCampaign = process.env.AISENSY_CAMPAIGN_NAME_THANK_YOU || 'thank_you_reply_v1';
    const alreadyAskedCampaign = process.env.AISENSY_CAMPAIGN_NAME_ALREADY_ASKED || 'already_asked_question';
    if (readingCampaigns.has(campaign)) {
      await updateLead(lead.session_id, { reading_status: 'failed', whatsapp_sent: false });
    } else if (campaign === thankYouCampaign) {
      await updateLead(lead.session_id, {
        star_matches: { ...(lead.star_matches || {}), thank_you_sent: false },
      });
    } else if (campaign === alreadyAskedCampaign) {
      await updateDirectSession(notification.phone, { repeat_notice_sent_at: null });
    }
  }

  return { action: 'message_status_recorded', status };
}

export async function handleChatState(notification, state, trigger = notification.topic || 'webhook') {
  if (!notification.phone) return { action: 'chat_state_without_phone' };
  const now = new Date().toISOString();
  await updateDirectSession(notification.phone, {
    chat_state: state,
    ...(state === 'intervened' ? { intervened_at: now } : { closed_at: now }),
  });
  // `closed` is emitted when an agent resolves an intervened conversation. It
  // still means the human-owned lifecycle must not receive a queued bot reading.
  const cancelled = ['intervened', 'closed'].includes(state)
    ? await cancelUnsentReadingsForPhone(notification.phone, trigger)
    : [];
  const lead = await findLatestLead(notification.phone);
  await recordLeadEvent(lead, `aisensy_chat_${state}`, {
    contact_id: notification.contact && notification.contact.id,
    trigger,
    cancelled_readings: cancelled.length,
  });
  return { action: `chat_${state}_recorded`, cancelled: cancelled.length };
}

async function dispatchNotification(notification) {
  if (isInboundUserNotification(notification)) {
    const result = await handleInboundUser(notification);
    // Logging only and never throws; runs after the flow so a new contact's
    // session row exists for the ad referral. No-op unless enabled.
    await recordInboundSignals(notification);
    return result;
  }
  switch (notification.topic) {
    case AISENSY_TOPICS.MESSAGE_CREATED:
      return handleMessageCreated(notification);
    case AISENSY_TOPICS.MESSAGE_STATUS:
      return handleMessageStatus(notification);
    case AISENSY_TOPICS.CHAT_INTERVENED:
      return handleChatState(notification, 'intervened');
    case AISENSY_TOPICS.CHAT_CLOSED:
      return handleChatState(notification, 'closed');
    default:
      return { action: 'topic_ignored' };
  }
}

async function processNotification(notification) {
  const eventKey = webhookEventKey(notification);
  if (!(await claimNotification(notification, eventKey))) {
    console.log(`[wa-incoming] DUPLICATE topic=${notification.topic || '-'} id=${eventKey}`);
    return;
  }

  try {
    const result = await dispatchNotification(notification);
    await finishNotification(eventKey, result);
    console.log(
      `[wa-incoming] PROCESSED topic=${notification.topic || '-'} id=${eventKey} phone=${maskPhone(notification.phone)} action=${result.action}`
    );
  } catch (error) {
    await finishNotification(eventKey, { action: 'processing_failed' }, error);
    console.error(
      `[wa-incoming] FAILED topic=${notification.topic || '-'} id=${eventKey} phone=${maskPhone(notification.phone)} error=${error.message}`
    );
    throw error;
  }
}

export default async function whatsappIncomingHandler(req, res) {
  if (req.method === 'GET') return json(res, 200, { ok: true, service: 'whatsapp-incoming' });
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

  let rawBody;
  let body;
  try {
    ({ rawBody, body } = await readRawNotification(req));
  } catch (error) {
    const status = error.message === 'payload_too_large' ? 413 : 400;
    return json(res, status, { error: error.message });
  }

  const providedToken = (req.query && req.query.token) || '';
  const signatureHeader = headerValue(req, 'x-aisensy-signature');
  const auth = authenticateAiSensyWebhook({
    rawBody,
    signature: signatureHeader,
    signatureSecret: process.env.AISENSY_WEBHOOK_SHARED_SECRET,
    providedToken,
    tokenSecret: process.env.WHATSAPP_INBOUND_SECRET,
  });
  if (!auth.ok) {
    // Non-secret diagnostic: on auth failure, log ONLY presence/length and short
    // salted fingerprints (never the raw secret). Lets us see whether AiSensy has
    // switched auth mode or drifted its token/signing secret without exposing it.
    logAuthFailure({
      reason: auth.reason,
      rawBody,
      signatureHeader,
      providedToken,
      projectHeader: headerValue(req, 'x-aisensy-project-id'),
      topic: (() => { try { return String((body || {}).topic || ''); } catch { return ''; } })(),
    });
    return json(res, 401, { error: 'unauthorized' });
  }

  const notification = parseAiSensyNotification(body);
  const expectedProject = String(process.env.AISENSY_PROJECT_ID || '').trim();
  const receivedProject = headerValue(req, 'x-aisensy-project-id') || notification.projectId;
  if (expectedProject && receivedProject && expectedProject !== receivedProject) {
    return json(res, 403, { error: 'project_mismatch' });
  }

  // Authenticate and parse synchronously, then acknowledge immediately. The
  // durable work remains alive through Vercel waitUntil inside runAfterResponse.
  json(res, 200, {
    ok: true,
    accepted: true,
    topic: notification.topic || 'unknown',
    notificationId: notification.notificationId || null,
  });
  await runAfterResponse(
    () => processNotification(notification),
    `wa-incoming:${notification.notificationId || notification.messageId || 'legacy'}`
  );
}
