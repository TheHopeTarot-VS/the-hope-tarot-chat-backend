/**
 * Lead scoring engine.
 *
 * Deliberately contains no tunable numbers — every value comes from
 * lib/scoring-config.js. Scoring is recomputed from the full signal history
 * on each turn rather than incremented, so it is idempotent: a retried
 * request can never inflate a score.
 */

import { SCORING } from './scoring-config.js';

/** Escapes regex metacharacters so keywords are matched literally. */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Word-boundary keyword match. Avoids "price" firing inside "priceless"
 * while still matching multi-word phrases like "how much".
 */
function hasKeyword(text, keywords) {
  const haystack = text.toLowerCase();
  return keywords.some((kw) => {
    const pattern = new RegExp('(^|[^a-z0-9])' + escapeRegex(kw.toLowerCase()) + '($|[^a-z0-9])', 'i');
    return pattern.test(haystack);
  });
}

/** Detects which service the visitor is asking about. First match wins. */
export function detectServiceInterest(text) {
  for (const service of SCORING.services) {
    if (hasKeyword(text, service.keywords)) return service.id;
  }
  return null;
}

export function isDateString(val) {
  const s = String(val || '').trim();
  // YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s)) return true;
  // DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY
  if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$/.test(s)) return true;
  return false;
}

/**
 * Extracts contact details from a message.
 * Only called once consent has been granted — see api/chat.js.
 */
export function extractContact(text) {
  const out = {};
  const str = String(text || '');

  const email = str.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  if (email) out.email = email[0].toLowerCase().slice(0, 254);

  // 1. Prioritize explicit labeled phone lines (Phone / WhatsApp / Mobile / Tel)
  const labeled = str.match(/(?:phone|whatsapp|mobile|tel|contact|number|phone\s*[\/\s]+\s*whatsapp)[:\s/]*(\+?\d[\d ().-]{7,17}\d)/i);
  if (labeled && !isDateString(labeled[1])) {
    const digits = labeled[1].replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) {
      out.phone = labeled[1].trim().slice(0, 32);
    }
  }

  // 2. Scan for candidate phone numbers (must have 10–15 digits to exclude 8-digit dates)
  if (!out.phone) {
    const candidates = str.match(/(?:\+?\d[\d ().-]{7,17}\d)/g) || [];
    for (const cand of candidates) {
      const trimmed = cand.trim();
      if (isDateString(trimmed)) continue; // Ignore dates like 2004-09-05 or 05-09-2004

      const digits = trimmed.replace(/\D/g, '');
      if (digits.length >= 10 && digits.length <= 15) {
        out.phone = trimmed.slice(0, 32);
        break;
      }
    }
  }

  const name = str.match(
    /\b(?:[Mm]y name is|[Ii] am|[Ii]'m|[Tt]his is|[Nn]ame[:\s]+)\s*([A-Z][a-z'\u2019-]{1,20}(?:\s+[A-Z][a-z'\u2019-]{1,20})?)/
  );
  if (name) out.name = name[1].trim().slice(0, 80);

  return out;
}

/**
 * Detects every scoring signal present in a single visitor message.
 * Returns an array of signal keys.
 */
export function detectSignals(message) {
  const signals = [];
  const text = String(message || '');

  signals.push('message_sent');
  if (text.length >= SCORING.qualityMessageMinLength) signals.push('quality_message');

  for (const key of ['pricing_question', 'consultation_intent', 'booking_intent', 'urgency']) {
    if (hasKeyword(text, SCORING.keywords[key] || [])) signals.push(key);
  }

  if (detectServiceInterest(text)) signals.push('service_interest');

  return signals;
}

/**
 * Recomputes the score from a complete tally of signals.
 *
 * @param {Record<string, number>} tally  signal key -> number of occurrences
 * @returns {{score:number, status:string, breakdown:Record<string, number>}}
 */
export function computeScore(tally) {
  const breakdown = {};
  let total = 0;

  for (const [signal, count] of Object.entries(tally)) {
    const perHit = SCORING.points[signal];
    if (typeof perHit !== 'number' || !count) continue;

    let earned = perHit * count;
    const cap = SCORING.caps[signal];
    if (typeof cap === 'number') earned = Math.min(earned, cap);

    breakdown[signal] = earned;
    total += earned;
  }

  const score = Math.max(0, Math.min(SCORING.maxScore, Math.round(total)));
  return { score, status: classify(score), breakdown };
}

/** Maps a numeric score to cold / warm / hot. */
export function classify(score) {
  if (score >= SCORING.thresholds.hot) return 'hot';
  if (score >= SCORING.thresholds.warm) return 'warm';
  return 'cold';
}

/** Points a single interaction event is worth. Unknown events score zero. */
export function pointsForEvent(eventName) {
  const key = SCORING.eventPoints[eventName];
  if (!key) return 0;
  return SCORING.points[key] || 0;
}

export { SCORING };
