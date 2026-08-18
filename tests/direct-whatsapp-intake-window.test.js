import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.WHATSAPP_INTAKE_WAIT_MINUTES = '5';

const VALID_READING = Array.from({ length: 55 }, (_, index) => `simple${index + 1}`).join(' ');
const PHONE = '919876543210';
const TAIL = '9876543210';

const state = {
  sessions: new Map(),
  leads: new Map(),
  insertedLeadIds: [],
  messages: [],
  events: [],
  thankYous: [],
  extracted: { name: '', dob: '', question: '' },
  extractInputs: [],
  generated: [],
  onExtract: null,
  onLeadUpdate: null,
};

function reset() {
  state.sessions.clear();
  state.leads.clear();
  state.insertedLeadIds.length = 0;
  state.messages.length = 0;
  state.events.length = 0;
  state.thankYous.length = 0;
  state.extracted = { name: '', dob: '', question: '' };
  state.extractInputs.length = 0;
  state.generated.length = 0;
  state.onExtract = null;
  state.onLeadUpdate = null;
}

class Query {
  constructor(table) {
    this.table = table;
    this.operation = 'select';
    this.patch = null;
    this.filters = [];
    this.max = Infinity;
    this.returnRows = false;
  }

  select() { this.returnRows = true; return this; }
  update(patch) { this.operation = 'update'; this.patch = patch; return this; }
  eq(field, value) { this.filters.push((row) => row[field] === value); return this; }
  lte(field, value) { this.filters.push((row) => String(row[field] || '') <= String(value)); return this; }
  in(field, values) { this.filters.push((row) => values.includes(row[field])); return this; }
  order() { return this; }
  limit(value) { this.max = value; return this; }

  sourceRows() {
    if (this.table === 'wa_direct_sessions') return [...state.sessions.values()];
    if (this.table === 'leads') return [...state.leads.values()];
    return [];
  }

  rows() {
    return this.sourceRows()
      .filter((row) => this.filters.every((filter) => filter(row)))
      .slice(0, this.max);
  }

  execute() {
    const rows = this.rows();
    if (this.operation === 'update') {
      for (const row of rows) Object.assign(row, this.patch);
    }
    return { data: this.returnRows ? rows.map((row) => ({ ...row })) : null, error: null };
  }

  async maybeSingle() {
    const result = this.execute();
    return { ...result, data: Array.isArray(result.data) ? (result.data[0] || null) : result.data };
  }

  async upsert(row) {
    const current = state.sessions.get(row.phone_tail) || { chat_state: 'bot' };
    state.sessions.set(row.phone_tail, { ...current, ...row });
    return { error: null };
  }

  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }
}

mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({ from: (table) => new Query(table) }),
    rateLimitOk: async () => true,
    findLeadByPhone: async () => null,
    getLead: async (sessionId) => state.leads.get(sessionId) || null,
    insertLead: async (sessionId, fields) => {
      state.insertedLeadIds.push(sessionId);
      state.leads.set(sessionId, {
        session_id: sessionId,
        full_name: fields.name || null,
        phone: fields.phone,
        dob: fields.dob || null,
        question: fields.question || null,
        source: fields.source || null,
        page_type: fields.pageType || null,
        star_matches: {},
        reading_status: null,
        whatsapp_sent: false,
      });
    },
    updateLead: async (sessionId, patch) => {
      const lead = state.leads.get(sessionId);
      if (lead) Object.assign(lead, patch);
      if (state.onLeadUpdate) await state.onLeadUpdate(sessionId, patch);
    },
    insertMessages: async (sessionId, rows) => state.messages.push({ sessionId, rows }),
    insertEvent: async (sessionId, name, points, meta) => {
      state.events.push({ sessionId, name, points, meta });
    },
    listEventNames: async () => [],
  },
});

