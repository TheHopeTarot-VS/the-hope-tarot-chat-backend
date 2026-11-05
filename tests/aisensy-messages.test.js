import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardSummary,
  normalizeYouTubeVideoUrl,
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
  assert.equal(normalizeYouTubeVideoUrl('https://youtu.be/dQw4w9WgXcQ'), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(normalizeYouTubeVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(normalizeYouTubeVideoUrl('https://www.youtube.com/VIDEO_ID'), '');
  assert.equal(normalizeYouTubeVideoUrl('https://www.youtube.com/@thehopetarot'), '');
  assert.equal(normalizeYouTubeVideoUrl('http://youtu.be/dQw4w9WgXcQ'), '');
});

test('outbound templates use the required campaigns and variable order', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  const previousCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
  const previousHoroscope = process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  process.env.AISENSY_CAMPAIGN_NAME_READING_READY = 'reading_ready_v8';
  process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL = 'https://youtu.be/dQw4w9WgXcQ';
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
    if (previousCampaign === undefined) delete process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
    else process.env.AISENSY_CAMPAIGN_NAME_READING_READY = previousCampaign;
    if (previousHoroscope === undefined) delete process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
    else process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL = previousHoroscope;
  }

  assert.equal(calls.length, 3);
  assert.equal(calls[0].campaignName, 'thank_you_reply_v1');
  assert.deepEqual(calls[0].templateParams, ['126']);

  assert.equal(calls[1].campaignName, 'reading_ready_v8');
  assert.deepEqual(calls[1].templateParams, [
    'Test',
    'What comes next?',
    '1. The Fool, 2. The Star, 3. The World',
    'First paragraph. Second paragraph.',
    'https://youtu.be/dQw4w9WgXcQ',
  ]);

  assert.equal(calls[2].campaignName, 'already_asked_question');
  assert.deepEqual(calls[2].templateParams, []);
  assert.ok(calls.every((body) => body.destination === '919876543210'));
});

test('the emergency reading default is the verified five-variable v7 campaign', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  const previousCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
  const previousHoroscope = process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  delete process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
  process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL = 'https://youtu.be/dQw4w9WgXcQ';
  let body;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ success: true, submitted_message_id: 'mock-v7' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  try {
    const result = await sendReadingTemplate({
      phone: '919876543210',
      name: 'Test User',
      question: 'Will my business improve?',
      cards: ['The Fool', 'The Star', 'The World'],
      readingText: 'I am happy to share that the direction looks positive after a short delay.',
    });
    assert.equal(result.ok, true);
    assert.equal(body.campaignName, 'reading_ready_v7');
    assert.equal(body.templateParams.length, 5);
  } finally {
    fetchMock.mock.restore();
    if (previousKey === undefined) delete process.env.AISENSY_CAMPAIGN_API_KEY;
    else process.env.AISENSY_CAMPAIGN_API_KEY = previousKey;
    if (previousCampaign === undefined) delete process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
    else process.env.AISENSY_CAMPAIGN_NAME_READING_READY = previousCampaign;
    if (previousHoroscope === undefined) delete process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
    else process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL = previousHoroscope;
  }
});

test('a failed final state guard prevents the external AiSensy request', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    throw new Error('fetch must not be reached');
  });

  try {
    const result = await sendThankYouTemplate({
      phone: '919876543210',
      name: 'Test User',
      queueNo: 126,
      starRating: 2,
      beforeSend: async () => false,
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'send_cancelled_by_guard');
    assert.equal(fetchMock.mock.callCount(), 0);
  } finally {
    fetchMock.mock.restore();
    if (previousKey === undefined) delete process.env.AISENSY_CAMPAIGN_API_KEY;
    else process.env.AISENSY_CAMPAIGN_API_KEY = previousKey;
  }
});

