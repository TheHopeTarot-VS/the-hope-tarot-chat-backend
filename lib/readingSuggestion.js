// lib/readingSuggestion.js
//
// Live-reading suggestion follow-up. After the reading (and its review images)
// has been delivered, wait 1-2 hours and send reading_suggestion_v1 ONCE:
//   "Hi {{1}} ... Kya aap Tarot Expert se baat karna chahenge?"
//   [Yes, please] [Maybe later]
// {{1}} = the person's first name, or 'Dear' when no usable name is known.
//
// GATING: no-op unless AISENSY_CAMPAIGN_NAME_READING_SUGGESTION is set.
// SCHEMA: requires leads.reading_suggestion_at (additive, nullable):
//   ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS reading_suggestion_at timestamptz;
// The column records that the follow-up was PROCESSED (sent, skipped or
// failed); chat_events records which outcome happened.
//
// Safety rules:
//   - Exactly one attempt per lead and per phone. A failed send is NOT retried,
//     so a permanently undeliverable number can never loop.
//   - Sent to chats with the bot AND to chats AiSensy has assigned to an agent
//     ('intervened' - usually an automatic assignment right after the reading).
//     Never sent once an agent has CLOSED the chat.
//   - Never sent in quiet hours; a follow-up that falls due at night goes out
//     after quiet hours end.
//   - Never sent when the reading itself was reported undeliverable.
//   - Tapping "Yes, please" / "Maybe later" is a non-question reply, which the
//     inbound handler ignores for a lead that already got its reading, so the
//     team picks the conversation up in the AiSensy inbox.

import { db, insertEvent } from './supabase.js';
import { sendWhatsAppTemplate, readingRecipientName } from './aisensy.js';
import { isQuietHours } from './quietHours.js';
import { getDirectSessionStrict } from './waDirect.js';
import { last10, maskPhone } from './phone.js';
import { sendReviewImages } from './reviewImages.js';
import { isMarketingOptedOut, optOutEnforced } from './funnelSignals.js';
import { feedbackReplacesSuggestion } from './paidFollowup.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Delay window after the reading. Each lead gets a stable delay inside it, so
// the follow-ups spread out instead of arriving exactly N minutes later.
function delayWindow() {
  const min = envNumber('READING_SUGGESTION_MIN_DELAY_MINUTES', 60);
  const max = Math.max(min, envNumber('READING_SUGGESTION_MAX_DELAY_MINUTES', 120));
  return { min, max };
}

// A follow-up that is due during the day is sent within this many hours of the
// reading; otherwise it is stale and skipped (for example after an outage).
// One that fell due during quiet hours may wait for the morning, up to the
// overnight limit.
const DAY_MAX_AGE_MS = () => envNumber('READING_SUGGESTION_MAX_AGE_HOURS', 4) * HOUR_MS;
const NIGHT_MAX_AGE_MS = () => envNumber('READING_SUGGESTION_OVERNIGHT_MAX_AGE_HOURS', 12) * HOUR_MS;

