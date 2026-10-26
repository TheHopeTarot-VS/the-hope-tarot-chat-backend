// lib/funnelSignals.js
//
// Funnel instrumentation (reference/LEAD_MONETIZATION_STRATEGY.md, play P1).
// Records what a person does AFTER their free reading so leads can be sorted
// by intent: button taps, replies, opt-outs/opt-ins and the Click-to-WhatsApp
// ad that brought them in.
//
// LOGGING ONLY. Nothing here sends a message, changes a lead, or alters the
// reply flow. Every function is best-effort and never throws, so a failure
// here can never block a customer message.
//
// ROLLOUT SWITCHES (Vercel env; a redeploy applies a change):
//   FUNNEL_SIGNALS_ENABLED=true     -> record the events below. Default OFF.
//   FUNNEL_SIGNALS_STORE_TEXT=true  -> also keep the reply text (500 chars) on
//                                      post_reading_reply. Default OFF: only an
//                                      intent label is stored.
//   MARKETING_OPT_OUT_ENFORCED=true -> readingSuggestion skips numbers that
//                                      opted out (see isMarketingOptedOut).
//
// EVENTS (chat_events, linked to the phone's latest lead):
//   reading_suggestion_reply  {choice: 'yes'|'later'}
//   marketing_opted_out       {source, keyword}       -> marketing_outbox trigger
//   marketing_opted_in        {source, choice}
//   marketing_preference      {choice}
//   post_reading_reply        {intent, words, hours_since_lead[, text]}
// AD REFERRAL (wa_direct_sessions.ad_referral, first touch only; covers numbers
// that never became a lead). Needs supabase/migrations/20261022_funnel_signals.sql.

import { db, insertEvent } from './supabase.js';
import { last10 } from './phone.js';
import { isSuggestionButtonReply } from './readingSuggestion.js';
import { isUsableQuestion } from './intakeQuestion.js';

const flag = (name) => String(process.env[name] ?? '').trim().toLowerCase() === 'true';

export const signalsEnabled = () => flag('FUNNEL_SIGNALS_ENABLED');
export const optOutEnforced = () => flag('MARKETING_OPT_OUT_ENFORCED');

// Whole-message keywords only, so "stop" inside a real question never counts.
const OPT_OUT_RE = /^\s*(?:stop(?:\s+(?:messages?|msgs?|all))?|unsubscribe|opt[\s-]?out|band\s*karo|bnd\s*kro|bnd\s*karo|mat\s*bhejo|msg\s*mat\s*bhejo|message\s*mat\s*bhejo|aur\s*message\s*nahi|no\s*more\s*messages?|don'?t\s*message(?:\s*me)?)\s*[.!🙏]*\s*$/i;

// Button labels of the planned preference message (strategy play P4). Keep in
// sync with the approved template; only exact button-style replies match.
const PREFERENCE_CHOICES = [
  ['expert', /^\s*expert\s*se\s*baat\s*[.!]*\s*$/i],
  ['report', /^\s*detailed\s*report\s*[.!]*\s*$/i],
  ['crystal', /^\s*crystal\s*guidance\s*[.!]*\s*$/i],
];

// Ordered: the first matching label wins.
const INTENT_RULES = [
  ['negative', /\b(fake|fraud|scam|galat|wrong|bakwas|faltu|jhooth|jhoot|chor)\b/i],
  ['price_question', /(₹|\b(price|prize|kitna|kitne|kitni|cost|charge[sd]?|fees?|paise|paisa|paisy|rupees?|rs\.?|payment|pay|paid|free)\b)/i],
  ['booking', /\b(call|baat|talk|book|booking|appointment|consult\w*|session|number|contact|live|expert|milna|meet)\b/i],
  ['accuracy_feedback', /\b(sahi|sach|right|correct|true|accurate|exactly|bilkul|same)\b/i],
  ['thanks', /(🙏|\b(thank\w*|thnx|thx|thanku|dhanyavad|dhanyawad|shukriya|ok+|okay|nice|good|great)\b)/i],
];

export function isOptOutMessage(text) {
  return OPT_OUT_RE.test(String(text || ''));
}

export function preferenceChoice(text) {
  const t = String(text || '');
  for (const [choice, re] of PREFERENCE_CHOICES) if (re.test(t)) return choice;
  return null;
}

/** Coarse intent label for a reply sent after the reading. Pure. */
export function classifyReplyIntent(text) {
  const t = String(text || '').trim();
  if (!t) return 'empty';
  for (const [label, re] of INTENT_RULES) if (re.test(t)) return label;
  if (isUsableQuestion(t)) return 'new_question';
  return 'other';
}

function suggestionChoice(text) {
  return /^\s*yes/i.test(String(text || '')) ? 'yes' : 'later';
}

function shortText(value, max) {
  const s = typeof value === 'string' ? value.trim() : '';
  return s ? s.slice(0, max) : null;
}

/**
 * Click-to-WhatsApp referral from a raw AiSensy message. The exact location is
 * not documented by AiSensy, so look in the known Meta shape first and then
 * for any nested object carrying ctwa_clid / source_id (bounded depth). Pure.
 */
export function extractAdReferral(notification) {
  const message = (notification && notification.message) || {};
  const content = message.message_content || message.messageContent || {};
  const candidates = [message.referral, content.referral, message.context && message.context.referral];

  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4 || seen.has(node)) return null;
    seen.add(node);
    if (!Array.isArray(node) && (node.ctwa_clid || node.ctwaClid || (node.source_id && node.source_type))) return node;
    for (const value of Object.values(node)) {
      const found = walk(value, depth + 1);
      if (found) return found;
    }
    return null;
  };

  const ref = candidates.find((c) => c && typeof c === 'object') || walk(message, 0);
  if (!ref) return null;
  const out = {
    ctwa_clid: shortText(ref.ctwa_clid ?? ref.ctwaClid, 200),
    source_id: shortText(String(ref.source_id ?? ref.sourceId ?? ''), 80),
    source_type: shortText(ref.source_type ?? ref.sourceType, 40),
    source_url: shortText(ref.source_url ?? ref.sourceUrl, 300),
    headline: shortText(ref.headline, 120),
  };
  return out.ctwa_clid || out.source_id || out.source_url ? out : null;
}

