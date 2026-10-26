import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const state = { events: [], updates: [], lead: null };

class Query {
  constructor(table) { this.table = table; this.patch = null; }
  select() { return this; }
  like() { return this; }
  eq() { return this; }
  in() { return this; }
  is() { return this; }
  order() { return this; }
  limit() { return this; }
  update(patch) { this.patch = patch; return this; }
  then(resolve) {
    if (this.patch) {
      state.updates.push({ table: this.table, patch: this.patch });
      return resolve({ data: [], error: null });
    }
    if (this.table === 'leads') return resolve({ data: state.lead ? [state.lead] : [], error: null });
    if (this.table === 'chat_events') {
      const optedOut = state.events.some((e) => e.name === 'marketing_opted_out');
      return resolve({ data: optedOut ? [{ id: 1 }] : [], error: null });
    }
    return resolve({ data: [], error: null });
  }
}

mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({ from: (table) => new Query(table) }),
    insertEvent: async (sessionId, name, points, meta) => { state.events.push({ sessionId, name, meta }); },
    insertMessages: async () => {},
    updateLead: async () => {},
    rateLimitOk: async () => true,
    insertLead: async () => {},
    getLead: async () => null,
    getSession: async () => null,
    findLeadByPhone: async () => null,
    listEventNames: async () => [],
  },
});
mock.module('../lib/claude.js', { exports: { askLLM: async () => '{}' } });

const {
  classifyReplyIntent,
  extractAdReferral,
  isMarketingOptedOut,
  isOptOutMessage,
  preferenceChoice,
  recordInboundSignals,
} = await import('../lib/funnelSignals.js');

function reset({ enabled = true, lead = { session_id: 's1', whatsapp_sent: true, created_at: new Date().toISOString() } } = {}) {
  state.events = [];
  state.updates = [];
  state.lead = lead;
  if (enabled) process.env.FUNNEL_SIGNALS_ENABLED = 'true';
  else delete process.env.FUNNEL_SIGNALS_ENABLED;
  delete process.env.FUNNEL_SIGNALS_STORE_TEXT;
}

test('opt-out keywords match whole messages only', () => {
  for (const t of ['STOP', 'stop.', 'Band karo', 'bnd kro', 'Aur message nahi', 'unsubscribe', 'mat bhejo 🙏']) {
    assert.equal(isOptOutMessage(t), true, t);
  }
  for (const t of ['kab stop hoga mera dukh', 'please band karo uska drama', '']) {
    assert.equal(isOptOutMessage(t), false, t);
  }
});

test('preference buttons map to choices', () => {
  assert.equal(preferenceChoice('Expert se baat'), 'expert');
  assert.equal(preferenceChoice('Detailed report'), 'report');
  assert.equal(preferenceChoice('crystal guidance'), 'crystal');
  assert.equal(preferenceChoice('report kab milegi'), null);
});

test('post-reading replies get a coarse intent label', () => {
  assert.equal(classifyReplyIntent('Kitna charge hai?'), 'price_question');
  assert.equal(classifyReplyIntent('Mujhe expert se call pe baat karni hai'), 'booking');
  assert.equal(classifyReplyIntent('Bilkul sahi bataya'), 'accuracy_feedback');
  assert.equal(classifyReplyIntent('Thank you mam 🙏'), 'thanks');
  assert.equal(classifyReplyIntent('ye sab fake hai'), 'negative');
  assert.equal(classifyReplyIntent(''), 'empty');
});

test('ad referral is read from the Meta shape or any nested ctwa_clid', () => {
  const direct = extractAdReferral({ message: { referral: { ctwa_clid: 'abc', source_id: 123, source_type: 'ad', headline: 'Free question' } } });
  assert.deepEqual(direct, { ctwa_clid: 'abc', source_id: '123', source_type: 'ad', source_url: null, headline: 'Free question' });
  const nested = extractAdReferral({ message: { message_content: { extra: { ctwaClid: 'xyz' } } } });
  assert.equal(nested.ctwa_clid, 'xyz');
  assert.equal(extractAdReferral({ message: { message_content: { text: 'hi' } } }), null);
});

test('disabled flag records nothing', async () => {
  reset({ enabled: false });
  const recorded = await recordInboundSignals({ phone: '919876543210', text: 'Yes, please' });
  assert.deepEqual(recorded, []);
  assert.equal(state.events.length, 0);
});

test('suggestion button tap is recorded with its choice', async () => {
  reset();
  await recordInboundSignals({ phone: '919876543210', text: 'Maybe later' });
  assert.deepEqual(state.events.map((e) => [e.name, e.meta.choice]), [['reading_suggestion_reply', 'later']]);
});

test('opt-out is recorded and then reported by isMarketingOptedOut', async () => {
  reset();
  assert.equal(await isMarketingOptedOut('919876543210'), false);
  await recordInboundSignals({ phone: '919876543210', text: 'STOP' });
  assert.equal(state.events[0].name, 'marketing_opted_out');
  assert.equal(await isMarketingOptedOut('919876543210'), true);
});

test('preference tap records both preference and opt-in', async () => {
  reset();
  await recordInboundSignals({ phone: '919876543210', text: 'Crystal guidance' });
  assert.deepEqual(state.events.map((e) => e.name), ['marketing_preference', 'marketing_opted_in']);
});

test('post-reading reply stores a label, and text only when allowed', async () => {
  reset();
  await recordInboundSignals({ phone: '919876543210', text: 'Kitne paise lagenge expert ke?' });
  assert.equal(state.events[0].name, 'post_reading_reply');
  assert.equal(state.events[0].meta.intent, 'price_question');
  assert.equal(state.events[0].meta.text, undefined);

  reset();
  process.env.FUNNEL_SIGNALS_STORE_TEXT = 'true';
  await recordInboundSignals({ phone: '919876543210', text: 'Thank you' });
  assert.equal(state.events[0].meta.text, 'Thank you');
});

test('intake messages before the reading are not post-reading replies', async () => {
  reset({ lead: { session_id: 's2', whatsapp_sent: false, created_at: new Date().toISOString() } });
  await recordInboundSignals({ phone: '919876543210', text: 'Meri shaadi kab hogi?' });
  assert.equal(state.events.length, 0);
});

test('referral is saved on the session even without a lead', async () => {
  reset({ lead: null });
  const recorded = await recordInboundSignals({
    phone: '919876543210',
    text: 'Hello! Can I get more info on this?',
    message: { referral: { ctwa_clid: 'clid-1', source_id: '42', source_type: 'ad' } },
  });
  assert.deepEqual(recorded, ['ad_referral']);
  assert.equal(state.updates[0].table, 'wa_direct_sessions');
  assert.equal(state.updates[0].patch.ad_referral.ctwa_clid, 'clid-1');
});