/** Stable per-lead delay in minutes inside [min, max]. */
export function suggestionDelayMinutes(sessionId, { min, max } = delayWindow()) {
  let hash = 0;
  for (const ch of String(sessionId || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return min + (hash % (max - min + 1));
}

/**
 * Whether a follow-up for a reading delivered at `deliveredAt` should go out
 * at `now`. Pure, so the timing rules can be checked without a database.
 * @returns {'due'|'not_yet'|'stale'}
 */
export function suggestionTiming(sessionId, deliveredAt, now = new Date()) {
  const delivered = new Date(deliveredAt).getTime();
  const dueAt = delivered + suggestionDelayMinutes(sessionId) * MINUTE_MS;
  if (now.getTime() < dueAt) return 'not_yet';
  const age = now.getTime() - delivered;
  const maxAge = isQuietHours(new Date(dueAt)) ? NIGHT_MAX_AGE_MS() : DAY_MAX_AGE_MS();
  return age <= maxAge ? 'due' : 'stale';
}

/** {{1}}: first name with a capital first letter, or 'Dear'. */
export function suggestionName(fullName) {
  const name = readingRecipientName(fullName);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

async function markProcessed(sessionId) {
  const { data, error } = await db()
    .from('leads')
    .update({ reading_suggestion_at: new Date().toISOString() })
    .eq('session_id', sessionId)
    .is('reading_suggestion_at', null)
    .select('session_id');
  if (error) throw new Error('reading_suggestion_claim_failed: ' + error.message);
  return Boolean(data && data.length);
}

async function phoneAlreadyHandled(phone, sessionId) {
  const tail = last10(phone);
  if (!tail) return true;
  const { data, error } = await db()
    .from('leads')
    .select('session_id')
    .like('phone', `%${tail}`)
    .neq('session_id', sessionId)
    .not('reading_suggestion_at', 'is', null)
    .limit(1);
  if (error) throw new Error('reading_suggestion_phone_check_failed: ' + error.message);
  return Boolean(data && data.length);
}

async function readingReportedUndeliverable(lead) {
  if (!lead.whatsapp_msg_id) return false;
  const { data, error } = await db()
    .from('chat_events')
    .select('id')
    .eq('session_id', lead.session_id)
    .eq('event_name', 'whatsapp_status_failed')
    .eq('meta->>msg_id', lead.whatsapp_msg_id)
    .limit(1);
  if (error) throw new Error('reading_suggestion_status_check_failed: ' + error.message);
  return Boolean(data && data.length);
}

// Unlike readings, this follow-up is meant for the team's sales conversation,
// so an assigned ('intervened') chat is still eligible. Only a chat an agent
// has closed - or any other non-open state - is left alone.
const SUGGESTION_CHAT_STATES = new Set(['bot', 'intervened']);

export function suggestionChatAllowed(session) {
  return !session || !session.chat_state || SUGGESTION_CHAT_STATES.has(session.chat_state);
}

async function automationAllowed(phone) {
  return suggestionChatAllowed(await getDirectSessionStrict(phone));
}

async function skip(lead, reason, counters) {
  if (await markProcessed(lead.session_id)) {
    await insertEvent(lead.session_id, 'reading_suggestion_skipped', 0, { reason }).catch(() => {});
  }
  counters.skipped++;
}

/**
 * Sends the follow-up to leads whose reading was delivered 1-2 hours ago.
 * Atomic per-lead claim on reading_suggestion_at prevents double sends across
 * overlapping cron runs. Best-effort: never throws.
 *
 * @param {{limit?:number, reason?:string, deadline?:number}} options
 *   deadline - epoch ms after which no new send is started.
 */
export async function sendDueReadingSuggestions({ limit = 20, reason = 'cron', deadline = Infinity } = {}) {
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_READING_SUGGESTION;
  if (!campaign) return { ok: true, due: 0, sent: 0, skipped: 0 };
  if (isQuietHours()) return { ok: true, due: 0, sent: 0, skipped: 0, quiet: true };

  const counters = { due: 0, sent: 0, skipped: 0, failed: 0 };
  try {
    const { min } = delayWindow();
    const now = new Date();
    const newest = new Date(now.getTime() - min * MINUTE_MS).toISOString();
    const oldest = new Date(now.getTime() - NIGHT_MAX_AGE_MS()).toISOString();

    const { data: events, error: eventsError } = await db()
      .from('chat_events')
      .select('session_id, created_at')
      .eq('event_name', 'whatsapp_reading_delivered')
      .gte('created_at', oldest)
      .lte('created_at', newest)
      .order('created_at', { ascending: true })
      .limit(500);
    if (eventsError) throw new Error('reading_suggestion_events_failed: ' + eventsError.message);

    // First delivery per lead decides its timing.
    const deliveredAt = new Map();
    for (const event of events || []) {
      if (event.session_id && !deliveredAt.has(event.session_id)) {
        deliveredAt.set(event.session_id, event.created_at);
      }
    }
    if (!deliveredAt.size) return { ok: true, ...counters };

    const { data: leads, error: leadsError } = await db()
      .from('leads')
      .select('session_id, phone, full_name, whatsapp_msg_id')
      .in('session_id', [...deliveredAt.keys()])
      .eq('reading_status', 'sent')
      .eq('whatsapp_sent', true)
      .is('reading_suggestion_at', null);
    if (leadsError) throw new Error('reading_suggestion_leads_failed: ' + leadsError.message);

    const phonesThisRun = new Set();
    const ordered = (leads || []).sort(
      (a, b) => new Date(deliveredAt.get(a.session_id)) - new Date(deliveredAt.get(b.session_id))
    );

    for (const lead of ordered) {
      if (counters.sent + counters.failed >= limit || Date.now() >= deadline) break;

      const timing = suggestionTiming(lead.session_id, deliveredAt.get(lead.session_id), now);
      if (timing === 'not_yet') continue;
      counters.due++;
      if (timing === 'stale') { await skip(lead, 'stale', counters); continue; }

      const tail = last10(lead.phone);
      if (!tail || phonesThisRun.has(tail)) { await skip(lead, 'duplicate_phone', counters); continue; }
      phonesThisRun.add(tail);
      if (await phoneAlreadyHandled(lead.phone, lead.session_id)) {
        await skip(lead, 'duplicate_phone', counters); continue;
      }
      if (!(await automationAllowed(lead.phone))) { await skip(lead, 'chat_closed', counters); continue; }
      if (await readingReportedUndeliverable(lead)) { await skip(lead, 'reading_undelivered', counters); continue; }
      if (optOutEnforced() && (await isMarketingOptedOut(lead.phone))) { await skip(lead, 'opted_out', counters); continue; }
      if (feedbackReplacesSuggestion(lead.phone)) { await skip(lead, 'feedback_flow', counters); continue; }

      if (!(await markProcessed(lead.session_id))) { counters.skipped++; continue; }

      let result;
      try {
        result = await sendWhatsAppTemplate({
          phone: lead.phone,
          name: lead.full_name,
          campaign,
          params: [suggestionName(lead.full_name)],
          tags: [],
          attributes: {},
          beforeSend: () => automationAllowed(lead.phone),
        });
      } catch (err) {
        result = { ok: false, error: err?.message || String(err) };
      }

      if (result.ok) {
        counters.sent++;
        await insertEvent(lead.session_id, 'reading_suggestion_sent', 0, {
          campaign, msg_id: result.msgId || null, dest: result.dest || null,
        }).catch(() => {});
      } else if (result.error === 'send_cancelled_by_guard') {
        counters.skipped++;
        await insertEvent(lead.session_id, 'reading_suggestion_skipped', 0, { reason: 'chat_closed' }).catch(() => {});
      } else {
        // One attempt only: a failed follow-up is recorded, not retried.
        counters.failed++;
        await insertEvent(lead.session_id, 'reading_suggestion_failed', 0, {
          campaign, error: result.error || null, dest: result.dest || null,
        }).catch(() => {});
        console.warn(`[suggestion:${reason}] send failed dest=${maskPhone(lead.phone)} err=${result.error || ''}`);
      }
    }
  } catch (err) {
    // A missing column (schema not yet applied) shows up here: log and no-op.
    console.error(`[suggestion:${reason}] ${err?.message || err}`);
    return { ok: false, error: 'reading_suggestion_failed', ...counters };
  }

  if (counters.due) {
    console.log(`[suggestion:${reason}] due=${counters.due} sent=${counters.sent} skipped=${counters.skipped} failed=${counters.failed}`);
  }
  return { ok: true, ...counters };
}

// ── Review images after a reading_suggestion_v1 button tap ─────────────────
// Review images are no longer sent with the reading. They go out once, when
// the person taps "Yes, please" or "Maybe later" on the follow-up.

const SUGGESTION_BUTTON_RE = /^\s*(?:yes[\s,.!-]*please|maybe[\s,.!-]*later)\s*[.!]*\s*$/i;

/** True for the two reading_suggestion_v1 button labels (or the same words typed). */
export function isSuggestionButtonReply(text) {
  return SUGGESTION_BUTTON_RE.test(String(text || ''));
}

/**
 * Sends the concern-matched review images once per lead, after a button tap on
 * reading_suggestion_v1. Returns { handled:false } when this phone never got
 * the follow-up, so the caller continues with its normal flow.
 */
export async function sendReviewsAfterSuggestionReply({ phone, text }) {
  const tail = last10(phone);
  if (!tail) return { handled: false };

  const { data: leads, error } = await db()
    .from('leads')
    .select('session_id, phone, full_name, question, star_matches, reading_status')
    .like('phone', `%${tail}`)
    .not('reading_suggestion_at', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('suggestion_reply_lead_lookup_failed: ' + error.message);
  const lead = leads && leads[0];
  if (!lead) return { handled: false };

  const { data: sentEvents } = await db()
    .from('chat_events')
    .select('id')
    .eq('session_id', lead.session_id)
    .eq('event_name', 'reading_suggestion_sent')
    .limit(1);
  if (!sentEvents || !sentEvents.length) return { handled: false };

  if (lead.star_matches && lead.star_matches.reviews_sent) {
    return { handled: true, action: 'suggestion_reply_reviews_already_sent' };
  }
  if (!suggestionChatAllowed(await getDirectSessionStrict(phone))) {
    return { handled: true, action: 'suggestion_reply_chat_closed' };
  }

  // Atomic claim so a double tap or a repeated webhook sends the images once.
  const claimedMatches = { ...(lead.star_matches || {}), reviews_sent: true, reviews_trigger: 'suggestion_button' };
  const { data: claimed, error: claimError } = await db()
    .from('leads')
    .update({ star_matches: claimedMatches })
    .eq('session_id', lead.session_id)
    .is('star_matches->>reviews_sent', null)
    .select('session_id');
  if (claimError) throw new Error('suggestion_reply_claim_failed: ' + claimError.message);
  if (!claimed || !claimed.length) return { handled: true, action: 'suggestion_reply_reviews_already_sent' };

  const rev = await sendReviewImages({
    phone: lead.phone,
    name: lead.full_name,
    concern: lead.star_matches?.selected_concern || '',
    question: lead.question || '',
  }).catch((err) => ({ ok: false, error: err?.message || String(err) }));

  if (rev.skipped === 'no_images_for_concern') {
    // No reviews exist for this concern: keep the claim so later taps stay quiet.
    await insertEvent(lead.session_id, 'suggestion_reply_no_matching_reviews', 0, {
      button: String(text || '').trim().slice(0, 40), bucket: rev.bucket || null,
    }).catch(() => {});
    return { handled: true, action: 'suggestion_reply_no_matching_reviews' };
  }
  if (!rev.ok) {
    // Nothing went out: release the claim so the next tap can try again.
    await db().from('leads')
      .update({ star_matches: { ...(lead.star_matches || {}) } })
      .eq('session_id', lead.session_id)
      .catch(() => {});
  }
  await insertEvent(lead.session_id, rev.ok ? 'suggestion_reply_reviews_sent' : 'suggestion_reply_reviews_failed', 0, {
    button: String(text || '').trim().slice(0, 40),
    bucket: rev.bucket || null,
    sent: rev.sent || 0,
    error: rev.error || rev.skipped || null,
  }).catch(() => {});
  return { handled: true, action: rev.ok ? 'suggestion_reply_reviews_sent' : 'suggestion_reply_reviews_failed' };
}
