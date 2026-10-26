// lib/razorpay.js
//
// Minimal Razorpay client for paid follow-up questions: payment links, link
// status, refunds and webhook signature checks. Plain fetch with Basic auth,
// no SDK. Keys come from Vercel env only (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).
//
// Every call returns { ok, ... } and never throws, so callers can record the
// failure on the order and retry from the cron.

import { createHmac, timingSafeEqual } from 'node:crypto';

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;

export function razorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

function authHeader() {
  const token = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  return `Basic ${token}`;
}

async function call(method, path, body) {
  if (!razorpayConfigured()) return { ok: false, error: 'razorpay_not_configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = String(data?.error?.description || data?.error?.code || `http_${res.status}`).slice(0, 200);
      console.error(`[razorpay] ${method} ${path.split('/').slice(0, 2).join('/')} failed status=${res.status} msg=${msg}`);
      return { ok: false, status: res.status, error: msg };
    }
    return { ok: true, data };
  } catch (err) {
    const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'network_error');
    console.error(`[razorpay] ${method} request error: ${reason}`);
    return { ok: false, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Creates a single-use payment link. `referenceId` must be unique per link
 * (Razorpay rejects duplicates), which also blocks double links for one order.
 * Notes carry ids only; never the question text.
 */
export async function createPaymentLink({
  amountPaise, referenceId, phone, description, expireBy, notes = {}, callbackUrl,
}) {
  const body = {
    amount: amountPaise,
    currency: 'INR',
    accept_partial: false,
    reference_id: String(referenceId).slice(0, 40),
    description: String(description || 'Tarot follow-up question').slice(0, 2048),
    customer: phone ? { contact: `+${String(phone).replace(/\D/g, '')}` } : undefined,
    notify: { sms: false, email: false },
    reminder_enable: false,
    expire_by: expireBy,
    notes,
  };
  if (callbackUrl) {
    body.callback_url = callbackUrl;
    body.callback_method = 'get';
  }
  const r = await call('POST', '/payment_links', body);
  if (!r.ok) return r;
  return { ok: true, id: r.data.id, shortUrl: r.data.short_url, expireBy: r.data.expire_by, status: r.data.status };
}

/** Current state of a payment link, with the captured payment id when paid. */
export async function fetchPaymentLink(id) {
  const r = await call('GET', `/payment_links/${encodeURIComponent(id)}`);
  if (!r.ok) return r;
  const payments = Array.isArray(r.data.payments) ? r.data.payments : [];
  const captured = payments.find((p) => p && (p.status === 'captured' || p.status === 'paid')) || payments[0] || null;
  return {
    ok: true,
    status: r.data.status,
    amount: r.data.amount,
    amountPaid: r.data.amount_paid,
    referenceId: r.data.reference_id,
    paymentId: captured ? captured.payment_id || captured.id : null,
  };
}

export async function cancelPaymentLink(id) {
  return call('POST', `/payment_links/${encodeURIComponent(id)}/cancel`);
}

/** Full refund (or `amountPaise`) of a captured payment. */
export async function refundPayment(paymentId, { amountPaise, notes = {} } = {}) {
  const body = { speed: 'normal', notes };
  if (amountPaise) body.amount = amountPaise;
  const r = await call('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, body);
  if (!r.ok) return r;
  return { ok: true, id: r.data.id, status: r.data.status };
}

/** X-Razorpay-Signature = hex(HMAC-SHA256(raw body, webhook secret)). */
export function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret || !signature) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(String(signature).trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
