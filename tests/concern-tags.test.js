import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { concernTag, routingTags } from '../lib/concernTags.js';
import { sendThankYouTemplate, sendReadingTemplate } from '../lib/aisensy.js';

function withEnv(vars, fn) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  return Promise.resolve(fn()).finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
}

test('website concern options map to concern tags', () => {
  assert.equal(concernTag('Love/Relationships and Marriage'), 'concern_relationship');
  assert.equal(concernTag('Career and Finance'), 'concern_career_finance');
  assert.equal(concernTag('Divorce'), 'concern_relationship');
  assert.equal(concernTag('Visa'), 'concern_travel_visa');
  assert.equal(concernTag('Family'), 'concern_family');
  assert.equal(concernTag('Others'), 'concern_other');
});

test('direct-WhatsApp classifier labels map by keyword', () => {
  assert.equal(concernTag('career'), 'concern_career_finance');
  assert.equal(concernTag('child behaviour and education'), 'concern_family');
  assert.equal(concernTag('pregnancy'), 'concern_pregnancy');
  assert.equal(concernTag('visa for job abroad'), 'concern_travel_visa');
  assert.equal(concernTag('health'), 'concern_health');
  assert.equal(concernTag('general future'), 'concern_other');
  assert.equal(concernTag(''), 'concern_other');
  assert.equal(concernTag('xyz'), 'concern_other');
});

test('defaults keep today\'s behaviour exactly: star tag only', { concurrency: false }, () =>
  withEnv({ CONCERN_TAGS_ENABLED: undefined, STAR_TAGS_ENABLED: undefined }, () => {
    assert.deepEqual(routingTags({ starRating: 2, concern: 'Career and Finance' }), ['2-star']);
    assert.deepEqual(routingTags({ starRating: null, concern: 'Visa' }), []);
  }));

test('concern tags are added when switched on, stars removed only when switched off', { concurrency: false }, async () => {
  await withEnv({ CONCERN_TAGS_ENABLED: 'true', STAR_TAGS_ENABLED: undefined }, () => {
    assert.deepEqual(routingTags({ starRating: 1, concern: 'Visa' }), ['1-star', 'concern_travel_visa']);
  });
  await withEnv({ CONCERN_TAGS_ENABLED: 'true', STAR_TAGS_ENABLED: 'false' }, () => {
    assert.deepEqual(routingTags({ starRating: 1, concern: 'Visa' }), ['concern_travel_visa']);
  });
});

test('thank-you and reading sends carry the concern tag when enabled', { concurrency: false }, () =>
  withEnv({
    CONCERN_TAGS_ENABLED: 'true', STAR_TAGS_ENABLED: undefined,
    AISENSY_CAMPAIGN_API_KEY: 'mock-key', AISENSY_CAMPAIGN_NAME_READING_READY: 'reading_ready_v7',
    MONTHLY_HOROSCOPE_YOUTUBE_URL: 'https://youtu.be/dQw4w9WgXcQ',
  }, async () => {
    const bodies = [];
    const fetchMock = mock.method(globalThis, 'fetch', async (_u, o) => {
      bodies.push(JSON.parse(o.body));
      return new Response(JSON.stringify({ success: true, submitted_message_id: 'm' }), { status: 200 });
    });
    try {
      await sendThankYouTemplate({ phone: '919876543210', name: 'T', queueNo: 99, starRating: 2, concern: 'Family' });
      await sendReadingTemplate({
        phone: '919876543210', name: 'T', question: 'Q?', cards: ['A', 'B', 'C'],
        readingText: 'I want to share honestly that things move slowly.', starRating: 2, concern: 'career',
      });
    } finally {
      fetchMock.mock.restore();
    }
    assert.deepEqual(bodies[0].tags, ['2-star', 'concern_family']);
    assert.deepEqual(bodies[1].tags, ['2-star', 'concern_career_finance']);
    assert.deepEqual(bodies[0].templateParams, ['99'], 'template variables unchanged');
  }));
