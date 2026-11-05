// lib/readingSuggestion.js
//
// Live-reading suggestion follow-up. Sent ONCE, followed by the concern-matched
// review images, when the chat has been quiet for
// READING_SUGGESTION_AFTER_LAST_MESSAGE_HOURS (24) - counted from the LAST
// message sent to the person (reading, feedback, offer, payment link, payment
// reminder, agent reply, broadcast - anything), not from the reading (owner,
// 28 Oct). Outbound messages are read from wa_webhook_events (message.created).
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
//   - Waits (does not skip) while the paid flow still owes the person a
//     message: a queued feedback message or a paid answer being prepared.
//   - Only readings sent in the last READING_SUGGESTION_MAX_AGE_DAYS (7) and,
//     when set, after READING_SUGGESTION_START_AT (ISO time) are considered.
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
import { feedbackReplacesSuggestion, paidMessagePending } from './paidFollowup.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const QUIET_MS = () => envNumber('READING_SUGGESTION_AFTER_LAST_MESSAGE_HOURS', 24) * HOUR_MS;
const MAX_AGE_MS = () => envNumber('READING_SUGGESTION_MAX_AGE_DAYS', 7) * DAY_MS;
// A reading with no delivered receipt this long after it was sent is given up on.
const UNDELIVERED_GIVE_UP_MS = 48 * HOUR_MS;

/**
 * Whether the follow-up should go out at `now`, given when the last message was
 * sent to the chat. Pure, so the timing rule can be checked without a database.
 * @returns {'due'|'not_yet'}
 */
export function suggestionTiming(lastMessageAt, now = new Date(), quietMs = QUIET_MS()) {
  const last = lastMessageAt ? new Date(lastMessageAt).getTime() : 0;
  return now.getTime() - last >= quietMs ? 'due' : 'not_yet';
}

/**
 * When the last message was sent TO this phone (any sender except the person
 * themselves). Inbound messages are recorded as user_message_duplicate_topic_ignored;
 * a row still 'processing' has no result yet and counts as outbound, which only
 * ever delays the follow-up.
 */
