import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardSummary,
  readingRecipientName,
  sendAlreadyAskedTemplate,
  sendReadingTemplate,
  sendThankYouTemplate,
  toDestination,
  waVar,
} from '../lib/aisensy.js';

test('phone and template variable normalization reject unsafe values', () => {
  assert.equal(toDestination('98765 43210'), '919876543210');
  assert.equal(toDestination('+91 98765 43210'), '919876543210');
  assert.equal(toDestination('12345'), null);
  assert.equal(waVar(' first\n\tsecond  '), 'first second');
  assert.equal(buildCardSummary(['The Fool', 'The Star', 'The World']), '1. The Fool, 2. The Star, 3. The World');
  assert.equal(readingRecipientName('Test User'), 'Test');
  assert.equal(readingRecipientName(''), 'Dear');
  assert.equal(readingRecipientName('Unknown'), 'Dear');
});

test('outbound templates use the required campaigns and variable order', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  const calls = [];
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ success: true, submitted_message_id: `mock-${calls.length}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  try {
    await sendThankYouTemplate({
      phone: '919876543210', name: 'Test User', queueNo: 126, starRating: 2,
    });
    await sendReadingTemplate({
      phone: '919876543210',
      name: 'Test User',
      question: 'What comes next?',
      cards: ['The Fool', 'The Star', 'The World'],
      readingText: 'Good Morning Test, First paragraph. ||| Second paragraph.',
      starRating: 2,
    });
    await sendAlreadyAskedTemplate({ phone: '919876543210', name: 'Test User' });
  } finally {
    fetchMock.mock.restore();
    if (previousKey === undefined) delete process.env.AISENSY_CAMPAIGN_API_KEY;
    else process.env.AISENSY_CAMPAIGN_API_KEY = previousKey;
  }

  assert.equal(calls.length, 3);
  assert.equal(calls[0].campaignName, 'thank_you_reply_v1');
  assert.deepEqual(calls[0].templateParams, ['126']);

  assert.equal(calls[1].campaignName, 'reading_ready_v5');
  assert.deepEqual(calls[1].templateParams, [
    'Test',
    'What comes next?',
    '1. The Fool, 2. The Star, 3. The World',
    'First paragraph. Second paragraph.',
  ]);

  assert.equal(calls[2].campaignName, 'already_asked_question');
  assert.deepEqual(calls[2].templateParams, []);
  assert.ok(calls.every((body) => body.destination === '919876543210'));
});
