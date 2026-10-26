// lib/paidFollowup.js
//
// Paid follow-up question workflow (reference/PAID_FOLLOWUP_WORKFLOW.md):
//   reading READ -> feedback -> offer -> question -> validation ->
//   Razorpay payment link -> verified payment -> three-paragraph answer that
//   builds on the earlier reading -> delivery.
//
// ISOLATION FROM THE LIVE FLOW (non-negotiable):
//   * PAID_FOLLOWUP_ENABLED unset  -> routePaidFollowup() and onReadingRead()
//     return immediately, before any database query. The free reading,
//     already_asked, reminders and suggestion flows behave exactly as before.
//   * PAID_FOLLOWUP_TEST_PHONES set -> only those numbers ever enter the flow.
//   * Any error inside the router is caught and the message falls through to
//     the existing flow unchanged (fail open to today's behaviour).
//   * runPaidFollowupTick() is a no-op unless Razorpay keys are configured, and
//     runs LAST in the cron with its own deadline, so it never delays readings.
//   * Orders that are already PAID are always finished (answer or refund), even
//     after the master switch is turned off.
//
// Every status change is an atomic conditional update, so duplicate webhooks,
// double taps and overlapping cron runs cannot double-charge or double-send.
//
// TEMPLATE CONTRACT (variables in order; each step has an _ENG and _HNG
// campaign, chosen from the language of the person's question):
//   FEEDBACK          {{1}} name             buttons: full / partial satisfied
//   FEEDBACK_YES/NO   (none)                 buttons: Yes|Haan / No|Nahi
//   ASK               (none)
//   PAYMENT           (none)                 URL button /pay/{{1}} = order token
//   REMINDER          {{1}} name             URL button /pay/{{1}} = order token
//   READING           {{1}} name {{2}} question {{3}} cards {{4}} answer
//                     (PAID_FOLLOWUP_READING_LAYOUT=three: {{4}} {{5}} {{6}} paragraphs)
//   PAID              (none)
//   REJECTED          {{1}} name
//   REFUND            {{1}} name {{2}} rupees
//   OFFER (campaign)  {{1}} name {{2}} concern phrase {{3}} suggested question
//   UPSELL            {{1}} name
// PAID_FOLLOWUP_LINK_IN_BODY=true appends the full /pay link as the LAST body
// variable instead of filling a URL button.

import { db, insertEvent, insertMessages } from './supabase.js';
import { sendWhatsAppTemplate, readingRecipientName, waVar, buildCardSummary } from './aisensy.js';
import { last10, maskPhone, normalizePhone } from './phone.js';
import { isQuietHours } from './quietHours.js';
import { drawThreeCards, getDirectSessionStrict, isWebsiteRedirect } from './waDirect.js';
import { isIgnoredIntakeMessage, isUsableQuestion, isBannedReadingQuestion, sanitizeQuestionCandidate } from './intakeQuestion.js';
import { screenQuestion } from './safety.js';
import { detectQuestionLanguage } from './reading.js';
import { createPaymentLink, fetchPaymentLink, cancelPaymentLink, refundPayment, razorpayConfigured } from './razorpay.js';
import { generateFollowUpReading } from './followupReading.js';
import { classifyPaidQuestion } from './paidQuestionClassifier.js';
import { isMarketingOptedOut } from './funnelSignals.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

export const OPEN_STATUSES = ['feedback_due', 'feedback_sent', 'offered', 'awaiting_question', 'collecting', 'awaiting_payment', 'paid', 'generating'];
const BEFORE_PAYMENT = new Set(['feedback_due', 'feedback_sent', 'offered', 'awaiting_question', 'collecting', 'awaiting_payment']);
const FEEDBACK_ENTRY = 'post_reading_feedback';

// ── Configuration ──────────────────────────────────────────────────────────

const env = (name, fallback = '') => String(process.env[name] ?? fallback).trim();
const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const flag = (name, fallback = false) => {
  const v = env(name).toLowerCase();
  return v ? v === 'true' : fallback;
};
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const labels = (name, fallback) => (env(name) || fallback).split('|').map((s) => s.trim()).filter(Boolean);

export function followupEnabled() {
  return flag('PAID_FOLLOWUP_ENABLED');
}

export function config() {
  return {
    pricePaise: Math.round(num('PAID_FOLLOWUP_PRICE_PAISE', 9900)),
    slaMinutes: num('PAID_FOLLOWUP_ANSWER_SLA_MINUTES', 120),
    agentPauseHours: num('PAID_FOLLOWUP_AGENT_PAUSE_HOURS', 6),
    debounceSeconds: num('PAID_FOLLOWUP_DEBOUNCE_SECONDS', 30),
    feedbackDelaySeconds: num('PAID_FOLLOWUP_FEEDBACK_DELAY_SECONDS', 120),
    feedbackInQuietHours: env('PAID_FOLLOWUP_FEEDBACK_QUIET_HOURS', 'send').toLowerCase() !== 'hold',
    linkHours: num('PAID_FOLLOWUP_LINK_HOURS', 24),
    reissueExpiredLinks: flag('PAID_FOLLOWUP_REISSUE_EXPIRED', true),
    reminderMinutes: num('PAID_FOLLOWUP_REMINDER_MINUTES', 30),
    // The paid answer is written right after payment but SENT at a random
    // moment in this window (the payment template promises "within 2 hours").
    deliveryMinMinutes: num('PAID_FOLLOWUP_DELIVERY_MIN_MINUTES', 45),
    deliveryMaxMinutes: num('PAID_FOLLOWUP_DELIVERY_MAX_MINUTES', 105),
    upsellMinutes: num('PAID_FOLLOWUP_UPSELL_MINUTES', 30),
    // After a paid answer is delivered, messages from that person go to a human
    // for this long (complaints, "that was not my question") - never a new sale.
    afterAnswerHours: num('PAID_FOLLOWUP_AFTER_ANSWER_HOURS', 24),
    skipSuggestion: flag('PAID_FOLLOWUP_SKIP_SUGGESTION', false),
    readingLayout: env('PAID_FOLLOWUP_READING_LAYOUT', 'single').toLowerCase() === 'three' ? 'three' : 'single',
    entries: new Set(env('PAID_FOLLOWUP_ENTRIES', 'organic_repeat').split(',').map((s) => s.trim()).filter(Boolean)),
    testPhones: new Set(env('PAID_FOLLOWUP_TEST_PHONES').split(',').map((p) => last10(p)).filter(Boolean)),
    // Button labels, '|' separated. Matching ignores case and punctuation, and a
    // label of 20+ characters also matches its WhatsApp-truncated prefix.
    buttons: {
      full: labels('PAID_FOLLOWUP_FEEDBACK_FULL_BUTTONS', 'Yes, Completely Satisfied|Haan, poori tarah satisfied'),
      partial: labels('PAID_FOLLOWUP_FEEDBACK_PARTIAL_BUTTONS', 'Partially Satisfied|Thoda satisfied hoon'),
      yes: labels('PAID_FOLLOWUP_YES_BUTTONS', 'Yes|Haan|Haan, aur poochna hai'),
      no: labels('PAID_FOLLOWUP_NO_BUTTONS', 'No|Nahi|Abhi nahi'),
      more: labels('PAID_FOLLOWUP_MORE_BUTTONS', 'Ek aur sawaal|One more question'),
    },
    payBaseUrl: env('PAID_FOLLOWUP_PAY_BASE_URL', 'https://api.thehopetarot.in/pay').replace(/\/+$/, ''),
    callbackUrl: env('PAID_FOLLOWUP_CALLBACK_URL'),
    linkInBody: flag('PAID_FOLLOWUP_LINK_IN_BODY'),
    // How the pay link reaches AiSensy for templates with a dynamic URL button:
    //   'button'  - Meta button component only (default)
    //   'param'   - order token appended to templateParams as well (AiSensy
    //               accounts that count the button variable as a template param)
    payParamMode: env('PAID_FOLLOWUP_PAY_PARAM_MODE', 'button').toLowerCase() === 'param' ? 'param' : 'button',
  };
}

