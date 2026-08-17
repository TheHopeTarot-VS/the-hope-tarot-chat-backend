/**
 * POST /api/whatsapp-incoming
 *
 * AiSensy incoming-message webhook. When the visitor sends their pre-filled
 * wa.me message to the business number, AiSensy POSTs it here and we reply with
 * the thank-you (thank_you_reply_v1), carrying the queue number they saw on the
 * web thank-you screen. This is what makes the thank-you land AFTER their
 * message instead of before it (the backend has no other signal that the
 * visitor's message has actually arrived).
 *
 * SETUP (AiSensy dashboard → Manage → Webhooks / Inbox settings):
 *   Point the incoming-message webhook at:
 *     https://api.thehopetarot.in/api/whatsapp-incoming?token=<WHATSAPP_INBOUND_SECRET>
 *   and set WHATSAPP_INBOUND_SECRET in Vercel to the same value.
 *
 * Auth: shared secret via ?token= (or the x-webhook-secret header). Fail closed.
 * Every known/expected path answers HTTP 200 so AiSensy does not retry-storm;
 * only a bad/missing secret returns 401.
 *
 * The exact JSON shape AiSensy posts is provider-specific, so the phone is
 * pulled from several likely fields and the raw body is logged (truncated) —
 * check the Vercel logs for `[wa-incoming] raw=` after the first real delivery
 * and tighten extractPhone() if needed.
 */

import { db, updateLead, insertEvent } from '../lib/supabase.js';
import { readJson, json } from '../lib/http.js';
import { sendThankYouTemplate } from '../lib/aisensy.js';
import { digitsOnly, last10, maskPhone } from '../lib/phone.js';
import { isQuietHours } from '../lib/quietHours.js';
import { runAfterResponse } from '../lib/background.js';
import { handleDirectContact, isWebsiteRedirect } from '../lib/waDirect.js';

/** Pulls the sender's phone number from whatever shape AiSensy posts. */
function extractPhone(body) {
  if (!body || typeof body !== 'object') return null;
  const d = body.data || {};
  const c = body.contact || d.contact || {};
  const m = body.message || d.message || {};
  const candidates = [
    body.mobile, body.waNumber, body.wa_number, body.sender, body.from, body.phone, body.contact_number, body.source,
    d.mobile, d.waNumber, d.wa_number, d.sender, d.from, d.phone, d.source,
    c.mobile, c.phone, c.waNumber, c.number,
    m.from, m.sender,
  ];
  for (const cand of candidates) {
    if (cand && digitsOnly(cand).length >= 10) return String(cand);
  }
  return null;
}