mock.module('../lib/claude.js', {
  exports: {
    askLLM: async (messages) => {
      const input = messages?.[0]?.content || '';
      state.extractInputs.push(input);
      if (state.onExtract) await state.onExtract();
      return JSON.stringify(state.extracted);
    },
  },
});

mock.module('../lib/reading.js', {
  exports: {
    generateReading: async (lead) => {
      state.generated.push(lead);
      return VALID_READING;
    },
  },
});

mock.module('../lib/aisensy.js', {
  exports: {
    sendThankYouTemplate: async (args) => {
      if (args.beforeSend && !(await args.beforeSend())) {
        return { ok: false, error: 'send_cancelled_by_guard' };
      }
      state.thankYous.push(args);
      return { ok: true, msgId: 'thank-1', dest: args.phone };
    },
  },
});

mock.module('../lib/quietHours.js', {
  exports: { isQuietHours: () => false, releaseTime: (date) => date },
});

const {
  bufferDirectContact,
  finalizeDueDirectIntakes,
} = await import('../lib/waDirectIntake.js');

function makeDue() {
  state.sessions.get(TAIL).updated_at = new Date(Date.now() - 6 * 60_000).toISOString();
}

test('separate details are buffered, combined, and finalized only after five quiet minutes', { concurrency: false }, async () => {
  reset();

  await bufferDirectContact({ phone: PHONE, text: 'My name is Priyanka', messageId: 'm-1' });
  await bufferDirectContact({ phone: PHONE, text: 'DOB 12 August 1990', messageId: 'm-2' });
  const buffered = await bufferDirectContact({
    phone: PHONE,
    text: 'Will my business become profitable?',
    messageId: 'm-3',
  });

  assert.equal(buffered.action, 'intake_collecting');
  assert.equal(state.leads.size, 0);
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.extractInputs.length, 0);

  const early = await finalizeDueDirectIntakes({ reason: 'test-early', budgetMs: 38_000 });
  assert.equal(early.due, 0);

  state.extracted = {
    name: 'Priyanka',
    dob: '1990-08-12',
    question: 'Will my business become profitable?',
  };
  makeDue();
  const result = await finalizeDueDirectIntakes({ reason: 'test-due', budgetMs: 38_000 });

  assert.equal(result.finalized, 1);
  assert.equal(state.sessions.get(TAIL).status, 'processed');
  assert.equal(state.insertedLeadIds.length, 1);
  const lead = state.leads.get(state.insertedLeadIds[0]);
  assert.equal(lead.full_name, 'Priyanka');
  assert.equal(lead.dob, '1990-08-12');
  assert.equal(lead.question, 'Will my business become profitable?');
  assert.equal(lead.reading_status, 'pending');
  assert.equal(state.thankYous.length, 1);
  assert.equal(state.generated.length, 1);
  assert.ok(state.extractInputs[0].includes('My name is Priyanka'));
  assert.ok(state.extractInputs[0].includes('DOB 12 August 1990'));
  assert.ok(state.extractInputs[0].includes('Will my business become profitable?'));
  assert.ok(state.messages.some((entry) => entry.rows.some((row) => row.role === 'assistant')));
});

test('name and DOB without a verified question send no thank-you and use no reading LLM call', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: 'Priyanka', dob: '1990-08-12', question: '' };
  await bufferDirectContact({ phone: PHONE, text: 'Priyanka\n12 August 1990', messageId: 'm-details' });
  makeDue();

  const result = await finalizeDueDirectIntakes({ reason: 'test-no-question', budgetMs: 38_000 });

  assert.deepEqual(result.actions, ['awaiting_real_question']);
  assert.equal(state.sessions.get(TAIL).status, 'awaiting_info');
  assert.equal(state.sessions.get(TAIL).extracted_name, 'Priyanka');
  assert.equal(state.leads.size, 0);
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.generated.length, 0);
});

