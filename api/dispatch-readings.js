/**
 * GET/POST /api/dispatch-readings
 *
 * Cron/webhook entry point for the DELAYED reading message. Leads are scheduled
 * by api/chat.js (reading_send_at, inside the queue window shown to the user);
 * this drains the ones that are now due.
 *
 * NOTE: on the Hobby plan Vercel Cron only fires once per day, so the primary
 * driver is the opportunistic drain inside api/chat.js background work — see
 * lib/dispatchReadings.js. This endpoint remains for the daily safety-net cron
 * and for any external scheduler (Make.com, cron-job.org).
 *
 * Auth: requires  Authorization: Bearer <CRON_SECRET>  (fail closed).
 * Vercel Cron attaches that header automatically when CRON_SECRET is set.
 *
 * A row that crashes mid-send stays 'sending' and is NOT retried automatically
 * (no double-send); requeue manually if needed:
 *   update public.leads set reading_status='pending'
 *   where reading_status='sending' and updated_at < now() - interval '30 minutes';
 */

import { dispatchDueReadings } from '../lib/dispatchReadings.js';
import { sendDueReminders } from '../lib/reminders.js';
import { sendDueReadingSuggestions } from '../lib/readingSuggestion.js';
import { runPaidFollowupTick } from '../lib/paidFollowup.js';

export default async function handler(req, res) {
  const startedAt = Date.now();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  // ── Auth (fail closed) ─────────────────────────────────────────────────────
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  if (!secret || auth !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const configuredLimit = Number(process.env.DISPATCH_BATCH_LIMIT ?? 60);
  const batchLimit = Number.isFinite(configuredLimit)
    ? Math.max(1, Math.min(60, Math.floor(configuredLimit)))
    : 60;
  const result = await dispatchDueReadings({ limit: batchLimit, reason: 'cron', budgetMs: 52_000 });

  // 1-hour "you haven't asked yet" nudge. No-op unless the reminder campaign env
  // is set; never allowed to fail the reading dispatch response.
  await sendDueReminders({ limit: 20, reason: 'cron' }).catch((e) => {
    console.error(`[reminder:cron] failed: ${e?.message || e}`);
  });

  // 1-2 hour "talk to a live expert" follow-up after a delivered reading. No-op
  // unless its campaign env is set; stops starting sends before the function's
  // 60s limit and never fails the reading dispatch response.
  await sendDueReadingSuggestions({ limit: 20, reason: 'cron', deadline: startedAt + 50_000 }).catch((e) => {
    console.error(`[suggestion:cron] failed: ${e?.message || e}`);
  });

  // Paid follow-up questions: runs LAST so it can never delay the readings,
  // reminders or suggestions above, and only with whatever time is left.
  // No-op unless Razorpay keys are configured; never fails this response.
  if (Date.now() < startedAt + 54_000) {
    await runPaidFollowupTick({ deadline: startedAt + 56_000 }).catch((e) => {
      console.error(`[paid:cron] failed: ${e?.message || e}`);
    });
  }

  if (!result.ok && result.error === 'supabase_not_configured') {
    return res.status(503).json({ error: 'supabase_not_configured' });
  }
  if (!result.ok) {
    return res.status(500).json(result);
  }
  return res.status(200).json(result);
}
