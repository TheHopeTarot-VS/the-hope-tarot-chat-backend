/**
 * Reading generation — shared by api/chat.js (at submit) and
 * lib/dispatchReadings.js (at send time).
 *
 * WHY IT LIVES HERE: the LLM occasionally times out. It used to store a
 * placeholder ("your cards have been drawn, I am reviewing them") which was
 * then delivered to the customer AS their reading — a card list and no answer.
 * Now a failure stores nothing, and the dispatcher regenerates the reading when
 * it comes due, so a transient LLM outage repairs itself before anything sends.
 */

import { askLLM } from './claude.js';

/** Sent only as a last resort, once a reading is badly overdue. Never says "beta". */
export const GRACEFUL_FALLBACK =
  'Namaskar! Your cards have been drawn and Dr. Sneha Jain is personally reviewing them for your question. ||| ' +
  'Your detailed reading is taking a little longer than usual, and it will reach you here very shortly. Thank you for your patience.';

/** Words that make a reading sound theatrical rather than genuine. */
const BANNED_WORDS = /\b(energ(y|ies)|universe|cosmic|vibrations?|aura|subconscious|divine|manifest|abundance|conspire|inner (self|voice)|spiritual realm)\b/i;

/** Coaching filler the reading must end before reaching. */
const FILLER_PHRASES = /(to make the most of|focus on nurturing|keep your heart|shining your light|remember that sometimes|embrace the journey)/i;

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

/** Word count of a reading, ignoring the " ||| " separator. */
export function readingWordCount(text) {
  return String(text || '').replace(/\|\|\|/g, ' ').trim().split(/\s+/).filter(Boolean).length;
}

/**
 * True when the first card named in the reading is followed by the word "card".
 *
 * Without this a reading says "The World came up", which is meaningless to
 * someone who does not know the deck — it has to read "The World card came up".
 */
export function cardIsLabelled(text, cards) {
  if (!Array.isArray(cards) || cards.length === 0) return true;
  const hay = String(text || '').toLowerCase();

  // Find the EARLIEST card mention, not the first card in the array.
  let earliest = -1;
  let matched = '';
  for (const c of cards) {
    const name = String(c || '').toLowerCase().trim();
    if (!name) continue;
    const idx = hay.indexOf(name);
    if (idx !== -1 && (earliest === -1 || idx < earliest)) {
      earliest = idx;
      matched = name;
    }
  }
  if (earliest === -1) return true; // no card named — not this check's concern

  const after = hay.slice(earliest + matched.length, earliest + matched.length + 22);
  return /\bcards?\b/.test(after);
}

/**
 * Scores a candidate reading against the house style. Used to retry a bad
 * generation rather than shipping it.
 *
 * @param {string} text
 * @param {string[]} [cards] the drawn cards, for the "card" labelling check
 * @returns {{ok: boolean, problems: string[]}}
 */
