import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const state = {
  sessions: new Map(),
  extracted: { name: 'Direct User', dob: '1992-03-04', question: 'What should I do next?' },
  insertedLeads: [],
  updates: [],
  messages: [],
  events: [],
  thankYous: [],
  alreadyAsked: [],
  thankYouResult: { ok: true, msgId: 'thank-1', dest: '919876543210' },
};

function reset() {
  state.sessions.clear();
  state.extracted = { name: 'Direct User', dob: '1992-03-04', question: 'What should I do next?' };
  state.insertedLeads.length = 0;
  state.updates.length = 0;
  state.messages.length = 0;
  state.events.length = 0;
  state.thankYous.length = 0;
  state.alreadyAsked.length = 0;
  state.thankYouResult = { ok: true, msgId: 'thank-1', dest: '919876543210' };
}

function directSessionQuery() {
  let phoneTail = '';
  return {
    select() { return this; },
    eq(field, value) { if (field === 'phone_tail') phoneTail = value; return this; },
    order() { return this; },
    async limit() {
      const session = state.sessions.get(phoneTail);
      return { data: session ? [session] : [], error: null };
    },
    async maybeSingle() { return { data: state.sessions.get(phoneTail) || null, error: null }; },
    async upsert(row) {
      const current = state.sessions.get(row.phone_tail) || {};
      state.sessions.set(row.phone_tail, { ...current, ...row });
      return { error: null };
    },
  };
}

mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({
      from(table) {
        if (table !== 'wa_direct_sessions') throw new Error('Unexpected table: ' + table);
        return directSessionQuery();
      },
    }),
    rateLimitOk: async () => true,
    insertLead: async (sessionId, fields) => state.insertedLeads.push({ sessionId, fields }),
    getLead: async () => null,
    findLeadByPhone: async () => null,
    insertMessages: async (sessionId, rows) => state.messages.push({ sessionId, rows }),
    insertEvent: async (sessionId, name, points, meta) => state.events.push({ sessionId, name, points, meta }),
    listEventNames: async () => [],
    updateLead: async (sessionId, patch) => state.updates.push({ sessionId, patch }),
  },
});
mock.module('../lib/claude.js', {
  exports: {
    askLLM: async () => JSON.stringify(state.extracted),
  },
});
mock.module('../lib/aisensy.js', {
  exports: {
    sendThankYouTemplate: async (args) => {
      state.thankYous.push(args);
      return state.thankYouResult;
    },
    sendAlreadyAskedTemplate: async (args) => {
      state.alreadyAsked.push(args);
      return { ok: true, msgId: 'already-1', dest: args.phone };
    },
  },
});
mock.module('../lib/quietHours.js', {
  exports: { isQuietHours: () => false, releaseTime: (date) => date },
});

const { handleDirectContact } = await import('../lib/waDirect.js');
const { handleExistingLead } = await import('../lib/whatsappIncomingHandler.js');

test('bare direct-WhatsApp greeting waits for AiSensy welcome prompt and sends nothing', { concurrency: false }, async () => {
  reset();
  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'Hi',
    messageId: 'msg-greeting',
  });

  assert.equal(result.action, 'awaiting_info');
  assert.equal(state.sessions.get('9876543210').status, 'awaiting_info');
  assert.deepEqual(state.thankYous, []);
  assert.deepEqual(state.insertedLeads, []);
});

test('complete direct-WhatsApp details create one scheduled lead and send thank_you_reply_v1 first', { concurrency: false }, async () => {
  reset();
  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'My name is Direct User, DOB 1992-03-04. What should I do next?',
    messageId: 'msg-details',
  });

  assert.equal(result.action, 'direct_processed_sent');
  assert.equal(state.insertedLeads.length, 1);
  const lead = state.insertedLeads[0];
  const cards = [lead.fields.card1, lead.fields.card2, lead.fields.card3];
  assert.equal(cards.length, 3);
  assert.equal(new Set(cards).size, 3);
  const scheduled = state.updates.find((entry) => entry.sessionId === lead.sessionId && entry.patch.reading_status === 'pending');
  assert.ok(scheduled);
  assert.match(scheduled.patch.reading_send_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(state.thankYous.length, 1);
  assert.equal(state.thankYous[0].queueNo, scheduled.patch.star_matches.queue_number);
  assert.equal(state.sessions.get('9876543210').status, 'processed');
});

test('incomplete direct details accumulate without sending a template', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: 'Direct User', dob: '', question: '' };
  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'My name is Direct User',
    messageId: 'msg-partial',
  });

  assert.equal(result.action, 'insufficient_info');
  assert.equal(state.sessions.get('9876543210').extracted_name, 'Direct User');
  assert.deepEqual(state.thankYous, []);
  assert.deepEqual(state.insertedLeads, []);
});

test('pending website lead receives thank-you once when its WhatsApp message arrives', { concurrency: false }, async () => {
  reset();
  const notification = {
    phone: '919876543210',
    text: "Here's my information for the one free question",
    messageId: 'msg-web-1',
    contactName: 'Website User',
  };
  const lead = {
    session_id: 'website-lead-1',
    full_name: 'Website User',
    star_rating: 2,
    star_matches: { queue_number: 131 },
    reading_send_at: new Date(Date.now() + 20 * 60_000).toISOString(),
    whatsapp_sent: false,
  };

  const result = await handleExistingLead(notification, lead);
  assert.equal(result.action, 'thank_you_sent');
  assert.equal(state.thankYous.length, 1);
  assert.equal(state.thankYous[0].queueNo, 131);
  assert.ok(state.updates.some((entry) => entry.patch.star_matches?.thank_you_sent === true));
});

test('completed old lead receives already_asked_question for a direct message, but not for website redirect', { concurrency: false }, async () => {
  reset();
  const lead = {
    session_id: 'old-lead-1',
    full_name: 'Old User',
    star_matches: { thank_you_sent: true },
    whatsapp_sent: true,
  };

  const redirect = await handleExistingLead({
    phone: '919876543210',
    text: "Here's my information for the one free question. Card 1 - The Fool",
    messageId: 'msg-redirect',
  }, lead);
  assert.equal(redirect.action, 'repeat_website_redirect_ignored');
  assert.equal(state.alreadyAsked.length, 0);

  const direct = await handleExistingLead({
    phone: '919876543210',
    text: 'Can I ask another question?',
    messageId: 'msg-repeat',
  }, lead);
  assert.equal(direct.action, 'repeat_notice_sent');
  assert.equal(state.alreadyAsked.length, 1);
});

test('agent intervention pauses every automatic reply', { concurrency: false }, async () => {
  reset();
  state.sessions.set('9876543210', { phone_tail: '9876543210', chat_state: 'intervened' });
  const result = await handleExistingLead({
    phone: '919876543210',
    text: 'Any message',
    messageId: 'msg-agent',
  }, {
    session_id: 'lead-agent',
    star_matches: { queue_number: 111 },
    reading_send_at: new Date(Date.now() + 20 * 60_000).toISOString(),
    whatsapp_sent: false,
  });

  assert.equal(result.action, 'agent_intervened');
  assert.deepEqual(state.thankYous, []);
  assert.deepEqual(state.alreadyAsked, []);
});
