/**
 * Quiet hours — "Dr. Sneha does not answer at night."
 *
 * Nothing is delivered to WhatsApp between QUIET_START and QUIET_END in IST.
 * Anything that would fall due inside that window is held and released the next
 * morning at QUIET_END, staggered across a short spread so the morning batch
 * trickles out (like a real reader working through them) rather than arriving in
 * one burst.
 *
 * IST is a fixed UTC+5:30 with NO daylight saving, which keeps the maths simple.
 * The whole backend runs in UTC; every conversion here is done against UTC so it
 * is correct no matter what timezone the serverless host is in.
 *
 * Config (all optional — defaults give 10 PM → 7 AM IST):
 *   QUIET_HOURS_ENABLED       'false' to switch the whole feature off. Default on.
 *   QUIET_START_IST_HOUR      hour (0-23) quiet begins.  Default 0 (12 AM).
 *   QUIET_END_IST_HOUR        hour (0-23) quiet ends.    Default 8 (8 AM).
 *   QUIET_MORNING_SPREAD_MIN  minutes to stagger the morning release. Default 45.
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // UTC+5:30, no DST

function clampHour(v, dflt) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : dflt;
}

const ENABLED = String(process.env.QUIET_HOURS_ENABLED ?? 'true').toLowerCase() !== 'false';
const START_H = clampHour(process.env.QUIET_START_IST_HOUR, 0);  // 12 AM IST (owner, 1 Nov)
const END_H = clampHour(process.env.QUIET_END_IST_HOUR, 8);      // 8 AM IST
const SPREAD_MIN = Math.max(0, Number(process.env.QUIET_MORNING_SPREAD_MIN ?? 45));

/** IST wall-clock parts for a given instant (read via UTC getters on a shifted copy). */
function istParts(date) {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return { h: ist.getUTCHours(), y: ist.getUTCFullYear(), mo: ist.getUTCMonth(), d: ist.getUTCDate() };
}

export function quietHoursEnabled() { return ENABLED; }

/**
 * True when `date` (default now) falls inside the IST quiet window. The window
 * may start at midnight (00:00 → 08:00) or wrap it (22:00 → 07:00).
 */
export function isQuietHours(date = new Date()) {
  if (!ENABLED) return false;
  const { h } = istParts(date);
  return START_H <= END_H
    ? (h >= START_H && h < END_H)   // same-day window
    : (h >= START_H || h < END_H);  // wraps midnight (the real case)
}

/** UTC instant of END_H:00 IST on the given IST calendar date. */
function morningUtcMs(y, mo, d) {
  return Date.UTC(y, mo, d, END_H, 0, 0) - IST_OFFSET_MS;
}

/**
 * When a message due at `date` may actually be sent. If `date` is in quiet
 * hours it returns a staggered moment in [END_H:00, END_H:00 + spread) IST (as a
 * UTC Date); otherwise `date` is returned unchanged.
 */
export function releaseTime(date = new Date()) {
  if (!isQuietHours(date)) return date;
  const p = istParts(date);
  let { y, mo, d } = p;
  if (p.h >= END_H) {
    // Evening block of a window that wraps midnight → the next END_H is TOMORROW morning (IST).
    const next = new Date(Date.UTC(y, mo, d) + 24 * 60 * 60 * 1000);
    y = next.getUTCFullYear(); mo = next.getUTCMonth(); d = next.getUTCDate();
  }
  const stagger = Math.floor(Math.random() * SPREAD_MIN * 60 * 1000);
  return new Date(morningUtcMs(y, mo, d) + stagger);
}
