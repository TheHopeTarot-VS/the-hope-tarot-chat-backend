import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const state = {
  lead: null,
  assistantMessage: 'A complete mocked tarot interpretation.',
  thankYouResult: { ok: true, msgId: 'thank-1', dest: '919876543210' },
  readingResult: { ok: true, msgId: 'reading-1', dest: '919876543210' },
  thankYous: [],
  readings: [],
  events: [],
};

function makeLead() {
  return {
    session_id: 'lead-dispatch-1',
    full_name: 'Queue User',
    phone: '919876543210',
    dob: '1990-01-02',
    place_of_birth: null,
    question: 'What comes next?',
    card_summary: '1. The Fool, 2. The Star, 3. The World',
    card_1: 'The Fool',
    card_2: 'The Star',
    card_3: 'The World',
    star_rating: 2,
    star_matches: { queue_number: 120 },
    reading_send_at: new Date(Date.now() - 60_000).toISOString(),
    reading_status: 'pending',
    updated_at: new Date().toISOString(),
    whatsapp_sent: false,
  };
}

function reset() {
  state.lead = makeLead();
  state.assistantMessage = 'A complete mocked tarot interpretation.';
  state.thankYouResult = { ok: true, msgId: 'thank-1', dest: state.lead.phone };
  state.readingResult = { ok: true, msgId: 'reading-1', dest: state.lead.phone };
  state.thankYous.length = 0;
  state.readings.length = 0;
  state.events.length = 0;
}

class Query {
  constructor(table) {
    this.table = table;
    this.operation = 'select';
    this.patch = null;
    this.filters = [];
    this.returnRows = false;
    this.max = Infinity;
  }

  select() { this.returnRows = true; return this; }
  update(patch) { this.operation = 'update'; this.patch = patch; return this; }
  eq(field, value) { this.filters.push((row) => row[field] === value); return this; }
  lt(field, value) { this.filters.push((row) => String(row[field] || '') < String(value)); return this; }
  lte(field, value) { this.filters.push((row) => String(row[field] || '') <= String(value)); return this; }
  order() { return this; }
  limit(value) { this.max = value; return this; }

  rows() {
    if (this.table !== 'leads' || !state.lead) return [];
    return this.filters.every((filter) => filter(state.lead)) ? [state.lead] : [];
  }

  execute() {
    if (this.table === 'chat_messages') {
      return { data: state.assistantMessage ? { content: state.assistantMessage } : null, error: null };
    }
    const rows = this.rows().slice(0, this.max);
    if (this.operation === 'update') {
      for (const row of rows) Object.assign(row, this.patch, { updated_at: new Date().toISOString() });
    }
    return { data: this.returnRows ? rows : null, error: null };
  }

  async maybeSingle() { return this.execute(); }
  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }
}

mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({ from: (table) => new Query(table) }),
    rateLimitOk: async () => true,
    insertLead: async () => {},
    getLead: async () => state.lead,
    findLeadByPhone: async () => state.lead,
    insertMessages: async () => {},
    insertEvent: async (sessionId, name, points, meta) => state.events.push({ sessionId, name, points, meta }),
    listEventNames: async () => [],
    updateLead: async (sessionId, patch) => {
      if (state.lead && state.lead.session_id === sessionId) Object.assign(state.lead, patch);
    },
  },
});
mock.module('../lib/aisensy.js', {
  exports: {
    sendThankYouTemplate: async (args) => {
      state.thankYous.push(args);
      return state.thankYouResult;
    },
    sendReadingTemplate: async (args) => {
      state.readings.push(args);
      return state.readingResult;
    },
  },
});
mock.module('../lib/reading.js', {
  exports: {
    generateReading: async () => 'Regenerated mocked reading.',
    isPlaceholderReading: (value) => !String(value || '').trim(),
    GRACEFUL_FALLBACK: 'Graceful mocked fallback.',
  },
});
mock.module('../lib/quietHours.js', {
  exports: { isQuietHours: () => false },
});

const { dispatchDueReadings } = await import('../lib/dispatchReadings.js');

test('failed deferred thank-you remains pending and reading is not sent', { concurrency: false }, async () => {
  reset();
  state.thankYouResult = { ok: false, error: 'timeout' };

  const result = await dispatchDueReadings({ reason: 'test', budgetMs: 52_000 });

  assert.equal(state.thankYous.length, 1);
  assert.equal(state.readings.length, 0);
  assert.equal(state.lead.reading_status, 'pending');
  assert.notEqual(state.lead.star_matches.thank_you_sent, true);
  assert.ok(new Date(state.lead.reading_send_at).getTime() > Date.now());
  assert.equal(result.skipped, 1);
  assert.ok(state.events.some((event) => event.name === 'thank_you_failed'));
});

test('successful deferred flow enforces thank-you then gap then reading', { concurrency: false }, async () => {
  reset();

  const first = await dispatchDueReadings({ reason: 'test-first', budgetMs: 52_000 });
  assert.equal(first.sent, 0);
  assert.equal(state.thankYous.length, 1);
  assert.equal(state.readings.length, 0);
  assert.equal(state.lead.star_matches.thank_you_sent, true);
  assert.equal(state.lead.reading_status, 'pending');
  assert.ok(new Date(state.lead.reading_send_at).getTime() > Date.now());

  state.lead.reading_send_at = new Date(Date.now() - 1_000).toISOString();
  const second = await dispatchDueReadings({ reason: 'test-second', budgetMs: 52_000 });
  assert.equal(second.sent, 1);
  assert.equal(state.thankYous.length, 1, 'thank-you must not repeat after acceptance');
  assert.equal(state.readings.length, 1);
  assert.equal(state.lead.reading_status, 'sent');
  assert.equal(state.lead.whatsapp_sent, true);
  assert.equal(state.readings[0].question, state.lead.question);
  assert.equal(state.readings[0].readingText, state.assistantMessage);
});

test('permanently invalid destination stops both messages', { concurrency: false }, async () => {
  reset();
  state.thankYouResult = { ok: false, error: 'invalid_phone' };

  const result = await dispatchDueReadings({ reason: 'test-invalid', budgetMs: 52_000 });
  assert.equal(result.failed, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.readings.length, 0);
});

test('Meta ad placeholder is blocked before thank-you, reading, or LLM delivery', { concurrency: false }, async () => {
  reset();
  state.lead.question = 'Can I get more info on this?';

  const result = await dispatchDueReadings({ reason: 'test-placeholder', budgetMs: 52_000 });

  assert.equal(result.failed, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.readings.length, 0);
  assert.ok(state.events.some((event) => event.name === 'reading_blocked_invalid_question'));
});
