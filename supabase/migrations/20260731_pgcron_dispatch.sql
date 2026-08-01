-- ============================================================================
-- The Hope Tarot — 10-minute reading dispatch using Supabase pg_cron
--
-- WHY: Vercel Hobby only allows once-daily cron jobs, far too coarse for a
-- 30-min–6-hr delivery window. Supabase includes pg_cron + pg_net on the FREE
-- tier, so the database itself calls the dispatcher every 10 minutes.
-- No Make.com, no external service, no Vercel Pro.
--
-- STATUS: steps 1–3 are ALREADY APPLIED to the live database (job 'dispatch-
-- tarot-readings', jobid 4, active). Step 4 — storing the secret — is the only
-- outstanding item and must be run by a human, since it contains a credential.
--
-- The Bearer token is read from Supabase Vault at run time, so the secret is
-- NOT stored in the job definition in cron.job.
-- ============================================================================

-- 1. Extensions (both free-tier on Supabase). [APPLIED]
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 2. Drop any previous version so re-running is idempotent. [APPLIED]
SELECT cron.unschedule('dispatch-tarot-readings')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dispatch-tarot-readings');

-- 3. Schedule the dispatcher every 10 minutes. [APPLIED]
--    net.http_get is asynchronous — it queues the request and returns
--    immediately, so the cron tick never blocks on AiSensy.
SELECT cron.schedule(
  'dispatch-tarot-readings',
  '*/10 * * * *',
  $job$
    SELECT net.http_get(
      url     := 'https://api.thehopetarot.in/api/dispatch-readings',
      headers := jsonb_build_object(
        'Authorization',
        'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets
                      WHERE name = 'cron_secret')
      ),
      timeout_milliseconds := 55000
    );
  $job$
);

-- ---------------------------------------------------------------------------
-- 4. ⚠️ STILL TO DO — store the CRON_SECRET in Vault (run this yourself).
--    Replace the first argument with the CRON_SECRET value from
--    Vercel → Settings → Environment Variables. Until this runs, the cron job
--    fires but the endpoint answers 401 (no readings are sent).
-- ---------------------------------------------------------------------------
--    Idempotent — safe to re-run whenever you rotate the secret:
--
-- DELETE FROM vault.secrets WHERE name = 'cron_secret';
-- SELECT vault.create_secret(
--   'PASTE_YOUR_CRON_SECRET_HERE',
--   'cron_secret',
--   'Bearer token used by the dispatch-tarot-readings cron job'
-- );
--
-- ⚠️ The SAME value must also be set as CRON_SECRET in Vercel, and Vercel needs
--    a REDEPLOY afterwards — env vars are baked into a deployment, so changing
--    the variable alone leaves the old value live and the cron keeps 401-ing.

-- ---------------------------------------------------------------------------
-- VERIFY (run separately)
-- ---------------------------------------------------------------------------
-- Job registered and active?
--   SELECT jobid, jobname, schedule, active FROM cron.job;
--
-- Is the secret stored? (names only — never select decrypted_secret casually)
--   SELECT name FROM vault.secrets;
--
-- Did the ticks run?
--   SELECT status, return_message, start_time FROM cron.job_run_details
--   WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'dispatch-tarot-readings')
--   ORDER BY start_time DESC LIMIT 10;
--
-- What did the endpoint return? 200 + {"sent":N} means readings went out;
-- 401 means the Vault secret is missing or does not match Vercel.
--   SELECT status_code, content, created FROM net._http_response
--   ORDER BY created DESC LIMIT 10;
--
-- Anything still waiting?
--   SELECT session_id, full_name, reading_status, reading_send_at
--   FROM public.leads
--   WHERE reading_status = 'pending' AND reading_send_at <= now()
--   ORDER BY reading_send_at;
--
-- ---------------------------------------------------------------------------
-- TO STOP:  SELECT cron.unschedule('dispatch-tarot-readings');
-- ---------------------------------------------------------------------------
