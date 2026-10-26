import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

// ── In-memory Supabase ──────────────────────────────────────────────────────
const db = { tables: {}, queries: 0 };
let seq = 0;
const uuid = () => {
  const h = (++seq).toString(16).padStart(12, '0');
  return `aaaaaaaa-bbbb-4ccc-8ddd-${h}`;
};

function field(row, key) {
  if (key.includes('->>')) {
    const [col, sub] = key.split('->>');
    return row[col] ? row[col][sub] : undefined;
  }
  return row[key];
}

class Q {
  constructor(table) { this.table = table; this.filters = []; this.op = 'select'; this.lim = Infinity; this.ord = null; this.returning = false; }
  select() { this.returning = true; return this; }
  eq(k, v) { this.filters.push((r) => String(field(r, k)) === String(v)); return this; }
  neq(k, v) { this.filters.push((r) => String(field(r, k)) !== String(v)); return this; }
  in(k, vs) { this.filters.push((r) => vs.map(String).includes(String(field(r, k)))); return this; }
  like(k, p) { const s = p.replace(/%/g, ''); this.filters.push((r) => String(field(r, k) || '').endsWith(s)); return this; }
  is(k, v) { this.filters.push((r) => (v === null ? field(r, k) == null : field(r, k) === v)); return this; }
  lt(k, v) { this.filters.push((r) => field(r, k) != null && field(r, k) < v); return this; }
  gt(k, v) { this.filters.push((r) => field(r, k) != null && field(r, k) > v); return this; }
  gte(k, v) { this.filters.push((r) => field(r, k) != null && field(r, k) >= v); return this; }
  or(expr) {
    const parts = expr.split(',').map((p) => { const [k, op, ...rest] = p.split('.'); return { k, op, v: rest.join('.') }; });
    this.filters.push((r) => parts.some(({ k, op, v }) => (op === 'is' ? field(r, k) == null : op === 'lt' ? field(r, k) < v : false)));
    return this;
  }
  order(k, { ascending = true } = {}) { this.ord = { k, ascending }; return this; }
  limit(n) { this.lim = n; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(patch) { this.op = 'update'; this.patch = patch; return this; }
  then(resolve, reject) {
    db.queries++;
    const t = (db.tables[this.table] ||= []);
    try {
      if (this.op === 'insert') {
        const row = { ...this.row };
        if (this.table === 'paid_questions') {
          row.id ||= uuid();
          row.token ||= row.id.replace(/-/g, '');
          row.created_at ||= new Date().toISOString();
          row.updated_at ||= row.created_at;
          row.msg_ids ||= {};
          row.attempts ??= 0;
          const open = ['feedback_due', 'feedback_sent', 'offered', 'awaiting_question', 'collecting', 'awaiting_payment', 'paid', 'generating'];
          if (row.entry === 'post_reading_feedback' && t.some((r) => r.entry === row.entry && r.lead_session_id === row.lead_session_id)) {
            return resolve({ data: null, error: { code: '23505', message: 'duplicate' } });
          }
          if (open.includes(row.status) && t.some((r) => r.phone_tail === row.phone_tail && open.includes(r.status))) {
            return resolve({ data: null, error: { code: '23505', message: 'duplicate' } });
          }
        }
        if (this.table === 'payment_events' && t.some((r) => r.event_id === row.event_id)) {
          return resolve({ data: null, error: { code: '23505', message: 'duplicate' } });
        }
        t.push(row);
        return resolve({ data: [row], error: null });
      }
      let matched = t.filter((r) => this.filters.every((f) => f(r)));
      if (this.op === 'update') {
        matched.forEach((r) => Object.assign(r, this.patch));
        return resolve({ data: matched.map((r) => ({ ...r })), error: null });
      }
      if (this.ord) {
        const { k, ascending } = this.ord;
        matched = [...matched].sort((a, b) => (a[k] > b[k] ? 1 : -1) * (ascending ? 1 : -1));
      }
      return resolve({ data: matched.slice(0, this.lim).map((r) => ({ ...r })), error: null });
    } catch (e) { return reject(e); }
  }
}

const events = [];
const messages = [];
mock.module('../lib/supabase.js', {
  exports: {
    db: () => ({ from: (t) => new Q(t) }),
    insertEvent: async (sessionId, name, points, meta) => { events.push({ sessionId, name, meta }); },
    insertMessages: async (sessionId, rows) => { messages.push(...rows.map((r) => ({ sessionId, ...r }))); },
    updateLead: async () => {},
    rateLimitOk: async () => true,
    insertLead: async () => {},
    getLead: async () => null,
    getSession: async () => null,
    findLeadByPhone: async () => null,
    listEventNames: async () => [],
  },
});

const ANSWER = [
  'Your earlier reading showed marriage moving in a good direction over the next 6 to 8 months, and that still holds. This reading adds more detail about the person: someone calm, caring and family minded, who takes relationships seriously and keeps their word.',
  'You will feel respected and at ease with them from the first few meetings, and your family is likely to support the match without much effort. A serious proposal can come through relatives or friends you already know.',
  'For now, stay open when someone suggests meeting a new person, and share clearly what you want in a partner. Your patience is helping you, and this time the right match will feel easy and natural for you.',
].join('\n\n');
let llmReply = ANSWER;
// Stand-in for Haiku: classifies by simple rules so the flow can be tested.
function fakeHaiku(messages) {
  const lines = String(messages[0].content).split('\n');
  const msg = (lines[lines.length - 1].match(/^MESSAGE: "([\s\S]*)"$/) || [])[1] || '';
  const earlier = (lines[lines.length - 2].match(/^EARLIER MESSAGES: "([\s\S]*)"$/) || [])[1] || '';
  const t = msg.toLowerCase();
  let verdict = 'other';
  if (/charge|price|kitne|cost/.test(t)) verdict = 'meta';
  else if (/^no\b|nahi\b|not now/.test(t)) verdict = 'decline';
  else if (/satisf|thank/.test(t)) verdict = 'feedback';
  else if (/\?|kya|kab|kis|will|when|hogi|hoga|whn/.test(t)) verdict = 'question';
  const question = verdict === 'question' ? `${earlier ? `${earlier} ` : ''}${msg}`.trim() : '';
  return JSON.stringify({ verdict, question });
}
const askLLMMock = async (messages, _t, opts = {}) =>
  (opts.jsonSchema && opts.jsonSchema.properties && opts.jsonSchema.properties.verdict ? fakeHaiku(messages) : llmReply);
mock.module('../lib/claude.js', {
  exports: { askLLM: askLLMMock, askClaude: askLLMMock, activeProvider: () => 'test' },
});
mock.module('../lib/quietHours.js', {
  exports: { isQuietHours: () => false, releaseTime: (d) => d, quietHoursEnabled: () => false },
});

// ── HTTP: Razorpay + AiSensy ────────────────────────────────────────────────
const http = { razorpay: [], aisensy: [], linkStatus: 'created' };
globalThis.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null;
  const ok = (data) => ({ ok: true, status: 200, json: async () => data });
  if (String(url).includes('api.razorpay.com')) {
    http.razorpay.push({ url: String(url), method: init.method, body });
    if (url.endsWith('/payment_links')) {
      return ok({ id: `plink_${http.razorpay.length}`, short_url: `https://rzp.io/rzp/x${http.razorpay.length}`, expire_by: body.expire_by, status: 'created' });
    }
    if (/\/payment_links\/[^/]+$/.test(url)) {
      return ok({ status: http.linkStatus, amount: 9900, amount_paid: http.linkStatus === 'paid' ? 9900 : 0, payments: http.linkStatus === 'paid' ? [{ payment_id: 'pay_rec', status: 'captured' }] : [] });
    }
    if (url.includes('/refund')) return ok({ id: 'rfnd_1', status: 'processed' });
    return ok({});
  }
  http.aisensy.push(body);
  return ok({ success: true, submitted_message_id: `msg_${http.aisensy.length}` });
};

