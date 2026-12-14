/**
 * POST /api/report-webhook
 *
 * Razorpay webhook for REPORT payments only (separate from the follow-up-question
 * webhook in api/razorpay-webhook.js). In the Razorpay dashboard add a webhook to
 *   https://<your-api-domain>/api/report-webhook
 * with events  payment.captured  and  order.paid, and put its secret in
 * RAZORPAY_REPORT_WEBHOOK_SECRET.
 *
 * It only matters when a buyer pays and closes the tab before the browser
 * confirms: the webhook still marks the order paid and delivery proceeds.
 *
 * Fail closed: no secret -> 503, bad signature -> 401. Safe to receive twice.
 */

import { verifyWebhookSignature } from '../lib/razorpay.js';
import { markPaidByRazorpayOrder } from '../lib/reportOrders.js';
import { json } from '../lib/http.js';

export const config = { api: { bodyParser: false } };

const MAX_BYTES = 1024 * 1024;

async function readRaw(req) {
  if (typeof req[Symbol.asyncIterator] === 'function' && !req.readableEnded) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += b.length;
      if (size > MAX_BYTES) throw new Error('payload_too_large');
      chunks.push(b);
    }
    if (chunks.length) return Buffer.concat(chunks);
  }
  const supplied = req.body;
  if (Buffer.isBuffer(supplied)) return supplied;
  if (typeof supplied === 'string') return Buffer.from(supplied, 'utf8');
  throw new Error('empty_body');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
  const secret = process.env.RAZORPAY_REPORT_WEBHOOK_SECRET;
  if (!secret) return json(res, 503, { error: 'not_configured' });

  let raw;
  try {
    raw = await readRaw(req);
  } catch (err) {
    return json(res, err.message === 'payload_too_large' ? 413 : 400, { error: err.message });
  }
  const signature = String(req.headers['x-razorpay-signature'] || '').trim();
  if (!verifyWebhookSignature(raw, signature, secret)) return json(res, 401, { error: 'bad_signature' });

  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: 'invalid_json' }); }

  const name = String(event?.event || '');
  if (name !== 'payment.captured' && name !== 'order.paid') return json(res, 200, { ok: true, ignored: name });

  const payment = event?.payload?.payment?.entity || {};
  const orderEntity = event?.payload?.order?.entity || {};
  const razorpayOrderId = payment.order_id || orderEntity.id;
  const paymentId = payment.id;
  if (!razorpayOrderId || !paymentId) return json(res, 200, { ok: true, ignored: 'missing_ids' });

  try {
    const r = await markPaidByRazorpayOrder(razorpayOrderId, paymentId, payment.amount);
    return json(res, 200, { ok: true, matched: r.matched });
  } catch (err) {
    console.error(`[report-webhook] error=${err?.message || err}`);
    return json(res, 500, { error: 'temporary_failure' }); // Razorpay retries
  }
}
