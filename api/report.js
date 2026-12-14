/**
 * Paid-report endpoints (one function, so the project stays within Vercel's
 * 12-function Hobby limit). vercel.json rewrites the checkout page's calls:
 *
 *   POST /api/report-order            -> /api/report?route=order
 *   POST /api/payment?action=order    -> /api/report?route=payment&action=order
 *   POST /api/payment?action=verify   -> /api/report?route=payment&action=verify
 *   GET  /api/report?route=tick       -> the delivery cron (Bearer CRON_SECRET)
 *
 * The order/payment routes are called from the storefront, so CORS is checked
 * against ALLOWED_ORIGINS (add https://thehopetarot.org and https://www.thehopetarot.org).
 * Nothing here returns another customer's data: an order is addressed only by
 * its random id, and the id is never listed anywhere.
 */

import { applyCors, json, readJson, clientKey } from '../lib/http.js';
import { rateLimitOk } from '../lib/supabase.js';
import {
  createOrder, createPaymentOrder, verifyPayment, reportsEnabled, runReportTick,
} from '../lib/reportOrders.js';

export default async function handler(req, res) {
  const route = String((req.query && req.query.route) || '');

  // ── Cron tick (server to server, no CORS) ────────────────────────────────
  if (route === 'tick') {
    const secret = process.env.CRON_SECRET;
    if (!secret || (req.headers.authorization || '') !== `Bearer ${secret}`) {
      return json(res, 401, { error: 'unauthorized' });
    }
    const startedAt = Date.now();
    try {
      const result = await runReportTick({ deadline: startedAt + 56_000 });
      return json(res, 200, { ok: true, ...result });
    } catch (err) {
      console.error(`[report:cron] failed: ${err?.message || err}`);
      return json(res, 500, { ok: false, error: 'tick_failed' });
    }
  }

  // ── Storefront calls ─────────────────────────────────────────────────────
  if (!applyCors(req, res)) return json(res, 403, { ok: false, error: 'origin_not_allowed' });
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method_not_allowed' });
  if (!reportsEnabled()) return json(res, 200, { ok: false, fallback: true, error: 'Online ordering is not available right now.' });

  try {
    if (!(await rateLimitOk(`report:${await clientKey(req)}`, 600, 40))) {
      return json(res, 429, { ok: false, error: 'Too many attempts. Please wait a few minutes and try again.' });
    }
    const body = await readJson(req);
    if (!body || typeof body !== 'object') return json(res, 400, { ok: false, error: 'invalid_body' });

    if (route === 'order') {
      const r = await createOrder(body);
      const { status, ...rest } = r;
      return json(res, status, rest);
    }
    if (route === 'payment') {
      const action = String((req.query && req.query.action) || '');
      if (action === 'order') {
        const { status, ...rest } = await createPaymentOrder(body.intake_id);
        return json(res, status, rest);
      }
      if (action === 'verify') {
        const { status, ...rest } = await verifyPayment(body);
        return json(res, status, rest);
      }
    }
    return json(res, 404, { ok: false, error: 'not_found' });
  } catch (err) {
    console.error(`[report] handler_error route=${route} error=${err?.message || err}`);
    return json(res, 500, { ok: false, error: 'Something went wrong. Please try again.' });
  }
}
