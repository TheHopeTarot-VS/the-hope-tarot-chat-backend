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

function completeResolverOutput(value) {
  if (!value) return value;
  const hasQuestion = Boolean(String(value.question || '').trim());
  return {
    name: '',
    dob: '',
    decision: hasQuestion ? 'one_concern' : 'no_question',
    question: '',
    concern: hasQuestion ? 'general life concern' : '',
    subject: hasQuestion ? 'user' : '',
    direction: hasQuestion ? 'requested guidance' : '',
    excluded_concerns: [],
    ...value,
  };
}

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
    askLLM: async () => JSON.stringify(completeResolverOutput(state.extracted)),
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
const { handleExistingLead, recoverInvalidDirectQuestion } = await import('../lib/whatsappIncomingHandler.js');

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

test('leading punctuation cannot turn a greeting into a direct-WhatsApp question', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: '?Hii' };
  const result = await handleDirectContact({
    phone: '919876543210',
    text: '?Hii',
    messageId: 'msg-punctuated-greeting',
  });

  assert.equal(result.action, 'awaiting_info');
  assert.deepEqual(state.thankYous, []);
  assert.deepEqual(state.insertedLeads, []);
});

test('Meta ad default and one-word acknowledgements never become questions', { concurrency: false }, async () => {
  reset();

  for (const [index, text] of [
    'Hello! Can I get more info on this?',
    'Hello! Can I get more inhaifo on this?P',
    'Hello! Can I get more info on this? please',
    'sent',
    'DONE',
  ].entries()) {
    const result = await handleDirectContact({
      phone: '919876543210',
      text,
      messageId: `msg-entry-${index}`,
    });
    assert.equal(result.action, 'entry_message_ignored');
  }

  assert.deepEqual(state.thankYous, []);
  assert.deepEqual(state.insertedLeads, []);
  assert.equal(state.sessions.get('9876543210').status, 'awaiting_info');
  assert.equal(state.sessions.get('9876543210').extracted_question, undefined);
});

test('misspelled Meta ad default is blocked before extraction, lead creation, or thank-you', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: 'Hello! Can I get more inhaifo on this?' };

  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'Hello! Can I get more inhaifo on this?',
    messageId: 'msg-typo-default',
  });

  assert.equal(result.action, 'entry_message_ignored');
  assert.deepEqual(state.insertedLeads, []);
  assert.deepEqual(state.thankYous, []);
  assert.equal(state.sessions.get('9876543210').status, 'awaiting_info');
});

test('name and DOB without a real question never create a lead or send thank-you', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: 'Priyanka', dob: '1990-08-12', question: '' };

  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'Priyanka\n12 August 1990',
    messageId: 'msg-details-no-question',
  });

  assert.equal(result.action, 'insufficient_info');
  assert.deepEqual(state.insertedLeads, []);
  assert.deepEqual(state.thankYous, []);
  assert.equal(state.sessions.get('9876543210').extracted_name, 'Priyanka');
  assert.equal(state.sessions.get('9876543210').extracted_question, null);
});

test('a complete question typed directly from an ad works without name or DOB', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: 'When will I get a new job?' };

  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'When will I get a new job?',
    messageId: 'msg-question-only',
  });

  assert.equal(result.action, 'direct_processed_sent');
  assert.equal(state.insertedLeads.length, 1);
  assert.equal(state.insertedLeads[0].fields.question, 'When will I get a new job?');
  assert.equal(state.insertedLeads[0].fields.name, '');
  assert.equal(state.insertedLeads[0].fields.dob, null);
  assert.equal(state.thankYous.length, 1);
});

test('an authoritative no_question result is not replaced by a raw Hinglish fallback', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: '' };

  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'meri shaadi kab hogi?',
    messageId: 'msg-raw-question',
  });

  assert.equal(result.action, 'insufficient_info');
  assert.equal(state.insertedLeads.length, 0);
  assert.equal(state.thankYous.length, 0);
});

test('an old stored Meta placeholder is discarded when the real question arrives', { concurrency: false }, async () => {
  reset();
  state.sessions.set('9876543210', {
    phone_tail: '9876543210',
    status: 'awaiting_info',
    extracted_question: 'Can I get more info on this?',
  });
  state.extracted = { name: '', dob: '', question: 'Meri shaadi kab hogi?' };

  const result = await handleDirectContact({
    phone: '919876543210',
    text: 'Meri shaadi kab hogi?',
    messageId: 'msg-real-question',
  });

  assert.equal(result.action, 'direct_processed_sent');
  assert.equal(state.insertedLeads.length, 1);
  assert.equal(state.insertedLeads[0].fields.question, 'Meri shaadi kab hogi?');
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

test('name and DOB supplied before the question are preserved but not required', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: 'Direct User', dob: '1992-03-04', question: '' };
  const details = await handleDirectContact({
    phone: '919876543210',
    text: 'Direct User, born 4 March 1992',
    messageId: 'msg-details-first',
  });
  assert.equal(details.action, 'insufficient_info');

  state.extracted = { name: '', dob: '', question: 'Will my relationship improve?' };
  const question = await handleDirectContact({
    phone: '919876543210',
    text: 'Will my relationship improve?',
    messageId: 'msg-question-second',
  });

  assert.equal(question.action, 'direct_processed_sent');
  assert.equal(state.insertedLeads.length, 1);
  assert.equal(state.insertedLeads[0].fields.name, 'Direct User');
  assert.equal(state.insertedLeads[0].fields.dob, '1992-03-04');
  assert.equal(state.insertedLeads[0].fields.question, 'Will my relationship improve?');
});

