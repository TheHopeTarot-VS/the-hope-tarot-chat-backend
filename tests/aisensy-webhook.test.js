import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  AISENSY_TOPICS,
  authenticateAiSensyWebhook,
  isInboundUserNotification,
  parseAiSensyNotification,
  webhookEventKey,
} from '../lib/aisensyWebhook.js';

function userNotification(overrides = {}) {
  return {
    id: 'notification-1',
    created_at: 1786956121000,
    topic: AISENSY_TOPICS.USER_MESSAGE,
    delivery_attempt: 1,
    project_id: 'project-1',
    data: {
      message: {
        type: 'message',
        id: 'aisensy-message-1',
        project_id: 'project-1',
        phone_number: '917400000000',
        contact_id: 'contact-1',
        sender: 'USER',
        message_content: { text: 'Name: Test User, DOB: 1990-01-02, Question: What is next?' },
        message_type: 'TEXT',
        status: 'READ',
        is_HSM: false,
        messageId: 'wamid-1',
        ...overrides,
      },
    },
  };
}

test('parses the official message.sender.user payload fields', () => {
  const parsed = parseAiSensyNotification(userNotification());
  assert.equal(parsed.topic, 'message.sender.user');
  assert.equal(parsed.phone, '917400000000');
  assert.equal(parsed.sender, 'USER');
  assert.equal(parsed.status, 'READ');
  assert.equal(parsed.text, 'Name: Test User, DOB: 1990-01-02, Question: What is next?');
  assert.deepEqual(parsed.messageIds, ['wamid-1', 'aisensy-message-1']);
  assert.equal(parsed.notificationId, 'notification-1');
  assert.equal(isInboundUserNotification(parsed), true);
});

test('does not treat broad message.created as an inbound automation trigger', () => {
  const body = userNotification();
  body.topic = AISENSY_TOPICS.MESSAGE_CREATED;
  const parsed = parseAiSensyNotification(body);
  assert.equal(parsed.sender, 'USER');
  assert.equal(isInboundUserNotification(parsed), false);
});

test('parses campaign status and failure information', () => {
  const body = userNotification({
    sender: 'API',
    status: 'FAILED',
    submitted_message_id: 'submitted-1',
    campaign: { name: 'reading_ready_v4' },
    failureResponse: { code: 131026, reason: 'Message undeliverable' },
  });
  body.topic = AISENSY_TOPICS.MESSAGE_STATUS;
  const parsed = parseAiSensyNotification(body);
  assert.equal(parsed.campaignName, 'reading_ready_v4');
  assert.equal(parsed.messageId, 'submitted-1');
  assert.equal(parsed.failureCode, 131026);
  assert.equal(parsed.failureReason, 'Message undeliverable');
});

test('parses phone from contact chat-state notifications', () => {
  const parsed = parseAiSensyNotification({
    id: 'notification-2',
    topic: AISENSY_TOPICS.CHAT_INTERVENED,
    data: { contact: { id: 'contact-1', phone_number: '917400000000' } },
  });
  assert.equal(parsed.phone, '917400000000');
  assert.equal(parsed.contact.id, 'contact-1');
});

test('accepts a valid official HMAC signature and rejects a changed body', () => {
  const rawBody = JSON.stringify(userNotification());
  const secret = 'test-shared-secret';
  const signature = createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.deepEqual(
    authenticateAiSensyWebhook({ rawBody, signature, signatureSecret: secret }),
    { ok: true, mode: 'aisensy_signature' }
  );
  assert.equal(
    authenticateAiSensyWebhook({ rawBody: rawBody + ' ', signature, signatureSecret: secret }).ok,
    false
  );
});

test('keeps the transitional URL token authentication path', () => {
  assert.deepEqual(
    authenticateAiSensyWebhook({
      rawBody: '{}',
      providedToken: 'private-token',
      tokenSecret: 'private-token',
    }),
    { ok: true, mode: 'legacy_token' }
  );
});

test('uses notification id for durable retry idempotency', () => {
  const parsed = parseAiSensyNotification(userNotification());
  assert.equal(webhookEventKey(parsed), 'notification-1');

  const withoutId = parseAiSensyNotification({
    topic: AISENSY_TOPICS.USER_MESSAGE,
    data: { message: userNotification().data.message },
  });
  assert.match(webhookEventKey(withoutId), /^legacy-[a-f0-9]{40}$/);
  assert.equal(webhookEventKey(withoutId), webhookEventKey(withoutId));
});
