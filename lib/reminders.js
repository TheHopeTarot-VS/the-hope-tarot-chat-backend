// lib/reminders.js
//
// One-hour "you didn't ask your question yet" nudge. A direct-WhatsApp visitor
// who opened the chat but never gave a usable question rests in
// wa_direct_sessions.status = 'awaiting_info'. If they are still there after
// REMINDER_AFTER_MINUTES, send reminder_massage_v1 ONCE.
//
// GATING: no-op unless AISENSY_CAMPAIGN_NAME_REMINDER is set.
// SCHEMA: requires a reminder_sent_at column (DDL is manual — see below):
//   ALTER TABLE wa_direct_sessions ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;
//
// reminder_massage_v1 is a static, variable-free template, so it delivers even
// outside the 24h WhatsApp session window.

import { db } from './supabase.js';
import { isQuietHours } from './quietHours.js';
import { sendWhatsAppTemplate } from './aisensy.js';
import { maskPhone } from './phone.js';

function reminderAfterMs() {
  const min = Number(process.env.REMINDER_AFTER_MINUTES);
  return (Number.isFinite(min) && min > 0 ? min : 60) * 60 * 1000;
}

// Upper age bound: never nudge stale/cold leads. The reminder is a "you just
// forgot" prompt; a lead that has sat in awaiting_info for days is cold, and
// messaging it now reads as spam and hurts the WhatsApp quality rating. Only
// leads whose last activity is within this window get a reminder.
function reminderMaxAgeMs() {
  const hrs = Number(process.env.REMINDER_MAX_AGE_HOURS);
  return (Number.isFinite(hrs) && hrs > 0 ? hrs : 24) * 60 * 60 * 1000;
}

// A real-life CONCERN keyword means the person DID attempt to ask their question,
// even if the classifier could not cleanly extract it. That is not "never asked",
// so it must not trigger the nudge. Name/DOB/greeting/ad-boilerplate carry no
// concern word and remain eligible. (English + Hinglish + Devanagari markers.)
const CONCERN_ATTEMPT_RE = /\b(love|lover|marriage|marry|shaad?i|rishta|relationship|partner|husband|wife|pati|patni|boyfriend|girlfriend|breakup|divorce|talaq|pyaar|pyar|career|job|naukri|nokri|business|vyapar|kaam|promotion|salary|money|paisa|paise|finance|financial|loan|debt|karza|health|bimari|pregnan|conceiv|baby|bacch?a|child|beta|beti|santaan|aulad|future|bhavishya|study|studies|exam|padhai|visa|abroad|property|court|case)\b|(?:शादी|विवाह|रिश्ता|प्यार|पति|पत्नी|नौकरी|करियर|व्यापार|पैसा|पैसे|कर्ज|स्वास्थ्य|गर्भ|बच्चा|संतान|बेटा|बेटी|भविष्य|पढ़ाई)/i;

/**
 * Sends the 1-hour reminder to due, un-reminded, non-intervened intake sessions.
 * Atomic per-row claim on reminder_sent_at prevents double sends across the cron
 * and piggyback callers. Best-effort and self-healing: a failed send resets the
 * claim so a later pass retries. Never throws.
 *
 * @returns {Promise<{ok:boolean, due?:number, sent?:number, skipped?:number, error?:string}>}
 */
export async function sendDueReminders({ limit = 10, reason = 'cron' } = {}) {
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_REMINDER;
  if (!campaign) return { ok: true, skipped: 0, sent: 0, due: 0 };
  if (isQuietHours()) return { ok: true, skipped: 0, sent: 0, due: 0, quiet: true };

  const cutoff = new Date(Date.now() - reminderAfterMs()).toISOString();
  const oldest = new Date(Date.now() - reminderMaxAgeMs()).toISOString();
  const { data: due, error } = await db()
    .from('wa_direct_sessions')
    .select('id, phone, extracted_name, raw_message')
    .eq('status', 'awaiting_info')
    .eq('chat_state', 'bot')
    .is('intervened_at', null)
    .is('reminder_sent_at', null)
    .is('lead_session_id', null)  // NEVER remind a session that already produced a lead (question received)
    .lte('updated_at', cutoff)   // older than REMINDER_AFTER_MINUTES
    .gte('updated_at', oldest)   // but not older than REMINDER_MAX_AGE_HOURS (skip cold leads)
    .order('updated_at', { ascending: true })
    .limit(limit);

  if (error) {
    // A missing column (schema not yet applied) shows up here — log and no-op.
    console.error(`[reminder:${reason}] query failed: ${error.message}`);
    return { ok: false, error: 'reminder_query_failed', due: 0, sent: 0, skipped: 0 };
  }

  let sent = 0;
  let skipped = 0;
  for (const row of due || []) {
    // Atomic claim: only the runner that flips reminder_sent_at from NULL sends.
    const nowIso = new Date().toISOString();
    const { data: claimed } = await db()
      .from('wa_direct_sessions')
      .update({ reminder_sent_at: nowIso })
      .eq('id', row.id)
      .is('reminder_sent_at', null)
      .select('id');
    if (!claimed || !claimed.length) { skipped++; continue; }

    // GUARD 1 — the question was received on ANOTHER session for this phone (a
    // later message that became a lead), so this awaiting_info row is stale.
    // Covers: reading already sent, and question asked but reading still pending
    // (quiet hours / technical). Leaving reminder_sent_at set suppresses it.
    const { data: leadRows } = await db().from('leads').select('session_id').eq('phone', row.phone).limit(1);
    if (leadRows && leadRows.length) {
      console.log(`[reminder:${reason}] SKIP_HAS_LEAD dest=${maskPhone(row.phone)} (question already received)`);
      skipped++; continue;
    }
    // GUARD 2 — they DID name a real-life concern but it could not be cleanly
    // extracted. That is "asked but hard to parse", not "never asked" — do not nudge.
    if (CONCERN_ATTEMPT_RE.test(String(row.raw_message || ''))) {
      console.log(`[reminder:${reason}] SKIP_QUESTION_ATTEMPT dest=${maskPhone(row.phone)}`);
      skipped++; continue;
    }

    let ok = false;
    try {
      const res = await sendWhatsAppTemplate({
        phone: row.phone,
        name: row.extracted_name || 'Seeker',
        campaign,
        params: [], // static template, no variables
        tags: [],
        attributes: {},
      });
      ok = res.ok;
      if (!ok) console.warn(`[reminder:${reason}] send failed dest=${maskPhone(row.phone)} err=${res.error || ''}`);
    } catch (err) {
      console.warn(`[reminder:${reason}] send threw dest=${maskPhone(row.phone)} reason=${err?.message || err}`);
    }

    if (ok) {
      sent++;
    } else {
      // Release the claim so a later pass can retry.
      await db().from('wa_direct_sessions').update({ reminder_sent_at: null }).eq('id', row.id).catch(() => {});
      skipped++;
    }
  }

  if ((due || []).length) console.log(`[reminder:${reason}] due=${due.length} sent=${sent} skipped=${skipped}`);
  return { ok: true, due: (due || []).length, sent, skipped };
}
