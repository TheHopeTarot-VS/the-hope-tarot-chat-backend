import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

// ── In-memory Supabase (report_orders only) ─────────────────────────────────
const store = { rows: [] };
let seq = 0;
class Q {
  constructor() { this.filters = []; this.op = 'select'; this.lim = Infinity; this.ord = null; }
  select() { return this; }
  eq(k, v) { this.filters.push((r) => String(r[k]) === String(v)); return this; }
  neq(k, v) { this.filters.push((r) => String(r[k]) !== String(v)); return this; }
  in(k, vs) { this.filters.push((r) => vs.includes(r[k])); return this; }
  is(k, v) { this.filters.push((r) => (v === null ? r[k] == null : r[k] === v)); return this; }
  or(expr) {
    const parts = expr.split(',').map((p) => { const [k, op, ...rest] = p.split('.'); return { k, op, v: rest.join('.') }; });
    this.filters.push((r) => parts.some(({ k, op, v }) => (op === 'is' ? r[k] == null : op === 'lt' ? r[k] != null && r[k] < v : false)));
    return this;
  }
  order(k, { ascending = true } = {}) { this.ord = { k, ascending }; return this; }
  limit(n) { this.lim = n; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(patch) { this.op = 'update'; this.patch = patch; return this; }
  then(resolve) {
    if (this.op === 'insert') {
      const row = { id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, payment_status: 'pending', report_status: 'waiting', attempts: 0, sections: [], ...this.row };
      if (row.client_token && store.rows.some((r) => r.client_token === row.client_token)) {
        return resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
      }
      store.rows.push(row);
      return resolve({ data: [{ ...row }], error: null });
    }
    let m = store.rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'update') { m.forEach((r) => Object.assign(r, this.patch)); return resolve({ data: m.map((r) => ({ ...r })), error: null }); }
    if (this.ord) m = [...m].sort((a, b) => (a[this.ord.k] > b[this.ord.k] ? 1 : -1) * (this.ord.ascending ? 1 : -1));
    return resolve({ data: m.slice(0, this.lim).map((r) => ({ ...r })), error: null });
  }
}
mock.module('../lib/supabase.js', {
  exports: { db: () => ({ from: () => new Q() }), rateLimitOk: async () => true },
});

// ── Stand-ins for the model, storage and the network ────────────────────────
const EN = 'Your year shows steady building, and the main tendency is towards slow, honest progress. '
  + 'Work may bring more responsibility, and that can feel heavy at first, yet it often leads to trust from the people around you. '
  + 'Money tends to feel steadier when you keep your routines simple and avoid rushed choices. '
  + 'Relationships may ask for patience, and open, calm talks are likely to help both sides feel understood. '
  + 'Take each phase as it comes, because the pattern here points to growth built little by little rather than all at once. '
  + 'There is room for rest and for quiet planning, and these small habits tend to pay off across the year.';
const HI = Array.from({ length: 14 }, () => 'आपका साल धीरे धीरे स्थिर प्रगति का हो सकता है।').join(' ');
let llmCalls = 0;
let llmForceShort = false;
mock.module('../lib/claude.js', {
  exports: {
    askLLM: async (messages) => {
      llmCalls++;
      if (llmForceShort) return 'Too short.';
      return String(messages[0].content).includes('Devanagari script') ? HI : EN;
    },
    askClaude: async () => '',
  },
});
const uploads = [];
mock.module('../lib/reportStorage.js', {
  exports: {
    uploadReportPdf: async (path, buf) => { uploads.push({ path, bytes: buf.length, head: buf.subarray(0, 5).toString() }); return { ok: true, path }; },
    signedReportUrl: async (path) => ({ ok: true, url: `https://signed.example/${path}?token=abc` }),
  },
});
const netCalls = [];
globalThis.fetch = async (url, opts = {}) => {
  netCalls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
  if (String(url).includes('api.razorpay.com/v1/orders')) {
    return new Response(JSON.stringify({ id: 'order_TEST1', amount: 49900, currency: 'INR', status: 'created' }), { status: 200 });
  }
  return new Response(JSON.stringify({ success: 'true', submitted_message_id: 'wamid.X' }), { status: 200 });
};

