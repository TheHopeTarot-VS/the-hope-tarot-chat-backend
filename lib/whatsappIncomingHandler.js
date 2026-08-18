/**
 * AiSensy Project Webhook handler.
 *
 * Website submissions continue to use /api/chat unchanged. This handler only
 * reacts to authenticated AiSensy notifications received by the existing
 * /api/whatsapp-incoming route.
 */
import { db, updateLead, insertEvent } from './supabase.js';
import { json } from './http.js';
import { sendAlreadyAskedTemplate, sendThankYouTemplate } from './aisensy.js';
import { last10, maskPhone } from './phone.js';
import { isQuietHours } from './quietHours.js';
import { runAfterResponse } from './background.js';
import {
  computeReadingSendAt,
  extractFields,
  getDirectSession,
  handleDirectContact,
  isWebsiteRedirect,
  updateDirectSession,
} from './waDirect.js';
import {
  isBannedReadingQuestion,
  isIgnoredIntakeMessage,
  isUsableQuestion,
  selectUsableQuestion,
} from './intakeQuestion.js';
import { screenQuestion } from './safety.js';
import {
  AISENSY_TOPICS,
  authenticateAiSensyWebhook,
  isInboundUserNotification,
  parseAiSensyNotification,
  webhookEventKey,
} from './aisensyWebhook.js';

export const config = { api: { bodyParser: false } };

const MAX_WEBHOOK_BYTES = 128 * 1024;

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
  if (session && session.chat_state === 'intervened') return { action: 'agent_intervened' };
  if (session && session.repeat_notice_sent_at) return { action: 'repeat_notice_already_sent' };

  const result = await sendAlreadyAskedTemplate({
    phone: notification.phone,
    name: lead.full_name || notification.contactName,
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
  if (session && session.chat_state === 'intervened') return { action: 'agent_intervened' };

  if (lead.whatsapp_sent) return handleRepeatLead(notification, lead, session);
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
  if (isIgnoredIntakeMessage(notification.text)) {
    await updateDirectSession(notification.phone, {
      status: 'awaiting_info',
      raw_message: String(notification.text || '').slice(0, 2000),
      extracted_question: null,
      lead_session_id: lead.session_id,
      last_inbound_message_id: notification.messageId || null,
    });
    return { action: 'entry_message_ignored' };
  }

  const parsed = await extractFields(notification.text);
  const question = selectUsableQuestion({
    extracted: parsed.question,
    raw: notification.text,
  });

  if (!question) {
    await updateDirectSession(notification.phone, {
      status: 'awaiting_info',
      raw_message: String(notification.text || '').slice(0, 2000),
      extracted_name: parsed.name || null,
      extracted_dob: parsed.dob || null,
      extracted_question: null,
      lead_session_id: lead.session_id,
      last_inbound_message_id: notification.messageId || null,
    });
    return { action: 'awaiting_real_question' };
  }

  const screened = screenQuestion(question);
  if (screened.blocked) {
    await updateLead(lead.session_id, { question, reading_status: 'failed' });
    await updateDirectSession(notification.phone, {
      status: 'processed',
      raw_message: String(notification.text || '').slice(0, 2000),
      extracted_question: question,
      lead_session_id: lead.session_id,
      processed_at: new Date().toISOString(),
      last_inbound_message_id: notification.messageId || null,
    });
    await recordLeadEvent(lead, 'safety_blocked', {
      category: screened.category,
      via: 'wa_direct_recovery',
    });
    return { action: 'direct_safety_blocked' };
  }

  const readingSendAt = computeReadingSendAt();
  const patch = {
    question,
    reading_status: 'pending',
    reading_send_at: readingSendAt,
  };
  if (!lead.full_name && parsed.name) patch.full_name = parsed.name;
  if (!lead.dob && /^\d{4}-\d{2}-\d{2}$/.test(parsed.dob || '')) patch.dob = parsed.dob;
  await updateLead(lead.session_id, patch);
  await updateDirectSession(notification.phone, {
    status: 'processed',
    raw_message: String(notification.text || '').slice(0, 2000),
    extracted_name: parsed.name || lead.full_name || null,
    extracted_dob: parsed.dob || lead.dob || null,
    extracted_question: question,
    lead_session_id: lead.session_id,
    processed_at: new Date().toISOString(),
    last_inbound_message_id: notification.messageId || null,
  });
  await recordLeadEvent(lead, 'direct_question_recovered', {
    reading_send_at: readingSendAt,
    via: 'incoming_webhook',
  });

  return handleExistingLead(notification, { ...lead, ...patch });
}

async function handleInboundUser(notification) {
  if (!notification.phone) return { action: 'no_phone' };
  if (!notification.text) return { action: 'unsupported_or_empty_message' };

  const session = await getDirectSession(notification.phone);
  if (session && session.chat_state === 'intervened') return { action: 'agent_intervened' };
  if (notification.messageId && session && session.last_inbound_message_id === notification.messageId) {
    return { action: 'duplicate_message' };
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

  return handleDirectContact({
    phone: notification.phone,
    text: notification.text,
    messageId: notification.messageId,
  });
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

  if (lead && status === 'FAILED') {
    const readingCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY || 'reading_ready_v7';
    const readingCampaigns = new Set([readingCampaign]);
    if (readingCampaign === 'reading_ready_v7') {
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
  const cancelled = state === 'intervened'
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
  if (isInboundUserNotification(notification)) return handleInboundUser(notification);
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

  const auth = authenticateAiSensyWebhook({
    rawBody,
    signature: headerValue(req, 'x-aisensy-signature'),
    signatureSecret: process.env.AISENSY_WEBHOOK_SHARED_SECRET,
    providedToken: (req.query && req.query.token) || '',
    tokenSecret: process.env.WHATSAPP_INBOUND_SECRET,
  });
  if (!auth.ok) return json(res, 401, { error: 'unauthorized' });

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
