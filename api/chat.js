/**
 * POST /api/chat
 *
 * The only endpoint the storefront talks to for conversation. It holds the
 * LLM key, the system prompt and the Supabase service-role key — none of
 * which ever appear in a response body, not even on error.
 *
 * Performance: Claude/Llama call and session upsert run in parallel.
 * Message inserts and event inserts run in parallel after the reply arrives.
 * Score recomputation waits only for those two parallel batches.
 */

import { applyCors, json, readJson, clientKey } from '../lib/http.js';
import { validateChatPayload } from '../lib/validate.js';
import { askClaude } from '../lib/claude.js';
import {
  rateLimitOk,
  upsertSession,
  getSession,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../lib/supabase.js';
import {
  detectSignals,
  detectServiceInterest,
  extractContact,
  computeScore,
  SCORING,
} from '../lib/scoring.js';

const SESSION_WINDOW_S = 60;
const SESSION_MAX_HITS = 12;
const IP_WINDOW_S = 60;
const IP_MAX_HITS = 30;
const LLM_TIMEOUT_MS = 55000;

/** A safe message for the visitor. Internal detail stays in the logs. */
const SAFE_ERROR = 'Something went wrong on our side. Please try again in a moment.';

export default async function handler(req, res) {
  if (!applyCors(req, res)) return json(res, 403, { error: 'Origin not allowed.' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });

  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    console.error('Error reading JSON:', err);
    return json(res, 413, { error: 'Request too large. ' + String(err) });
  }

  const parsed = validateChatPayload(body);
  if (!parsed.ok) return json(res, 400, { error: parsed.error });

  const { sessionId, message, history, consent, visitCount, context } = parsed.value;

  try {
    // ── Rate limiting: per session + per hashed IP ──────────────────────────
    const [okSession, ipKey] = await Promise.all([
      rateLimitOk('s:' + sessionId, SESSION_WINDOW_S, SESSION_MAX_HITS),
      clientKey(req),
    ]);
    if (!okSession) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    const okIp = await rateLimitOk('i:' + ipKey, IP_WINDOW_S, IP_MAX_HITS);
    if (!okIp) return json(res, 429, { error: 'Too many messages. Please slow down.' });

    // ── LLM call + session upsert run in parallel ───────────────────────────
    // These are completely independent — session upsert only needs sessionId
    // and context, and the LLM only needs the message history.
    const conversation = [...history, { role: 'user', content: message }];

    const [reply] = await Promise.all([
      askClaude(conversation, LLM_TIMEOUT_MS),
      upsertSession(sessionId, context, visitCount),
    ]);

    // ── Read session (needed for contact/consent checks below) ───────────────
    // Only one read per request — we use this result for everything.
    const session = await getSession(sessionId);

    // ── Detect signals from this turn ────────────────────────────────────────
    const signals = detectSignals(message);
    const service = detectServiceInterest(message) || session?.service_interest || null;

    // ── Contact capture (only with consent) ──────────────────────────────────
    const patch = {};
    let leadCaptured = false;

    if (consent) {
      if (!session?.consent_granted) {
        patch.consent_granted = true;
        patch.consent_at = new Date().toISOString();
      }
      const contact = extractContact(message);
      if (contact.email && !session?.contact_email) patch.contact_email = contact.email;
      if (contact.phone && !session?.contact_phone) patch.contact_phone = contact.phone;
      if (contact.name && !session?.contact_name) patch.contact_name = contact.name;
      leadCaptured = Boolean(patch.contact_email || patch.contact_phone);
    }

    // ── Persist transcript + scoring events in parallel ──────────────────────
    // insertMessages and all insertEvent calls are independent writes.
    const eventSignals = signals.filter((s) => s !== 'message_sent');
    await Promise.all([
      insertMessages(sessionId, [
        { role: 'user', content: message },
        { role: 'assistant', content: reply },
      ]),
      ...eventSignals.map((signal) =>
        insertEvent(sessionId, signal, SCORING.points[signal] || 0, {})
      ),
    ]);

    // ── Recompute lead score from the full event history ─────────────────────
    // listEventNames is called AFTER inserts finish (awaited above) so it sees
    // the rows we just wrote — no race condition.
    const messageCount = (session?.message_count || 0) + 1;
    const eventNames = await listEventNames(sessionId);

    const tally = {};
    for (const name of eventNames) tally[name] = (tally[name] || 0) + 1;
    tally.message_sent = messageCount;

    const hasContact =
      Boolean(patch.contact_email || patch.contact_phone) ||
      Boolean(session?.contact_email || session?.contact_phone);
    if (hasContact) tally.contact_provided = 1;
    if (visitCount > 1) tally.repeat_visitor = 1;

    const { score, status } = computeScore(tally);

    patch.message_count = messageCount;
    patch.lead_score = score;
    patch.lead_status = status;
    if (service) patch.service_interest = service;

    await updateLead(sessionId, patch);

    // ── Response — no secrets, no prompt, no internals ───────────────────────
    return json(res, 200, {
      reply,
      score,
      status,
      serviceInterest: service,
      leadCaptured,
      consultationIntent:
        signals.includes('consultation_intent') || signals.includes('booking_intent'),
      // Ask for consent once real intent shows and we don't have it yet.
      askConsent:
        !consent &&
        !session?.consent_granted &&
        (status === 'warm' || status === 'hot'),
    });
  } catch (err) {
    const code = err && err.message ? err.message : 'unknown';
    console.error('[chat] failure:', code);

    if (
      code === 'llm_not_configured' ||
      code === 'nvidia_not_configured' ||
      code === 'claude_not_configured' ||
      code === 'supabase_not_configured'
    ) {
      return json(res, 503, { error: 'The assistant is not available right now.' });
    }
    if (err && err.name === 'AbortError') {
      return json(res, 504, { error: 'That took too long. Please try again.' });
    }
    return json(res, 500, { error: SAFE_ERROR });
  }
}
