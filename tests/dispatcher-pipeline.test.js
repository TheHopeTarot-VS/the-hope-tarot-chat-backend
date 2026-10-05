import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const VALID_READING = Array.from({ length: 55 }, (_, index) => `plain${index + 1}`).join(' ');

const state = {
  lead: null,
  assistantMessage: VALID_READING,
  thankYouResult: { ok: true, msgId: 'thank-1', dest: '919876543210' },
  readingResult: { ok: true, msgId: 'reading-1', dest: '919876543210' },
  thankYous: [],
  readings: [],
  events: [],
  chatState: 'bot',
  onGenerate: null,
  onReadingAttempt: null,
  storedUsable: true,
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
  state.assistantMessage = VALID_READING;
  state.thankYouResult = { ok: true, msgId: 'thank-1', dest: state.lead.phone };
  state.readingResult = { ok: true, msgId: 'reading-1', dest: state.lead.phone };
  state.thankYous.length = 0;
  state.readings.length = 0;
  state.events.length = 0;
  state.chatState = 'bot';
  state.onGenerate = null;
  state.onReadingAttempt = null;
  state.storedUsable = true;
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
  in(field, values) { this.filters.push((row) => values.includes(row[field])); return this; }
  lt(field, value) { this.filters.push((row) => String(row[field] || '') < String(value)); return this; }
  lte(field, value) { this.filters.push((row) => String(row[field] || '') <= String(value)); return this; }
  order() { return this; }
  limit(value) { this.max = value; return this; }

  rows() {
    let rows = [];
    if (this.table === 'leads' && state.lead) rows = [state.lead];
    if (this.table === 'wa_direct_sessions') {
      rows = [{ phone_tail: '9876543210', chat_state: state.chatState }];
    }
    return rows.filter((row) => this.filters.every((filter) => filter(row)));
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

  async maybeSingle() {
    const result = this.execute();
    if (this.table === 'leads' || this.table === 'wa_direct_sessions') {
      return { ...result, data: Array.isArray(result.data) ? (result.data[0] || null) : result.data };
    }
    return result;
  }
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
    // Imported by lib/reviewImages.js; review images stay off in these tests.
    sendWhatsAppTemplate: async () => ({ ok: false, error: 'not_used_in_test' }),
    sendThankYouTemplate: async (args) => {
      if (args.beforeSend && !(await args.beforeSend())) {
        return { ok: false, error: 'send_cancelled_by_guard' };
      }
      state.thankYous.push(args);
      return state.thankYouResult;
    },
    sendReadingTemplate: async (args) => {
      if (state.onReadingAttempt) await state.onReadingAttempt();
      if (args.beforeSend && !(await args.beforeSend())) {
        return { ok: false, error: 'send_cancelled_by_guard' };
      }
      state.readings.push(args);
      return state.readingResult;
    },
  },
});
mock.module('../lib/reading.js', {
  exports: {
    generateReading: async () => {
      if (state.onGenerate) await state.onGenerate();
      return VALID_READING;
    },
    prepareReadingText: (value) => ({
      text: String(value || ''),
      quality: {
        ok: state.storedUsable && Boolean(String(value || '').trim()),
        problems: state.storedUsable ? [] : ['too_long_90w'],
      },
      usable: state.storedUsable && Boolean(String(value || '').trim()),
    }),
    GRACEFUL_FALLBACK: 'Graceful mocked fallback.',
  },
});
mock.module('../lib/quietHours.js', {
  exports: { isQuietHours: () => false, releaseTime: (date) => date },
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

test('an old-format stored reading is regenerated before v5 delivery', { concurrency: false }, async () => {
  reset();
  state.lead.star_matches = { queue_number: 120, thank_you_sent: true };
  state.assistantMessage = 'Good Morning Queue, an old oversized reading.';
  state.storedUsable = false;

  const result = await dispatchDueReadings({ reason: 'test-v5-regenerate', budgetMs: 52_000 });

  assert.equal(result.sent, 1);
  assert.equal(state.readings.length, 1);
  assert.equal(state.readings[0].readingText, VALID_READING);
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
  state.lead.question = 'Hello! Can I get more inhaifo on this?';

  const result = await dispatchDueReadings({ reason: 'test-placeholder', budgetMs: 52_000 });

  assert.equal(result.failed, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.readings.length, 0);
  assert.ok(state.events.some((event) => event.name === 'reading_blocked_invalid_question'));
});

test('punctuated greeting already in the queue is failed before thank-you, reading, or LLM', { concurrency: false }, async () => {
  reset();
  state.lead.question = '?Hii';

  const result = await dispatchDueReadings({ reason: 'test-punctuated-greeting', budgetMs: 52_000 });

  assert.equal(result.failed, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.readings.length, 0);
  assert.ok(state.events.some((event) => event.name === 'reading_blocked_invalid_question'));
});

test('service requests and social URLs already in the queue are blocked before delivery', { concurrency: false }, async () => {
  const invalid = [
    'Mera bhi kar dijiye taro card reading paise nai mere paas abi dene ko',
    'Do you offer online consultations?',
    'Kya aap meri help krengi?',
    'Facebook handle :-https://www.facebook.com/example?mibextid=abc',
  ];

  for (const question of invalid) {
    reset();
    state.lead.question = question;
    const result = await dispatchDueReadings({ reason: 'test-service-invalid', budgetMs: 52_000 });
    assert.equal(result.failed, 1, question);
    assert.equal(state.lead.reading_status, 'failed', question);
    assert.equal(state.thankYous.length, 0, question);
    assert.equal(state.readings.length, 0, question);
    assert.ok(state.events.some((event) => event.name === 'reading_blocked_invalid_question'), question);
  }
});

test('an authoritative Haiku concern bypasses only the weak language heuristic', { concurrency: false }, async () => {
  reset();
  state.lead.question = 'mere partner mujhe shadi karega ya nhi mujhe unblock karega ya nhi';
  state.lead.star_matches = {
    queue_number: 120,
    intake_validated: true,
    resolver_decision: 'one_concern',
    selected_concern: 'relationship',
    thank_you_sent: true,
  };

  const result = await dispatchDueReadings({ reason: 'test-classifier-authority', budgetMs: 52_000 });

  assert.equal(result.sent, 1);
  assert.equal(state.lead.reading_status, 'sent');
  assert.equal(state.readings.length, 1);
});

test('Haiku validation can never override an objective ad-default or URL veto', { concurrency: false }, async () => {
  for (const question of [
    'Can I get more info on this?',
    'Facebook handle :-https://www.facebook.com/sneha.psychic?mibextid=JRoKG',
  ]) {
    reset();
    state.lead.question = question;
    state.lead.star_matches = {
      queue_number: 120,
      intake_validated: true,
      resolver_decision: 'one_concern',
      selected_concern: 'relationship',
    };

    const result = await dispatchDueReadings({ reason: 'test-objective-veto', budgetMs: 52_000 });
    assert.equal(result.failed, 1, question);
    assert.equal(state.readings.length, 0, question);
    assert.equal(state.thankYous.length, 0, question);
  }
});

test('an intervened chat cancels a due reading before any template or LLM work', { concurrency: false }, async () => {
  reset();
  state.chatState = 'intervened';

  const result = await dispatchDueReadings({ reason: 'test-agent-before', budgetMs: 52_000 });

  assert.equal(result.sent, 0);
  assert.equal(result.skipped, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.readings.length, 0);
  assert.ok(state.events.some((event) => event.name === 'reading_cancelled_agent_intervened'));
});

test('agent intervention during reading generation aborts the external send', { concurrency: false }, async () => {
  reset();
  state.lead.star_matches = { queue_number: 120, thank_you_sent: true };
  state.assistantMessage = '';
  state.onGenerate = async () => { state.chatState = 'intervened'; };

  const result = await dispatchDueReadings({ reason: 'test-agent-race', budgetMs: 52_000 });

  assert.equal(result.sent, 0);
  assert.equal(result.skipped, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.readings.length, 0);
  assert.ok(state.events.some((event) => event.name === 'reading_cancelled_agent_intervened'));
});

test('agent intervention at the final external-send guard blocks AiSensy', { concurrency: false }, async () => {
  reset();
  state.lead.star_matches = { queue_number: 120, thank_you_sent: true };
  state.onReadingAttempt = async () => { state.chatState = 'intervened'; };

  const result = await dispatchDueReadings({ reason: 'test-agent-final-guard', budgetMs: 52_000 });

  assert.equal(result.sent, 0);
  assert.equal(result.skipped, 1);
  assert.equal(state.lead.reading_status, 'failed');
  assert.equal(state.readings.length, 0);
  assert.ok(state.events.some((event) => event.name === 'whatsapp_reading_blocked_by_send_guard'));
});

test('a missing monthly horoscope URL holds the reading for a configuration retry', { concurrency: false }, async () => {
  reset();
  state.lead.star_matches = { queue_number: 120, thank_you_sent: true };
  state.readingResult = { ok: false, error: 'monthly_horoscope_url_not_configured' };

  const result = await dispatchDueReadings({ reason: 'test-config', budgetMs: 52_000 });

  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, 1);
  assert.equal(state.readings.length, 1);
  assert.equal(state.lead.reading_status, 'pending');
  assert.equal(state.lead.whatsapp_sent, false);
  assert.equal(state.events.some((event) => event.name === 'whatsapp_reading_failed'), false);
});

test('an AiSensy template parameter mismatch stays pending for configuration recovery', { concurrency: false }, async () => {
  reset();
  state.lead.star_matches = { queue_number: 120, thank_you_sent: true };
  state.readingResult = { ok: false, error: 'Template params does not match the campaign' };

  const result = await dispatchDueReadings({ reason: 'test-template-config', budgetMs: 52_000 });

  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, 1);
  assert.equal(state.readings.length, 1);
  assert.equal(state.lead.reading_status, 'pending');
  assert.equal(state.lead.whatsapp_sent, false);
  assert.equal(state.events.some((event) => event.name === 'whatsapp_reading_failed'), false);
});