/** AiSensy campaign for a step in a language ('eng' | 'hng'), with fallbacks:
 *  STEP_LANG, then STEP, then the other language. '' when not configured. */
export function campaignFor(step, lang = 'hng') {
  const base = `AISENSY_CAMPAIGN_NAME_FOLLOWUP_${step}`;
  const other = lang === 'eng' ? 'HNG' : 'ENG';
  return env(`${base}_${lang.toUpperCase()}`) || env(base) || env(`${base}_${other}`);
}

/** 'eng' for English questions, 'hng' for Hinglish and Hindi. */
export function languageOf(text) {
  return detectQuestionLanguage(text) === 'english' ? 'eng' : 'hng';
}

export function buttonIs(text, list) {
  const t = norm(text);
  if (!t) return false;
  return list.some((label) => {
    const l = norm(label);
    return t === l || (l.length >= 20 && t.length >= 18 && l.startsWith(t));
  });
}

/** True only when the master switch is on and the number passes the allowlist. */
export function phoneInScope(phone, cfg = config()) {
  if (!followupEnabled()) return false;
  const tail = last10(phone);
  if (!tail) return false;
  return cfg.testPhones.size === 0 || cfg.testPhones.has(tail);
}

/** reading_suggestion_v1 stays quiet for numbers handled by the feedback flow. */
export function feedbackReplacesSuggestion(phone) {
  const cfg = config();
  return cfg.skipSuggestion && cfg.entries.has(FEEDBACK_ENTRY) && phoneInScope(phone, cfg);
}

/** Razorpay reference id. Deliberately NOT a bare UUID: the reports site's
 *  webhook only looks at UUID ids, so it ignores these payments immediately. */
export function referenceIdFor(order) {
  return `pq_${String(order.id).replace(/-/g, '')}`.slice(0, 40);
}

