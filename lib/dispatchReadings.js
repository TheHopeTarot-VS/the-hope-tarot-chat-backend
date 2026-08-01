/**
 * Drains scheduled readings that are now due and sends them via AiSensy.
 *
 * Called from two places:
 *   1. api/dispatch-readings.js — the cron/webhook endpoint (larger batch).
 *   2. api/chat.js background work — an opportunistic drain on each new
 *      submission (small batch). This is what makes delivery work WITHOUT any
 *      external scheduler: traffic to the site keeps the queue moving.
 *
 * Safe to run concurrently: each row is claimed atomically (pending → sending),
 * so a reading can never be sent twice even if the cron and a live request
 * overlap.
 */

import { db, updateLead, insertEvent } from './supabase.js';
import { sendReadingTemplate } from './aisensy.js';

const READING_FALLBACK =
  'Your personalised tarot reading from Dr. Sneha Jain is ready. Our team will share the full guidance with you shortly.';

/**
 * @param {Object}  [opts]
 * @param {number}  [opts.limit=15]   max readings to send in this run
 * @param {string}  [opts.reason]     label for logs ('cron' | 'piggyback')
 * @param {number}  [opts.budgetMs]   stop starting new sends after this long
 */
export async function dispatchDueReadings({ limit = 15, reason = 'cron', budgetMs = 45_000 } = {}) {
  const startedAt = Date.now();
  let supabase;
  try {
    supabase = db();
  } catch {
    return { ok: false, error: 'supabase_not_configured', due: 0, sent: 0, failed: 0, skipped: 0 };
  }

  const nowIso = new Date().toISOString();
  const { data: due, error } = await supabase
    .from('leads')
    .select('session_id, full_name, phone, question, card_summary, card_1, card_2, card_3, star_rating')
    .eq('reading_status', 'pending')
    .lte('reading_send_at', nowIso)
    .order('reading_send_at', { ascending: true })
    .limit(limit);

  if (error) {
    console.error(`[dispatch:${reason}] query failed:`, error.message);
    return { ok: false, error: 'query_failed', due: 0, sent: 0, failed: 0, skipped: 0 };
  }

  const dueCount = (due || []).length;
  if (dueCount === 0) return { ok: true, due: 0, sent: 0, failed: 0, skipped: 0 };

  console.log(`[dispatch:${reason}] ${dueCount} reading(s) due`);

  let sent = 0, failed = 0, skipped = 0;

  for (const lead of due) {
    if (Date.now() - startedAt > budgetMs) {
      skipped += 1;
      console.warn(`[dispatch:${reason}] time budget reached — leaving the rest pending`);
      break;
    }

    const sid = lead.session_id;

    // Atomic claim: only one runner can flip pending → sending.
    const { data: claimed } = await supabase
      .from('leads')
      .update({ reading_status: 'sending' })
      .eq('session_id', sid)
      .eq('reading_status', 'pending')
      .select('session_id');
    if (!claimed || claimed.length === 0) { skipped++; continue; }

    // The reading text was stored at submission time.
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
      console.log(`[dispatch:${reason}] READING_SENT session=${sid} msgId=${waResult.msgId || 'none'}`);
    } else if (waResult.error === 'aisensy_not_configured') {
      // No API key — un-claim and stop; every send this run would fail the same way.
      await updateLead(sid, { reading_status: 'pending' });
      skipped++;
      console.warn(`[dispatch:${reason}] AISENSY not configured — leaving readings pending`);
      break;
    } else {
      await updateLead(sid, { reading_status: 'failed' });
      await insertEvent(sid, 'whatsapp_reading_failed', 0, { error: waResult.error || null });
      failed++;
      console.error(
        `[dispatch:${reason}] READING_FAILED session=${sid} error=${waResult.error || 'unknown'} httpStatus=${waResult.status ?? 'n/a'}`
      );
    }
  }

  const summary = { ok: true, due: dueCount, sent, failed, skipped, ms: Date.now() - startedAt };
  console.log(`[dispatch:${reason}]`, JSON.stringify(summary));
  return summary;
}