process.env.AISENSY_CAMPAIGN_API_KEY = 'test-key';
process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
process.env.RAZORPAY_KEY_SECRET = 'secret';
const CAMPAIGNS = {
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_FEEDBACK_ENG: 'feedback_massage_eng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_FEEDBACK_HNG: 'feedback_massage_hng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_FEEDBACK_YES_ENG: 'feedback_reply_yes_eng_v2',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_FEEDBACK_YES_HNG: 'feedback_reply_yes_hng_v2',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_FEEDBACK_NO_ENG: 'feedback_reply_no_eng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_FEEDBACK_NO_HNG: 'feedback_reply_no_hng_v2',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_ASK_ENG: 'followup_ask_question_eng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_ASK_HNG: 'followup_ask_question_hng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_PAYMENT_ENG: 'followup_payment_eng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_PAYMENT_HNG: 'followup_payment_hng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_REMINDER_ENG: 'followup_payment_reminder_eng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_REMINDER_HNG: 'followup_payment_reminder_hng_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_READING: 'followup_reading_v1',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_PAID: 'test_paid',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_REJECTED: 'test_rejected',
  AISENSY_CAMPAIGN_NAME_FOLLOWUP_REFUND: 'test_refund',
};
Object.assign(process.env, CAMPAIGNS);

const pf = await import('../lib/paidFollowup.js');
const { verifyWebhookSignature } = await import('../lib/razorpay.js');

