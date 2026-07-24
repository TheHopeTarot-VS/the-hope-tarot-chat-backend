/**
 * Supabase access — service_role only, and only ever from the server.
 *
 * The service_role key bypasses RLS, which is exactly why it must never be
 * shipped to a browser. It is read from the environment here and nowhere else.
 */

import { createClient } from '@supabase/supabase-js';

let client = null;

export function db() {
  if (client) return client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('supabase_not_configured');

  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'X-Client-Info': 'tht-chatbot' } },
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
  // Fail OPEN on infrastructure errors: a limiter outage must not take the
  // chat down. Abuse is still bounded by the other limiter tiers.
  if (error) {
    console.error('[ratelimit] rpc failed:', error.message);
    return true;
  }
  return data === true;
}

/** Creates the session row if absent, and refreshes its context. */
export async function upsertSession(sessionId, ctx, visitCount) {
  const { error } = await db()
    .from('chat_sessions')
    .upsert(
      {
        session_id: sessionId,
        source_page: ctx.sourcePage || null,
        page_type: ctx.pageType || null,
        referrer_host: ctx.referrer || null,
        utm_source: ctx.utmSource || null,
        utm_medium: ctx.utmMedium || null,
        utm_campaign: ctx.utmCampaign || null,
        visit_count: visitCount,
      },
      { onConflict: 'session_id', ignoreDuplicates: false }
    );
  if (error) throw new Error('session_upsert_failed: ' + error.message);
}

export async function getSession(sessionId) {
  const { data, error } = await db()
    .from('chat_sessions')
    .select('*')
    .eq('session_id', sessionId)
    .maybeSingle();
  if (error) throw new Error('session_read_failed: ' + error.message);
  return data;
}

export async function insertMessages(sessionId, rows) {
  if (!rows.length) return;
  const { error } = await db()
    .from('chat_messages')
    .insert(rows.map((r) => ({ session_id: sessionId, role: r.role, content: r.content.slice(0, 8000) })));
  if (error) console.error('[db] message insert failed:', error.message);
}

export async function insertEvent(sessionId, name, points, meta) {
  const { error } = await db()
    .from('chat_events')
    .insert({ session_id: sessionId, event_name: name, points: points || 0, meta: meta || {} });
  if (error) console.error('[db] event insert failed:', error.message);
}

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

export async function updateLead(sessionId, patch) {
  if (!patch || Object.keys(patch).length === 0) return;
  const { error } = await db().from('chat_sessions').update(patch).eq('session_id', sessionId);
  if (error) {
    // If optional detailed columns fail due to missing schema columns in Supabase, retry without them
    const fallbackPatch = { ...patch };
    delete fallbackPatch.contact_dob;
    delete fallbackPatch.place_of_birth;
    delete fallbackPatch.time_of_birth;
    delete fallbackPatch.user_question;
    if (Object.keys(fallbackPatch).length > 0) {
      const { error: retryErr } = await db().from('chat_sessions').update(fallbackPatch).eq('session_id', sessionId);
      if (retryErr) console.error('[db] lead_update_failed:', retryErr.message);
    }
  }
}