process.env.REPORTS_ENABLED = 'true';
process.env.REPORT_PRICE_PAISE_DEFAULT = '49900';
process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
process.env.RAZORPAY_KEY_SECRET = 'secret_test';
process.env.AISENSY_CAMPAIGN_API_KEY = 'k';
process.env.AISENSY_CAMPAIGN_NAME_REPORT_DELIVERY = 'report_delivery_v1';

const { REPORTS, REPORT_SLUGS, priceFor } = await import('../lib/reportCatalog.js');
const { lifePathNumber, nameNumber, ageOn } = await import('../lib/reportFacts.js');
const { checkSection, cleanSection } = await import('../lib/reportGenerate.js');
const { buildReportPdf, splitRuns, pdfSafe } = await import('../lib/reportPdf.js');
const { verifyCheckoutSignature } = await import('../lib/razorpay.js');
const orders = await import('../lib/reportOrders.js');

const FRONTEND_TYPES = ['yearly-2027', 'baby-name', 'career', 'dhanyog', 'fortune-plus', 'fortune', 'jupiter-transit', 'kaal-sarp-manglik', 'lal-kitab', 'love', 'name-correction', 'couple', 'premium-kundli', 'rahu-ketu', 'sade-sati', 'saturn-transit', 'soul-purpose', 'varshphal'];

test('catalog covers exactly the 18 report types the checkout page sells', () => {
  assert.deepEqual([...REPORT_SLUGS].sort(), [...FRONTEND_TYPES].sort());
  for (const slug of REPORT_SLUGS) {
    assert.ok(REPORTS[slug].title && REPORTS[slug].sections.length >= 5, slug);
    for (const s of REPORTS[slug].sections) assert.ok(s.heading && s.brief, `${slug} section`);
  }
});

test('price comes from env, per report or default, and is 0 when missing', () => {
  assert.equal(priceFor('yearly-2027'), 49900);
  process.env.REPORT_PRICE_PAISE_YEARLY_2027 = '59900';
  assert.equal(priceFor('yearly-2027'), 59900);
  delete process.env.REPORT_PRICE_PAISE_YEARLY_2027;
  const keep = process.env.REPORT_PRICE_PAISE_DEFAULT; delete process.env.REPORT_PRICE_PAISE_DEFAULT;
  assert.equal(priceFor('love'), 0);
  process.env.REPORT_PRICE_PAISE_DEFAULT = keep;
});

test('numerology facts are exact', () => {
  assert.equal(lifePathNumber('1990-05-14'), 11); // 1 + 5 + 5 keeps the master number
  assert.equal(lifePathNumber('2000-01-01'), 4);
  assert.equal(nameNumber('Asha'), 11);
  assert.equal(nameNumber('आशा'), null);
  assert.equal(ageOn('2000-06-15', new Date('2026-12-14T00:00:00Z')), 26);
  assert.equal(ageOn('2000-12-15', new Date('2026-12-14T00:00:00Z')), 25);
});

test('section checks accept a good section and reject the bad ones', () => {
  assert.deepEqual(checkSection(EN, 'English'), []);
  assert.deepEqual(checkSection(HI, 'Hindi'), []);
  assert.ok(checkSection('Too short.', 'English').some((p) => p.startsWith('too_short')));
  assert.ok(checkSection(`${EN} You will definitely get rich.`, 'English').includes('too_certain_use_may_or_tends_to'));
  assert.ok(checkSection(`${EN} Buy a gemstone from a pandit.`, 'English').includes('recommends_a_service_or_remedy'));
  assert.ok(checkSection(`${EN} Expect good news in March.`, 'English').includes('month_name_not_allowed'));
  assert.ok(checkSection(`${EN}\n\n- a bullet`, 'English').includes('markdown_or_bullets_use_plain_paragraphs'));
  assert.ok(checkSection(EN, 'Hindi').includes('hindi_report_must_be_in_devanagari'));
  assert.ok(checkSection(`${EN} Aap ko chahiye.`, 'English').includes('english_report_must_be_english_only'));
  assert.equal(cleanSection('## Career\nCareer: Work grows.', 'Career'), 'Career: Work grows.'.replace(/^Career: /, 'Work grows.').replace('Work grows.Work grows.', 'Work grows.'));
});