const PHONE = '919876543210';
function reset({ enabled = true, testPhones = '', entries = 'organic_repeat' } = {}) {
  db.tables = {
    leads: [{
      session_id: 'lead-1', full_name: 'Priya Sharma', phone: PHONE, dob: '1995-04-02', question: 'Meri shaadi kab hogi?',
      card_1: 'The Star', card_2: 'Two of Cups', card_3: 'The Sun', star_matches: { selected_concern: 'marriage' },
      whatsapp_sent: true, whatsapp_msg_id: 'msg_reading_1', created_at: '2026-10-01T10:00:00.000Z',
    }],
    chat_messages: [{ session_id: 'lead-1', role: 'assistant', content: 'This is good news. Marriage looks likely in the next 6 to 8 months.', created_at: '2026-10-01T11:00:00.000Z' }],
    chat_events: [],
    paid_questions: [],
    payment_events: [],
  };
  db.queries = 0;
  events.length = 0; messages.length = 0;
  http.razorpay.length = 0; http.aisensy.length = 0; http.linkStatus = 'created';
  llmReply = ANSWER;
  if (enabled) process.env.PAID_FOLLOWUP_ENABLED = 'true'; else delete process.env.PAID_FOLLOWUP_ENABLED;
  if (testPhones) process.env.PAID_FOLLOWUP_TEST_PHONES = testPhones; else delete process.env.PAID_FOLLOWUP_TEST_PHONES;
  process.env.PAID_FOLLOWUP_ENTRIES = entries;
}
const order = () => db.tables.paid_questions[0];
const backdate = () => { order().question_updated_at = new Date(Date.now() - 5 * 60 * 1000).toISOString(); };

test('switched off: router returns immediately without touching the database', { concurrency: false }, async () => {
  reset({ enabled: false });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis se hogi?' });
  assert.deepEqual(r, { handled: false });
  assert.equal(db.queries, 0);
});

test('test-phone allowlist keeps every other number on the existing flow', { concurrency: false }, async () => {
  reset({ testPhones: '9000000000' });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis se hogi?' });
  assert.equal(r.handled, false);
  assert.equal(db.queries, 0);
});

test('a lead without a delivered reading is left to the existing flow', { concurrency: false }, async () => {
  reset();
  db.tables.leads[0].whatsapp_sent = false;
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis se hogi?' });
  assert.equal(r.handled, false);
  assert.equal(db.tables.paid_questions.length, 0);
});

test('organic second question -> payment link -> verified payment -> answer delivered', { concurrency: false }, async () => {
  reset();
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  assert.equal(r.action, 'paid_link_sent', 'Haiku-confirmed question gets the link immediately');
  assert.equal(order().status, 'awaiting_payment');
  const link = http.razorpay.find((c) => c.url.endsWith('/payment_links'));
  assert.match(link.body.reference_id, /^pq_[0-9a-f]{32}$/);
  assert.equal(link.body.amount, 9900);
  assert.equal(link.body.notes.intake_id, undefined, 'must not look like a reports-site order');
  const payMsg = http.aisensy.find((m) => m.campaignName === 'followup_payment_hng_v1');
  assert.equal(payMsg.buttons[0].parameters[0].text, order().token);
  assert.equal(payMsg.templateParams.length, 0, 'payment template has no body variables');

  const event = {
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: order().plink_id, reference_id: link.body.reference_id, amount_paid: 9900, status: 'paid' } },
      payment: { entity: { id: 'pay_1', status: 'captured', amount: 9900 } },
    },
  };
  const applied = await pf.applyRazorpayEvent(event, 'evt_1');
  assert.equal(applied.result, 'applied');
  assert.equal(order().status, 'paid');
  assert.equal((await pf.applyRazorpayEvent(event, 'evt_1')).result, 'duplicate', 'same event id is ignored');
  assert.ok(http.aisensy.some((m) => m.campaignName === 'test_paid' && m.templateParams.length === 0), 'paid template has no variables');
  assert.ok(events.some((e) => e.name === 'paid_question_paid' && e.meta.amount_paise === 9900));

  // Paid answer is written right away but held until its delivery time.
  const deliverIn = (Date.parse(order().due_at) - Date.now()) / 60000;
  assert.ok(deliverIn >= 44 && deliverIn <= 106, `delivery 45-105 min after payment, got ${deliverIn}`);
  assert.equal(await pf.deliverPaidOrder(applied.deliverOrderId), 'prepared');
  assert.equal(order().status, 'paid');
  assert.ok(order().reading, 'answer stored');
  assert.ok(!http.aisensy.some((m) => m.campaignName === 'followup_reading_v1'), 'not sent before its time');
  assert.equal((await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 })).delivered, 0);

  order().due_at = new Date(Date.now() - 1000).toISOString();
  const delivered = await pf.deliverPaidOrder(applied.deliverOrderId);
  assert.equal(delivered, 'delivered');
  assert.equal(order().status, 'delivered');
  const readingMsg = http.aisensy.find((m) => m.campaignName === 'followup_reading_v1');
  assert.equal(readingMsg.templateParams.length, 4, 'followup_reading_v1: name, question, cards, answer');
  assert.match(readingMsg.templateParams[3], /^Your earlier reading/);
  assert.ok(!/\n/.test(readingMsg.templateParams.join('')), 'template variables are single-line');
  assert.equal(messages.filter((m) => m.role === 'assistant').length, 1, 'answer kept as context for the next follow-up');
  assert.equal(await pf.deliverPaidOrder(applied.deliverOrderId), 'skipped', 'never delivered twice');
});

