// lib/reportOrders.js
//
// Paid reports, start to finish:
//   checkout form  -> createOrder()          saves the buyer's details
//   Pay button     -> createPaymentOrder()   opens a Razorpay order
//   Razorpay done  -> verifyPayment()        checks the signature, marks PAID
//   every minute   -> runReportTick()        writes each section, builds the PDF,
//                                            uploads it, sends it on WhatsApp
//
// State lives in public.report_orders (sql/report_orders.sql):
//   payment_status: pending | paid | failed | refunded
//   report_status : waiting | ready | sent | failed
// Every status change is a conditional update, so a double tap, a repeated
// webhook or two overlapping cron ticks cannot double-send or double-charge.

import { db } from './supabase.js';
import { toDestination, sendWhatsAppTemplate, waVar } from './aisensy.js';
import { createRazorpayOrder, razorpayConfigured, verifyCheckoutSignature } from './razorpay.js';
import { getReport, priceFor } from './reportCatalog.js';
import { buildFacts } from './reportFacts.js';
import { generateSection, reportLanguage } from './reportGenerate.js';
import { buildReportPdf } from './reportPdf.js';
import { signedReportUrl, uploadReportPdf } from './reportStorage.js';
import { maskPhone } from './phone.js';

const TABLE = 'report_orders';
const MAX_ATTEMPTS = Number(process.env.REPORT_MAX_ATTEMPTS) || 6;
const LEASE_MS = 4 * 60 * 1000;

export function reportsEnabled() {
  return String(process.env.REPORTS_ENABLED || '').toLowerCase() === 'true';
}

// ── Validation ──────────────────────────────────────────────────────────────

const clean = (v, max = 200) => String(v ?? '').replace(/[<>\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const validDob = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return +m[1] >= 1900 && d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getTime() <= Date.now();
};
const validEmail = (v) => String(v || '').length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v || '');

/** Validates the checkout form body. Returns { ok, value } or { ok:false, error, field }. */
export function validateOrderInput(body) {
  const b = body && typeof body === 'object' ? body : {};
  const report = getReport(String(b.report_type || ''));
  if (!report) return { ok: false, field: 'report_type', error: 'Please choose a report from our report collection.' };
  if (b.consent !== true) return { ok: false, field: 'consent', error: 'Please tick the box to confirm and continue.' };

  const raw = b.inputs && typeof b.inputs === 'object' ? b.inputs : {};
  const inputs = {};
  for (const key of Object.keys(raw).slice(0, 50)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/i.test(key)) continue;
    const v = raw[key];
    if (v == null || typeof v === 'object') continue;
    inputs[key] = clean(v);
  }
  if (inputs.website) return { ok: false, field: 'website', error: 'Please check your details and try again.' };

  if (!validEmail(inputs.email)) return { ok: false, field: 'email', error: 'Please enter a valid delivery email.' };
  const phone = toDestination(inputs.phone);
  if (!phone) return { ok: false, field: 'phone', error: 'Please enter your WhatsApp number with the country code.' };

  const language = /hindi/i.test(inputs.language || '') ? 'Hindi' : 'English';
  inputs.language = language;
  if (inputs.tob === 'Not known') inputs.tob = '';

  for (const need of report.needs) {
    if (need.endsWith('tob')) continue; // birth time may be "Not known"
    if (need.endsWith('dob') && !validDob(inputs[need])) return { ok: false, field: need, error: 'Please enter a valid date of birth.' };
    if (!need.endsWith('dob') && !inputs[need]) return { ok: false, field: need, error: 'Please complete all required fields.' };
  }
  if (inputs.target_year && !(Number(inputs.target_year) >= 1900 && Number(inputs.target_year) <= 2100)) {
    return { ok: false, field: 'target_year', error: 'Please enter a year between 1900 and 2100.' };
  }

  return {
    ok: true,
    value: {
      report,
      reportType: String(b.report_type),
      inputs,
      phone,
      language,
      clientToken: clean(b.client_token, 64) || null,
    },
  };
}

