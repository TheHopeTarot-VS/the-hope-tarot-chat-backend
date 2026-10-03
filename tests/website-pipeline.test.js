import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const state = {
  priorLead: null,
  insertedLeads: [],
  updates: [],
  messages: [],
  events: [],
  outbound: [],
  backgroundLabels: [],
};

function reset() {
  state.priorLead = null;
  state.insertedLeads.length = 0;
  state.updates.length = 0;
  state.messages.length = 0;
  state.events.length = 0;
  state.outbound.length = 0;
  state.backgroundLabels.length = 0;
}

mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({}),
    rateLimitOk: async () => true,
    insertLead: async (sessionId, fields) => state.insertedLeads.push({ sessionId, fields }),
    getLead: async () => null,
    findLeadByPhone: async () => state.priorLead,
    insertMessages: async (sessionId, rows) => state.messages.push({ sessionId, rows }),
    insertEvent: async (sessionId, name, points, meta) => state.events.push({ sessionId, name, points, meta }),
    listEventNames: async () => [],
    updateLead: async (sessionId, patch) => state.updates.push({ sessionId, patch }),
  },
});

mock.module('../lib/reading.js', {
  exports: { generateReading: async () => 'Mocked reading response.' },
});
mock.module('../lib/claude.js', {
  exports: { activeProvider: () => 'mock' },
});
mock.module('../lib/aisensy.js', {
  exports: {
    sendReadingTemplate: async (args) => {
      state.outbound.push({ type: 'reading', args });
      return { ok: true, msgId: 'reading-1' };
    },
    sendWhatsAppTemplate: async (args) => {
      state.outbound.push({ type: 'template', args });
      return { ok: true, msgId: 'template-1', dest: args.phone };
    },
  },
});
mock.module('../lib/background.js', {
  exports: {
    runAfterResponse: async (work, label) => {
      state.backgroundLabels.push(label);
      if (label.startsWith('dup:')) await work();
    },
  },
});
mock.module('../lib/dispatchReadings.js', {
  exports: { dispatchDueReadings: async () => ({ ok: true, due: 0, sent: 0 }) },
});
mock.module('../lib/quietHours.js', {
  exports: { releaseTime: (date) => date },
});

const { default: chatHandler } = await import('../api/chat.js');

function request(body) {
  return {
    method: 'POST',
    body,
    headers: {
      origin: 'https://thehopetarot.in',
      'x-forwarded-for': '127.0.0.1',
    },
  };
}

function response() {
  return {
    headers: {},
    headersSent: false,
    statusCode: 0,
    payload: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    send(value) {
      this.headersSent = true;
      this.payload = JSON.parse(value);
      return this;
    },
    end() { this.headersSent = true; return this; },
  };
}

function validPayload(overrides = {}) {
  return {
    sessionId: 'reading-test-001',
    message: 'Free Question Lead Submission',
    phone: '919876543210',
    name: 'Test User',
    dob: '1990-01-02',
    question: 'What should I focus on next?',
    concern: 'Career and Finance',
    queueNumber: 123,
    cards: [
      { n: 'The Fool', i: 'm00.jpg' },
      { n: 'The Star', i: 'm17.jpg' },
      { n: 'The World', i: 'm21.jpg' },
    ],
    cardSummary: '1. The Fool, 2. The Star, 3. The World',
    consent: true,
    visitCount: 1,
    context: { pageType: 'tarot-reading', sourcePage: '/pages/chat' },
    ...overrides,
  };
}

test('new website lead is scheduled in the critical insert before WhatsApp opens', { concurrency: false }, async () => {
  reset();
  const res = response();
  await chatHandler(request(validPayload()), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.queueNumber, 123);
  assert.equal(state.insertedLeads.length, 1);
  const fields = state.insertedLeads[0].fields;
  assert.equal(fields.readingStatus, 'pending');
  assert.match(fields.readingSendAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(fields.starMatches, { queue_number: 123 });
  assert.deepEqual(state.outbound, [], 'the website API must not send a template before the user messages WhatsApp');
  assert.deepEqual(state.backgroundLabels, ['chat:bg:reading-test-001']);
});

test('repeat website lead sends only already_asked_question and creates no lead', { concurrency: false }, async () => {
  reset();
  state.priorLead = { session_id: 'original-lead', whatsapp_sent: true };
  const res = response();
  await chatHandler(request(validPayload({ sessionId: 'reading-test-002' })), res);

  assert.equal(res.statusCode, 200);
  assert.equal(state.insertedLeads.length, 0);
  assert.equal(state.outbound.length, 1);
  assert.equal(state.outbound[0].args.campaign, 'already_asked_question');
  assert.deepEqual(state.outbound[0].args.params, []);
  assert.equal(state.events[0].sessionId, 'original-lead');
});

test('safety-blocked website question schedules and sends no WhatsApp message', { concurrency: false }, async () => {
  reset();
  const res = response();
  await chatHandler(request(validPayload({
    sessionId: 'reading-test-003',
    question: 'Will I have a boy or girl?',
  })), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.blocked, true);
  assert.equal(state.insertedLeads.length, 1);
  assert.equal(state.insertedLeads[0].fields.readingSendAt, null);
  assert.equal(state.insertedLeads[0].fields.readingStatus, null);
  assert.deepEqual(state.outbound, []);
  assert.equal(state.backgroundLabels.length, 0);
});

test('website rejects a punctuated greeting before duplicate lookup side effects or lead creation', { concurrency: false }, async () => {
  reset();
  state.priorLead = { session_id: 'original-lead', whatsapp_sent: true };
  const res = response();
  await chatHandler(request(validPayload({
    sessionId: 'reading-test-004',
    question: '?Hii',
  })), res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.code, 'question_required');
  assert.deepEqual(state.insertedLeads, []);
  assert.deepEqual(state.outbound, []);
  assert.deepEqual(state.backgroundLabels, []);
});