test('wrong amount or unknown link never marks an order paid', { concurrency: false }, async () => {
  reset();
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  const ref = pf.referenceIdFor(order());
  const base = (amount, plink) => ({
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: plink, reference_id: ref, amount_paid: amount } },
      payment: { entity: { id: 'pay_x', status: 'captured' } },
    },
  });
  assert.equal((await pf.applyRazorpayEvent(base(100, order().plink_id), 'e1')).result, 'amount_mismatch');
  assert.equal((await pf.applyRazorpayEvent(base(9900, 'plink_other'), 'e2')).result, 'unmatched');
  assert.equal(order().status, 'awaiting_payment');
});

test('unsafe question stops the sale before any payment link', { concurrency: false }, async () => {
  reset({ entries: 'organic_repeat,campaign_hot' });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Haan, aur poochna hai' });
  assert.equal(r.action, 'paid_question_requested');
  assert.equal(order().status, 'awaiting_question');
  assert.ok(http.aisensy.some((m) => m.campaignName === 'followup_ask_question_hng_v1'));

  const r2 = await pf.routePaidFollowup({ phone: PHONE, text: 'When will my father die?' });
  assert.equal(r2.action, 'paid_safety_unsafe');
  assert.equal(order().status, 'cancelled');
  assert.equal(http.razorpay.filter((c) => c.url.endsWith('/payment_links')).length, 0);
  assert.ok(events.some((e) => e.name === 'safety_blocked'));
});

test('"paid" message triggers an immediate Razorpay status check', { concurrency: false }, async () => {
  reset();
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  http.linkStatus = 'paid';
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'payment kar diya' });
  assert.equal(r.action, 'paid_confirmed_on_claim');
  assert.equal(order().status, 'paid');
  assert.equal(order().payment_id, 'pay_rec');
});

test('repeated generation failure refunds the payment', { concurrency: false }, async () => {
  reset();
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  await pf.markOrderPaid({ orderId: order().id, plinkId: order().plink_id, amountPaid: 9900, paymentId: 'pay_9', source: 'test' });
  llmReply = 'Too short.';
  for (let i = 0; i < 3; i++) await pf.deliverPaidOrder(order().id, { attempts: 1 });
  assert.equal(order().status, 'refunded');
  assert.ok(http.razorpay.some((c) => c.url.includes('/payments/pay_9/refund')));
  assert.ok(http.aisensy.some((m) => m.campaignName === 'test_refund'));
});

test('opt-out while waiting cancels the order and its link', { concurrency: false }, async () => {
  reset();
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'STOP' });
  assert.equal(r.handled, false, 'existing flow still sees the opt-out');
  assert.equal(order().status, 'cancelled');
  assert.ok(http.razorpay.some((c) => c.url.endsWith('/cancel')));
});

test('tick is a no-op without Razorpay keys; paid orders finish even when switched off', { concurrency: false }, async () => {
  reset();
  delete process.env.RAZORPAY_KEY_ID;
  const r = await pf.runPaidFollowupTick();
  assert.equal(r.skipped, 'razorpay_not_configured');
  assert.equal(db.queries, 0);
  process.env.RAZORPAY_KEY_ID = 'rzp_test_x';

  reset({ enabled: false });
  db.tables.paid_questions.push({
    id: uuid(), token: 'a'.repeat(32), phone: PHONE, phone_tail: '9876543210', lead_session_id: 'lead-1', entry: 'organic_repeat',
    status: 'paid', question: 'Meri shaadi kis tarah ke insaan se hogi?', amount_paise: 9900, paid_amount_paise: 9900,
    paid_at: new Date().toISOString(), msg_ids: {}, attempts: 0, updated_at: new Date().toISOString(), created_at: new Date().toISOString(),
  });
  const t = await pf.runPaidFollowupTick({ deadline: Date.now() + 60_000 });
  assert.equal(t.delivered, 1);
  assert.equal(order().status, 'delivered');
});

