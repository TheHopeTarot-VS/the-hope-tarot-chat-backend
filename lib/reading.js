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
import { stripReadingGreeting } from './readingText.js';

/** Sent only as a last resort, once a reading is badly overdue. Never says "beta". */
export const GRACEFUL_FALLBACK =
  'Your cards have been drawn, but the detailed reading needs a little more time than usual. ' +
  'Dr. Sneha Jain is reviewing your question personally so the answer is clear and useful. ' +
  'Your reading will reach you here shortly. Thank you for waiting patiently while it is completed with care.';

const READING_SYSTEM_RULES = `CURRENT READING OUTPUT CONTRACT - THIS OVERRIDES ANY OLDER READING STYLE ABOVE:
- Write 45 to 55 words TOTAL. Target 47 to 49 words so the answer never crosses 55.
- Write one compact paragraph of 3 or 4 complete sentences.
- Do not greet the person. Do not write their name. Do not use Hi, Hello, Namaskar, Namaste, Good Morning, Good Afternoon or Good Evening.
- Begin with a short, truthful tone signal: positive = "I am happy/glad to share that"; difficult = "I am sorry to tell you that"; mixed/open = "I want to share honestly that". This is not a greeting.
- Use simple everyday words and short sentences.
- Answer clearly but with measured language. Give the likely direction, one useful limit or condition, and at most one practical next step.
- Do not name or discuss individual tarot cards. Use the spread silently, then give one short combined meaning near the end.
- Do not add a sales pitch, CTA, headings, bullets, zodiac signs or a follow-up question.`;

/** Words that make a reading sound theatrical rather than genuine. */
const BANNED_WORDS = /\b(energ(y|ies)|universe|cosmic|vibrations?|aura|subconscious|divine|manifest|abundance|conspire|inner (self|voice)|spiritual realm)\b/i;

/** Coaching filler the reading must end before reaching. */
const FILLER_PHRASES = /(to make the most of|focus on nurturing|keep your heart|shining your light|remember that sometimes|embrace the journey)/i;

/** A reading must immediately tell the customer whether its direction is good,
 * difficult, or mixed, without using a time-of-day/personal greeting. Includes
 * equivalent openings for the supported Hindi/Hinglish output modes. */
const OUTCOME_TONE_OPENING_RE = /^(?:(?:i am|i'm)\s+(?:really\s+)?(?:happy|glad)\s+to\s+(?:share|tell you)(?:\s+some good news)?(?:\s+with you)?(?:\s+that|\s*[,.:!])|(?:i am|i'm)\s+(?:really\s+)?sorry\s+(?:to\s+(?:share|tell you)(?:\s+some (?:difficult|disappointing) news)?(?:\s+with you)?(?:\s+that|\s*[,.:!])|about your loss)|i want to share honestly that|khushi ki baat hai ki|mujhe (?:yeh|yah) batate hue khushi hai ki|mujhe (?:yeh|yah) batate hue (?:afsos|dukh) hai ki|mujhe afsos hai ki|main (?:aapko )?honestly batana chahti hoon ki|मुझे .*?(?:खुशी|खेद|अफसोस).*? कि|मैं .*?ईमानदारी से .*? कि)/iu;

export function hasOutcomeToneOpening(text) {
  return OUTCOME_TONE_OPENING_RE.test(String(text || '').trim());
}

/**
 * True when `text` is a placeholder rather than a real reading — either the old
 * "personally reviewing" wording or the graceful fallback above.
 */
export function isPlaceholderReading(text) {
  const s = String(text || '');
  if (!s.trim()) return true;
  return /have been drawn and (I am|Dr\. Sneha Jain is) personally reviewing/i.test(s)
    || /taking a little longer than usual/i.test(s)
    || /detailed reading needs a little more time/i.test(s);
}

/** Word count of a reading, ignoring the " ||| " separator. */
export function readingWordCount(text) {
  return String(text || '').replace(/\|\|\|/g, ' ').trim().split(/\s+/).filter(Boolean).length;
}

/** True when the answer exposes one of the drawn card names. */
export function mentionsDrawnCard(text, cards) {
  if (!Array.isArray(cards) || cards.length === 0) return false;
  const reading = String(text || '');
  return cards.some((card) => {
    const name = String(card || '').trim();
    return Boolean(name) && reading.includes(name);
  });
}

