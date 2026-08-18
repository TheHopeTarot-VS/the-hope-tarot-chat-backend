import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const state = {
  leads: [],
  sessions: new Map(),
  events: [],
  alreadyAsked: [],
};

function reset({ sent = false } = {}) {
  state.leads = [{
    session_id: 'lead-agent-handoff',
    full_name: 'Handoff User',
    phone: '919876543210',
    question: 'Will my finances improve?',
    source: 'wa_direct',
    page_type: 'wa_direct',
    star_matches: { queue_number: 125, thank_you_sent: true },
    reading_send_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    reading_status: sent ? 'sent' : 'pending',
    whatsapp_sent: sent,
    created_at: new Date().toISOString(),
  }];
  state.sessions.clear();
  state.sessions.set('9876543210', {
    phone: '919876543210',
    phone_tail: '9876543210',
    status: 'processed',
    chat_state: 'bot',
  });
  state.events.length = 0;
  state.alreadyAsked.length = 0;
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
  like(field, pattern) {
    const suffix = String(pattern || '').replace(/^%/, '');
    this.filters.push((row) => String(row[field] || '').endsWith(suffix));
    return this;
  }
  in(field, values) { this.filters.push((row) => values.includes(row[field])); return this; }
  order() { return this; }
  limit(value) { this.max = value; return this; }

  rows() {
    const rows = this.table === 'leads'
      ? state.leads
      : this.table === 'wa_direct_sessions'
        ? [...state.sessions.values()]
        : [];
    return rows.filter((row) => this.filters.every((filter) => filter(row))).slice(0, this.max);
  }

  execute() {
    const rows = this.rows();
    if (this.operation === 'update') {
      for (const row of rows) Object.assign(row, this.patch);
    }
    return { data: this.returnRows ? rows : null, error: null };
  }

  async maybeSingle() {
    const result = this.execute();
    return { ...result, data: Array.isArray(result.data) ? (result.data[0] || null) : result.data };
  }

  async upsert(row) {
    const current = state.sessions.get(row.phone_tail) || {};
    state.sessions.set(row.phone_tail, { ...current, ...row });
    return { error: null };
  }

  then(resolve, reject) { return Promise.resolve(this.execute()).then(resolve, reject); }
}

mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({ from: (table) => new Query(table) }),
    rateLimitOk: async () => true,
    insertLead: async () => {},
    getLead: async () => null,
    findLeadByPhone: async () => null,
    insertMessages: async () => {},
    insertEvent: async (sessionId, name, points, meta) => {
      state.events.push({ sessionId, name, points, meta });
    },
    listEventNames: async () => [],
    updateLead: async (sessionId, patch) => {
      const lead = state.leads.find((row) => row.session_id === sessionId);
      if (lead) Object.assign(lead, patch);
    },
  },
});

mock.module('../lib/claude.js', {
  exports: { askLLM: async () => '{"name":"","dob":"","question":""}' },
});

mock.module('../lib/aisensy.js', {
  exports: {
    sendThankYouTemplate: async () => ({ ok: true }),
    sendAlreadyAskedTemplate: async (args) => {
      state.alreadyAsked.push(args);
      return { ok: true };
    },
  },
});

mock.module('../lib/quietHours.js', {
  exports: { isQuietHours: () => false, releaseTime: (date) => date },
});

const { handleChatState, handleExistingLead, handleMessageCreated } = await import('../lib/whatsappIncomingHandler.js');

test('an AGENT message is a handoff fallback and cancels every unsent reading', { concurrency: false }, async () => {
  reset();

  const result = await handleMessageCreated({
    phone: '919876543210',
    sender: 'AGENT',
    messageId: 'agent-message-1',
    contact: { id: 'contact-1' },
  });

  assert.equal(result.action, 'chat_intervened_recorded');
  assert.equal(result.cancelled, 1);
  assert.equal(state.sessions.get('9876543210').chat_state, 'intervened');
  assert.equal(state.leads[0].reading_status, 'failed');
  assert.ok(state.events.some((event) => event.name === 'reading_cancelled_agent_intervened'));
  assert.ok(state.events.some((event) => event.name === 'aisensy_chat_intervened'));
});

test('an AGENT message after a completed reading blocks the already-asked automation', { concurrency: false }, async () => {
  reset({ sent: true });
  await handleMessageCreated({
    phone: '919876543210',
    sender: 'AGENT',
    messageId: 'agent-message-2',
    contact: { id: 'contact-1' },
  });

  const result = await handleExistingLead({
    phone: '919876543210',
    text: 'I have a follow-up question',
    messageId: 'user-follow-up-1',
  }, state.leads[0]);

  assert.equal(result.action, 'agent_intervened');
  assert.equal(state.alreadyAsked.length, 0);
});

test('closing a human-owned chat also cancels any queued reading', { concurrency: false }, async () => {
  reset();

  const result = await handleChatState({
    phone: '919876543210',
    contact: { id: 'contact-1' },
    topic: 'contact.chat.closed',
  }, 'closed');

  assert.equal(result.action, 'chat_closed_recorded');
  assert.equal(result.cancelled, 1);
  assert.equal(state.sessions.get('9876543210').chat_state, 'closed');
  assert.equal(state.leads[0].reading_status, 'failed');
});