test('reference ids round-trip, including re-issued links, and are never bare UUIDs', () => {
  const o = { id: '0f8fad5b-d9cb-469f-a165-70867728950e' };
  const ref = pf.referenceIdFor(o);
  assert.ok(ref.length <= 40);
  assert.ok(!/^[a-f0-9-]{36}$/i.test(ref));
  assert.equal(pf.orderIdFromReference(ref), o.id);
  assert.equal(pf.orderIdFromReference(`${ref}_r2`), o.id);
  assert.equal(pf.orderIdFromReference('some-report-intake'), null);
});

test('webhook signature check', () => {
  const raw = Buffer.from('{"event":"payment_link.paid"}');
  const sig = createHmac('sha256', 'whsec').update(raw).digest('hex');
  assert.equal(verifyWebhookSignature(raw, sig, 'whsec'), true);
  assert.equal(verifyWebhookSignature(raw, sig, 'other'), false);
  assert.equal(verifyWebhookSignature(raw, '', 'whsec'), false);
});

// ── Post-reading feedback ──────────────────────────────────────────────────
const FEEDBACK_ENTRIES = 'organic_repeat,post_reading_feedback';
const dueNow = () => { order().due_at = new Date(Date.now() - 1000).toISOString(); };

test('feedback: switched off, a read receipt touches nothing', { concurrency: false }, async () => {
  reset({ enabled: false, entries: FEEDBACK_ENTRIES });
  const r = await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  assert.equal(r.queued, false);
  assert.equal(db.queries, 0);
});

test('feedback: only the read receipt of the reading itself queues it, once', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  const lead = db.tables.leads[0];
  assert.equal((await pf.onReadingRead({ lead, messageIds: ['some_other_msg'] })).queued, false);
  assert.equal((await pf.onReadingRead({ lead, messageIds: ['msg_reading_1'] })).queued, true);
  assert.equal((await pf.onReadingRead({ lead, messageIds: ['msg_reading_1'] })).queued, false, 'repeat read receipt');
  assert.equal(db.tables.paid_questions.length, 1);
  assert.equal(order().status, 'feedback_due');
  assert.equal(order().language, 'hng');
  assert.ok(Date.parse(order().due_at) > Date.now(), 'sent after a short delay, not instantly');
});

test('feedback (Hinglish): read -> feedback -> full -> yes reply -> Haan -> ask -> question -> payment', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  assert.equal((await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 })).feedback, 0, 'not before due_at');
  dueNow();
  assert.equal((await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 })).feedback, 1);
  const fb = http.aisensy.find((m) => m.campaignName === 'feedback_massage_hng_v1');
  assert.deepEqual(fb.templateParams, ['Priya']);
  assert.equal(order().status, 'feedback_sent');

  // The Hinglish button is cut off by WhatsApp at 25 characters.
  const r1 = await pf.routePaidFollowup({ phone: PHONE, text: 'Haan, poori tarah satisfi' });
  assert.equal(r1.action, 'paid_feedback_full');
  assert.equal(order().status, 'offered');
  assert.equal(order().feedback, 'full');
  assert.ok(http.aisensy.some((m) => m.campaignName === 'feedback_reply_yes_hng_v2' && m.templateParams.length === 0));

  const r2 = await pf.routePaidFollowup({ phone: PHONE, text: 'Haan' });
  assert.equal(r2.action, 'paid_question_requested');
  assert.ok(http.aisensy.some((m) => m.campaignName === 'followup_ask_question_hng_v1'));

  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  assert.equal(order().status, 'awaiting_payment');
  const pay = http.aisensy.find((m) => m.campaignName === 'followup_payment_hng_v1');
  assert.equal(pay.buttons[0].parameters[0].text, order().token);
});

test('feedback (English): partial -> no reply; No closes the offer', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  db.tables.leads[0].question = 'When will I get married?';
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  assert.equal(order().language, 'eng');
  dueNow();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  assert.ok(http.aisensy.some((m) => m.campaignName === 'feedback_massage_eng_v1'));
  await pf.routePaidFollowup({ phone: PHONE, text: 'Partially Satisfied' });
  assert.ok(http.aisensy.some((m) => m.campaignName === 'feedback_reply_no_eng_v1'));
  assert.equal(order().feedback, 'partial');
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'No' });
  assert.equal(r.action, 'paid_offer_declined');
  assert.equal(order().status, 'cancelled');
});

test('feedback: a typed question instead of a button gets the payment link at once', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  dueNow();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  assert.equal(r.action, 'paid_link_sent');
  assert.equal(order().status, 'awaiting_payment');
});