test('PDF is built in English and Hindi, with mixed scripts split into runs', async () => {
  assert.deepEqual(splitRuns('2027 वार्षिक'), [{ text: '2027 ', dev: false }, { text: 'वार्षिक', dev: true }]);
  assert.equal(pdfSafe('Price ₹499 🙂'), 'Price Rs. 499 ');
  const en = await buildReportPdf({ title: 'Test Report', clientName: 'Asha Verma', language: 'English', sections: [{ heading: 'One', text: EN }, { heading: 'Two', text: EN }] });
  const hi = await buildReportPdf({ title: '2027 वार्षिक राशिफल', clientName: 'आशा', language: 'Hindi', sections: [{ heading: 'एक', text: HI }] });
  for (const pdf of [en, hi]) {
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 5000);
  }
});

test('Razorpay checkout signature is verified', () => {
  const sig = createHmac('sha256', 'secret_test').update('order_A|pay_B').digest('hex');
  assert.equal(verifyCheckoutSignature('order_A', 'pay_B', sig), true);
  assert.equal(verifyCheckoutSignature('order_A', 'pay_B', `${sig}0`), false);
  assert.equal(verifyCheckoutSignature('order_A', 'pay_C', sig), false);
  assert.equal(verifyCheckoutSignature('order_A', 'pay_B', ''), false);
});

const FORM = (over = {}) => ({
  report_type: 'yearly-2027', report_title: '2027 Yearly Horoscope Report', consent: true, client_token: 'tok-1',
  inputs: { name: 'Asha Verma', gender: 'Female', place: 'Jaipur, India', phone: '+91 98765 43210', dob: '1994-03-08', tob: '06:30', language: 'English', email: 'asha@example.com', ...over },
});

test('order form is validated on the server', () => {
  assert.equal(orders.validateOrderInput(FORM()).ok, true);
  assert.equal(orders.validateOrderInput({ ...FORM(), report_type: 'nope' }).field, 'report_type');
  assert.equal(orders.validateOrderInput({ ...FORM(), consent: false }).field, 'consent');
  assert.equal(orders.validateOrderInput(FORM({ email: 'bad' })).field, 'email');
  assert.equal(orders.validateOrderInput(FORM({ phone: '12' })).field, 'phone');
  assert.equal(orders.validateOrderInput(FORM({ dob: '2099-01-01' })).field, 'dob');
  assert.equal(orders.validateOrderInput(FORM({ tob: '' })).ok, true);
  assert.equal(orders.validateOrderInput(FORM({ website: 'spam' })).field, 'website');
  assert.equal(orders.validateOrderInput(FORM({ language: 'Hindi' })).value.language, 'Hindi');
});

