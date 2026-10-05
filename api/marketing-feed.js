/**
 * GET /api/marketing-feed — read-only feed for the cam-remarketing service.
 *
 * Auth: Authorization: Bearer <MARKETING_FEED_SECRET>. When the secret is not
 * set the endpoint answers 404, so deploying this file changes nothing until
 * the secret is configured.
 *
 * Modes
 *   ?after=<outbox id>&limit=<1..500>
 *       New marketing_outbox events after the given id (the service keeps its
 *       own cursor). Contract: cam-remarketing/src/chatbot/contract.ts.
 *   ?mode=leads&after_created=<iso>&after_session=<id>&limit=<1..200>
 *       Historical lead backfill, oldest first, with verified delivery
 *       statuses, safety flag and human-handoff state.
 *
 * Data minimisation: no question text, DOB, reading text or transcripts.
 * This endpoint never writes anything.
 */

import { timingSafeEqual } from 'node:crypto';
import { db } from '../lib/supabase.js';
import { json } from '../lib/http.js';
import { last10 } from '../lib/phone.js';

const ISO_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?$/;
const SESSION_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

function authorized(req) {
  const secret = process.env.MARKETING_FEED_SECRET || '';
  const got = Buffer.from(String(req.headers.authorization || ''));
  const want = Buffer.from(`Bearer ${secret}`);
  return Boolean(secret) && got.length === want.length && timingSafeEqual(got, want);
}

const firstName = (full) => String(full || '').trim().split(/\s+/)[0] || null;
const clampInt = (v, def, min, max) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

async function leadsBySession(sessionIds) {
  if (!sessionIds.length) return new Map();
  const { data, error } = await db()
    .from('leads')
    .select('session_id, phone, full_name, source, page_type, star_matches')
    .in('session_id', sessionIds);
  if (error) throw new Error(`leads_read: ${error.message}`);
  return new Map((data || []).map((l) => [l.session_id, l]));
}

export async function readOutboxPage(after, limit) {
  const { data, error } = await db()
    .from('marketing_outbox')
    .select('id, event_type, session_id, phone, meta, created_at')
    .gt('id', after)
    .order('id', { ascending: true })
    .limit(limit);
  if (error) throw new Error(`outbox_read: ${error.message}`);

  const rows = data || [];
  const leads = await leadsBySession([...new Set(rows.map((r) => r.session_id).filter(Boolean))]);
  const events = rows.map((r) => {
    const lead = r.session_id ? leads.get(r.session_id) : null;
    return {
      id: Number(r.id),
      event_type: r.event_type,
      occurred_at: r.created_at,
      session_id: r.session_id || null,
      phone: (lead && lead.phone) || r.phone || null,
      first_name: firstName(lead && lead.full_name),
      source: (lead && (lead.page_type || lead.source)) || null,
      concern_label: (r.meta && r.meta.concern) || (lead && lead.star_matches && lead.star_matches.selected_concern) || null,
      meta: r.meta || {},
    };
  });
  return { events, next_after: events.length ? events[events.length - 1].id : after };
}

export async function readLeadsPage({ afterCreated, afterSession, limit }) {
  let q = db()
    .from('leads')
    .select('session_id, phone, full_name, source, page_type, star_matches, reading_status, created_at')
    .order('created_at', { ascending: true })
    .order('session_id', { ascending: true })
    .limit(limit);
  if (afterCreated) {
    q = q.or(`created_at.gt."${afterCreated}",and(created_at.eq."${afterCreated}",session_id.gt."${afterSession || ''}")`);
  }
  const { data, error } = await q;
  if (error) throw new Error(`leads_page: ${error.message}`);
  const leads = data || [];
  if (!leads.length) return { leads: [], next_cursor: null };

  const ids = leads.map((l) => l.session_id);
  const tails = [...new Set(leads.map((l) => last10(l.phone)).filter(Boolean))];
  const [ev, ws] = await Promise.all([
    db().from('chat_events').select('session_id, event_name, meta, created_at')
      .in('session_id', ids)
      .in('event_name', ['whatsapp_status_delivered', 'whatsapp_status_read', 'safety_blocked']),
    tails.length
      ? db().from('wa_direct_sessions').select('phone_tail, chat_state, intervened_at, closed_at').in('phone_tail', tails)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (ev.error) throw new Error(`events_read: ${ev.error.message}`);
  if (ws.error) throw new Error(`sessions_read: ${ws.error.message}`);

  const eventsBySession = new Map();
  for (const e of ev.data || []) {
    if (!eventsBySession.has(e.session_id)) eventsBySession.set(e.session_id, []);
    eventsBySession.get(e.session_id).push(e);
  }
  const stateByTail = new Map((ws.data || []).map((s) => [s.phone_tail, s]));

  const out = leads.map((l) => {
    const evs = eventsBySession.get(l.session_id) || [];
    const ws1 = stateByTail.get(last10(l.phone));
    return {
      session_id: l.session_id,
      phone: l.phone || null,
      first_name: firstName(l.full_name),
      source: l.page_type || l.source || null,
      concern_label: (l.star_matches && l.star_matches.selected_concern) || null,
      reading_status: l.reading_status,
      created_at: l.created_at,
      delivery_statuses: evs
        .filter((e) => e.event_name !== 'safety_blocked')
        .map((e) => ({
          status: e.event_name === 'whatsapp_status_read' ? 'READ' : 'DELIVERED',
          campaign: (e.meta && e.meta.campaign) || null,
          at: e.created_at,
        })),
      safety_blocked: evs.some((e) => e.event_name === 'safety_blocked'),
      chat_state: (ws1 && ws1.chat_state) || 'bot',
      chat_state_at: (ws1 && (ws1.closed_at || ws1.intervened_at)) || null,
    };
  });
  const last = leads[leads.length - 1];
  return { leads: out, next_cursor: { after_created: last.created_at, after_session: last.session_id } };
}

export default async function handler(req, res) {
  if (!process.env.MARKETING_FEED_SECRET) return json(res, 404, { error: 'not_found' });
  if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });
  if (!authorized(req)) return json(res, 401, { error: 'unauthorized' });

  const url = new URL(req.url, 'http://localhost');
  const p = url.searchParams;
  try {
    if (p.get('mode') === 'leads') {
      const afterCreated = p.get('after_created') || '';
      const afterSession = p.get('after_session') || '';
      if ((afterCreated && !ISO_RE.test(afterCreated)) || (afterSession && !SESSION_RE.test(afterSession))) {
        return json(res, 400, { error: 'invalid_cursor' });
      }
      return json(res, 200, await readLeadsPage({ afterCreated, afterSession, limit: clampInt(p.get('limit'), 100, 1, 200) }));
    }
    const after = clampInt(p.get('after'), 0, 0, Number.MAX_SAFE_INTEGER);
    return json(res, 200, await readOutboxPage(after, clampInt(p.get('limit'), 200, 1, 500)));
  } catch (err) {
    console.error(`[marketing-feed] failed: ${err && err.message}`);
    return json(res, 500, { error: 'feed_failed' });
  }
}