test('Aiswarya case: a price question after "Yes" never gets a payment link', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  db.tables.leads[0].question = 'I am unable to clear CA final. Will I become a CA?';
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  dueNow();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  await pf.routePaidFollowup({ phone: PHONE, text: 'Yes, Completely Satisfied' });
  await pf.routePaidFollowup({ phone: PHONE, text: 'Yes' });
  assert.equal(order().status, 'awaiting_question');

  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'What is the charge for it?' });
  assert.equal(r.action, 'paid_meta_human', 'no PRICE_INFO template yet: flagged for a human');
  assert.equal(order().status, 'awaiting_question', 'still waiting for a real question');
  assert.equal(http.razorpay.length, 0, 'no payment link');
  assert.ok(!http.aisensy.some((m) => /followup_payment_/.test(m.campaignName)), 'no payment message');

  const r2 = await pf.routePaidFollowup({ phone: PHONE, text: 'When will I get married?' });
  assert.equal(r2.action, 'paid_link_sent');
  assert.equal(order().question, 'When will I get married?');
});

test('button text is never folded into the question; fragments combine', { concurrency: false }, async () => {
  reset({ entries: 'organic_repeat,campaign_hot' });
  await pf.routePaidFollowup({ phone: PHONE, text: 'Haan, aur poochna hai' });
  assert.equal((await pf.routePaidFollowup({ phone: PHONE, text: 'Yes, Completely Satisfied' })).action, 'paid_awaiting_question');
  assert.equal((await pf.routePaidFollowup({ phone: PHONE, text: 'Ex ?' })).action, 'paid_link_sent');
  assert.equal(order().question, 'Ex ?');
});

test('self-harm mention stops the sale and flags it, even with a question', { concurrency: false }, async () => {
  reset({ entries: 'organic_repeat,campaign_hot' });
  await pf.routePaidFollowup({ phone: PHONE, text: 'Haan, aur poochna hai' });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'Karz wale torcher karte hai, suside krne ka man krta h, karz kab khatam hoga?' });
  assert.equal(r.action, 'paid_safety_self_harm');
  assert.equal(order().status, 'cancelled');
  assert.equal(http.razorpay.length, 0);
});

test('Haiku outage: strict fallback refuses price questions', async () => {
  const { fallbackClassify } = await import('../lib/paidQuestionClassifier.js');
  assert.equal(fallbackClassify('What is the charge for it?').verdict, 'meta');
  assert.equal(fallbackClassify('Kitne paise lagenge?').verdict, 'meta');
  assert.equal(fallbackClassify('Meri shaadi kab hogi?').verdict, 'question');
  assert.equal(fallbackClassify('suside krne ka man krta h').verdict, 'self_harm');
});

test('feedback: a closed chat is skipped and nothing is sent', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  db.tables.wa_direct_sessions = [{ phone_tail: '9876543210', chat_state: 'closed', created_at: new Date().toISOString() }];
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  dueNow();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  assert.equal(order().status, 'expired');
  assert.equal(order().last_error, 'chat_closed');
  assert.equal(http.aisensy.length, 0);
});

test('payment reminder goes 30 minutes after the payment message, once', { concurrency: false }, async () => {
  reset();
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  const mins = (Date.parse(order().due_at) - Date.now()) / 60000;
  assert.ok(mins > 29 && mins <= 30.1, `reminder due in ~30 min, got ${mins}`);
  assert.equal((await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 })).reminded, 0, 'not early');
  order().due_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 })).reminded, 1);
  const rem = http.aisensy.find((m) => m.campaignName === 'followup_payment_reminder_hng_v1');
  assert.deepEqual(rem.templateParams, ['Priya']);
  assert.equal(rem.buttons[0].parameters[0].text, order().token);
  assert.equal((await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 })).reminded, 0, 'only once');
});

test('2-hour links: expiry follows PAID_FOLLOWUP_LINK_HOURS', { concurrency: false }, async () => {
  reset();
  process.env.PAID_FOLLOWUP_LINK_HOURS = '2';
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  backdate();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  const link = http.razorpay.find((c) => c.url.endsWith('/payment_links'));
  const hours = (link.body.expire_by * 1000 - Date.now()) / 3_600_000;
  assert.ok(hours > 1.9 && hours <= 2.01, `expected ~2h, got ${hours}`);
  delete process.env.PAID_FOLLOWUP_LINK_HOURS;
});

test('reading template variables: one answer variable (default), or three when layout=three', () => {
  const p = ['a', 'b', 'c'];
  assert.deepEqual(pf.readingParams('Priya', 'Q?', ['X', 'Y', 'Z'], p, 'three'), ['Priya', 'Q?', '1. X, 2. Y, 3. Z', 'a', 'b', 'c']);
  assert.deepEqual(pf.readingParams('Priya', 'Q?', ['X'], p), ['Priya', 'Q?', '1. X', 'a b c']);
});