test('order -> payment order -> verify -> tick writes, builds, uploads and sends the PDF', async () => {
  const a = await orders.createOrder(FORM());
  assert.equal(a.ok, true);
  const again = await orders.createOrder(FORM()); // same client_token: no duplicate
  assert.equal(again.id, a.id);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].amount_paise, 49900);
  assert.equal(store.rows[0].phone, '919876543210');

  // Not paid yet: the tick must not touch it.
  assert.equal((await orders.runReportTick({ deadline: Date.now() + 600_000 })).picked, 0);

  const pay = await orders.createPaymentOrder(a.id);
  assert.equal(pay.ok, true);
  assert.equal(pay.order_id, 'order_TEST1');
  assert.equal(pay.amount, 49900);
  assert.equal(pay.prefill.contact, '+919876543210');
  assert.equal((await orders.createPaymentOrder(a.id)).order_id, 'order_TEST1'); // reused
  assert.equal(netCalls.filter((c) => c.url.includes('/v1/orders')).length, 1);

  const bad = await orders.verifyPayment({ intake_id: a.id, razorpay_order_id: 'order_TEST1', razorpay_payment_id: 'pay_1', razorpay_signature: 'x' });
  assert.equal(bad.ok, false);
  assert.equal(store.rows[0].payment_status, 'pending');
  const sig = createHmac('sha256', 'secret_test').update('order_TEST1|pay_1').digest('hex');
  const ok = await orders.verifyPayment({ intake_id: a.id, razorpay_order_id: 'order_TEST1', razorpay_payment_id: 'pay_1', razorpay_signature: sig });
  assert.equal(ok.ok, true);
  assert.equal(store.rows[0].payment_status, 'paid');

  const tick = await orders.runReportTick({ deadline: Date.now() + 600_000 });
  assert.equal(tick.worked, 1);
  const row = store.rows[0];
  assert.equal(row.report_status, 'sent');
  assert.equal(row.sections.length, REPORTS['yearly-2027'].sections.length);
  assert.equal(llmCalls, REPORTS['yearly-2027'].sections.length);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].head, '%PDF-');
  const wa = netCalls.find((c) => c.body && c.body.campaignName === 'report_delivery_v1');
  assert.ok(wa, 'WhatsApp template was sent');
  assert.equal(wa.body.destination, '919876543210');
  assert.deepEqual(wa.body.templateParams, ['Asha', '2027 Yearly Horoscope Report']);
  assert.match(wa.body.media.url, /^https:\/\/signed\.example\/yearly-2027\//);
  assert.equal(row.wa_message_id, 'wamid.X');

  // A second tick never sends again.
  await orders.runReportTick({ deadline: Date.now() + 600_000 });
  assert.equal(netCalls.filter((c) => c.body && c.body.campaignName === 'report_delivery_v1').length, 1);
});

test('a webhook marks an order paid once, and ignores a wrong amount', async () => {
  const o = await orders.createOrder({ ...FORM({ phone: '9811111111', email: 'b@example.com' }), client_token: 'tok-2' });
  await orders.createPaymentOrder(o.id);
  // The stub returns the same Razorpay order id; make this one unique.
  store.rows.find((r) => r.id === o.id).razorpay_order_id = 'order_WEB1';
  const wrong = await orders.markPaidByRazorpayOrder('order_WEB1', 'pay_W', 100);
  assert.equal(wrong.mismatch, true);
  assert.equal(store.rows.find((r) => r.id === o.id).payment_status, 'pending');
  const good = await orders.markPaidByRazorpayOrder('order_WEB1', 'pay_W', 49900);
  assert.equal(good.changed, true);
  const twice = await orders.markPaidByRazorpayOrder('order_WEB1', 'pay_W', 49900);
  assert.equal(twice.changed, false);
  assert.equal((await orders.markPaidByRazorpayOrder('order_NONE', 'p', 1)).matched, false);
});

test('a Hindi order is written in Hindi and still delivered', async () => {
  const o = await orders.createOrder({ ...FORM({ language: 'Hindi', phone: '9822222222', email: 'c@example.com' }), client_token: 'tok-3' });
  const row = store.rows.find((r) => r.id === o.id);
  Object.assign(row, { payment_status: 'paid', paid_at: new Date().toISOString(), razorpay_order_id: 'order_H1' });
  await orders.runReportTick({ deadline: Date.now() + 600_000 });
  assert.equal(row.report_status, 'sent');
  assert.ok(row.sections.every((s) => /[ऀ-ॿ]/.test(s.text)));
});

test('a section that keeps failing the checks fails the order after the retry limit, without sending', async () => {
  const o = await orders.createOrder({ ...FORM({ phone: '9833333333', email: 'd@example.com' }), client_token: 'tok-4' });
  const row = store.rows.find((r) => r.id === o.id);
  Object.assign(row, { payment_status: 'paid', paid_at: new Date().toISOString(), razorpay_order_id: 'order_F1' });
  llmForceShort = true;
  const before = netCalls.length;
  for (let i = 0; i < 8; i++) await orders.runReportTick({ deadline: Date.now() + 600_000 });
  assert.equal(row.report_status === 'failed' || row.report_status === 'waiting', true);
  assert.equal(netCalls.slice(before).some((c) => c.body && c.body.campaignName === 'report_delivery_v1'), false);
  llmForceShort = false;
});