async function latestLead(tail) {
  const { data, error } = await db()
    .from('leads')
    .select('session_id, whatsapp_sent, created_at')
    .like('phone', `%${tail}`)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error('signals_lead_lookup_failed: ' + error.message);
  return (data && data[0]) || null;
}

async function saveAdReferral(tail, referral) {
  const { error } = await db()
    .from('wa_direct_sessions')
    .update({ ad_referral: referral, ad_referral_at: new Date().toISOString() })
    .eq('phone_tail', tail)
    .is('ad_referral', null);
  if (error) throw new Error('signals_referral_save_failed: ' + error.message);
}

/**
 * Record the funnel signals carried by one inbound USER message. Call it after
 * the normal flow has run (so a brand-new contact's session row exists).
 * Returns the list of recorded signal names, for logs and tests.
 */
export async function recordInboundSignals(notification) {
  const recorded = [];
  if (!signalsEnabled()) return recorded;
  try {
    const tail = last10(notification && notification.phone);
    if (!tail) return recorded;
    const text = String(notification.text || '');

    const referral = extractAdReferral(notification);
    if (referral) {
      await saveAdReferral(tail, referral).then(() => recorded.push('ad_referral'))
        .catch((err) => console.warn('[signals]', err.message));
    }

    if (!text.trim()) return recorded;
    const lead = await latestLead(tail);
    if (!lead) return recorded;
    const log = async (name, meta) => {
      await insertEvent(lead.session_id, name, 0, meta);
      recorded.push(name);
    };

    if (isOptOutMessage(text)) {
      await log('marketing_opted_out', { source: 'inbound_keyword', keyword: text.trim().toLowerCase().slice(0, 40) });
      return recorded;
    }
    if (isSuggestionButtonReply(text)) {
      await log('reading_suggestion_reply', { choice: suggestionChoice(text) });
      return recorded;
    }
    const choice = preferenceChoice(text);
    if (choice) {
      await log('marketing_preference', { choice });
      await log('marketing_opted_in', { source: 'preference_button', choice });
      return recorded;
    }

    // Only replies after the reading went out; intake messages are not signals.
    if (!lead.whatsapp_sent) return recorded;
    const meta = {
      intent: classifyReplyIntent(text),
      words: text.trim().split(/\s+/).filter(Boolean).length,
      hours_since_lead: Math.round((Date.now() - Date.parse(lead.created_at)) / 36e5),
    };
    if (flag('FUNNEL_SIGNALS_STORE_TEXT')) meta.text = text.trim().slice(0, 500);
    await log('post_reading_reply', meta);
  } catch (err) {
    console.warn('[signals] skipped:', err?.message || err);
  }
  return recorded;
}

/**
 * True when any lead on this phone has a marketing_opted_out event. Fails
 * closed (true) on a lookup error, so an outage never causes an unwanted send.
 */
export async function isMarketingOptedOut(phone) {
  const tail = last10(phone);
  if (!tail) return false;
  try {
    const { data: leads, error } = await db().from('leads').select('session_id').like('phone', `%${tail}`).limit(20);
    if (error) throw new Error(error.message);
    const ids = (leads || []).map((l) => l.session_id);
    if (!ids.length) return false;
    const { data, error: evError } = await db()
      .from('chat_events')
      .select('id')
      .in('session_id', ids)
      .eq('event_name', 'marketing_opted_out')
      .limit(1);
    if (evError) throw new Error(evError.message);
    return Boolean(data && data.length);
  } catch (err) {
    console.warn('[signals] opt-out check failed, treating as opted out:', err?.message || err);
    return true;
  }
}