test('a contaminated pending direct lead enters the five-minute repair buffer without sending', { concurrency: false }, async () => {
  reset();
  state.extracted = { name: '', dob: '', question: 'Will my business recover?' };
  const lead = {
    session_id: 'legacy-direct-lead',
    full_name: null,
    dob: null,
    question: 'Can I get more info on this?',
    source: 'wa_direct',
    page_type: 'wa_direct',
    star_matches: { queue_number: 118, thank_you_sent: true },
    reading_send_at: new Date(Date.now() - 60_000).toISOString(),
    reading_status: 'pending',
    whatsapp_sent: false,
  };

  const result = await recoverInvalidDirectQuestion({
    phone: '919876543210',
    text: 'Will my business recover?',
    messageId: 'msg-recovery-question',
  }, lead);

  assert.equal(result.action, 'intake_collecting');
  assert.equal(state.sessions.get('9876543210').status, 'collecting');
  assert.equal(state.sessions.get('9876543210').lead_session_id, lead.session_id);
  assert.equal(state.updates.some((entry) => entry.patch.question), false);
  assert.equal(state.thankYous.length, 0, 'nothing is sent before the collection window closes');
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
    question: 'Will my business become profitable?',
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

test('a pending direct lead leaves its thank-you to the five-minute finalizer', { concurrency: false }, async () => {
  reset();
  const result = await handleExistingLead({
    phone: '919876543210',
    text: 'One more detail for my question',
    messageId: 'msg-direct-late',
  }, {
    session_id: 'direct-pending-1',
    full_name: 'Direct User',
    question: 'Will my business become profitable?',
    source: 'wa_direct',
    page_type: 'wa_direct',
    star_matches: { queue_number: 119 },
    reading_send_at: new Date(Date.now() + 20 * 60_000).toISOString(),
    reading_status: 'pending',
    whatsapp_sent: false,
  });

  assert.equal(result.action, 'direct_thank_you_managed_by_finalizer');
  assert.equal(state.thankYous.length, 0);
});

test('legacy lead without a verified question cannot trigger the thank-you template', { concurrency: false }, async () => {
  reset();
  const result = await handleExistingLead({
    phone: '919876543210',
    text: 'sent',
    messageId: 'msg-no-question',
  }, {
    session_id: 'invalid-lead-1',
    full_name: 'Invalid Lead',
    question: 'Hello! Can I get more inhaifo on this?',
    star_matches: { queue_number: 132 },
    reading_send_at: new Date(Date.now() + 20 * 60_000).toISOString(),
    whatsapp_sent: false,
  });

  assert.equal(result.action, 'entry_message_ignored');
  assert.deepEqual(state.thankYous, []);
  assert.deepEqual(state.events, []);
});

test('unrelated greeting or acknowledgement cannot release a pending website thank-you', { concurrency: false }, async () => {
  reset();
  const lead = {
    session_id: 'website-lead-waiting',
    full_name: 'Website User',
    question: 'Will my business become profitable?',
    star_rating: 2,
    star_matches: { queue_number: 133 },
    reading_send_at: new Date(Date.now() + 20 * 60_000).toISOString(),
    whatsapp_sent: false,
  };

  for (const [index, text] of ['Hello', 'sent', 'Priyanka 12 August 1990'].entries()) {
    const result = await handleExistingLead({
      phone: '919876543210',
      text,
      messageId: `msg-unrelated-${index}`,
    }, lead);
    assert.equal(
      result.action,
      text === 'sent' ? 'entry_message_ignored' : 'awaiting_question_message',
    );
  }

  assert.deepEqual(state.thankYous, []);
  assert.equal(
    state.events.filter((event) => event.name === 'thank_you_blocked_inbound_without_question').length,
    2,
  );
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

test('completed old lead receives no template for an ad-default variation', { concurrency: false }, async () => {
  reset();
  const result = await handleExistingLead({
    phone: '919876543210',
    text: 'Hello! Can I get more inhaifo on this?P',
    messageId: 'msg-repeat-default',
  }, {
    session_id: 'old-lead-default',
    full_name: 'Old User',
    star_matches: { thank_you_sent: true },
    whatsapp_sent: true,
  });

  assert.equal(result.action, 'entry_message_ignored');
  assert.equal(state.alreadyAsked.length, 0);
  assert.equal(state.thankYous.length, 0);
});

test('completed old lead receives no template for a punctuated greeting', { concurrency: false }, async () => {
  reset();
  const result = await handleExistingLead({
    phone: '919876543210',
    text: '?Hii',
    messageId: 'msg-repeat-punctuated-greeting',
  }, {
    session_id: 'old-lead-punctuated-greeting',
    full_name: 'Old User',
    star_matches: { thank_you_sent: true },
    whatsapp_sent: true,
  });

  assert.equal(result.action, 'repeat_non_question_ignored');
  assert.equal(state.alreadyAsked.length, 0);
  assert.equal(state.thankYous.length, 0);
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
