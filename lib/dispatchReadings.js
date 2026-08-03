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

import { db, updateLead, insertEvent, insertMessages } from './supabase.js';
import { sendReadingTemplate } from './aisensy.js';
import { generateReading, isPlaceholderReading, GRACEFUL_FALLBACK } from './reading.js';

// A reading whose send is overdue by more than this, and which still cannot be
// generated, is sent with the graceful wording rather than left pending
// forever. Bounded so a prolonged LLM outage never strands a customer.
const GRACEFUL_AFTER_MS = 3 * 60 * 60 * 1000; // 3 hours past due

// A 'sending' claim older than this is assumed abandoned (the run that claimed
// it was killed) and is returned to the queue by the next dispatch.
const STUCK_CLAIM_MS = 8 * 60 * 1000; // 8 minutes

// Regeneration is only attempted when at least this much of the run's budget
// remains, so a row can never be claimed and then abandoned mid-generation.
const REGEN_MIN_BUDGET_MS = 22_000;

// Nobody is waiting on a dispatch run — the reading is already late by design —
// so generation here gets far longer than at submit time, where the visitor is
// watching a loading screen. This is what makes a slow LLM a non-issue.
const REGEN_MAX_TIMEOUT_MS = 22_000; // per attempt; two attempts are made
const REGEN_SEND_RESERVE_MS = 8_000;

/**
 * @param {Object}  [opts]
 * @param {number}  [opts.limit=15]   max readings to send in this run
 * @param {string}  [opts.reason]     label for logs ('cron' | 'piggyback')
 * @param {number}  [opts.budgetMs]   stop starting new sends after this long
 */
export async function dispatchDueReadings({ limit = 15, reason = 'cron', budgetMs = 52_000 } = {}) {
  const startedAt = Date.now();
  let supabase;
  try {
    supabase = db();
  } catch {
    return { ok: false, error: 'supabase_not_configured', due: 0, sent: 0, failed: 0, skipped: 0 };
  }

  const nowIso = new Date().toISOString();

  // RECOVERY — a row claimed as 'sending' whose run then died (function killed
  // mid-regeneration, for instance) would otherwise sit stranded forever. Any
  // claim older than STUCK_CLAIM_MS goes back in the queue. Safe: a claim only
  // lives this long if the run that made it never finished.
  const staleBefore = new Date(Date.now() - STUCK_CLAIM_MS).toISOString();
  const { data: recovered } = await supabase
    .from('leads')
    .update({ reading_status: 'pending' })
    .eq('reading_status', 'sending')
    .lt('updated_at', staleBefore)
    .select('session_id');
  if (recovered && recovered.length) {
    console.warn(`[dispatch:${reason}] RECOVERED ${recovered.length} stuck claim(s): ${recovered.map(r => r.session_id).join(', ')}`);
  }

  const { data: due, error } = await supabase
    .from('leads')
    .select('session_id, full_name, phone, dob, place_of_birth, question, card_summary, card_1, card_2, card_3, star_rating, reading_send_at')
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
    let readingText = msg?.content || '';

    // SELF-HEAL: if the LLM failed at submit time there is either no reading or
    // an old placeholder. Generate it now rather than sending a card list with
    // no answer — this is the failure the customer actually sees.
    if (isPlaceholderReading(readingText)) {
      // Only start generating if there is genuinely time to finish AND send.
      // Otherwise hand the row straight back — a claim abandoned mid-generation
      // is what strands a reading in 'sending'.
      const budgetLeft = budgetMs - (Date.now() - startedAt);
      if (budgetLeft < REGEN_MIN_BUDGET_MS) {
        await updateLead(sid, { reading_status: 'pending' });
        skipped++;
        console.warn(`[dispatch:${reason}] REGEN_DEFERRED session=${sid} budgetLeftMs=${budgetLeft}`);
        continue;
      }

      console.log(`[dispatch:${reason}] REGENERATING session=${sid} (stored reading missing or placeholder)`);
      const fresh = await generateReading(
        {
          name: lead.full_name,
          dob: lead.dob,
          pob: lead.place_of_birth,
          question: lead.question,
          cards,
        },
        // TWO attempts rather than one long one. Successful generations return
        // in 6-24s; failures stall to the full timeout instead of nearly
        // finishing, so a second shorter try beats waiting longer on a stall.
        {
          timeoutMs: Math.min(REGEN_MAX_TIMEOUT_MS, Math.floor((budgetLeft - REGEN_SEND_RESERVE_MS) / 2)),
          attempts: 2,
          label: `dispatch:${reason}:${sid}`,
        }
      );

      if (fresh) {
        readingText = fresh;
        await insertMessages(sid, [{ role: 'assistant', content: fresh }]).catch(() => {});
        console.log(`[dispatch:${reason}] REGENERATED session=${sid} chars=${fresh.length}`);
      } else {
        const overdueMs = Date.now() - new Date(lead.reading_send_at).getTime();
        if (overdueMs < GRACEFUL_AFTER_MS) {
          // Put it back and try again on the next tick — better a short delay
          // than delivering a reading with no answer in it.
          await updateLead(sid, { reading_status: 'pending' });
          skipped++;
          console.warn(`[dispatch:${reason}] REQUEUED session=${sid} (generation failed, ${Math.round(overdueMs / 60000)}min overdue)`);
          continue;
        }
        readingText = GRACEFUL_FALLBACK;
        console.warn(`[dispatch:${reason}] GRACEFUL_SEND session=${sid} (still failing after 3h overdue)`);
      }
    }

    const waResult = await sendReadingTemplate({
      phone: lead.phone,
      name: lead.full_name,
      question: lead.question,
      cardSummary: lead.card_summary,
      cards,
      readingText,
      starRating: lead.star_rating,
    });

    if (waResult.ok) {
      await updateLead(sid, {
        reading_status: 'sent',
        whatsapp_sent: true,
        whatsapp_msg_id: waResult.msgId || null,
      });
      // "delivered" = AiSensy accepted the send; WhatsApp-level delivery has no
      // feedback on the campaign API. dest records the exact number targeted.
      await insertEvent(sid, 'whatsapp_reading_delivered', 0, { msg_id: waResult.msgId || null, dest: waResult.dest || null });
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
      await insertEvent(sid, 'whatsapp_reading_failed', 0, { error: waResult.error || null, dest: waResult.dest || null });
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
