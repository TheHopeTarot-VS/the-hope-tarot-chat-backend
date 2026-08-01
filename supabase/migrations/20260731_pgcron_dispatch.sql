-- ============================================================================
-- The Hope Tarot — 10-minute reading dispatch using Supabase pg_cron
--
-- WHY: Vercel Hobby only allows once-daily cron jobs, which is far too coarse
-- for a 30-min–6-hr delivery window. Supabase includes pg_cron + pg_net on the
-- FREE tier, so the database itself can call the dispatcher every 10 minutes.
-- No Make.com, no external service, no Vercel Pro.
--
-- HOW TO RUN
--   1. Replace PASTE_YOUR_CRON_SECRET_HERE below with the CRON_SECRET value
--      from Vercel → Settings → Environment Variables.
--   2. Paste the whole file into Supabase → SQL Editor → Run.
--
-- Safe to re-run: the job is unscheduled first, so you never get duplicates.
-- (Duplicate dispatch runs would be harmless anyway — rows are claimed
-- atomically, pending → sending — but a clean single job is easier to reason about.)
-- ============================================================================

-- 1. Enable the two extensions (both free-tier on Supabase).
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 2. Remove any previous version of this job so re-running is idempotent.
SELECT cron.unschedule('dispatch-tarot-readings')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dispatch-tarot-readings');

-- 3. Schedule the dispatcher every 10 minutes.
--    net.http_get is asynchronous: it queues the request and returns immediately,
--    so the cron tick never blocks on AiSensy.
SELECT cron.schedule(
  'dispatch-tarot-readings',
  '*/10 * * * *',
  $job$
    SELECT net.http_get(
      url     := 'https://api.thehopetarot.in/api/dispatch-readings',
      headers := jsonb_build_object(
        'Authorization', 'Bearer PASTE_YOUR_CRON_SECRET_HERE'
      ),
      timeout_milliseconds := 55000
    );
  $job$
);

-- ---------------------------------------------------------------------------
-- VERIFY  (run these separately after scheduling)
-- ---------------------------------------------------------------------------
-- Is the job registered and active?
--   SELECT jobid, jobname, schedule, active FROM cron.job
--   WHERE jobname = 'dispatch-tarot-readings';
--
-- Did the last runs succeed? ('succeeded' = the SQL ran; see below for the HTTP result)
--   SELECT status, return_message, start_time
--   FROM cron.job_run_details
--   WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'dispatch-tarot-readings')
--   ORDER BY start_time DESC LIMIT 10;
--
-- What did the endpoint actually return? (200 + {"sent":N} means readings went out)
--   SELECT id, status_code, content, created
--   FROM net._http_response ORDER BY created DESC LIMIT 10;
--
-- Are any readings still stuck waiting?
--   SELECT session_id, full_name, reading_status, reading_send_at
--   FROM public.leads
--   WHERE reading_status = 'pending' AND reading_send_at <= now()
--   ORDER BY reading_send_at;
--
-- ---------------------------------------------------------------------------
-- TO STOP / REMOVE
--   SELECT cron.unschedule('dispatch-tarot-readings');
-- ---------------------------------------------------------------------------
