/**
 * Reading generation — shared by api/chat.js (at submit) and
 * lib/dispatchReadings.js (at send time).
 *
 * WHY IT LIVES HERE: the LLM occasionally times out. It used to store a
 * placeholder ("your cards have been drawn, I am reviewing them") which was
 * then delivered to the customer AS their reading — they paid attention for a
 * card list and no answer. Now a failure stores nothing, and the dispatcher
 * regenerates the reading when it comes due. A transient LLM outage at submit
 * time is therefore repaired automatically before anything is sent.
 */

import { askLLM } from './claude.js';

/** Sent only as a last resort — see shouldUseGraceful(). Never says "beta". */
export const GRACEFUL_FALLBACK =
  'Namaskar! Your cards have been drawn and Dr. Sneha Jain is personally reviewing them for your question. ||| ' +
  'Your detailed reading is taking a little longer than usual, and it will reach you here very shortly. Thank you for your patience.';

/**
 * True when `text` is a placeholder rather than a real reading — either the old
 * "personally reviewing" wording or the graceful fallback above.
 */
export function isPlaceholderReading(text) {
  const s = String(text || '');
  if (!s.trim()) return true;
  return /have been drawn and (I am|Dr\. Sneha Jain is) personally reviewing/i.test(s)
    || /taking a little longer than usual/i.test(s);
}

/**
 * Normalises the reading into exactly 2 parts joined by " ||| ".
 *
 * The model mostly obeys the separator but occasionally writes a blank line
 * instead, which would arrive on WhatsApp as one undivided wall of text. This
 * makes the shape a guarantee of the code rather than of the model.
 */
export function normalizeReading(text) {
  let s = String(text || '').trim();
  if (!s) return s;

  // Drop any label the model may have prefixed. Horizontal whitespace only —
  // \s* here would swallow the blank line separating the paragraphs.
  s = s.replace(/^[ \t]*(paragraph|part)[ \t]*\d[ \t]*[:.\-—][ \t]*/gim, '');

  let parts = s.includes('|||') ? s.split(/\s*\|\|\|\s*/) : s.split(/\n{2,}/);
  parts = parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (parts.length === 0) return s;
  if (parts.length > 2) parts = [parts[0], parts.slice(1).join(' ')];
  return parts.join(' ||| ');
}

/**
 * Builds the reading prompt.
 *
 * Card POSITIONS (Past/Present/Future) are deliberately NOT included — feeding
 * them in turned every reading into a card-by-card walkthrough instead of an
 * answer to the question.
 */
export function buildReadingPrompt({ name, dob, pob, question, cards }) {
  const cardList = Array.isArray(cards) && cards.length ? cards.join(', ') : 'The Star';
  const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';

  const p = [];
  p.push(`=== THE PERSON ===`);
  p.push(`Name: ${firstName}${dob ? ` (born ${dob})` : ''}${pob ? `, living in ${pob}` : ''}.`);
  p.push(`\n=== THEIR QUESTION — THIS IS WHAT YOU MUST ANSWER ===`);
  p.push(`"${question}"`);
  p.push(`\n=== CARDS DRAWN (use ONLY these, never invent another) ===`);
  p.push(cardList);
  p.push(`\n=== WRITE THE READING ===`);
  p.push(`Write EXACTLY 2 short paragraphs separated by " ||| " (space + three pipes + space). 90-130 words in total.`);
  p.push(`Paragraph 1 — Start with "Hi ${firstName}," then immediately give the ANSWER with genuine feeling:`);
  p.push(`  • If the outlook is good: open like "I am really happy to share some wonderful news with you."`);
  p.push(`  • If the outlook is difficult: open like "I am sorry to share that ..." — kind and honest, never blunt.`);
  p.push(`  Then name the ONE card that most decides the answer and say what it means for THIS question — how likely it is, and a timing window if the cards suggest one.`);
  p.push(`Paragraph 2 — Give the cause the cards point to (why it is likely to go this way), ONE piece of practical guidance, and a warm close.`);
  p.push(`\n=== RULES (follow every one) ===`);
  p.push(`1. Answer THEIR question. Never give a general life reading.`);
  p.push(`2. Never label a card by position and never structure the reading as past → then → next. Do not write "Past:", "Present:" or "Future:" anywhere. (Ordinary phrasing such as "in the near future" is perfectly fine.)`);
  p.push(`3. Do NOT explain what the cards mean in general. Mention at most 2 cards, and only where they carry the answer. The cards are the reason, not the subject.`);
  p.push(`4. Use their name ONCE, in the opening. Never write it again.`);
  p.push(`5. Put the emotion on the OVERALL outcome — one clear feeling for the reading as a whole, not a reaction to each card.`);
  p.push(`6. Be direct and concrete. No mystical filler, no lists, no headings, no labels like "Paragraph 1".`);
  p.push(`7. Do not mention zodiac signs or nakshatras. Never use the word "beta".`);
  p.push(`8. Write in the first person, as the reader personally sharing the result.`);
  p.push(`9. Output ONLY the reading itself. Never ask the person to state their question — you already have it above.`);
  p.push(`\n=== TONE EXAMPLES ===`);
  p.push(`Match the SHAPE and warmth of these. Do NOT copy their sentences or their details — write fresh for this person's own question and cards.`);
  p.push(`"Hi Renu, I am really happy to share some wonderful news with you. The Knight of Wands came up in your reading, which shows a strong chance of a government job in the next 3 to 6 months. ||| This card points to ambition and swift progress, so your persistence is what turns the corner here. Keep applying steadily and prepare thoroughly for the interviews — the momentum is with you."`);
  p.push(`"Hi Kavita, I am sorry to share that the Five of Pentacles came up in your reading, which suggests the property dispute is unlikely to settle in your favour this year. ||| It points to a stretch where support feels thin and costs keep rising, so leaning on one adviser alone may cost you time. Get a second opinion on the paperwork before the next hearing, and pace yourself — this is a long road rather than a closed door."`);
  return p.join('\n');
}

/**
 * Generates a reading. Retries once on failure, because most failures are
 * transient timeouts rather than hard errors.
 *
 * @returns {Promise<string|null>} the normalised reading, or null if it could
 *   not be produced — callers must NOT substitute a placeholder and send it.
 */
export async function generateReading(lead, { timeoutMs = 30_000, attempts = 2, label = 'chat' } = {}) {
  const prompt = buildReadingPrompt(lead);

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    try {
      const raw = await askLLM([{ role: 'user', content: prompt }], timeoutMs);
      const reading = normalizeReading(raw);
      if (!reading || isPlaceholderReading(reading)) throw new Error('empty_or_placeholder');
      console.log(`[${label}] LLM_OK attempt=${attempt} chars=${reading.length} ms=${Date.now() - started}`);
      return reading;
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[${label}] LLM_FAIL attempt=${attempt}/${attempts} ms=${Date.now() - started} reason=${reason}`);
    }
  }
  return null;
}
