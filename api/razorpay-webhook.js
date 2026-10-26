/**
 * POST /api/razorpay-webhook
 *
 * Razorpay events for PAID FOLLOW-UP QUESTIONS only (reference/PAID_FOLLOWUP_WORKFLOW.md).
 * This is a separate webhook from the reports site's; configure it in the
 * Razorpay dashboard with its own secret and only these events:
 *   payment_link.paid, payment_link.expired, payment_link.cancelled,
 *   refund.processed, refund.failed
 *
 * Auth: X-Razorpay-Signature = hex(HMAC-SHA256(raw body, RAZORPAY_WEBHOOK_SECRET)).
 * Fail closed: no secret configured -> 503; bad signature -> 401.
 * Idempotent: each x-razorpay-event-id is stored once in payment_events.
 * Answers 200 for anything verified (even unmatched) so Razorpay does not
 * retry-storm; 5xx only for transient database errors, which Razorpay retries.
 */

import { verifyWebhookSignature } from '../lib/razorpay.js';
import { applyRazorpayEvent, deliverPaidOrder } from '../lib/paidFollowup.js';
import { runAfterResponse } from '../lib/background.js';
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
  // Test/local compatibility.
  const supplied = req.body;
  if (Buffer.isBuffer(supplied)) return supplied;
  if (typeof supplied === 'string') return Buffer.from(supplied, 'utf8');
  throw new Error('empty_body');
}

function header(req, name) {
  const v = req.headers && req.headers[name];
  return String(Array.isArray(v) ? v[0] || '' : v || '').trim();
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return json(res, 503, { error: 'not_configured' });

  let raw;
  try {
    raw = await readRaw(req);
  } catch (err) {
    return json(res, err.message === 'payload_too_large' ? 413 : 400, { error: err.message });
  }

  if (!verifyWebhookSignature(raw, header(req, 'x-razorpay-signature'), secret)) {
    console.error('[razorpay-webhook] signature mismatch');
    return json(res, 401, { error: 'unauthorized' });
  }

  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    return json(res, 400, { error: 'invalid_json' });
  }

  let outcome;
  try {
    outcome = await applyRazorpayEvent(event, header(req, 'x-razorpay-event-id'));
  } catch (err) {
    console.error(`[razorpay-webhook] event=${event?.event || '-'} error=${err?.message || err}`);
    return json(res, 503, { error: 'retry' });
  }

  console.log(`[razorpay-webhook] event=${event?.event || '-'} result=${outcome.result}`);
  json(res, 200, { ok: true, result: outcome.result });

  // Write and send the answer after acknowledging Razorpay. The cron is the
  // fallback if this background task does not finish.
  if (outcome.deliverOrderId) {
    await runAfterResponse(
      () => deliverPaidOrder(outcome.deliverOrderId, { label: 'paid:webhook' }),
      `paid:deliver:${outcome.deliverOrderId}`,
    );
  }
}