// ── Checkout steps ──────────────────────────────────────────────────────────

/** Saves the buyer's details. Idempotent on client_token. */
export async function createOrder(body) {
  const v = validateOrderInput(body);
  if (!v.ok) return { status: 400, ok: false, error: v.error, field: v.field };
  const { report, reportType, inputs, phone, language, clientToken } = v.value;

  const amount = priceFor(reportType);
  if (!amount) {
    console.error(`[report] price_not_configured report=${reportType}`);
    return { status: 503, ok: false, error: 'This report is not available for online purchase yet.' };
  }

  const row = {
    report_type: reportType,
    report_title: report.title,
    amount_paise: amount,
    full_name: inputs.name || inputs.a_name || null,
    phone,
    email: inputs.email,
    dob: validDob(inputs.dob || inputs.a_dob) ? (inputs.dob || inputs.a_dob) : null,
    birth_time: inputs.tob || inputs.a_tob || null,
    birth_place: inputs.place || inputs.a_place || null,
    language,
    inputs,
    client_token: clientToken,
  };

  const { data, error } = await db().from(TABLE).insert(row).select('id').limit(1);
  if (!error && data && data[0]) return { status: 200, ok: true, id: data[0].id };

  // Same form submitted twice: hand back the first order instead of a duplicate.
  if (error && clientToken && (error.code === '23505' || /duplicate/i.test(error.message || ''))) {
    const again = await db().from(TABLE).select('id, payment_status').eq('client_token', clientToken).limit(1);
    if (again.data && again.data[0]) return { status: 200, ok: true, id: again.data[0].id };
  }
  console.error(`[report] order_insert_failed error=${error?.message || 'unknown'}`);
  return { status: 500, ok: false, error: 'We could not save your details. Please try again.' };
}

async function getOrder(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  const { data } = await db().from(TABLE).select('*').eq('id', id).limit(1);
  return (data && data[0]) || null;
}

/** Opens (or reuses) the Razorpay order for a saved report order. */
export async function createPaymentOrder(intakeId) {
  const order = await getOrder(intakeId);
  if (!order) return { status: 404, ok: false, error: 'We could not find your order. Please fill the form again.' };
  if (order.payment_status === 'paid') return { status: 200, ok: true, paid: true };
  if (!razorpayConfigured()) return { status: 200, ok: false, fallback: true };

  let rzId = order.razorpay_order_id;
  if (!rzId) {
    const r = await createRazorpayOrder({
      amountPaise: order.amount_paise,
      receipt: `rpt_${order.id.replace(/-/g, '').slice(0, 30)}`,
      notes: { kind: 'report', report_order_id: order.id, report_type: order.report_type },
    });
    if (!r.ok) return { status: 502, ok: false, error: 'We could not start the payment. Please try again.' };
    rzId = r.id;
    await db().from(TABLE).update({ razorpay_order_id: rzId, updated_at: new Date().toISOString() })
      .eq('id', order.id).is('razorpay_order_id', null);
    // Another request may have won the race: use whichever id was stored.
    const fresh = await getOrder(order.id);
    if (fresh?.razorpay_order_id) rzId = fresh.razorpay_order_id;
  }
  return {
    status: 200,
    ok: true,
    key: process.env.RAZORPAY_KEY_ID,
    order_id: rzId,
    amount: order.amount_paise,
    currency: 'INR',
    description: order.report_title,
    prefill: { name: order.full_name || '', email: order.email || '', contact: `+${order.phone}` },
  };
}