/**
 * Scores a candidate reading against the house style. Used to retry a bad
 * generation rather than shipping it.
 *
 * @param {string} text
 * @param {string[]} [cards] the drawn cards, which must stay out of the answer
 * @returns {{ok: boolean, problems: string[]}}
 */
export function checkReadingQuality(text, cards) {
  const source = String(text || '');
  const problems = [];
  const words = readingWordCount(source);
  if (words > 55) problems.push(`too_long_${words}w`);
  if (words < 45) problems.push(`too_short_${words}w`);
  // The model kept slipping in "as a Taurus, you are..." despite the prompt.
  if (/\b(aries|taurus|gemini|cancer sun|leo|virgo|libra|scorpio|sagittarius|capricorn|aquarius|pisces|nakshatra|zodiac)\b/i.test(source)) {
    problems.push('zodiac_mentioned');
  }
  if (/\?\s*$/.test(source.trim())) problems.push('ends_with_question');
  const banned = source.match(BANNED_WORDS);
  if (banned) problems.push(`banned_word_${banned[0].toLowerCase()}`);
  if (FILLER_PHRASES.test(source)) problems.push('coaching_filler');
  if (mentionsDrawnCard(source, cards)) problems.push('card_name_mentioned');
  if (/\b(?:this|the|first|second|third) card\b|\bcards?\s+(?:came|come|shows?|means?|represents?)/i.test(source)) {
    problems.push('card_discussion');
  }
  if (stripReadingGreeting(source) !== source.trim()) problems.push('greeting_present');
  if (!hasOutcomeToneOpening(source)) problems.push('outcome_tone_opening_missing');
  // Leaning on both stock connectives in one short reading reads like a template.
  if (/which means/i.test(source) && /this card means/i.test(source)) problems.push('formulaic_phrasing');
  return { ok: problems.length === 0, problems };
}

/**
 * Normalises the reading into the single compact paragraph used by v5.
 * Separators from older prompts are flattened for queued/backward compatibility.
 */