test('campaign names resolve per language with fallback', () => {
  assert.equal(pf.campaignFor('FEEDBACK', 'eng'), 'feedback_massage_eng_v1');
  assert.equal(pf.campaignFor('FEEDBACK', 'hng'), 'feedback_massage_hng_v1');
  assert.equal(pf.campaignFor('READING', 'eng'), 'followup_reading_v1');
  assert.equal(pf.languageOf('Meri shaadi kab hogi?'), 'hng');
  assert.equal(pf.languageOf('मेरी शादी कब होगी?'), 'hng');
  assert.equal(pf.languageOf('When will I get married?'), 'eng');
});

test('typed feedback, declines and lenient question check (real live messages)', () => {
  assert.equal(pf.feedbackFromText('🙏 satisfied Ho Gaya🙏'), 'full');
  assert.equal(pf.feedbackFromText('Thoda satisfied hoon'), 'partial');
  assert.equal(pf.isDeclineMessage("No ma'am thank you"), true);
  assert.equal(pf.isDeclineMessage('Kya meri shaadi hogi?'), false);
  assert.equal(pf.validateQuestion("No ma'am thank you"), 'decline');
  assert.equal(pf.validateQuestion('12th'), 'not_a_question');
  assert.equal(pf.validateQuestion('हम चाहते हैं लोग हम से प्यार करे मेरे काम को पसंद करे'), null);
});

test('typed "satisfied" instead of a button still gets the offer', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  dueNow();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: '🙏 satisfied Ho Gaya🙏' });
  assert.equal(r.action, 'paid_feedback_full');
  assert.ok(http.aisensy.some((m) => m.campaignName === 'feedback_reply_yes_hng_v2'));
});

test('"No ma\'am thank you" after the offer cancels instead of creating a payment link', { concurrency: false }, async () => {
  reset({ entries: FEEDBACK_ENTRIES });
  await pf.onReadingRead({ lead: db.tables.leads[0], messageIds: ['msg_reading_1'] });
  dueNow();
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  await pf.routePaidFollowup({ phone: PHONE, text: 'Yes, Completely Satisfied' });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: "No ma'am thank you" });
  assert.equal(r.action, 'paid_offer_declined');
  assert.equal(order().status, 'cancelled');
  assert.equal(http.razorpay.length, 0);
});

// ── Fixes 2026-10-26 ────────────────────────────────────────────────────────
const humanFlags = () => events.filter((e) => e.name === 'paid_question_needs_human').map((e) => e.meta.reason);

async function linkSentOrder() {
  reset();
  await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' });
  assert.equal(order().status, 'awaiting_payment');
  return order();
}