async function markPaid(order, paymentId) {
  const { data, error } = await db().from(TABLE)
    .update({
      payment_status: 'paid',
      razorpay_payment_id: paymentId,
      paid_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', order.id)
    .neq('payment_status', 'paid')
    .select('id');
  if (error) return { ok: false, error: error.message };
  return { ok: true, changed: Boolean(data && data.length) };
}

/** Called by the browser after Razorpay's window closes with a payment. */
export async function verifyPayment({ intake_id, razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const order = await getOrder(intake_id);
  if (!order) return { status: 404, ok: false, error: 'order_not_found' };
  if (order.payment_status === 'paid') return { status: 200, ok: true };
  if (!order.razorpay_order_id || order.razorpay_order_id !== razorpay_order_id) {
    return { status: 400, ok: false, error: 'order_mismatch' };
  }
  if (!verifyCheckoutSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
    console.error(`[report] bad_signature order=${order.id}`);
    return { status: 400, ok: false, error: 'bad_signature' };
  }
  const r = await markPaid(order, String(razorpay_payment_id));
  if (!r.ok) return { status: 500, ok: false, error: 'could_not_record_payment' };
  console.log(`[report] paid order=${order.id} via=browser`);
  return { status: 200, ok: true };
}

/** Called by the Razorpay webhook (safety net when the browser never came back). */
export async function markPaidByRazorpayOrder(razorpayOrderId, paymentId, amountPaid) {
  const { data } = await db().from(TABLE).select('*').eq('razorpay_order_id', razorpayOrderId).limit(1);
  const order = data && data[0];
  if (!order) return { ok: true, matched: false };
  if (amountPaid != null && Number(amountPaid) !== Number(order.amount_paise)) {
    console.error(`[report] webhook_amount_mismatch order=${order.id} paid=${amountPaid} expected=${order.amount_paise}`);
    return { ok: true, matched: true, changed: false, mismatch: true };
  }
  const r = await markPaid(order, String(paymentId));
  if (r.ok && r.changed) console.log(`[report] paid order=${order.id} via=webhook`);
  return { ok: r.ok, matched: true, changed: Boolean(r.changed) };
}

// ── Delivery ────────────────────────────────────────────────────────────────

const iso = (ms) => new Date(ms).toISOString();

async function patch(id, fields) {
  const { error } = await db().from(TABLE).update({ ...fields, updated_at: iso(Date.now()) }).eq('id', id);
  if (error) console.error(`[report] update_failed order=${id} error=${error.message}`);
  return !error;
}

async function failOrder(order, reason) {
  console.error(`[report] FAILED order=${order.id} reason=${reason}`);
  await patch(order.id, { report_status: 'failed', last_error: String(reason).slice(0, 300) });
}

function firstName(order) {
  const n = String(order.full_name || order.inputs?.name || '').trim().split(/\s+/)[0];
  return waVar(n, 40) || 'there';
}

/** Sends the finished PDF. Returns true when AiSensy accepted the message. */
async function deliver(order) {
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_REPORT_DELIVERY;
  if (!campaign) {
    console.error('[report] AISENSY_CAMPAIGN_NAME_REPORT_DELIVERY not set; report stays ready');
    return false;
  }
  const link = await signedReportUrl(order.pdf_path);
  if (!link.ok) {
    await patch(order.id, { attempts: (order.attempts || 0) + 1, last_error: `signed_url:${link.error}` });
    return false;
  }
  const filename = `${String(order.report_title || 'Report').replace(/[^A-Za-z0-9 ._-]/g, '').trim() || 'Report'}.pdf`;
  const sent = await sendWhatsAppTemplate({
    phone: order.phone,
    name: firstName(order),
    params: [firstName(order), waVar(order.report_title, 80) || 'report'],
    tags: ['report-delivered'],
    campaign,
    media: { url: link.url, filename },
  });
  if (sent.ok) {
    await patch(order.id, {
      report_status: 'sent',
      wa_sent_at: iso(Date.now()),
      wa_message_id: sent.msgId || null,
      last_error: null,
    });
    console.log(`[report] SENT order=${order.id} to=${maskPhone(order.phone)}`);
    return true;
  }
  const attempts = (order.attempts || 0) + 1;
  await patch(order.id, { attempts, last_error: `send:${sent.error}`.slice(0, 300) });
  if (attempts >= MAX_ATTEMPTS) await failOrder(order, `send_failed:${sent.error}`);
  return false;
}

async function processOrder(order, deadline) {
  const report = getReport(order.report_type);
  if (!report) return failOrder(order, 'unknown_report_type');

  if (order.report_status === 'ready') {
    if (!order.wa_sent_at) await deliver(order);
    return;
  }

  const language = reportLanguage(order);
  let facts = order.facts;
  if (facts == null) {
    facts = await buildFacts(order);
    await patch(order.id, { facts });
  }

  const sections = Array.isArray(order.sections) ? order.sections.slice() : [];
  while (sections.length < report.sections.length) {
    // A section can take up to ~40 s; do not start one that cannot finish.
    if (Date.now() > deadline - 45_000) return;
    const section = report.sections[sections.length];
    const r = await generateSection({ order, report, section, facts, language });
    if (!r.ok) {
      const attempts = (order.attempts || 0) + 1;
      order.attempts = attempts;
      await patch(order.id, { attempts, last_error: `section:${section.heading}:${(r.problems || []).join(',')}`.slice(0, 300) });
      if (attempts >= MAX_ATTEMPTS) await failOrder(order, `section_failed:${section.heading}`);
      return;
    }
    sections.push({ heading: section.heading, text: r.text });
    await patch(order.id, { sections });
  }

  // All sections written: build, upload, deliver.
  const pdf = await buildReportPdf({
    title: report.title,
    clientName: order.full_name || order.inputs?.a_name || '',
    language,
    sections,
    preparedOn: new Date().toLocaleDateString(language === 'Hindi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }),
  });
  const path = `${order.report_type}/${order.id}.pdf`;
  const up = await uploadReportPdf(path, pdf);
  if (!up.ok) {
    const attempts = (order.attempts || 0) + 1;
    await patch(order.id, { attempts, last_error: `upload:${up.error}` });
    if (attempts >= MAX_ATTEMPTS) await failOrder(order, `upload_failed:${up.error}`);
    return;
  }
  await patch(order.id, { pdf_path: path, report_status: 'ready' });
  await deliver({ ...order, pdf_path: path, report_status: 'ready' });
}

/**
 * One cron tick. Picks paid orders that are not finished, takes a short lease on
 * each (so two ticks never work on the same order), and moves them forward.
 */
export async function runReportTick({ deadline = Date.now() + 55_000, limit = 3 } = {}) {
  if (!reportsEnabled()) return { skipped: 'disabled' };
  const now = Date.now();
  const { data, error } = await db().from(TABLE)
    .select('*')
    .eq('payment_status', 'paid')
    .in('report_status', ['waiting', 'ready'])
    .or(`gen_lease_until.is.null,gen_lease_until.lt.${iso(now)}`)
    .order('paid_at', { ascending: true })
    .limit(limit);
  if (error) {
    console.error(`[report] tick_query_failed error=${error.message}`);
    return { ok: false, error: error.message };
  }

  let worked = 0;
  for (const order of data || []) {
    if (Date.now() > deadline - 5_000) break;
    const claim = await db().from(TABLE)
      .update({ gen_lease_until: iso(Date.now() + LEASE_MS) })
      .eq('id', order.id)
      .or(`gen_lease_until.is.null,gen_lease_until.lt.${iso(Date.now())}`)
      .select('id');
    if (!claim.data || !claim.data.length) continue;
    try {
      await processOrder(order, deadline);
      worked += 1;
    } catch (err) {
      console.error(`[report] tick_error order=${order.id} error=${err?.message || err}`);
      await patch(order.id, { attempts: (order.attempts || 0) + 1, last_error: `tick:${err?.message || err}`.slice(0, 300) });
    } finally {
      await db().from(TABLE).update({ gen_lease_until: null }).eq('id', order.id);
    }
  }
  return { ok: true, picked: (data || []).length, worked };
}

