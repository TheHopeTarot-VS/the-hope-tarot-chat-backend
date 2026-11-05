/**
 * GET /api/team-leads-sync — read-only feed of public.team_leads for the
 * team's Google Sheet (Apps Script in scripts/team-leads-sheet.gs).
 *
 * Auth: Authorization: Bearer <TEAM_SHEET_SECRET>. When the secret is not set
 * the endpoint answers 404, so deploying this file changes nothing until the
 * secret is configured.
 *
 * Modes
 *   ?mode=full&after=<session_id>&limit=<1..1000>
 *       Every lead, in session_id order, one page at a time (first load).
 *   ?since=<iso>
 *       Only the leads that changed after that time (lead updated, reading
 *       delivered, suggestion tapped, feedback / paid question changed), via
 *       public.team_leads_changed_since. The sheet calls this every minute.
 *
 * Rows are arrays in COLUMNS order. Times are IST, formatted for Sheets.
 * This endpoint never writes anything.
 */

import { timingSafeEqual } from 'node:crypto';
import { db } from '../lib/supabase.js';
import { json } from '../lib/http.js';

export const COLUMNS = [
  'lead_created_ist', 'name', 'phone', 'dob', 'age', 'city', 'question', 'concern',
  'lead_stars', 'star_concern', 'star_age', 'star_city', 'star_keywords', 'routing_star_rating',
  'cards', 'reading_status', 'reading_due_ist', 'reading_sent_ist', 'reading_feedback',
  'suggestion_sent_ist', 'suggestion_reply', 'suggestion_reply_ist',
  'paid_question_status', 'paid_rupees', 'paid_ist', 'source', 'utm_campaign',
  'last_updated_ist', 'session_id',
];

const ISO_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})$/;
const SESSION_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
// "2026-10-29T14:03:11.123" (IST, no zone) -> "2026-10-29 14:03:11", which Sheets reads as a date-time.
const IST_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?$/;

function authorized(req) {
  const secret = process.env.TEAM_SHEET_SECRET || '';
  const got = Buffer.from(String(req.headers.authorization || ''));
  const want = Buffer.from(`Bearer ${secret}`);
  return Boolean(secret) && got.length === want.length && timingSafeEqual(got, want);
}

const clampInt = (v, def, min, max) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

export function toRow(r) {
  return COLUMNS.map((c) => {
    const v = r[c];
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') {
      const m = c.endsWith('_ist') ? v.match(IST_RE) : null;
      return m ? `${m[1]} ${m[2]}` : v;
    }
    return v;
  });
}

async function readFullPage(after, limit) {
  let q = db().from('team_leads').select(COLUMNS.join(', ')).order('session_id', { ascending: true }).limit(limit);
  if (after) q = q.gt('session_id', after);
  const { data, error } = await q;
  if (error) throw new Error(`team_leads_page: ${error.message}`);
  const rows = data || [];
  return { rows: rows.map(toRow), next_after: rows.length === limit ? rows.at(-1).session_id : null };
}

async function readChangedSince(since) {
  const { data, error } = await db().rpc('team_leads_changed_since', { p_since: since });
  if (error) throw new Error(`team_leads_changed: ${error.message}`);
  return { rows: (data || []).map(toRow) };
}

export default async function handler(req, res) {
  if (!process.env.TEAM_SHEET_SECRET) return json(res, 404, { error: 'not_found' });
  if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });
  if (!authorized(req)) return json(res, 401, { error: 'unauthorized' });

  // Taken before the read, so the sheet's next ?since never skips a change.
  const serverTime = new Date().toISOString();
  const p = new URL(req.url, 'http://x').searchParams;
  try {
    if (p.get('mode') === 'full') {
      const after = p.get('after') || '';
      if (after && !SESSION_RE.test(after)) return json(res, 400, { error: 'invalid_after' });
      const page = await readFullPage(after, clampInt(p.get('limit'), 500, 1, 1000));
      return json(res, 200, { columns: COLUMNS, server_time: serverTime, ...page });
    }
    const since = p.get('since') || '';
    if (!ISO_RE.test(since) || Number.isNaN(Date.parse(since))) return json(res, 400, { error: 'invalid_since' });
    return json(res, 200, { columns: COLUMNS, server_time: serverTime, ...(await readChangedSince(since)) });
  } catch (e) {
    console.error(`[team-leads-sync] ${e?.message || e}`);
    return json(res, 500, { error: 'sync_failed' });
  }
}