/** Pulls the message text from whatever shape AiSensy posts. */
function extractText(body) {
  if (!body || typeof body !== 'object') return '';
  const d = body.data || {};
  const rawM = body.message || d.message || d.messages || {};
  const m = Array.isArray(rawM) ? (rawM[0] || {}) : rawM;
  const candidates = [
    body.text, body.messageText, body.message_text, body.body, body.caption,
    typeof body.message === 'string' ? body.message : null,
    typeof m === 'string' ? m : null,
    m.text, m.body, m.caption,
    m.text && typeof m.text === 'object' ? m.text.body : null, // WhatsApp Cloud {text:{body}}
    d.text, d.body,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

async function legacyHandler(req, res) {
  // A setup/health ping (or AiSensy's URL verification) — acknowledge, no work.
  if (req.method === 'GET') return json(res, 200, { ok: true, service: 'whatsapp-incoming' });
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });

  // ── Auth (fail closed) ──────────────────────────────────────────────────────
  const secret = process.env.WHATSAPP_INBOUND_SECRET;
  const provided = (req.query && req.query.token) || req.headers['x-webhook-secret'] || '';
  if (!secret || provided !== secret) return json(res, 401, { error: 'unauthorized' });

  let body;
  try { body = await readJson(req); } catch { body = null; }
  console.log('[wa-incoming] raw=' + JSON.stringify(body || {}).slice(0, 700));

  const phone = extractPhone(body);
  if (!phone) return json(res, 200, { ok: true, action: 'no_phone' });
  const text = extractText(body);

  const tail = last10(phone);
  if (!tail) return json(res, 200, { ok: true, action: 'bad_phone' });

  // The MOST RECENT lead for this number. (findLeadByPhone returns the oldest
  // row and too few fields, so query directly here for star_matches + name.)
  let lead = null;
  try {
    const { data } = await db()
      .from('leads')
      .select('session_id, full_name, phone, star_rating, star_matches, reading_send_at, whatsapp_sent, created_at')
      .like('phone', `%${tail}`)
      .order('created_at', { ascending: false })
      .limit(1);
    lead = (data && data[0]) || null;
  } catch (e) {
    console.error('[wa-incoming] lead lookup failed:', e && e.message);
    return json(res, 200, { ok: true, action: 'lookup_error' });
  }
  if (!lead) {
    // ── DIRECT-CONTACT ENTRY POINT ──────────────────────────────────────────
    // No website lead for this number → someone messaging the business WhatsApp
    // directly. AiSensy's native Welcome Message already handled their first
    // "share your details" prompt; when their details arrive we parse them and
    // reply with the SAME thank-you + reading pipeline the website uses. The
    // website's own wa.me redirect message is explicitly NOT a direct contact
    // (its lead is created by api/chat.js and handled above).
    if (isWebsiteRedirect(text)) {
      console.log('[wa-incoming] website redirect, no lead yet — ignoring in direct path ' + maskPhone(phone));
      return json(res, 200, { ok: true, action: 'website_redirect_ignored' });
    }
    // Ack AiSensy immediately (avoid webhook retry-storm); the LLM parse +
    // reading pipeline run in the background.
    json(res, 200, { ok: true, action: 'direct_processing' });
    await runAfterResponse(
      () => handleDirectContact({ phone, text })
        .then((r) => console.log('[wa-incoming] DIRECT ' + JSON.stringify(r)))
        .catch((e) => console.error('[wa-incoming] DIRECT_ERROR ' + ((e && e.message) || e))),
      `wa-direct:${tail}`
    );
    return;
  }

  // Dedup: exactly one thank-you per lead, even if the visitor sends several
  // messages (or AiSensy delivers the webhook twice). The flag is the single
  // source of truth — set here on a day send, or by the dispatcher on a morning
  // (deferred) send.
  if (lead.star_matches && lead.star_matches.thank_you_sent) {
    return json(res, 200, { ok: true, action: 'already_sent' });
  }

  // No reading is scheduled for this lead — e.g. a safety-blocked question (which
  // must NEVER receive a "Dr. Sneha will answer" message), or the brief race
  // before background scheduling runs. Blocked leads get no thank-you; a genuine
  // lead caught in the race is picked up by the dispatcher fallback moments later.
  if (!lead.reading_send_at) {
    return json(res, 200, { ok: true, action: 'no_reading_scheduled' });
  }

  // Reading already delivered → this is a re-engagement / repeat submitter, not a
  // fresh question. The duplicate submit already received the "already asked"
  // notice from api/chat.js, so send nothing more here (no thank-you, no reading).
  if (lead.whatsapp_sent) {
    return json(res, 200, { ok: true, action: 'reading_already_delivered' });
  }

  const queueNo = (lead.star_matches && lead.star_matches.queue_number) || null;

  // QUIET HOURS — if this lead's reading is being held for the morning, hold the
  // thank-you too so NOTHING goes out overnight. The dispatcher sends it just
  // before the reading at ~8 AM IST. "Held" = the reading is due well beyond the
  // normal 15–30 min window, or we are simply inside quiet hours right now.
  const readingHeld =
    (lead.reading_send_at && new Date(lead.reading_send_at).getTime() - Date.now() > 45 * 60 * 1000) ||
    isQuietHours();
  if (readingHeld) {
    await insertEvent(lead.session_id, 'thank_you_deferred', 0, { queue_no: queueNo, reading_send_at: lead.reading_send_at || null }).catch(() => {});
    console.log('[wa-incoming] DEFERRED session=' + lead.session_id + ' (quiet hours) — dispatcher sends the thank-you in the morning');
    return json(res, 200, { ok: true, action: 'deferred' });
  }

  const waRes = await sendThankYouTemplate({
    phone,
    name: lead.full_name,
    queueNo,
    starRating: lead.star_rating,
  });
  if (waRes.ok) {
    await updateLead(lead.session_id, { star_matches: { ...(lead.star_matches || {}), thank_you_sent: true } });
  }
  await insertEvent(
    lead.session_id,
    waRes.ok ? 'thank_you_sent' : 'thank_you_failed',
    0,
    { error: waRes.error || null, dest: waRes.dest || null, msg_id: waRes.msgId || null, queue_no: queueNo, via: 'incoming_webhook' }
  ).catch(() => {});
  console.log('[wa-incoming] THANK_YOU session=' + lead.session_id + ' ok=' + waRes.ok + ' queue=' + (queueNo || '-') + ' dest=' + (waRes.dest || '-') + ' err=' + (waRes.error || 'none'));

  return json(res, 200, { ok: true, action: waRes.ok ? 'sent' : 'failed' });
}

// The active implementation is isolated in lib so its protocol parsing and
// security logic can be tested independently from the Vercel route wrapper.
// Keep this configuration declared on the entry file so Vercel preserves the
// original request bytes required for AiSensy's HMAC signature verification.
import whatsappIncomingHandler from '../lib/whatsappIncomingHandler.js';

export const config = { api: { bodyParser: false } };
export default whatsappIncomingHandler;