export function normalizeReading(text) {
  let s = String(text || '').trim();
  if (!s) return s;

  // Drop any label the model may have prefixed. Horizontal whitespace only —
  // \s* here would swallow the blank line separating the paragraphs.
  s = s.replace(/^[ \t]*(paragraph|part)[ \t]*\d[ \t]*[:.\-—][ \t]*/gim, '');

  return s.replace(/\s*\|\|\|\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Cleans and validates stored/generated text under the current v5 rules. */
export function prepareReadingText(text, { name, cards } = {}) {
  const cleaned = stripReadingGreeting(normalizeReading(text), { name });
  const quality = checkReadingQuality(cleaned, cards);
  return {
    text: cleaned,
    quality,
    usable: !isPlaceholderReading(cleaned) && quality.ok,
  };
}

/** Pregnancy questions get an added nudge toward regular medical check-ups. */
const PREGNANCY_RE = /\b(pregnan\w*|conceiv\w*|conception|baby|babies|childbirth|delivery|due date|ivf|miscarriage|garbh\w*)\b/i;

/**
 * Detects the language the QUESTION is written in, so the reading can be forced
 * to match it. Devanagari is unambiguous; Hinglish is caught by common romanised
 * Hindi markers; everything else is treated as English. Feeds an explicit
 * top-of-prompt directive — far more reliable than hoping the model infers the
 * language from the English-only examples.
 *
 * @returns {'hindi'|'hinglish'|'english'}
 */
export function detectQuestionLanguage(question) {
  const q = String(question || '');
  if (/[ऀ-ॿ]/.test(q)) return 'hindi'; // any Devanagari → Hindi
  const hinglish = /\b(kya|kyu|kyun|kaise|kaisa|kaisi|kab|kahan|mera|meri|mere|mujhe|mujhko|humein|aapka|aapki|hoga|hogi|hoge|karna|karni|karega|karegi|karenge|nahi|nahin|haan|shaadi|pyaar|pyar|rishta|naukri|paisa|paise|bahut|thoda|thodi|accha|acha|achha|matlab|yaar|milega|milegi|jayega|jayegi|raha|rahi|rahe|sakta|sakti|chahiye|kyunki|lekin|magar|abhi|hai|hain)\b/i;
  if (hinglish.test(q)) return 'hinglish';
  return 'english';
}

/**
 * Builds the reading prompt.
 *
 * Card POSITIONS (Past/Present/Future) are deliberately NOT included — feeding
 * them in turned every reading into a card-by-card walkthrough instead of an
 * answer to the question.
 *
 * The prompt branches on QUESTION TYPE. Treating every question as a yes/no
 * prediction produced two bad readings in production: an open question ("what
 * habit should I release?") was answered with "I am sorry to share...", and a
 * bereaved customer was told her late friend was "unlikely" to come back.
 */
export function buildReadingPrompt({ name, dob, pob, question, cards }) {
  const cardList = Array.isArray(cards) && cards.length ? cards.join(', ') : 'The Star';
  const firstName = String(name || '').trim().split(/\s+/)[0] || 'not captured';

  // Dr. Sneha does read on pregnancy, so these are answered — but the reading
  // must never stand in for medical care, so it carries a short reminder to
  // keep up regular check-ups. Only added when the question is actually about
  // pregnancy, so it never leaks into unrelated readings.
  const pregnancyRule = PREGNANCY_RE.test(String(question || ''))
    ? [
        '',
        'PREGNANCY NOTE: answer with care and add one brief reminder to keep up regular check-ups with a doctor. Stay within the same 45-55 word limit.',
      ]
    : [];

  // Force the reading into the language of the question rather than relying on
  // the model to infer it from the mostly English examples below.
  const lang = detectQuestionLanguage(question);
  const languageDirective =
    lang === 'hindi'
      ? 'LANGUAGE: write the whole answer in simple Hindi using Devanagari script.'
      : lang === 'hinglish'
        ? 'LANGUAGE: write the whole answer in natural, simple Hinglish, like an everyday WhatsApp message.'
        : 'LANGUAGE: write in very simple everyday English. Use short sentences and common words.';

  return [
    '=== PERSON AND QUESTION ===',
    `Name for context only (DO NOT write it in the answer): ${firstName}.`,
    `DOB: ${dob || 'not provided'}. Place: ${pob || 'not provided'}.`,
    `Question: "${question}"`,
    '',
    '=== CARDS TO READ SILENTLY ===',
    cardList,
    '',
    '=== REQUIRED OUTPUT ===',
    languageDirective,
    'Write 45-55 words TOTAL. Target 47-49 words and NEVER exceed 55. Count the words before finishing.',
    'Write ONE compact paragraph of 3 or 4 complete sentences. Output only that paragraph.',
    'NO GREETING OR NAME: do not write Hi, Hello, Namaskar, Namaste, Good Morning, Good Afternoon, Good Evening, Dear, or the person\'s name. The WhatsApp template adds the greeting separately.',
    'START WITH THE OUTCOME TONE, NOT A GREETING: for a positive answer begin "I am happy to share that..." or "I am glad to tell you that..."; for a difficult answer begin "I am sorry to tell you that..."; for a mixed or open answer begin "I want to share honestly that...". Choose only the phrase that truthfully matches the reading. For Hinglish use exactly "Mujhe yeh batate hue khushi hai ki...", "Mujhe yeh batate hue afsos hai ki...", or "Main honestly batana chahti hoon ki...". For Hindi use a natural Hindi equivalent.',
    'Keep the answer in the middle: not a full detailed life reading, but not vague or useless. Give the likely direction, one limit, delay or condition, and at most one useful next step.',
    'Use measured language such as "strong chance", "fair chance", "may", "likely" or "does not look likely". Do not promise certainty.',
    'Read all three cards together. NEVER name a card, list a card, say "this card", or explain cards one by one. Near the end, give only one short combined meaning using "The spread points to..." or similar plain wording.',
    'For a yes/no question, give the likely yes/no direction and a 3-6 month window only when timing is relevant.',
    'For an open question, give one clear insight and one small action. Do not force a yes/no answer.',
    'For bereavement, acknowledge the loss gently and guide the living person. Never predict that someone who died will return.',
    'Do not add a sales pitch, CTA, motivational ending, zodiac sign, headings, bullets, follow-up question or repeated question.',
    'BANNED WORDS: energy, energies, universe, cosmic, vibration, vibrations, aura, subconscious, divine, manifest, abundance, conspire, inner self, inner voice, spiritual realm, beta.',
    '',
    '=== FEW-SHOT EXAMPLES: COPY THE LENGTH, BALANCE AND DEPTH, NOT THE WORDING ===',
    'Positive yes (50 words): "I am happy to share that your chances of getting the job look strong within the next 3 to 6 months. One delay may come before the offer, so keep applying and prepare well. The spread points to steady progress, a fair decision, and a good result after patient effort."',
    'Difficult answer (50 words): "I am sorry to tell you that the money is not likely to return soon. A partial settlement is more possible than the full sum. Keep every promise in writing and avoid lending more. The spread points to a long delay, weak support, and the need to protect what remains."',
    'Mixed answer (51 words): "I want to share honestly that this person may return, but it does not look immediate or settled. Contact may restart within 3 to 6 months, though trust issues will need honest discussion. Do not put your life on hold. The spread points to renewed contact, slow healing, and a careful choice."',
    'Open question (50 words): "I want to share honestly that trying to control every detail is holding you back. This may feel safe, but it also delays useful change. Choose one clear step and let someone trusted help with it. The spread points to fear of mistakes, mental pressure, and progress through shared effort."',
    'Bereavement (51 words): "I am sorry about your loss. The bond you shared still matters, but this reading should guide your healing rather than promise what cannot be known. Give yourself time and stay close to people who care for you. The spread points to lasting memories, slow comfort, and a gentler phase ahead."',
    'Hinglish (50 words): "Main honestly batana chahti hoon ki is rishte ke wapas aane ka chance hai, lekin abhi sab clear nahi dikh raha. Agle 3 se 6 mahine mein baat shuru ho sakti hai, par trust par kaam karna padega. Apni life ko wait par mat rakho. Spread slow healing dikhata hai."',
    'Write a fresh answer for the actual question. Never copy an example sentence.',
    ...pregnancyRule,
  ].join('\n');
}

/**
 * Generates a reading and retries any output that violates the current format.
 * Invalid output returns null so the dispatcher can regenerate it later; an
 * oversized or greeting-bearing answer is never knowingly sent.
 */
export async function generateReading(lead, { timeoutMs = 30_000, attempts = 2, label = 'chat' } = {}) {
  const prompt = buildReadingPrompt(lead);
  let rejectedDraft = null;
  let rejectedProblems = [];

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    try {
      const messages = rejectedDraft
        ? [
            { role: 'user', content: prompt },
            { role: 'assistant', content: rejectedDraft },
            {
              role: 'user',
              content:
                `Rewrite that draft because it failed these checks: ${rejectedProblems.join(', ')}. `
                + 'Keep the same answer and tone, but output one fresh 45-55 word paragraph only. '
                + 'Target 47-49 words, use an allowed outcome-tone opening, and do not add a greeting, name, card name, heading, or explanation.',
            },
          ]
        : [{ role: 'user', content: prompt }];
      const raw = await askLLM(
        messages,
        timeoutMs,
        { systemSuffix: READING_SYSTEM_RULES },
      );
      const prepared = prepareReadingText(raw, { name: lead?.name, cards: lead?.cards });
      if (!prepared.text || isPlaceholderReading(prepared.text)) throw new Error('empty_or_placeholder');

      if (prepared.quality.ok) {
        console.log(`[${label}] LLM_OK attempt=${attempt} words=${readingWordCount(prepared.text)} ms=${Date.now() - started}`);
        return prepared.text;
      }

      console.warn(`[${label}] LLM_STYLE_RETRY attempt=${attempt}/${attempts} problems=${prepared.quality.problems.join(',')}`);
      rejectedDraft = prepared.text;
      rejectedProblems = prepared.quality.problems;
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[${label}] LLM_FAIL attempt=${attempt}/${attempts} ms=${Date.now() - started} reason=${reason}`);
    }
  }

  console.warn(`[${label}] LLM_REJECTED - no 45-55 word greeting-free, tone-signalled reading passed validation`);
  return null;
}