test('a new user bubble during extraction invalidates the claim and creates no lead', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: 'Will my career improve?' };
  await bufferDirectContact({ phone: PHONE, text: 'Will my career improve?', messageId: 'm-first' });
  makeDue();
  state.onExtract = async () => {
    const session = state.sessions.get(TAIL);
    Object.assign(session, {
      status: 'collecting',
      raw_message: `${session.raw_message}\nMy name is P`,
      updated_at: new Date().toISOString(),
      last_inbound_message_id: 'm-late',
    });
  };

  const result = await finalizeDueDirectIntakes({ reason: 'test-race', budgetMs: 38_000 });

  assert.deepEqual(result.actions, ['state_changed_during_extract']);
  assert.equal(state.sessions.get(TAIL).status, 'collecting');
  assert.equal(state.leads.size, 0);
  assert.equal(state.thankYous.length, 0);
});

test('agent takeover while a lead is being scheduled cancels it before any template or generation', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: 'Will my finances improve?' };
  await bufferDirectContact({ phone: PHONE, text: 'Will my finances improve?', messageId: 'm-agent' });
  makeDue();
  state.onLeadUpdate = async (_sessionId, patch) => {
    if (patch.reading_status === 'pending') {
      state.sessions.get(TAIL).chat_state = 'intervened';
    }
  };

  const result = await finalizeDueDirectIntakes({ reason: 'test-agent', budgetMs: 38_000 });

  assert.equal(result.due, 1);
  assert.deepEqual(result.actions, ['agent_intervened']);
  const lead = state.leads.get(state.insertedLeadIds[0]);
  assert.equal(lead.reading_status, 'failed');
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.generated.length, 0);
  assert.ok(state.events.some((event) => event.name === 'reading_cancelled_agent_intervened'));
});

test('a resolved human-owned chat is not finalized or sent automatically', { concurrency: false }, async () => {
  reset();
  state.sessions.set(TAIL, {
    phone: PHONE,
    phone_tail: TAIL,
    status: 'collecting',
    chat_state: 'closed',
    raw_message: 'Will my relationship improve?',
    updated_at: new Date(Date.now() - 6 * 60_000).toISOString(),
  });

  const result = await finalizeDueDirectIntakes({ reason: 'test-closed', budgetMs: 38_000 });

  assert.equal(result.due, 0);
  assert.deepEqual(result.actions, []);
  assert.equal(state.leads.size, 0);
  assert.equal(state.thankYous.length, 0);
});

test('legacy contaminated lead is repaired after the window without repeating its thank-you', { concurrency: false }, async () => {
  reset();
  const leadId = 'legacy-direct';
  state.leads.set(leadId, {
    session_id: leadId,
    full_name: null,
    phone: PHONE,
    dob: null,
    question: 'Can I get more info on this?',
    source: 'wa_direct',
    page_type: 'wa_direct',
    star_matches: { queue_number: 118, thank_you_sent: true },
    reading_status: 'pending',
    whatsapp_sent: false,
  });
  state.sessions.set(TAIL, {
    phone: PHONE,
    phone_tail: TAIL,
    status: 'awaiting_info',
    chat_state: 'bot',
    lead_session_id: leadId,
    updated_at: new Date().toISOString(),
  });
  state.extracted = { name: 'Priyanka', dob: '', question: 'Will my business recover?' };

  await bufferDirectContact({
    phone: PHONE,
    text: 'Will my business recover?',
    messageId: 'm-repair',
    existingLeadSessionId: leadId,
  });
  makeDue();
  const result = await finalizeDueDirectIntakes({ reason: 'test-repair', budgetMs: 38_000 });

  assert.deepEqual(result.actions, ['direct_processed_thank_you_already_sent']);
  assert.equal(state.insertedLeadIds.length, 0);
  assert.equal(state.leads.get(leadId).question, 'Will my business recover?');
  assert.equal(state.leads.get(leadId).reading_status, 'pending');
  assert.equal(state.thankYous.length, 0);
  assert.equal(state.generated.length, 1);
});