export async function lastOutboundAt(phone) {
  const tail = last10(phone);
  if (!tail) return null;
  const { data, error } = await db()
    .from('wa_webhook_events')
    .select('created_at')
    .eq('topic', 'message.created')
    .eq('phone_tail', tail)
    .or('result.is.null,result->>action.neq.user_message_duplicate_topic_ignored')
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('reading_suggestion_last_message_failed: ' + error.message);
  return data && data[0] ? data[0].created_at : null;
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

/**
 * The concern-matched review images, sent right after the suggestion (owner,
 * 28 Oct). Claimed once per lead through star_matches.reviews_sent, the same
 * flag the button-reply path checks, so a later "Yes, please" tap never sends
 * them again. Best-effort: never throws.
 */
async function sendReviewsWithSuggestion(lead) {
  if (!process.env.AISENSY_CAMPAIGN_NAME_REVIEWS || lead.star_matches?.reviews_sent) return;
  try {
    const { data: claimed } = await db()
      .from('leads')
      .update({ star_matches: { ...(lead.star_matches || {}), reviews_sent: true, reviews_trigger: 'with_suggestion' } })
      .eq('session_id', lead.session_id)
      .is('star_matches->>reviews_sent', null)
      .select('session_id');
    if (!claimed || !claimed.length) return;
    const rev = await sendReviewImages({
      phone: lead.phone,
      name: lead.full_name,
      concern: lead.star_matches?.selected_concern || '',
      question: lead.question || '',
    }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
    if (!rev.ok && rev.skipped !== 'no_images_for_concern') {
      // Nothing went out: release the claim so a button tap can still send them.
      await db().from('leads').update({ star_matches: { ...(lead.star_matches || {}) } }).eq('session_id', lead.session_id);
    }
    await insertEvent(lead.session_id, rev.ok ? 'suggestion_reviews_sent' : 'suggestion_reviews_not_sent', 0, {
      bucket: rev.bucket || null, sent: rev.sent || 0, error: rev.error || rev.skipped || null,
    }).catch(() => {});
  } catch (err) {
    console.warn(`[suggestion] reviews failed dest=${maskPhone(lead.phone)} err=${err?.message || err}`);
  }
}

async function skip(lead, reason, counters) {
  if (await markProcessed(lead.session_id)) {
    await insertEvent(lead.session_id, 'reading_suggestion_skipped', 0, { reason }).catch(() => {});
  }
  counters.skipped++;
}

/**
 * Sends the follow-up to leads whose chat has had no outgoing message for 24
 * hours. Atomic per-lead claim on reading_suggestion_at prevents double sends
 * across overlapping cron runs. Best-effort: never throws.
 *
 * @param {{limit?:number, reason?:string, deadline?:number}} options
 *   deadline - epoch ms after which no new send is started.
 */
export async function sendDueReadingSuggestions({ limit = 20, reason = 'cron', deadline = Infinity } = {}) {
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_READING_SUGGESTION;
  if (!campaign) return { ok: true, due: 0, sent: 0, skipped: 0 };
  if (isQuietHours()) return { ok: true, due: 0, sent: 0, skipped: 0, quiet: true };

  const counters = { due: 0, sent: 0, skipped: 0, failed: 0, waiting: 0 };
  try {
    const now = new Date();
    const startAt = Date.parse(process.env.READING_SUGGESTION_START_AT || '');
    const oldestMs = Math.max(now.getTime() - MAX_AGE_MS(), Number.isFinite(startAt) ? startAt : 0);
    // The reading is itself a message, so nothing sent less than 24h ago can be due.
    const newest = new Date(now.getTime() - QUIET_MS()).toISOString();

    // Every eligibility filter is in the query, and every lead that can never
    // become due is marked processed, so waiting leads cannot starve new ones.
    const { data: leads, error: leadsError } = await db()
      .from('leads')
      .select('session_id, phone, full_name, whatsapp_msg_id, question, star_matches, reading_send_at')
      .eq('reading_status', 'sent')
      .eq('whatsapp_sent', true)
      .is('reading_suggestion_at', null)
      .gte('reading_send_at', new Date(oldestMs).toISOString())
      .lte('reading_send_at', newest)
      .order('reading_send_at', { ascending: true })
      .limit(300);
    if (leadsError) throw new Error('reading_suggestion_leads_failed: ' + leadsError.message);
    if (!leads || !leads.length) return { ok: true, ...counters };

    const { data: events, error: eventsError } = await db()
      .from('chat_events')
      .select('session_id')
      .eq('event_name', 'whatsapp_reading_delivered')
      .in('session_id', leads.map((lead) => lead.session_id));
    if (eventsError) throw new Error('reading_suggestion_events_failed: ' + eventsError.message);
    const delivered = new Set((events || []).map((event) => event.session_id));

    const phonesThisRun = new Set();
    for (const lead of leads) {
      if (counters.sent + counters.failed >= limit || Date.now() >= deadline) break;

      if (!delivered.has(lead.session_id)) {
        if (now.getTime() - Date.parse(lead.reading_send_at) >= UNDELIVERED_GIVE_UP_MS) {
          await skip(lead, 'reading_not_delivered', counters);
        }
        continue;
      }
      if (suggestionTiming(await lastOutboundAt(lead.phone), now) === 'not_yet') { counters.waiting++; continue; }
      // Something is still owed in the paid flow; it goes first, this waits.
      if (await paidMessagePending(lead.phone)) { counters.waiting++; continue; }
      counters.due++;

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
        await sendReviewsWithSuggestion(lead);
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
    console.log(`[suggestion:${reason}] due=${counters.due} sent=${counters.sent} skipped=${counters.skipped} failed=${counters.failed} waiting=${counters.waiting}`);
  }
  return { ok: true, ...counters };
}

// ── Review images after a reading_suggestion_v1 button tap ─────────────────
// Review images go out right after the follow-up (sendReviewsWithSuggestion).
// A button tap ("Yes, please" / "Maybe later") sends them only if that did
// not happen; star_matches.reviews_sent keeps it to once per lead.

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
