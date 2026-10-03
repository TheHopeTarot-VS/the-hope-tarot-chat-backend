/**
 * POST /api/event
 *
 * Records a scoring-relevant interaction (WhatsApp click, booking click,
 * phone tap) and recomputes the lead score. Called via sendBeacon, so it
 * must stay fast, tolerate a missing Origin header, and never block the UI.
 */

import { applyCors, json, readJson, clientKey } from '../lib/http.js';
import { validateEventPayload } from '../lib/validate.js';
import {
  rateLimitOk,
  getSession,
  insertEvent,
  listEventNames,
  updateLead,
} from '../lib/supabase.js';
import { computeScore, pointsForEvent } from '../lib/scoring.js';

const IP_WINDOW_S = 60;
const IP_MAX_HITS = 60;

export default async function handler(req, res) {
  if (!applyCors(req, res)) return json(res, 403, { error: 'Origin not allowed.' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });

  let body;
  try {
    body = await readJson(req);
  } catch {
    return json(res, 413, { error: 'Request too large.' });
  }

  const parsed = validateEventPayload(body);
  if (!parsed.ok) return json(res, 400, { error: parsed.error });

  const { sessionId, event, phone } = parsed.value;

  // Unknown events score nothing — drop them rather than pollute the table.
  const points = pointsForEvent(event);
  if (points === 0) return json(res, 202, { ok: true, ignored: true });

  try {
    const ipKey = await clientKey(req);
    const okIp = await rateLimitOk('e:' + ipKey, IP_WINDOW_S, IP_MAX_HITS);
    if (!okIp) return json(res, 429, { error: 'Too many events.' });

    // Only score events for a session that already exists. A beacon can
    // otherwise arrive before /api/chat has created the row.
    const session = await getSession(sessionId);
    if (!session) return json(res, 202, { ok: true, ignored: true });

    await insertEvent(sessionId, event, points, {});

    const eventNames = await listEventNames(sessionId);
    const tally = {};
    for (const name of eventNames) tally[name] = (tally[name] || 0) + 1;
    tally.message_sent = session.message_count || 0;
    if (session.email || session.phone || phone) tally.contact_provided = 1;
    if ((session.visit_count || 1) > 1) tally.repeat_visitor = 1;

    const { score, status } = computeScore(tally);
    const patch = { lead_score: score, lead_status: status };
    // Backfill the phone if this event carried one the lead row didn't have.
    // The leads schema stores contact as `phone`/`email` and has no consent
    // columns, so only the phone is reconciled here.
    if (phone && session.phone !== phone) {
      patch.phone = phone;
    }
    await updateLead(sessionId, patch);

    return json(res, 200, { ok: true, score, status });
  } catch (err) {
    console.error('[event] failure:', err && err.message ? err.message : 'unknown');
    // Never surface detail to a fire-and-forget beacon.
    return json(res, 500, { error: 'Could not record event.' });
  }
}
