/**
 * AiSensy Project Webhook protocol helpers.
 *
 * Kept separate from the route so signature checks and payload normalization can
 * be tested without touching Supabase, Claude, or the website submission flow.
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { digitsOnly } from './phone.js';

export const AISENSY_TOPICS = Object.freeze({
  USER_MESSAGE: 'message.sender.user',
  MESSAGE_CREATED: 'message.created',
  MESSAGE_STATUS: 'message.status.updated',
  CHAT_INTERVENED: 'contact.chat.intervened',
  CHAT_CLOSED: 'contact.chat.closed',
});

const KNOWN_TOPICS = new Set(Object.values(AISENSY_TOPICS));

function firstHeader(value) {
  return String(Array.isArray(value) ? (value[0] || '') : (value || '')).trim();
}

function safeEqualText(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Verify either AiSensy's official HMAC signature or the legacy private token
 * carried by the existing callback URL. The HMAC path is preferred; the token
 * path remains available so the current live setup can migrate safely.
 */
export function authenticateAiSensyWebhook({
  rawBody,
  signature,
  signatureSecret,
  providedToken,
  tokenSecret,
}) {
  const receivedSignature = firstHeader(signature).replace(/^sha256=/i, '').toLowerCase();
  const officialSecret = String(signatureSecret || '');

  if (receivedSignature && officialSecret) {
    const expected = createHmac('sha256', officialSecret)
      .update(Buffer.from(String(rawBody || ''), 'utf8'))
      .digest('hex');
    if (safeEqualText(receivedSignature, expected)) {
      return { ok: true, mode: 'aisensy_signature' };
    }
  }

  const legacySecret = String(tokenSecret || '');
  if (legacySecret && safeEqualText(providedToken, legacySecret)) {
    return { ok: true, mode: 'legacy_token' };
  }

  return {
    ok: false,
    reason: !officialSecret && !legacySecret ? 'secret_not_configured' : 'invalid_authentication',
  };
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function firstText(values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function normalizeSender(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeStatus(value) {
  return String(value || '').trim().toUpperCase();
}

/** Normalize the official notification envelope while tolerating the old shape. */
export function parseAiSensyNotification(body) {
  const root = asObject(body);
  const data = asObject(root.data);
  const rawMessage = data.message ?? root.message;
  const message = asObject(Array.isArray(rawMessage) ? rawMessage[0] : rawMessage);
  const contact = asObject(data.contact ?? root.contact);
  const content = asObject(message.message_content ?? message.messageContent);

  const phone = firstText([
    message.phone_number,
    message.phoneNumber,
    contact.phone_number,
    contact.phoneNumber,
    root.phone_number,
    root.phone,
    root.mobile,
    data.phone_number,
    data.phone,
    data.mobile,
    message.from,
    contact.phone,
  ]);

  const text = firstText([
    content.text,
    content.body,
    content.caption,
    content.button_reply && content.button_reply.title,
    content.buttonReply && content.buttonReply.title,
    content.list_reply && content.list_reply.title,
    content.listReply && content.listReply.title,
    message.text,
    message.body,
    root.text,
    root.messageText,
    data.text,
  ]);

  const topic = String(root.topic || '').trim();
  const sender = normalizeSender(message.sender ?? data.sender ?? root.sender);
  const status = normalizeStatus(message.status ?? data.status ?? root.status);
  const messageIds = [...new Set([
    message.submitted_message_id,
    message.submittedMessageId,
    message.messageId,
    message.id,
  ].filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))];
  const messageId = messageIds[0] || '';
  const notificationId = firstText([root.id, root.notification_id, root.notificationId]);
  const projectId = firstText([
    root.project_id,
    root.projectId,
    message.project_id,
    contact.project_id,
  ]);

  return {
    notificationId,
    topic,
    knownTopic: KNOWN_TOPICS.has(topic),
    deliveryAttempt: Number(root.delivery_attempt || 1) || 1,
    projectId,
    phone,
    phoneDigits: digitsOnly(phone),
    text,
    sender,
    status,
    messageId,
    messageIds,
    contactName: firstText([contact.name, message.userName, message.user_name]),
    message,
    contact,
    campaignName: firstText([
      message.campaign && message.campaign.name,
      data.campaign && data.campaign.name,
      root.campaignName,
    ]),
    failureCode: message.failureResponse && message.failureResponse.code,
    failureReason: firstText([
      message.failureResponse && message.failureResponse.reason,
      message.failure_response && message.failure_response.reason,
    ]),
  };
}

/** Only this topic is allowed to enter the automated customer-message flow. */
export function isInboundUserNotification(notification) {
  if (!notification || notification.topic !== AISENSY_TOPICS.USER_MESSAGE) return false;
  return !notification.sender || notification.sender === 'USER';
}

/** Stable fallback for legacy notifications that omit AiSensy's notification id. */
export function webhookEventKey(notification) {
  if (notification.notificationId) return notification.notificationId;
  const material = [
    notification.topic || 'legacy',
    notification.messageId,
    notification.phoneDigits,
    notification.text,
  ].join('|');
  return 'legacy-' + createHash('sha256').update(material).digest('hex').slice(0, 40);
}
