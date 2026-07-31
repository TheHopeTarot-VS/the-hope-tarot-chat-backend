/**
 * Post-response background work on Vercel.
 *
 * WHY THIS EXISTS
 * ---------------
 * On Vercel (AWS Lambda) the serverless instance is FROZEN the moment the
 * handler's promise resolves. A bare fire-and-forget call after the response —
 *
 *     json(res, 200, payload);
 *     doBackgroundWork();          // <-- not awaited: silently killed
 *
 * — returns from the handler immediately, so the pending I/O (LLM call, AiSensy
 * send, Supabase writes) is suspended and usually never runs. No error is
 * raised; the work simply vanishes, which is why nothing appeared in the runtime
 * logs downstream of the response.
 *
 * `waitUntil()` is the Vercel primitive for exactly this: the response is
 * flushed to the client immediately while the instance stays alive until the
 * promise settles (bounded by the function's maxDuration).
 *
 * If @vercel/functions is ever unavailable we fall back to awaiting the work
 * inline — the response has already been written, so the client is unaffected;
 * only the instance lives a little longer. Correctness is preserved either way.
 */

let waitUntilFn; // undefined = unresolved, null = unavailable, fn = available

async function getWaitUntil() {
  if (waitUntilFn !== undefined) return waitUntilFn;
  try {
    const mod = await import('@vercel/functions');
    waitUntilFn = typeof mod.waitUntil === 'function' ? mod.waitUntil : null;
  } catch {
    waitUntilFn = null;
  }
  return waitUntilFn;
}

/**
 * Keeps `work` alive after the HTTP response has been sent.
 * Never throws — failures are logged, never surfaced to the caller (the
 * response is already committed, so throwing here would be unrecoverable).
 *
 * @param {() => Promise<void>} work
 * @param {string} label  log prefix, e.g. 'chat:bg'
 */
export async function runAfterResponse(work, label = 'background') {
  const startedAt = Date.now();

  const task = Promise.resolve()
    .then(work)
    .catch((err) => {
      console.error(`[${label}] unhandled failure:`, err?.message || String(err));
    });

  const wu = await getWaitUntil();
  if (wu) {
    try {
      wu(task);
      console.log(`[${label}] deferred via waitUntil (response already sent)`);
      return;
    } catch (err) {
      // e.g. called outside a request context — fall through to inline await
      // rather than dropping the work.
      console.warn(`[${label}] waitUntil rejected the task — awaiting inline:`, err?.message || String(err));
    }
  } else {
    console.warn(`[${label}] waitUntil unavailable — awaiting inline`);
  }

  await task;
  console.log(`[${label}] inline completion in ${Date.now() - startedAt}ms`);
}