export function orderIdFromReference(ref) {
  // Optional _r<n> suffix: a link re-issued by /pay after expiry.
  const m = /^pq_([0-9a-f]{32})(?:_r\d+)?$/i.exec(String(ref || ''));
  if (!m) return null;
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const rupees = (paise) => String(Math.round(Number(paise) / 100));
const PAID_CLAIM_RE = /^\s*(?:paid|payment\s*(?:done|kar\s*diya|ho\s*gaya|hogaya|kiya|kr\s*diya)|done|ho\s*gaya|kar\s*diya|maine\s*pay\s*kar\s*diya|pay\s*kar\s*diya)\b/i;
const OPT_OUT_RE = /^\s*(?:stop|unsubscribe|band\s*karo|bnd\s*kro|mat\s*bhejo|aur\s*message\s*nahi)\s*[.!🙏]*\s*$/i;

const wordsOf = (text) => norm(text).split(' ').filter(Boolean);
const QUESTION_CUE_RE = /\b(kya|kab|kaise|kyu|kyun|kaun|kitna|kitne|kahan|will|when|what|how|why|which|who|where|should|can|hoga|hogi|hoge|milega|milegi)\b|\?/i;

/** A short "no / thanks / not now" reply: never a question, never a sale. */
export function isDeclineMessage(text) {
  const w = wordsOf(text);
  if (!w.length || w.length > 7 || QUESTION_CUE_RE.test(text)) return false;
  return /^(no|nahi|nhi|nahin|na|nope|not|abhi|thank|thanks|thanku|thankyou|ok|okay|okk|theek|thik|bas|nothing|kuch|dhanyavad|dhanyawad|shukriya)\b/i.test(w.join(' '));
}

/** Free-text answer to the feedback question, when no button was tapped.
 *  'partial' wins over 'full' ("thoda satisfied", "not fully"). */
export function feedbackFromText(text) {
  const t = norm(text);
  if (!t || wordsOf(text).length > 15) return null;
  if (/\b(thoda|thodi|partial\w*|kuch|half|not|nahi|nhi|nahin|no|galat|wrong|confus\w*|samajh nahi|unsatisf\w*|dissatisf\w*)\b/.test(t)) return 'partial';
  if (/\b(satisf\w*|sahi|accha|acha|achha|achcha|good|great|nice|helpful|bilkul|perfect|correct|right|true|happy|khush|thank\w*|thanku|dhanyavad|dhanyawad|shukriya|haan|han|yes|amazing|awesome|best)\b|🙏|❤|👍|😊/u.test(text.toLowerCase())) return 'full';
  return null;
}

// ── Database helpers ───────────────────────────────────────────────────────

async function findOpenOrder(tail) {
  const { data, error } = await db()
    .from('paid_questions')
    .select('*')
    .eq('phone_tail', tail)
    .in('status', OPEN_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('paid_open_lookup_failed: ' + error.message);
  return (data && data[0]) || null;
}

const LEAD_COLUMNS = 'session_id, full_name, phone, dob, question, card_1, card_2, card_3, star_matches, whatsapp_sent, whatsapp_msg_id, created_at';

async function latestLead(tail) {
  const { data, error } = await db()
    .from('leads')
    .select(LEAD_COLUMNS)
    .like('phone', `%${tail}`)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('paid_lead_lookup_failed: ' + error.message);
  return (data && data[0]) || null;
}

async function leadBySession(sessionId) {
  const { data } = await db().from('leads').select(LEAD_COLUMNS).eq('session_id', sessionId).limit(1);
  return (data && data[0]) || null;
}

async function getOrder(id) {
  const { data, error } = await db().from('paid_questions').select('*').eq('id', id).limit(1);
  if (error) throw new Error('paid_order_lookup_failed: ' + error.message);
  return (data && data[0]) || null;
}

/** Optimistic, conditional update: applies only if status (and updated_at,
 *  when given) still match what we read. Returns the new row or null. */
async function transition(order, patch, { from = [order.status], lock = true } = {}) {
  let q = db()
    .from('paid_questions')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', order.id)
    .in('status', from);
  if (lock && order.updated_at) q = q.eq('updated_at', order.updated_at);
  const { data, error } = await q.select('*');
  if (error) throw new Error('paid_transition_failed: ' + error.message);
  const row = (data && data[0]) || null;
  if (row) row._name = order._name;
  return row;
}

async function insertOrder(row) {
  const { data, error } = await db().from('paid_questions').insert(row).select('*');
  if (error) {
    if (error.code === '23505') return null; // another open/feedback order won the race
    throw new Error('paid_insert_failed: ' + error.message);
  }
  return (data && data[0]) || null;
}

async function logEvent(order, name, meta = {}) {
  if (!order || !order.lead_session_id) return;
  await insertEvent(order.lead_session_id, name, 0, { order_id: order.id, entry: order.entry, ...meta }).catch(() => {});
}

async function agentActiveRecently(sessionId, hours) {
  if (!sessionId) return false;
  const since = new Date(Date.now() - hours * HOUR).toISOString();
  const { data, error } = await db()
    .from('chat_events')
    .select('id')
    .eq('session_id', sessionId)
    .eq('event_name', 'aisensy_message_created')
    .eq('meta->>sender', 'AGENT')
    .gte('created_at', since)
    .limit(1);
  if (error) return true; // unknown -> assume a human is involved (do not interrupt)
  return Boolean(data && data.length);
}

async function recentClosedOrganic(tail, hours = 12) {
  const since = new Date(Date.now() - hours * HOUR).toISOString();
  const { data } = await db()
    .from('paid_questions')
    .select('id')
    .eq('phone_tail', tail)
    .in('status', ['expired', 'cancelled'])
    .neq('entry', FEEDBACK_ENTRY)
    .gte('updated_at', since)
    .limit(1);
  return Boolean(data && data.length);
}

async function lastDelivered(tail, { withinHours = 0 } = {}) {
  let q = db()
    .from('paid_questions')
    .select('id, phone, phone_tail, lead_session_id, entry, status, msg_ids, delivered_at')
    .eq('phone_tail', tail)
    .eq('status', 'delivered');
  if (withinHours) q = q.gte('delivered_at', new Date(Date.now() - withinHours * HOUR).toISOString());
  const { data } = await q.order('delivered_at', { ascending: false }).limit(1);
  return (data && data[0]) || null;
}

/** Most recent order still waiting for payment on this number. */
async function awaitingOrderByPhone(phone) {
  const tail = last10(phone);
  if (!tail) return null;
  const { data } = await db()
    .from('paid_questions')
    .select('*')
    .eq('phone_tail', tail)
    .eq('status', 'awaiting_payment')
    .order('created_at', { ascending: false })
    .limit(1);
  return (data && data[0]) || null;
}

/** Cancels the order's Razorpay link, if it has one. Never throws. */
async function cancelLink(order) {
  if (!order || !order.plink_id) return;
  await Promise.resolve(cancelPaymentLink(order.plink_id)).catch(() => {});
}

/**
 * Flags a chat for a human agent. Nothing is sent to the customer. Agents find
 * these as chat_events rows named 'paid_question_needs_human' (meta.reason).
 */
async function needsHuman(order, reason, meta = {}) {
  await logEvent(order, 'paid_question_needs_human', { reason, ...meta });
  console.warn(`[paid] NEEDS HUMAN reason=${reason} dest=${maskPhone(order && order.phone)} order=${order && order.id}`);
}

// ── Messaging ──────────────────────────────────────────────────────────────

function payButton(order) {
  return [{ type: 'button', sub_type: 'url', index: 0, parameters: [{ type: 'text', text: order.token }] }];
}

async function withName(order) {
  if (!order._name) {
    const lead = order.lead_session_id ? await leadBySession(order.lead_session_id) : null;
    order._name = readingRecipientName(lead && lead.full_name);
  }
  return order._name;
}

/** Sends one template step in the order's language. */
async function send(order, step, params, { payLink = false, cfg = config() } = {}) {
  const campaign = campaignFor(step, order.language || 'hng');
  if (!campaign) return { ok: false, error: `campaign_not_configured:${step}` };
  const safeParams = params.map((p) => waVar(p, 1000) || '-');
  if (payLink && cfg.linkInBody) safeParams.push(`${cfg.payBaseUrl}/${order.token}`);
  else if (payLink && cfg.payParamMode === 'param') safeParams.push(order.token);
  return sendWhatsAppTemplate({
    phone: order.phone,
    name: order._name || undefined,
    campaign,
    params: safeParams,
    tags: [],
    attributes: {},
    buttons: payLink && !cfg.linkInBody ? payButton(order) : null,
  }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
}

async function recordMsg(order, key, result) {
  if (!result || !result.ok) return;
  const msgIds = { ...(order.msg_ids || {}), [key]: result.msgId || 'sent' };
  await db().from('paid_questions').update({ msg_ids: msgIds }).eq('id', order.id).then(() => {}, () => {});
  order.msg_ids = msgIds;
}

/**
 * Sends an optional template step at most once per order (msg_ids[key]).
 * Returns 'sent', 'already_sent' or 'not_configured' / 'failed'. A step whose
 * AiSensy campaign is not set is simply skipped, so it can go live later by
 * adding the env var only.
 */
async function sendOnce(order, step, key, params, opts = {}) {
  if ((order.msg_ids || {})[key]) return 'already_sent';
  if (!campaignFor(step, order.language || 'hng')) return 'not_configured';
  const r = await send(order, step, params, opts);
  await recordMsg(order, key, r);
  return r.ok ? 'sent' : 'failed';
}

// ── Reading read -> feedback (called from handleMessageStatus) ────────────

/**
 * Called for every READ status. When it is the read receipt of the person's
 * free reading, queue the feedback message a short delay later (the person is
 * in the chat right now). At most one feedback order per lead, ever.
 * No-op, without any database query, unless the feedback entry is enabled.
 */
export async function onReadingRead({ lead, messageIds = [] }) {
  const cfg = config();
  if (!cfg.entries.has(FEEDBACK_ENTRY) || !lead || !phoneInScope(lead.phone, cfg)) return { queued: false };
  if (!lead.whatsapp_sent || !lead.whatsapp_msg_id || !messageIds.includes(lead.whatsapp_msg_id)) return { queued: false };
  try {
    const order = await insertOrder({
      phone: lead.phone,
      phone_tail: last10(lead.phone),
      lead_session_id: lead.session_id,
      entry: FEEDBACK_ENTRY,
      status: 'feedback_due',
      due_at: new Date(Date.now() + cfg.feedbackDelaySeconds * 1000).toISOString(),
      language: languageOf(lead.question),
      concern: lead.star_matches?.selected_concern || null,
      amount_paise: cfg.pricePaise,
    });
    if (order) await logEvent(order, 'paid_question_feedback_queued', { language: order.language });
    return { queued: Boolean(order) };
  } catch (err) {
    console.error(`[paid] feedback queue error dest=${maskPhone(lead.phone)} err=${err?.message || err}`);
    return { queued: false };
  }
}

async function sendDueFeedback(row, cfg) {
  const fail = async (reason) => {
    await transition(row, { status: 'expired', last_error: reason }, { from: ['feedback_due'], lock: false });
    await logEvent(row, 'paid_question_feedback_skipped', { reason });
    return 'skipped';
  };
  if (!cfg.feedbackInQuietHours && isQuietHours()) return 'held';
  const session = await getDirectSessionStrict(row.phone).catch(() => null);
  if (session && session.chat_state === 'closed') return fail('chat_closed');
  if (await agentActiveRecently(row.lead_session_id, cfg.agentPauseHours)) return fail('agent_active');
  if (await isMarketingOptedOut(row.phone)) return fail('opted_out');

  const claimed = await transition(row, { status: 'feedback_sent' }, { from: ['feedback_due'] });
  if (!claimed) return 'skipped';
  const r = await send(claimed, 'FEEDBACK', [await withName(claimed)], { cfg });
  await recordMsg(claimed, 'feedback', r);
  if (!r.ok) {
    await transition(claimed, { status: 'expired', last_error: `feedback_send_failed:${r.error || ''}` }, { from: ['feedback_sent'], lock: false });
    await logEvent(claimed, 'paid_question_feedback_failed', { error: r.error || null });
    return 'failed';
  }
  await logEvent(claimed, 'paid_question_feedback_sent', { language: claimed.language });
  return 'sent';
}

// ── Inbound routing (called from whatsappIncomingHandler) ─────────────────

/**
 * Decides whether an inbound message belongs to the paid flow.
 * @returns {Promise<{handled: boolean, action?: string}>}
 *   handled=false means: continue with the existing flow, unchanged.
 */
export async function routePaidFollowup(notification) {
  const cfg = config();
  if (!phoneInScope(notification && notification.phone, cfg)) return { handled: false };
  const text = String(notification.text || '').trim();
  if (!text) return { handled: false };

  try {
    const tail = last10(notification.phone);
    const order = await findOpenOrder(tail);
    if (order) return await routeOpenOrder(order, text, notification, cfg);
    return await routeWithoutOrder(tail, text, notification, cfg);
  } catch (err) {
    console.error(`[paid] router error dest=${maskPhone(notification.phone)} err=${err?.message || err} -> existing flow`);
    return { handled: false };
  }
}

/** A typed question while the offer is still pending starts collecting it. */
// Statuses in which a typed message may be the paid question.
const QUESTION_STATES = ['feedback_due', 'feedback_sent', 'offered', 'awaiting_question', 'collecting'];
const FRAGMENT_TTL_MS = 15 * MIN;

/**
 * Classifies a typed message with Haiku and acts on it IMMEDIATELY (no waiting
 * window). Only a confirmed question ever gets a payment link.
 */
async function handleTypedMessage(order, text, cfg, via) {
  const freshFragment = order.status === 'collecting' && order.question &&
    Date.parse(order.question_updated_at || 0) > Date.now() - FRAGMENT_TTL_MS;
  const earlier = freshFragment ? order.question : '';
  const cls = await classifyPaidQuestion(text, { earlier });
  await logEvent(order, 'paid_question_classified', { verdict: cls.verdict, source: cls.source, via });

  switch (cls.verdict) {
    case 'question': {
      const row = await transition(order, {
        status: 'collecting',
        question: cls.question,
        question_updated_at: new Date().toISOString(),
        msg_ids: { ...(order.msg_ids || {}), classified: 'question' },
      }, { from: QUESTION_STATES, lock: false });
      if (!row) return { handled: true, action: 'paid_question_race' };
      await logEvent(row, 'paid_question_question_received', { via, source: cls.source });
      const result = await finalizeOrder(row, cfg);
      return { handled: true, action: result === 'link_sent' ? 'paid_link_sent' : `paid_${result}` };
    }
    case 'decline':
      if (['offered', 'awaiting_question', 'collecting', 'feedback_sent'].includes(order.status)) {
        await transition(order, { status: 'cancelled', last_error: 'declined_in_text' }, { from: QUESTION_STATES, lock: false });
        await cancelLink(order);
        await logEvent(order, 'paid_question_cancelled', { reason: 'declined_in_text' });
      }
      return { handled: true, action: 'paid_offer_declined' };
    case 'self_harm':
    case 'unsafe':
      return flagSafety(order, cls.verdict);
    case 'feedback':
      if (order.status === 'feedback_sent') return answerFeedback(order, feedbackFromText(text) || 'full', cfg, 'typed');
      return { handled: true, action: 'paid_feedback_ignored' };
    case 'other':
      if (order.status === 'feedback_sent') {
        const typed = feedbackFromText(text);
        if (typed) return answerFeedback(order, typed, cfg, 'typed');
      }
      if (['awaiting_question', 'collecting'].includes(order.status)) {
        // Keep the fragment so the next bubble can complete it. No link.
        await transition(order, {
          status: 'collecting',
          question: `${earlier ? `${earlier} ` : ''}${text}`.slice(0, 600),
          question_updated_at: new Date().toISOString(),
        }, { from: ['awaiting_question', 'collecting'], lock: false });
        return { handled: true, action: 'paid_question_fragment' };
      }
      return { handled: order.status !== 'feedback_due', action: 'paid_not_a_question' };
    case 'meta':
    default:
      // Price / process questions never get a link. The person is already in
      // the paid flow, so the existing already_asked reply stays out of it.
      if (order.status === 'feedback_due') return { handled: false, action: 'paid_meta_ignored' };
      return answerMeta(order, cfg);
  }
}

/**
 * A price / "how does it work" message gets an answer instead of silence:
 * the PRICE_INFO template once per order when it is configured, otherwise
 * (or on a repeat) the chat is flagged for a human. Never a payment link.
 */
async function answerMeta(order, cfg) {
  const sent = await sendOnce(order, 'PRICE_INFO', 'price_info', [], { cfg });
  if (sent === 'sent') {
    await logEvent(order, 'paid_question_price_info_sent', {});
    return { handled: true, action: 'paid_meta_answered' };
  }
  await needsHuman(order, 'price_or_process_question', { template: sent });
  return { handled: true, action: 'paid_meta_human' };
}

/** Self-harm or unsafe content: stop selling to this person, flag for a human. */
async function flagSafety(order, verdict) {
  await transition(order, { status: 'cancelled', last_error: `safety_${verdict}` }, { from: [...BEFORE_PAYMENT], lock: false });
  await cancelLink(order);
  await logEvent(order, 'paid_question_safety_flag', { verdict });
  if (order.lead_session_id) {
    await insertEvent(order.lead_session_id, 'safety_blocked', 0, { category: verdict, via: 'paid_followup' }).catch(() => {});
  }
  console.warn(`[paid] SAFETY ${verdict} dest=${maskPhone(order.phone)} - sales stopped, needs a human`);
  return { handled: true, action: `paid_safety_${verdict}` };
}

async function routeOpenOrder(order, text, notification, cfg) {
  const b = cfg.buttons;

  if (OPT_OUT_RE.test(text) && BEFORE_PAYMENT.has(order.status)) {
    await transition(order, { status: 'cancelled', last_error: 'opted_out' }, { from: [...BEFORE_PAYMENT], lock: false });
    await logEvent(order, 'paid_question_cancelled', { reason: 'opt_out' });
    await cancelLink(order);
    return { handled: false }; // let the existing flow / signals record the opt-out too
  }

  switch (order.status) {
    case 'feedback_due':
      return handleTypedMessage(order, text, cfg, 'before_feedback');

    case 'feedback_sent': {
      const rating = buttonIs(text, b.full) ? 'full' : buttonIs(text, b.partial) ? 'partial' : null;
      if (rating) return answerFeedback(order, rating, cfg);
      return handleTypedMessage(order, text, cfg, 'after_feedback');
    }

    case 'offered':
      if (buttonIs(text, b.yes)) return acceptOffer(order, cfg);
      if (buttonIs(text, b.no) || isDeclineMessage(text)) {
        await transition(order, { status: 'cancelled' }, { from: ['offered'], lock: false });
        await cancelLink(order);
        await logEvent(order, 'paid_question_cancelled', { reason: 'declined' });
        return { handled: true, action: 'paid_offer_declined' };
      }
      return handleTypedMessage(order, text, cfg, 'without_tap');

    case 'awaiting_question':
    case 'collecting':
      // Button labels are never part of a question.
      if (buttonIs(text, b.yes) || buttonIs(text, b.more) || buttonIs(text, b.full) || buttonIs(text, b.partial)) {
        return { handled: true, action: 'paid_awaiting_question' };
      }
      return handleTypedMessage(order, text, cfg, 'asked');

    case 'awaiting_payment': {
      if (PAID_CLAIM_RE.test(text)) {
        const r = await reconcileOrder(order, { reason: 'customer_claim' });
        return { handled: true, action: r === 'paid' ? 'paid_confirmed_on_claim' : 'paid_claim_not_yet_paid' };
      }
      const cls = await classifyPaidQuestion(text, { earlier: order.question || '' });
      await logEvent(order, 'paid_question_classified', { verdict: cls.verdict, source: cls.source, via: 'awaiting_payment' });
      if (cls.verdict === 'self_harm' || cls.verdict === 'unsafe') return flagSafety(order, cls.verdict);
      if (cls.verdict === 'question') {
        await transition(order, { question: cls.question, question_updated_at: new Date().toISOString() },
          { from: ['awaiting_payment'], lock: false });
        await logEvent(order, 'paid_question_question_replaced', { source: cls.source });
        return { handled: true, action: 'paid_question_replaced' };
      }
      // "How do I pay", "payment not going through", "kitne ka hai": the
      // person already has the link, so a human helps them finish paying.
      if (cls.verdict === 'meta') await needsHuman(order, 'payment_help_while_awaiting_payment');
      return { handled: true, action: `paid_awaiting_payment_${cls.verdict}` };
    }

    case 'paid':
    case 'generating':
      return { handled: true, action: 'paid_answer_in_progress' };

    default:
      return { handled: false };
  }
}

async function answerFeedback(order, rating, cfg, via = 'button') {
  const offered = await transition(order, { status: 'offered', feedback: rating }, { from: ['feedback_sent'], lock: false });
  if (!offered) return { handled: true, action: 'paid_feedback_already_answered' };
  await logEvent(offered, 'reading_feedback', { rating, via });
  const r = await send(offered, rating === 'full' ? 'FEEDBACK_YES' : 'FEEDBACK_NO', [], { cfg });
  await recordMsg(offered, 'offer', r);
  await logEvent(offered, r.ok ? 'paid_question_offered' : 'paid_question_offer_failed', { via: `feedback_${rating}`, error: r.error || null });
  return { handled: true, action: `paid_feedback_${rating}` };
}

async function routeWithoutOrder(tail, text, notification, cfg) {
  const wantsMore = cfg.entries.has('upsell') && buttonIs(text, cfg.buttons.more);
  const tappedYes = cfg.entries.has('campaign_hot') && buttonIs(text, cfg.buttons.yes);

  if (wantsMore || tappedYes) {
    const lead = await latestLead(tail);
    if (!lead || !lead.whatsapp_sent) return { handled: false };
    const parent = wantsMore ? await lastDelivered(tail) : null;
    const order = await insertOrder({
      phone: lead.phone || notification.phone,
      phone_tail: tail,
      lead_session_id: lead.session_id,
      parent_id: parent ? parent.id : null,
      entry: wantsMore ? 'upsell' : 'campaign_hot',
      status: 'awaiting_question',
      language: languageOf(lead.question),
      concern: lead.star_matches?.selected_concern || null,
      amount_paise: cfg.pricePaise,
    });
    if (!order) return { handled: true, action: 'paid_order_race' };
    const r = await send(order, 'ASK', [], { cfg });
    await recordMsg(order, 'ask', r);
    await logEvent(order, 'paid_question_accepted', { via: wantsMore ? 'upsell_button' : 'yes_button', ask_sent: Boolean(r.ok) });
    return { handled: true, action: 'paid_question_requested' };
  }

  // Organic entry: a verified new question after the free reading. Replaces the
  // already_asked_question dead end only while this entry is enabled.
  if (!cfg.entries.has('organic_repeat')) return { handled: false };

  // Someone who just received a paid answer and writes again is usually
  // reacting to it ("that was not my question", "my question was about my
  // marriage"). That is a human's job, never a new Rs 99 offer and never an
  // automatic "you already asked" reply.
  const recentAnswer = await lastDelivered(tail, { withinHours: cfg.afterAnswerHours });
  if (recentAnswer) {
    await needsHuman(recentAnswer, 'message_after_paid_answer');
    return { handled: true, action: 'paid_after_answer_human' };
  }

  if (isWebsiteRedirect(text) || isIgnoredIntakeMessage(text)) return { handled: false };
  if (wordsOf(text).length < 2 && !/\?/.test(text)) return { handled: false };

  const lead = await latestLead(tail);
  if (!lead || !lead.whatsapp_sent) return { handled: false };
  if (await agentActiveRecently(lead.session_id, cfg.agentPauseHours)) return { handled: false };
  if (await recentClosedOrganic(tail)) return { handled: false };

  // Haiku decides, immediately. Anything that is not a real question (price
  // talk, thanks, greetings) stays with the existing flow and gets no link.
  const cls = await classifyPaidQuestion(text);
  if (cls.verdict === 'self_harm' || cls.verdict === 'unsafe') {
    await insertEvent(lead.session_id, 'safety_blocked', 0, { category: cls.verdict, via: 'paid_followup_organic' }).catch(() => {});
    console.warn(`[paid] SAFETY ${cls.verdict} dest=${maskPhone(lead.phone)} - organic, no offer, needs a human`);
    return { handled: true, action: `paid_safety_${cls.verdict}` };
  }
  if (cls.verdict !== 'question') return { handled: false };

  const order = await insertOrder({
    phone: lead.phone || notification.phone,
    phone_tail: tail,
    lead_session_id: lead.session_id,
    entry: 'organic_repeat',
    status: 'collecting',
    question: cls.question,
    question_updated_at: new Date().toISOString(),
    language: languageOf(lead.question),
    concern: lead.star_matches?.selected_concern || null,
    amount_paise: cfg.pricePaise,
    msg_ids: { classified: 'question' },
  });
  if (!order) return { handled: true, action: 'paid_order_race' };
  await logEvent(order, 'paid_question_offered', { via: 'organic_repeat', source: cls.source });
  const result = await finalizeOrder(order, cfg);
  return { handled: true, action: result === 'link_sent' ? 'paid_link_sent' : `paid_${result}` };
}

async function acceptOffer(order, cfg) {
  const updated = await transition(order, { status: 'awaiting_question' }, { from: ['offered'], lock: false });
  if (!updated) return { handled: true, action: 'paid_offer_already_accepted' };
  const r = await send(updated, 'ASK', [], { cfg });
  await recordMsg(updated, 'ask', r);
  await logEvent(updated, 'paid_question_accepted', { via: 'yes_button', ask_sent: Boolean(r.ok) });
  return { handled: true, action: 'paid_question_requested' };
}

/** Inserts an `offered` order for a campaign send (used by a campaign script). */
export async function createCampaignOffer({ lead, suggestion, concernPhrase, dryRun = true }) {
  const cfg = config();
  const tail = last10(lead.phone);
  if (!tail) return { ok: false, error: 'invalid_phone' };
  if (dryRun) return { ok: true, dryRun: true };
  const order = await insertOrder({
    phone: lead.phone,
    phone_tail: tail,
    lead_session_id: lead.session_id,
    entry: 'campaign_hot',
    status: 'offered',
    language: languageOf(lead.question),
    concern: lead.star_matches?.selected_concern || null,
    amount_paise: cfg.pricePaise,
  });
  if (!order) return { ok: false, error: 'open_order_exists' };
  order._name = readingRecipientName(lead.full_name);
  const r = await send(order, 'OFFER', [order._name, concernPhrase, suggestion], { cfg });
  await recordMsg(order, 'offer', r);
  await logEvent(order, r.ok ? 'paid_question_offered' : 'paid_question_offer_failed', { via: 'campaign', error: r.error || null });
  if (!r.ok) await transition(order, { status: 'cancelled', last_error: `offer_send_failed:${r.error || ''}` }, { lock: false });
  return { ok: Boolean(r.ok), orderId: order.id, error: r.error || null };
}

// ── Question finalisation and payment link ────────────────────────────────

/** The person already asked to ask (button) or typed a verified question, so
 *  this is deliberately more lenient than the free-reading intake: any real
 *  sentence of 3+ words passes, except safety topics and "no / thanks" replies. */
export function validateQuestion(question) {
  const q = String(question || '').trim();
  if (!q) return 'empty';
  if (screenQuestion(q).blocked) return 'safety_blocked';
  if (isDeclineMessage(q)) return 'decline';
  if (isUsableQuestion(q)) return null;
  const words = wordsOf(q).filter((w) => /\p{L}/u.test(w));
  if (words.length >= 3) return null;
  return 'not_a_question';
}

/**
 * Creates the payment link and sends the payment template. Only ever called
 * for a question Haiku (or the strict fallback) has already confirmed.
 */
async function finalizeOrder(row, cfg) {
  // Claim with an optimistic lock so overlapping callers cannot both create links.
  const claimed = await transition(row, { attempts: (row.attempts || 0) + 1 }, { from: ['collecting'] });
  if (!claimed) return 'skipped';
  if (!claimed.msg_ids || claimed.msg_ids.classified !== 'question' || !claimed.question) return 'not_classified';

  const expireBy = Math.floor((Date.now() + cfg.linkHours * HOUR) / 1000);
  const link = await createPaymentLink({
    amountPaise: claimed.amount_paise,
    referenceId: referenceIdFor(claimed),
    phone: normalizePhone(claimed.phone),
    description: 'The Hope Tarot - follow-up question',
    expireBy,
    notes: { kind: 'paid_question', order_ref: referenceIdFor(claimed) },
    callbackUrl: cfg.callbackUrl || undefined,
  });
  if (!link.ok) {
    const failedTooOften = (claimed.attempts || 0) >= 3;
    await transition(claimed, failedTooOften
      ? { status: 'expired', last_error: `link_create_failed:${link.error}` }
      : { last_error: `link_create_failed:${link.error}` }, { from: ['collecting'], lock: false });
    await logEvent(claimed, 'paid_question_link_failed', { error: link.error, final: failedTooOften });
    return 'link_failed';
  }

  const ready = await transition(claimed, {
    status: 'awaiting_payment',
    plink_id: link.id,
    plink_url: link.shortUrl,
    plink_expires_at: new Date((link.expireBy || expireBy) * 1000).toISOString(),
    due_at: new Date(Date.now() + cfg.reminderMinutes * MIN).toISOString(), // reminder time
    last_error: null,
  }, { from: ['collecting'], lock: false });
  if (!ready) return 'skipped';

  const step = ready.entry === 'organic_repeat' && campaignFor('PAYMENT_ORGANIC', ready.language) ? 'PAYMENT_ORGANIC' : 'PAYMENT';
  const r = await send(ready, step, [], { payLink: true, cfg });
  await recordMsg(ready, 'payment', r);
  await logEvent(ready, r.ok ? 'paid_question_link_sent' : 'paid_question_link_send_failed', { error: r.error || null, amount_paise: ready.amount_paise });
  return 'link_sent';
}

// ── Payment confirmation ──────────────────────────────────────────────────

/**
 * Marks an order paid after a VERIFIED payment (signed webhook or Razorpay API
 * status). Checks link id and amount. Idempotent.
 * @returns {Promise<'applied'|'duplicate'|'unmatched'|'amount_mismatch'>}
 */
export async function markOrderPaid({ orderId, plinkId, amountPaid, paymentId, source }) {
  const order = orderId ? await getOrder(orderId) : null;
  if (!order) return 'unmatched';
  if (order.plink_id && plinkId && order.plink_id !== plinkId) return 'unmatched';
  if (Number(amountPaid) !== Number(order.amount_paise)) {
    await logEvent(order, 'paid_question_amount_mismatch', { amount_paid: amountPaid, expected: order.amount_paise, source });
    return 'amount_mismatch';
  }
  if (['paid', 'generating', 'delivered', 'failed', 'refunded'].includes(order.status)) return 'duplicate';

  // A CANCELLED order (declined, opted out, safety stop, closed by hand) that
  // is paid anyway is never answered automatically: its question may be wrong
  // or missing. Record the payment and hand it to a human. No auto refund.
  if (order.status === 'cancelled') {
    const held = await transition(order, {
      status: 'failed',
      payment_id: paymentId || null,
      paid_at: new Date().toISOString(),
      paid_amount_paise: Number(amountPaid),
      last_error: `paid_after_cancel:${order.last_error || ''}`.slice(0, 300),
    }, { from: ['cancelled'], lock: false });
    if (!held) return 'duplicate';
    await logEvent(held, 'paid_question_paid', { amount_paise: Number(amountPaid), source, held: true });
    await needsHuman(held, 'paid_after_cancel', { payment_id: paymentId || null });
    return 'held';
  }

  // An expired order still becomes paid: money arrived, so we deliver.
  const cfg = config();
  const span = Math.max(0, cfg.deliveryMaxMinutes - cfg.deliveryMinMinutes);
  const deliverAt = Date.now() + (cfg.deliveryMinMinutes + Math.random() * span) * MIN;
  const paid = await transition(order, {
    status: 'paid',
    payment_id: paymentId || null,
    paid_at: new Date().toISOString(),
    paid_amount_paise: Number(amountPaid),
    due_at: new Date(deliverAt).toISOString(), // when the answer is sent
    last_error: null,
  }, { from: ['awaiting_payment', 'expired', 'cancelled'], lock: false });
  if (!paid) return 'duplicate';

  await logEvent(paid, 'paid_question_paid', { amount_paise: Number(amountPaid), source, deliver_at: paid.due_at });
  const r = await send(paid, 'PAID', [], { cfg });
  await recordMsg(paid, 'paid', r);
  return 'applied';
}

/** Polls Razorpay for one awaiting order. Returns 'paid' | status string | 'error'. */
export async function reconcileOrder(order, { reason = 'cron' } = {}) {
  if (!order.plink_id) return 'no_link';
  const link = await fetchPaymentLink(order.plink_id);
  await db().from('paid_questions').update({ reconciled_at: new Date().toISOString() }).eq('id', order.id).then(() => {}, () => {});
  if (!link.ok) return 'error';
  if (link.status === 'paid') {
    // Delivery is left to the webhook background task or the next cron tick,
    // so a status poll never runs a long generation inside a short function.
    await markOrderPaid({
      orderId: order.id, plinkId: order.plink_id, amountPaid: link.amountPaid, paymentId: link.paymentId, source: `reconcile:${reason}`,
    });
    return 'paid';
  }
  if (link.status === 'expired' || link.status === 'cancelled') {
    await transition(order, { status: 'expired' }, { from: ['awaiting_payment'], lock: false });
    await logEvent(order, 'paid_question_expired', { via: reason });
  }
  return link.status || 'unknown';
}

// ── Answer generation and delivery ────────────────────────────────────────

async function buildContext(order, lead) {
  let originalReading = '';
  if (order.lead_session_id) {
    const { data } = await db()
      .from('chat_messages')
      .select('content, created_at')
      .eq('session_id', order.lead_session_id)
      .eq('role', 'assistant')
      .order('created_at', { ascending: true })
      .limit(1);
    originalReading = (data && data[0] && data[0].content) || '';
  }
  const { data: prev } = await db()
    .from('paid_questions')
    .select('question, reading, delivered_at')
    .eq('phone_tail', order.phone_tail)
    .eq('status', 'delivered')
    .neq('id', order.id)
    .order('delivered_at', { ascending: false })
    .limit(3);
  return {
    name: lead && lead.full_name,
    dob: lead && lead.dob,
    concern: order.concern || lead?.star_matches?.selected_concern || '',
    originalQuestion: lead && lead.question,
    originalReading: String(originalReading).slice(0, 1500),
    previous: (prev || []).reverse().map((p) => ({ question: p.question, reading: String(p.reading || '').slice(0, 1200) })),
    question: order.question,
  };
}

/** Template variables for the paid answer, per PAID_FOLLOWUP_READING_LAYOUT. */
export function readingParams(name, question, cards, paragraphs, layout = 'single') {
  const head = [name, waVar(question, 300), buildCardSummary(cards)];
  return layout === 'three' ? [...head, ...paragraphs] : [...head, paragraphs.join(' ')];
}

const isDue = (order) => !order.due_at || Date.parse(order.due_at) <= Date.now();

/**
 * Claims a paid order, writes the answer (once, right after payment) and sends
 * it when its delivery time (due_at, 45 min - 2 h after payment) has come.
 * Safe to call from the webhook background task and from the cron: only one
 * caller wins the claim.
 * @returns {Promise<'prepared'|'delivered'|'generation_failed'|'send_failed'|'skipped'|'error'>}
 */
export async function deliverPaidOrder(orderId, { timeoutMs = 30_000, attempts = 2, label = 'paid:deliver' } = {}) {
  const order = await getOrder(orderId);
  if (!order || order.status !== 'paid') return 'skipped';
  if (order.reading && !isDue(order)) return 'skipped'; // written already, not time yet
  const claimed = await transition(order, {
    status: 'generating',
    attempts: order.reading ? order.attempts || 0 : (order.attempts || 0) + 1,
  }, { from: ['paid'] });
  if (!claimed) return 'skipped';

  const cfg = config();
  try {
    const lead = claimed.lead_session_id ? await leadBySession(claimed.lead_session_id) : null;
    claimed._name = readingRecipientName(lead && lead.full_name);
    const cards = Array.isArray(claimed.cards) && claimed.cards.length ? claimed.cards : drawThreeCards();

    let paragraphs = claimed.reading ? claimed.reading.split(/\n\s*\n/) : null;
    if (!paragraphs) {
      const ctx = { ...(await buildContext(claimed, lead)), cards };
      paragraphs = await generateFollowUpReading(ctx, { timeoutMs, attempts, label });
      if (!paragraphs) {
        await transition(claimed, { status: 'paid', cards, last_error: 'generation_failed' }, { from: ['generating'], lock: false });
        await logEvent(claimed, 'paid_question_generation_failed', { attempt: claimed.attempts });
        if ((claimed.attempts || 0) >= 3) await failAndRefund(claimed.id, 'generation_failed');
        return 'generation_failed';
      }
    }
    const reading = paragraphs.join('\n\n');

    if (!isDue(claimed)) {
      await transition(claimed, { status: 'paid', cards, reading, last_error: null }, { from: ['generating'], lock: false });
      await logEvent(claimed, 'paid_question_prepared', { deliver_at: claimed.due_at });
      return 'prepared';
    }

    const r = await send(claimed, 'READING', readingParams(claimed._name, claimed.question, cards, paragraphs, cfg.readingLayout), { cfg });
    if (!r.ok) {
      await transition(claimed, { status: 'paid', cards, reading, last_error: `send_failed:${r.error || ''}` },
        { from: ['generating'], lock: false });
      await logEvent(claimed, 'paid_question_send_failed', { error: r.error || null });
      return 'send_failed';
    }

    const msgIds = { ...(claimed.msg_ids || {}), reading: r.msgId || 'sent' };
    await transition(claimed, {
      status: 'delivered', cards, reading, delivered_at: new Date().toISOString(), msg_ids: msgIds, last_error: null,
    }, { from: ['generating'], lock: false });
    if (claimed.lead_session_id) {
      await insertMessages(claimed.lead_session_id, [
        { role: 'user', content: String(claimed.question).slice(0, 2000) },
        { role: 'assistant', content: reading },
      ]).catch(() => {});
    }
    await logEvent(claimed, 'paid_question_delivered', { words: reading.split(/\s+/).length });
    return 'delivered';
  } catch (err) {
    console.error(`[${label}] order=${claimed.id} error=${err?.message || err}`);
    await transition(claimed, { status: 'paid', last_error: String(err?.message || err).slice(0, 300) },
      { from: ['generating'], lock: false }).catch(() => {});
    return 'error';
  }
}

/** Marks a paid order failed and refunds it in full. */
export async function failAndRefund(orderId, reason) {
  const order = await getOrder(orderId);
  if (!order || !['paid', 'generating', 'failed'].includes(order.status)) return 'skipped';
  const failed = order.status === 'failed'
    ? order
    : await transition(order, { status: 'failed', last_error: reason }, { from: ['paid', 'generating'], lock: false });
  if (!failed) return 'skipped';
  await logEvent(failed, 'paid_question_failed', { reason });
  if (!failed.payment_id) return 'no_payment_id';

  const refund = await refundPayment(failed.payment_id, { notes: { order_ref: referenceIdFor(failed), reason } });
  if (!refund.ok) {
    await logEvent(failed, 'paid_question_refund_failed', { error: refund.error });
    return 'refund_failed';
  }
  await transition(failed, { status: 'refunded', refund_id: refund.id, refunded_at: new Date().toISOString() },
    { from: ['failed'], lock: false });
  await logEvent(failed, 'paid_question_refunded', { refund_id: refund.id, amount_paise: failed.paid_amount_paise });
  const r = await send(failed, 'REFUND', [await withName(failed), rupees(failed.paid_amount_paise || failed.amount_paise)]);
  await recordMsg(failed, 'refund', r);
  return 'refunded';
}

// ── Razorpay webhook events ───────────────────────────────────────────────

/**
 * A payment attempt the bank/UPI app declined. The link stays valid, so the
 * person can try again. Every failure is logged with the bank's reason; the
 * first one per order also sends PAYMENT_FAILED (when configured, with the
 * same Pay Now link) and flags the chat for a human.
 */
async function onPaymentFailed(order, payment) {
  if (!order) return 'ignored';
  const failures = Number((order.msg_ids || {}).payment_failures || 0) + 1;
  await recordMsg(order, 'payment_failures', { ok: true, msgId: failures });
  await logEvent(order, 'paid_question_payment_failed', {
    attempt: failures,
    payment_id: payment.id || null,
    method: payment.method || null,
    error_code: payment.error_code || null,
    error_reason: payment.error_reason || null,
    error_description: payment.error_description || null,
  });
  if (failures > 1 || order.status !== 'awaiting_payment') return 'logged';

  const linkLive = !order.plink_expires_at || Date.parse(order.plink_expires_at) > Date.now();
  const sent = linkLive
    ? await sendOnce(order, 'PAYMENT_FAILED', 'payment_failed', [await withName(order)], { payLink: true })
    : 'link_expired';
  await needsHuman(order, 'payment_failed', { error_reason: payment.error_reason || null, template: sent });
  return sent === 'sent' ? 'nudged' : 'flagged';
}

/**
 * Applies one VERIFIED Razorpay webhook event (signature already checked by
 * the route). De-duplicates on the event id via payment_events.
 * @returns {Promise<{result: string, deliverOrderId?: string}>}
 */
export async function applyRazorpayEvent(event, eventId) {
  const name = String(event && event.event || '');
  const payload = (event && event.payload) || {};
  const link = payload.payment_link && payload.payment_link.entity;
  const payment = payload.payment && payload.payment.entity;
  const refund = payload.refund && payload.refund.entity;

  let orderId = link ? orderIdFromReference(link.reference_id) : null;
  if (!orderId && refund && refund.notes) orderId = orderIdFromReference(refund.notes.order_ref);

  // payment.failed carries no payment_link entity. Match it through the link
  // notes copied onto the payment, else the payer's phone on an open order.
  const failedPayment = name === 'payment.failed' && payment ? payment : null;
  let failedOrder = null;
  if (failedPayment) {
    const refId = orderIdFromReference(failedPayment.notes && failedPayment.notes.order_ref);
    failedOrder = refId ? await getOrder(refId).catch(() => null) : null;
    if (!failedOrder && failedPayment.contact) failedOrder = await awaitingOrderByPhone(failedPayment.contact).catch(() => null);
    if (failedOrder) orderId = failedOrder.id;
  }

  const record = {
    event_id: String(eventId || `${name}:${link?.id || refund?.id || payment?.id || Date.now()}`).slice(0, 200),
    event: name.slice(0, 80),
    order_id: orderId,
    plink_id: link ? link.id : null,
    payment_id: payment ? payment.id : (refund ? refund.payment_id : null),
    amount_paise: link ? link.amount_paid : (refund ? refund.amount : (payment ? payment.amount : null)),
    payload: {
      link_status: link ? link.status : null,
      payment_status: payment ? payment.status : null,
      refund_status: refund ? refund.status : null,
      reference_id: link ? link.reference_id : null,
      ...(failedPayment ? {
        method: failedPayment.method || null,
        error_code: failedPayment.error_code || null,
        error_reason: failedPayment.error_reason || null,
        error_description: failedPayment.error_description || null,
        error_source: failedPayment.error_source || null,
        error_step: failedPayment.error_step || null,
        contact_tail: failedPayment.contact ? last10(failedPayment.contact).slice(-4) : null,
      } : {}),
    },
  };
  let { error: insertError } = await db().from('payment_events').insert(record);
  if (insertError && insertError.code === '23503') {
    record.order_id = null; // unknown order id: keep the audit row anyway
    ({ error: insertError } = await db().from('payment_events').insert(record));
  }
  if (insertError) {
    if (insertError.code === '23505') return { result: 'duplicate' };
    throw new Error('payment_event_insert_failed: ' + insertError.message);
  }

  const setResult = (result) => db().from('payment_events').update({ result }).eq('event_id', record.event_id).then(() => {}, () => {});

  if (!orderId) { await setResult('ignored'); return { result: 'ignored' }; }

  if (failedPayment) {
    const result = await onPaymentFailed(failedOrder, failedPayment);
    await setResult(result);
    return { result };
  }

  if (name === 'payment_link.paid') {
    if (!payment || payment.status !== 'captured') { await setResult('not_captured'); return { result: 'not_captured' }; }
    const result = await markOrderPaid({
      orderId, plinkId: link.id, amountPaid: link.amount_paid, paymentId: payment.id, source: 'webhook',
    });
    await setResult(result);
    return { result, deliverOrderId: result === 'applied' ? orderId : undefined };
  }

  if (name === 'payment_link.expired' || name === 'payment_link.cancelled') {
    const order = await getOrder(orderId);
    if (order && order.plink_id === link.id) {
      await transition(order, { status: 'expired' }, { from: ['awaiting_payment'], lock: false });
      await logEvent(order, 'paid_question_expired', { via: name });
    }
    await setResult('applied');
    return { result: 'applied' };
  }

  if (name === 'refund.processed' || name === 'refund.failed') {
    const order = await getOrder(orderId);
    if (order) {
      if (name === 'refund.processed') {
        await db().from('paid_questions').update({ refunded_at: new Date().toISOString(), refund_id: refund.id }).eq('id', order.id)
          .then(() => {}, () => {});
      }
      await logEvent(order, name === 'refund.processed' ? 'paid_question_refund_processed' : 'paid_question_refund_failed', { refund_id: refund.id });
    }
    await setResult('applied');
    return { result: 'applied' };
  }

  await setResult('ignored');
  return { result: 'ignored' };
}

// ── Cron tick ──────────────────────────────────────────────────────────────

async function rows(statuses, build = (q) => q, limit = 10) {
  let q = db().from('paid_questions').select('*').in('status', statuses);
  q = build(q);
  const { data, error } = await q.order('updated_at', { ascending: true }).limit(limit);
  if (error) throw new Error('paid_rows_failed: ' + error.message);
  return data || [];
}

/**
 * Background work for the paid flow, called from api/dispatch-readings.js AFTER
 * all existing work. Never throws. Stops starting new work at `deadline`.
 */
export async function runPaidFollowupTick({ deadline = Date.now() + 8_000 } = {}) {
  const counters = { feedback: 0, finalized: 0, reconciled: 0, delivered: 0, reminded: 0, expired: 0, refunded: 0, upsold: 0 };
  if (!razorpayConfigured()) return { ok: true, skipped: 'razorpay_not_configured', ...counters };
  const cfg = config();
  const left = () => deadline - Date.now();
  const nowIso = () => new Date().toISOString();
  const ago = (ms) => new Date(Date.now() - ms).toISOString();

  try {
    // 1. Paid orders are finished even when the master switch is off.
    for (const row of await rows(['generating'], (q) => q.lt('updated_at', ago(5 * MIN)))) {
      await transition(row, { status: 'paid', last_error: 'stale_generating_recovered' }, { from: ['generating'] });
    }
    for (const row of await rows(['paid', 'generating'], (q) => q.lt('paid_at', ago(cfg.slaMinutes * MIN)))) {
      if (left() < 3_000) break;
      if ((await failAndRefund(row.id, 'sla_missed')) === 'refunded') counters.refunded++;
    }
    for (const row of await rows(['paid'], (q) => q, 20)) {
      if (row.reading && !isDue(row)) continue;   // written, waiting for its delivery time
      if (left() < (row.reading ? 3_000 : 25_000)) continue; // writing needs room; sending is quick
      const r = await deliverPaidOrder(row.id, { timeoutMs: 18_000, attempts: 1, label: 'paid:cron' });
      if (r === 'delivered') counters.delivered++;
    }
    for (const row of await rows(['awaiting_payment'], (q) => q.or(`reconciled_at.is.null,reconciled_at.lt.${ago(5 * MIN)}`), 10)) {
      if (left() < 2_000) break;
      await reconcileOrder(row, { reason: 'cron' });
      counters.reconciled++;
    }

    // 2. Everything below starts or nudges NEW activity: only while enabled.
    if (!followupEnabled()) return { ok: true, ...counters };

    for (const row of await rows(['feedback_due'], (q) => q.lt('due_at', nowIso()), 10)) {
      if (left() < 3_000) break;
      if ((await sendDueFeedback(row, cfg)) === 'sent') counters.feedback++;
    }

    // Links are created inline the moment Haiku confirms a question. The cron
    // only retries a confirmed question whose link creation failed; unconfirmed
    // fragments never get a link here.
    for (const row of await rows(['collecting'], (q) => q.eq('msg_ids->>classified', 'question').lt('question_updated_at', ago(60_000)))) {
      if (left() < 4_000) break;
      if ((await finalizeOrder(row, cfg)) === 'link_sent') counters.finalized++;
    }

    // Payment message that AiSensy refused (template/config problem): retry up
    // to 3 times, about once a minute, while the link is still valid.
    for (const row of await rows(['awaiting_payment'], (q) => q.gt('plink_expires_at', nowIso()), 10)) {
      if (left() < 2_000) break;
      const tries = Number((row.msg_ids || {}).payment_tries || 0);
      if ((row.msg_ids || {}).payment || tries >= 3) continue;
      await recordMsg(row, 'payment_tries', { ok: true, msgId: tries + 1 });
      const step = row.entry === 'organic_repeat' && campaignFor('PAYMENT_ORGANIC', row.language) ? 'PAYMENT_ORGANIC' : 'PAYMENT';
      const r = await send(row, step, [], { payLink: true, cfg });
      await recordMsg(row, 'payment', r);
      await logEvent(row, r.ok ? 'paid_question_link_sent' : 'paid_question_link_send_failed', { error: r.error || null, retry: tries + 1 });
    }

    if (!isQuietHours()) {
      for (const row of await rows(['awaiting_payment'], (q) => q.is('reminder_sent_at', null).lt('due_at', nowIso()))) {
        if (left() < 2_000) break;
        if (row.plink_expires_at && Date.parse(row.plink_expires_at) < Date.now()) continue; // never remind about a dead link
        const claimed = await transition(row, { reminder_sent_at: nowIso() }, { from: ['awaiting_payment'] });
        if (!claimed || await agentActiveRecently(claimed.lead_session_id, cfg.agentPauseHours)) continue;
        const r = await send(claimed, 'REMINDER', [await withName(claimed)], { payLink: true, cfg });
        await recordMsg(claimed, 'reminder', r);
        if (r.ok) { counters.reminded++; await logEvent(claimed, 'paid_question_reminder_sent', {}); }
      }

      if (cfg.entries.has('upsell') && campaignFor('UPSELL')) {
        for (const row of await rows(['delivered'], (q) => q.lt('delivered_at', ago(cfg.upsellMinutes * MIN)).gt('delivered_at', ago(6 * HOUR)), 10)) {
          if (left() < 2_000) break;
          if (row.msg_ids && row.msg_ids.upsell) continue;
          await recordMsg(row, 'upsell', { ok: true, msgId: 'claimed' }); // claim first: never send twice
          const r = await send(row, 'UPSELL', [await withName(row)], { cfg });
          if (r.ok) { counters.upsold++; await recordMsg(row, 'upsell', r); await logEvent(row, 'paid_question_upsell_sent', {}); }
        }
      }
    }

    // 3. Expire stale pre-payment orders so the number can start fresh later.
    const stale = [
      ...(await rows(['feedback_due'], (q) => q.lt('due_at', ago(6 * HOUR)))),
      ...(await rows(['feedback_sent'], (q) => q.lt('updated_at', ago(24 * HOUR)))),
      ...(await rows(['offered'], (q) => q.lt('updated_at', ago(48 * HOUR)))),
      ...(await rows(['awaiting_question', 'collecting'], (q) => q.lt('updated_at', ago(24 * HOUR)))),
      ...(await rows(['awaiting_payment'], (q) => q.lt('plink_expires_at', nowIso()))),
    ];
    for (const row of stale) {
      if (left() < 1_000) break;
      if (row.status === 'awaiting_payment') {
        // One last status check: a late payment must win over expiry.
        if ((await reconcileOrder(row, { reason: 'expiry_check' })) === 'paid') continue;
      }
      if (await transition(row, { status: 'expired' }, { from: [row.status], lock: false })) {
        counters.expired++;
        await logEvent(row, 'paid_question_expired', { via: 'cron', from: row.status });
      }
    }
  } catch (err) {
    // A missing table or column (migration not applied yet) lands here: log and no-op.
    console.error(`[paid:tick] ${err?.message || err}`);
    return { ok: false, error: 'paid_tick_failed', ...counters };
  }

  const busy = Object.values(counters).some(Boolean);
  if (busy) console.log(`[paid:tick] ${JSON.stringify(counters)}`);
  return { ok: true, ...counters };
}