test('fix 1: a message after a delivered paid answer goes to a human, never a new offer', { concurrency: false }, async () => {
  reset();
  db.tables.paid_questions.push({
    id: uuid(), token: 't1', phone: PHONE, phone_tail: '9876543210', lead_session_id: 'lead-1', entry: 'post_reading_feedback',
    status: 'delivered', delivered_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(), msg_ids: {},
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  const r = await pf.routePaidFollowup({ phone: PHONE, text: 'That was not my question. My question was regarding my marriage, kab hogi?' });
  assert.equal(r.action, 'paid_after_answer_human');
  assert.equal(db.tables.paid_questions.length, 1, 'no new order');
  assert.equal(http.razorpay.length, 0, 'no payment link');
  assert.equal(http.aisensy.length, 0, 'nothing sent to the customer');
  assert.deepEqual(humanFlags(), ['message_after_paid_answer']);

  // After the window a real new question is a normal sale again.
  order().delivered_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  assert.equal((await pf.routePaidFollowup({ phone: PHONE, text: 'Meri shaadi kis tarah ke insaan se hogi?' })).action, 'paid_link_sent');
});

test('fix 2: payment.failed is stored with the bank reason, nudges once and flags a human', { concurrency: false }, async () => {
  const o = await linkSentOrder();
  process.env.AISENSY_CAMPAIGN_NAME_FOLLOWUP_PAYMENT_FAILED = 'test_payment_failed';
  try {
    const failed = (id, notes) => ({
      event: 'payment.failed',
      payload: { payment: { entity: {
        id, status: 'failed', amount: 9900, method: 'upi', contact: '+919876543210', notes,
        error_code: 'BAD_REQUEST_ERROR', error_reason: 'payment_timed_out', error_description: 'Payment was not completed on time.',
      } } },
    });
    const r1 = await pf.applyRazorpayEvent(failed('pay_f1', { order_ref: pf.referenceIdFor(o) }), 'evt_f1');
    assert.equal(r1.result, 'nudged');
    const ev = db.tables.payment_events.find((e) => e.event_id === 'evt_f1');
    assert.equal(ev.order_id, o.id);
    assert.equal(ev.payload.error_reason, 'payment_timed_out');
    assert.equal(ev.payload.method, 'upi');
    const nudge = http.aisensy.filter((m) => m.campaignName === 'test_payment_failed');
    assert.equal(nudge.length, 1);
    assert.equal(nudge[0].buttons[0].parameters[0].text, o.token, 'same Pay Now link');

    // Second failure, matched by phone only: logged, no second message.
    const r2 = await pf.applyRazorpayEvent(failed('pay_f2', {}), 'evt_f2');
    assert.equal(r2.result, 'logged');
    assert.equal(http.aisensy.filter((m) => m.campaignName === 'test_payment_failed').length, 1);
    assert.equal(events.filter((e) => e.name === 'paid_question_payment_failed').length, 2);
    assert.deepEqual(humanFlags(), ['payment_failed']);
    assert.equal(order().status, 'awaiting_payment', 'link stays valid for a retry');
  } finally {
    delete process.env.AISENSY_CAMPAIGN_NAME_FOLLOWUP_PAYMENT_FAILED;
  }
});

test('fix 2: payment.failed without a template still flags a human', { concurrency: false }, async () => {
  await linkSentOrder();
  const r = await pf.applyRazorpayEvent({
    event: 'payment.failed',
    payload: { payment: { entity: { id: 'pay_f3', status: 'failed', contact: '+919876543210', error_reason: 'payment_failed' } } },
  }, 'evt_f3');
  assert.equal(r.result, 'flagged');
  assert.deepEqual(humanFlags(), ['payment_failed']);
});

test('fix 3: a cancelled order that is paid anyway is held for a human, not answered', { concurrency: false }, async () => {
  const o = await linkSentOrder();
  order().status = 'cancelled';
  const event = {
    event: 'payment_link.paid',
    payload: {
      payment_link: { entity: { id: o.plink_id, reference_id: pf.referenceIdFor(o), amount_paid: 9900, status: 'paid' } },
      payment: { entity: { id: 'pay_c1', status: 'captured', amount: 9900 } },
    },
  };
  const r = await pf.applyRazorpayEvent(event, 'evt_c1');
  assert.equal(r.result, 'held');
  assert.equal(r.deliverOrderId, undefined, 'no automatic answer');
  assert.equal(order().status, 'failed');
  assert.equal(order().payment_id, 'pay_c1');
  assert.deepEqual(humanFlags(), ['paid_after_cancel']);
  await pf.runPaidFollowupTick({ deadline: Date.now() + 30_000 });
  assert.ok(!http.aisensy.some((m) => m.campaignName === 'followup_reading_v1'), 'never delivered by the cron');
  assert.ok(!http.razorpay.some((c) => c.url.includes('/refund')), 'never refunded automatically');
});

test('fix 3: declining after the link was created also cancels the Razorpay link', { concurrency: false }, async () => {
  reset({ entries: 'organic_repeat,campaign_hot' });
  await pf.routePaidFollowup({ phone: PHONE, text: 'Haan, aur poochna hai' });
  order().plink_id = 'plink_old';
  await pf.routePaidFollowup({ phone: PHONE, text: 'No thanks' });
  assert.equal(order().status, 'cancelled');
  assert.ok(http.razorpay.some((c) => c.url.endsWith('/payment_links/plink_old/cancel')));
});

test('fix 4: a price question gets PRICE_INFO once, then a human', { concurrency: false }, async () => {
  reset({ entries: 'organic_repeat,campaign_hot' });
  process.env.AISENSY_CAMPAIGN_NAME_FOLLOWUP_PRICE_INFO = 'test_price_info';
  try {
    await pf.routePaidFollowup({ phone: PHONE, text: 'Haan, aur poochna hai' });
    const r1 = await pf.routePaidFollowup({ phone: PHONE, text: 'What is the charge for it?' });
    assert.equal(r1.action, 'paid_meta_answered');
    assert.equal(http.aisensy.filter((m) => m.campaignName === 'test_price_info').length, 1);
    const r2 = await pf.routePaidFollowup({ phone: PHONE, text: 'Kitne ka hai?' });
    assert.equal(r2.action, 'paid_meta_human');
    assert.equal(http.aisensy.filter((m) => m.campaignName === 'test_price_info').length, 1, 'sent only once');
    assert.equal(http.razorpay.length, 0, 'never a payment link');
    assert.equal(order().status, 'awaiting_question');
  } finally {
    delete process.env.AISENSY_CAMPAIGN_NAME_FOLLOWUP_PRICE_INFO;
  }
});
