/**
 * GET/POST /api/dispatch-readings
 *
 * Cron-driven dispatcher for the DELAYED reading message. Leads are scheduled by
 * api/chat.js (reading_send_at, within the queue window shown to the user). This
 * endpoint — pinged every ~10 min by Make.com or Vercel Cron — finds readings
 * that are now due and sends them to WhatsApp via AiSensy.
 *
 * Auth: requires  Authorization: Bearer <CRON_SECRET>  (fail closed).
 * Safety: each row is claimed atomically (pending → sending) so overlapping runs
 * never double-send. A row that crashes mid-send stays 'sending' and is NOT
 * retried automatically (no double-send); requeue manually if needed:
 *   update public.leads set reading_status='pending'
 *   where reading_status='sending' and updated_at < now() - interval '30 minutes';
 */

import { db, updateLead, insertEvent } from '../lib/supabase.js';
import { sendReadingTemplate } from '../lib/aisensy.js';

const BATCH = 15;                 // keep the run well under maxDuration (60s)
const READING_FALLBACK =
  'Your personalised tarot reading from Dr. Sneha Jain is ready. Our team will share the full guidance with you shortly.';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  // ── Auth (fail closed) ─────────────────────────────────────────────────────
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  if (!secret || auth !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  let supabase;
  try {
    supabase = db();
  } catch {
    return res.status(503).json({ error: 'supabase_not_configured' });
  }

  const nowIso = new Date().toISOString();

  // ── Find readings that are now due ─────────────────────────────────────────
  const { data: due, error } = await supabase
    .from('leads')
    .select('session_id, full_name, phone, question, card_summary, card_1, card_2, card_3, star_rating')
    .eq('reading_status', 'pending')
    .lte('reading_send_at', nowIso)
    .order('reading_send_at', { ascending: true })
    .limit(BATCH);

  if (error) {
    console.error('[dispatch] query failed:', error.message);
    return res.status(500).json({ error: 'query_failed', detail: error.message });
  }

  let sent = 0, failed = 0, skipped = 0;

  for (const lead of due || []) {
    const sid = lead.session_id;

    // Atomic claim: only one runner can flip pending → sending.
    const { data: claimed } = await supabase
      .from('leads')
      .update({ reading_status: 'sending' })
      .eq('session_id', sid)
      .eq('reading_status', 'pending')
      .select('session_id');
    if (!claimed || claimed.length === 0) { skipped++; continue; }

    // Fetch the reading text stored at submission time.
    const { data: msg } = await supabase
      .from('chat_messages')
      .select('content')
      .eq('session_id', sid)
      .eq('role', 'assistant')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const cards = [lead.card_1, lead.card_2, lead.card_3].filter(Boolean);
    const waResult = await sendReadingTemplate({
      phone: lead.phone,
      name: lead.full_name,
      question: lead.question,
      cardSummary: lead.card_summary,
      cards,
      readingText: msg?.content || READING_FALLBACK,
      starRating: lead.star_rating,
    });

    if (waResult.ok) {
      await updateLead(sid, {
        reading_status: 'sent',
        whatsapp_sent: true,
        whatsapp_msg_id: waResult.msgId || null,
      });
      await insertEvent(sid, 'whatsapp_reading_delivered', 0, { msg_id: waResult.msgId || null });
      sent++;
    } else if (waResult.error === 'aisensy_not_configured') {
      // No API key yet — un-claim so it retries once configured, and stop early
      // (every send this run would fail the same way).
      await updateLead(sid, { reading_status: 'pending' });
      skipped++;
      console.warn('[dispatch] AISENSY not configured — leaving readings pending');
      break;
    } else {
      await updateLead(sid, { reading_status: 'failed' });
      await insertEvent(sid, 'whatsapp_reading_failed', 0, { error: waResult.error || null });
      failed++;
      console.error('[dispatch] reading send failed for', sid, waResult.error);
    }
  }

  const summary = { ok: true, due: (due || []).length, sent, failed, skipped };
  console.log('[dispatch]', JSON.stringify(summary));
  return res.status(200).json(summary);
}
