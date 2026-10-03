/**
 * Supabase access — service_role only, server-side only.
 *
 * The service_role key bypasses RLS. It is read from the environment here
 * and nowhere else. Never ship to a browser.
 *
 * v2: Rewired for the `leads` table (replaces `chat_sessions`).
 *     All user fields written directly — no guessing from message text.
 */

import { createClient } from '@supabase/supabase-js';
import { last10 } from './lib/phone.js';

let client = null;

export function db() {
  if (client) return client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('supabase_not_configured');

  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'X-Client-Info': 'tht-chatbot-v2' } },
  });
  return client;
}

/** Fixed-window rate limit via an atomic Postgres function. */
export async function rateLimitOk(key, windowSeconds, maxHits) {
  const { data, error } = await db().rpc('tht_rate_limit_hit', {
    p_key: key,
    p_window_seconds: windowSeconds,
    p_max_hits: maxHits,
  });
  if (error) {
    console.error('[ratelimit] rpc failed:', error.message);
    return true; // fail OPEN
  }
  return data === true;
}

/**
 * Inserts a new lead row. Each form submission gets a unique session_id,
 * so this always creates a NEW row — never overwrites existing data.
 */
export async function insertLead(sessionId, fields) {
  const row = { session_id: sessionId };

  // Map every field that's present (non-null, non-empty)
  if (fields.name)           row.full_name      = fields.name;
  if (fields.phone)          row.phone           = fields.phone;
  if (fields.email)          row.email           = fields.email;
  if (fields.dob)            row.dob             = fields.dob;
  if (fields.pob)            row.place_of_birth  = fields.pob;
  if (fields.tob)            row.time_of_birth   = fields.tob;
  if (fields.question)       row.question        = fields.question;
  if (fields.card1)          row.card_1           = fields.card1;
  if (fields.card2)          row.card_2           = fields.card2;
  if (fields.card3)          row.card_3           = fields.card3;
  if (fields.cardSummary)    row.card_summary     = fields.cardSummary;
  if (fields.source)         row.source           = fields.source;
  if (fields.sourcePage)     row.source_page      = fields.sourcePage;
  if (fields.pageType)       row.page_type        = fields.pageType;
  if (fields.referrer)       row.referrer_host    = fields.referrer;
  if (fields.utmSource)      row.utm_source       = fields.utmSource;
  if (fields.utmMedium)      row.utm_medium       = fields.utmMedium;
  if (fields.utmCampaign)    row.utm_campaign     = fields.utmCampaign;
  if (fields.visitCount)     row.visit_count      = fields.visitCount;
  if (fields.readingSendAt)  row.reading_send_at  = fields.readingSendAt;
  if (fields.readingStatus)  row.reading_status   = fields.readingStatus;
  if (fields.starMatches)    row.star_matches     = fields.starMatches;

  const { error } = await db()
    .from('leads')
    .insert(row);

  if (error) {
    console.error('[db] lead insert failed:', error.message, error.details);
    throw new Error('lead_insert_failed: ' + error.message);
  }
}

/**
 * Finds an EARLIER lead with the same phone number — the free-question
 * duplicate guard. Matches on the last 10 digits so '7017647487',
 * '+917017647487' and '917017647487' all resolve to the same person.
 *
 * Returns the earliest matching row, or null when the number is new.
 * Fails OPEN (returns null) on a DB error: a lookup outage must never block a
 * genuine first-time lead from getting their reading.
 */
export async function findLeadByPhone(phone) {
  const tail = last10(phone);
  if (!tail) return null;

  const { data, error } = await db()
    .from('leads')
    .select('session_id, full_name, phone, created_at, whatsapp_sent')
    .like('phone', `%${tail}`)
    .order('created_at', { ascending: true })
    .limit(1);

  if (error) {
    console.error('[db] duplicate phone lookup failed:', error.message);
    return null; // fail open
  }
  return (data && data[0]) || null;
}

/** Reads the full lead row for a session. */
export async function getLead(sessionId) {
  const { data, error } = await db()
    .from('leads')
    .select('*')
    .eq('session_id', sessionId)
    .maybeSingle();
  if (error) throw new Error('lead_read_failed: ' + error.message);
  return data;
}

// api/event.js looks a lead up by session id under the older "session" name.
// Alias keeps that endpoint loadable without duplicating the query.
export const getSession = getLead;

/** Patches specific fields on an existing lead row. */
export async function updateLead(sessionId, patch) {
  if (!patch || Object.keys(patch).length === 0) return;
  const { error } = await db()
    .from('leads')
    .update(patch)
    .eq('session_id', sessionId);
  if (error) console.error('[db] lead update failed:', error.message);
}

/** Inserts one or more chat messages. */
export async function insertMessages(sessionId, rows) {
  if (!rows.length) return;
  const { error } = await db()
    .from('chat_messages')
    .insert(
      rows.map((r) => ({
        session_id: sessionId,
        role: r.role,
        content: r.content.slice(0, 8000),
      }))
    );
  if (error) console.error('[db] message insert failed:', error.message);
}

/** Inserts a scoring event. */
export async function insertEvent(sessionId, name, points, meta) {
  const { error } = await db()
    .from('chat_events')
    .insert({
      session_id: sessionId,
      event_name: name,
      points: points || 0,
      meta: meta || {},
    });
  if (error) console.error('[db] event insert failed:', error.message);
}

/** Lists all event names for a session (for score recomputation). */
export async function listEventNames(sessionId) {
  const { data, error } = await db()
    .from('chat_events')
    .select('event_name')
    .eq('session_id', sessionId);
  if (error) {
    console.error('[db] event read failed:', error.message);
    return [];
  }
  return (data || []).map((r) => r.event_name);
}