test('an invalid v8 monthly URL safely falls back to the live four-variable campaign', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  const previousCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
  const previousFallback = process.env.AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  process.env.AISENSY_CAMPAIGN_NAME_READING_READY = 'reading_ready_v8';
  process.env.AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK = 'reading_ready_v5';
  let body;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ success: true, submitted_message_id: 'mock-fallback' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  try {
    const result = await sendReadingTemplate({
      phone: '919876543210',
      name: 'Test User',
      question: 'What comes next?',
      cards: ['The Fool', 'The Star', 'The World'],
      readingText: 'A valid concise reading is supplied for the outbound template.',
      monthlyHoroscopeUrl: 'https://www.youtube.com/VIDEO_ID',
    });
    assert.equal(result.ok, true);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(body.campaignName, 'reading_ready_v5');
    assert.equal(body.templateParams.length, 4);
  } finally {
    fetchMock.mock.restore();
    if (previousKey === undefined) delete process.env.AISENSY_CAMPAIGN_API_KEY;
    else process.env.AISENSY_CAMPAIGN_API_KEY = previousKey;
    if (previousCampaign === undefined) delete process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
    else process.env.AISENSY_CAMPAIGN_NAME_READING_READY = previousCampaign;
    if (previousFallback === undefined) delete process.env.AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK;
    else process.env.AISENSY_CAMPAIGN_NAME_READING_READY_FALLBACK = previousFallback;
  }
});

test('the current four-variable reading campaign remains compatible as a v8 fallback', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  const previousCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
  const previousHoroscope = process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  process.env.AISENSY_CAMPAIGN_NAME_READING_READY = 'reading_ready_v5';
  delete process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
  let body;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ success: true, submitted_message_id: 'mock-v5' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  try {
    const result = await sendReadingTemplate({
      phone: '919876543210',
      name: 'Test User',
      question: 'Will my business improve?',
      cards: ['The Fool', 'The Star', 'The World'],
      readingText: 'I am happy to share that the direction looks positive after a short delay.',
    });
    assert.equal(result.ok, true);
    assert.equal(body.campaignName, 'reading_ready_v5');
    assert.equal(body.templateParams.length, 4);
  } finally {
    fetchMock.mock.restore();
    if (previousKey === undefined) delete process.env.AISENSY_CAMPAIGN_API_KEY;
    else process.env.AISENSY_CAMPAIGN_API_KEY = previousKey;
    if (previousCampaign === undefined) delete process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
    else process.env.AISENSY_CAMPAIGN_NAME_READING_READY = previousCampaign;
    if (previousHoroscope === undefined) delete process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
    else process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL = previousHoroscope;
  }
});

test('reading_ready_v13 sends the monthly horoscope link from Vercel as {{5}}', { concurrency: false }, async () => {
  const previousKey = process.env.AISENSY_CAMPAIGN_API_KEY;
  const previousCampaign = process.env.AISENSY_CAMPAIGN_NAME_READING_READY;
  const previousHoroscope = process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL;
  process.env.AISENSY_CAMPAIGN_API_KEY = 'mock-api-key';
  process.env.AISENSY_CAMPAIGN_NAME_READING_READY = 'reading_ready_v13';
  process.env.MONTHLY_HOROSCOPE_YOUTUBE_URL = 'https://youtu.be/Cs_SuZoZazA';
  let body;
  const fetchMock = mock.method(globalThis, 'fetch', async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ success: true, submitted_message_id: 'mock-v13' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  try {
    const result = await sendReadingTemplate({
      phone: '919876543210', name: 'Test User', question: 'What comes next?',
      cards: ['The Fool', 'The Star', 'The World'], readingText: 'A valid concise reading is supplied for the outbound template.',
    });
    assert.equal(result.ok, true);
    assert.equal(body.campaignName, 'reading_ready_v13');
    assert.equal(body.templateParams.length, 5);
    assert.equal(body.templateParams[4], 'https://youtu.be/Cs_SuZoZazA');
  } finally {
    fetchMock.mock.restore();
    for (const [k, v] of [['AISENSY_CAMPAIGN_API_KEY', previousKey], ['AISENSY_CAMPAIGN_NAME_READING_READY', previousCampaign], ['MONTHLY_HOROSCOPE_YOUTUBE_URL', previousHoroscope]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