export function checkReadingQuality(text, cards) {
  const problems = [];
  const words = readingWordCount(text);
  if (words > 85) problems.push(`too_long_${words}w`);
  if (words < 25) problems.push(`too_short_${words}w`);
  const banned = text.match(BANNED_WORDS);
  if (banned) problems.push(`banned_word_${banned[0].toLowerCase()}`);
  if (FILLER_PHRASES.test(text)) problems.push('coaching_filler');
  if (!cardIsLabelled(text, cards)) problems.push('card_not_labelled');
  return { ok: problems.length === 0, problems };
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
/** Pregnancy questions get an added nudge toward regular medical check-ups. */
const PREGNANCY_RE = /\b(pregnan\w*|conceiv\w*|conception|baby|babies|childbirth|delivery|due date|ivf|miscarriage|garbh\w*)\b/i;

export function buildReadingPrompt({ name, dob, pob, question, cards }) {
  const cardList = Array.isArray(cards) && cards.length ? cards.join(', ') : 'The Star';
  const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';

  // Dr. Sneha does read on pregnancy, so these are answered — but the reading
  // must never stand in for medical care, so it carries a short reminder to
  // keep up regular check-ups. Only added when the question is actually about
  // pregnancy, so it never leaks into unrelated readings.
  const pregnancyRule = PREGNANCY_RE.test(String(question || ''))
    ? [
        '',
        '=== THIS QUESTION INVOLVES PREGNANCY ===',
        'Answer it normally, warmly and clearly. In paragraph 2, add ONE short natural clause reminding her to keep up her regular check-ups with her doctor — for example "and do keep up your regular check-ups with your doctor". Keep it brief and caring, never a warning or a lecture. For this question only, up to 70 words in total is fine.',
      ]
    : [];

  return [
    '=== THE PERSON ===',
    `Name: ${firstName}${dob ? ` (born ${dob})` : ''}${pob ? `, living in ${pob}` : ''}.`,
    '',
    '=== THEIR QUESTION — ANSWER THIS ===',
    `"${question}"`,
    '',
    '=== CARDS DRAWN (use ONLY these, never invent another) ===',
    cardList,
    '',
    '=== WRITE THE READING ===',
    'TOTAL LENGTH: 50 to 60 words. This is a hard limit — count them and stay inside it.',
    'Write EXACTLY 2 short paragraphs separated by " ||| " (space + three pipes + space).',
    'STEP 1 — read what the cards say about the SITUATION itself. Are they FAVOURABLE (The Sun, The Star, The World, Ten of Cups, Two of Cups, Ace of Pentacles, Temperance, Justice, The Empress, Four of Wands) or HARD (The Tower, Death, Three of Swords, Five of Cups, Ten of Swords, The Devil, Eight of Swords, Five of Pentacles, The Hanged Man, Seven of Swords)?',
    'STEP 2 — turn that into the ANSWER to their actual question. Favourable cards do NOT always mean "yes", and hard cards do NOT always mean "no" — it depends entirely on what was asked:',
    '  - "Will I get the job?" + favourable = likely YES. + hard = likely NO.',
    '  - "Is my husband cheating on me?" + hard cards (Seven of Swords is deception, The Devil is temptation, Three of Swords is betrayal) = sadly YES, it does look likely. + favourable cards (Justice, Temperance, The Hierophant) = NO, it looks unlikely.',
    '  - "Will my mother recover?" + favourable = likely YES. + hard = it looks slow or unlikely.',
    '  Be honest here. Do not soften a hard spread into a reassuring answer — if the cards point to the thing they fear, say so kindly.',
    'STEP 3 — now decide whether that ANSWER is GOOD NEWS or DIFFICULT NEWS *for this person*. This is NOT the same as yes/no — it depends on what they were hoping to hear:',
    '  - "Will I get the job?" answered NO = difficult news.',
    '  - "Is my husband cheating on me?" answered NO = GOOD news — she will be relieved.',
    '  - "Is my husband cheating on me?" answered YES = difficult news.',
    '  Ask yourself: will this person be glad or sad to read my answer? That is the only thing that decides the opener.',
    `STEP 4 — write it. Paragraph 1 (about 30 words) — "Hi ${firstName}," then the opener that matches STEP 3, then the ANSWER: name the one card that decides it, say how likely it is, and give a timing window if there is one.`,
    '  - GOOD news: open with "I am really happy to share good news."',
    '  - DIFFICULT news: open with "I am sorry to share that ..." — kind and honest.',
    '  - NEVER apologise for an answer the person will be glad to hear. NEVER say "happy to share good news" before an answer that will upset them. The opener and the MEANING of the answer must agree. This is the most important rule of all.',
    'STEP 5 — if the question carries worry, fear or self-doubt (betrayal, illness, money trouble, a relationship going wrong, "am I good enough"), add ONE short reassuring touch, woven into a sentence rather than tacked on at the end. Keep it plain and human — never dramatic, never a speech:',
    '  - If the news is GOOD: reassure them plainly, e.g. "so please do not worry", "you can set this worry aside", "there is nothing to fear here".',
    '  - If the news is DIFFICULT: do NOT promise that everything will be fine — that would be dishonest. Offer steadiness instead, e.g. "you will come through this", "this will pass", "you are stronger in this than you feel right now".',
    '  Use at most ONE such phrase in the whole reading. If the question carries no worry (a plain business or timing question), skip this entirely.',
    'Paragraph 2 (about 25 words) — ONE plain sentence saying what that card means for this situation, so the answer makes sense. Then at most ONE short practical line. Then STOP.',
    '',
    '=== RULES (follow every one) ===',
    '1. Answer THEIR question. Never give a general life reading.',
    '2. STOP after the reason and one practical line. NO motivational ending, NO "to make the most of this", NO "focus on nurturing", NO advice list, NO encouraging final sentence. The reading simply ends.',
    '3. Do not go deep into their situation and do not explain the cards in general. Say only what the card means FOR THIS QUESTION — just enough that the answer is clear and not half-explained.',
    '4. Simple everyday English. Short sentences. Sound like a real person talking. Never dramatic or theatrical.',
    '5. BANNED WORDS — never use any of these: energy, energies, universe, cosmic, vibration, vibrations, aura, subconscious, divine, manifest, abundance, conspire, inner self, inner voice, spiritual realm, "shining your light", "heart and mind open", "beta".',
    '6. Never label a card by position. Do not write "Past:", "Present:" or "Future:" anywhere. (Ordinary phrasing like "in the near future" is fine.)',
    '7. Use their name ONCE, in the greeting. Never write it again.',
    '8. One feeling for the reading as a whole, not a reaction to each card. Mention at most 2 cards.',
    '9. No zodiac signs, no nakshatras.',
    '9a. ALWAYS write the word "card" straight after a card name, so the person knows it is a card. Write "The World card came up", never "The World came up". Same for every card you name.',
    '10. Output ONLY the reading itself. Never ask them to state their question — you already have it above.',
    '',
    '=== EXAMPLES — copy this LENGTH and DEPTH, not the words ===',
    '"Hi Renu, I am really happy to share good news. The Knight of Wands card came up, which shows a strong chance of a government job in the next 3 to 6 months. ||| This card means your steady effort is about to pay off. Keep applying and prepare well for the interviews."',
    '"Hi Kavita, I am sorry to share that the Five of Pentacles card came up, which means the money you are owed is unlikely to come back to you this year. ||| This card points to a stretch where help feels hard to find. Keep your spending tight and follow up in writing."',
    'Write your own sentences. Do not reuse the wording of these examples even when the cards or the topic happen to match.',
    ...pregnancyRule,
  ].join('\n');
}

/**
 * Generates a reading, retrying when the result is unusable — a transient
 * timeout, or output that breaks the house style (too long, theatrical wording,
 * coaching filler). On the final attempt a style-failing reading is accepted
 * rather than sending nothing, since length is a preference and silence is not.
 *
 * @returns {Promise<string|null>} the normalised reading, or null if none could
 *   be produced — callers must NOT substitute a placeholder and send it.
 */
export async function generateReading(lead, { timeoutMs = 30_000, attempts = 2, label = 'chat' } = {}) {
  const prompt = buildReadingPrompt(lead);
  let lastAcceptable = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    try {
      const raw = await askLLM([{ role: 'user', content: prompt }], timeoutMs);
      const reading = normalizeReading(raw);
      if (!reading || isPlaceholderReading(reading)) throw new Error('empty_or_placeholder');

      const quality = checkReadingQuality(reading, lead?.cards);
      if (quality.ok) {
        console.log(`[${label}] LLM_OK attempt=${attempt} words=${readingWordCount(reading)} ms=${Date.now() - started}`);
        return reading;
      }

      lastAcceptable = reading;
      console.warn(`[${label}] LLM_STYLE_RETRY attempt=${attempt}/${attempts} problems=${quality.problems.join(',')}`);
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[${label}] LLM_FAIL attempt=${attempt}/${attempts} ms=${Date.now() - started} reason=${reason}`);
    }
  }

  if (lastAcceptable) {
    console.warn(`[${label}] LLM_ACCEPTED_IMPERFECT words=${readingWordCount(lastAcceptable)}`);
    return lastAcceptable;
  }
  return null;
}
