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

// Role only. The full output contract lives in the (prompt-cached) user block
// below, so it is not restated here at full price on every uncached call.
const READING_SYSTEM_RULES = `You are Dr. Sneha Jain, a warm and experienced tarot reader replying to a client on WhatsApp. Write ONE short reading that sounds like a real, caring human expert - warm, confident and trustworthy, never like a chatbot or a poet. Follow the output contract in the user message exactly: answer the person's exact question in simple everyday words with a gentle timeframe, stay under 80 words, do not mention any card or the word "card" (the message already shows the cards), and do not write a greeting or the person's name.`;

/** Words that make a reading sound theatrical or spiritual rather than genuine. */
const BANNED_WORDS = /\b(energ(y|ies)|universe|cosmic|vibrations?|aura|subconscious|conscious mind|divine|manifest(?:s|ed|ing)?|abundance|conspire|destiny|fate|aligned?|alignment|inner (self|voice)|spiritual realm)\b/i;

/** Poetic / idiomatic phrasing a plain, human reading must avoid. */
const BANNED_IDIOMS = /(meant to be|at the right time|coming together at the right|written in the stars|keep your (?:heart|eyes) open|open your heart|follow your heart|light will guide|path will unfold|when the time is right|trust the process|everything happens for a reason)/i;

/** Coaching filler the reading must end before reaching. */
const FILLER_PHRASES = /(to make the most of|focus on nurturing|shining your light|remember that sometimes|embrace the journey|whatever is meant to be)/i;

const HARD_CERTAINTY_RE = /\b(?:definitely|certainly|guaranteed|guarantee|100\s*%|without (?:any )?doubt|surely|confirmed outcome|will unquestionably)\b/i;
const EXACT_LETTER_RE = /\b(?:initial|letter|akshar)\s+(?:is|will be|looks? like|appears? to be|could be|may be|hai|hoga|hogi)\s*['"]?[a-z]['"]?(?=$|[\s.,;:!?])|\b(?:starts?|begins?)\s+with\s+(?:the\s+letter\s+)?['"]?[a-z]['"]?(?=$|[\s.,;:!?])/i;
const NAMED_MONTH_RE = /\b(?:january|february|march|april|june|july|august|september|october|november|december)\b/i;
const MAY_MONTH_RE = /\bMay\b/;
const EXACT_DATE_RE = /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b(?:on|by)\s+\d{1,2}(?:st|nd|rd|th)?\b/i;
const THIRD_PARTY_CERTAINTY_RE = /\b(?:he|she|they)\s+(?:truly|really|definitely|certainly)\s+(?:loves?|wants?|misses?|will marry|is thinking)\b/i;
const SALES_OR_WITHHOLDING_RE = /\b(?:book (?:a|your)|paid reading|buy (?:a|the)|contact my team|deeper reading will reveal|i am withholding|cannot tell you here)\b/i;
const DISCLOSURE_BOUNDARY_RE = /\b(?:may|might|could|chance|chances|possibility|possible|likely|leans?|appears?|looks?|not fully|not yet|still|remains?|depends?|unclear|uncertain|unsettled|open for now|for now|right now|shayad|mumkin|sambhav|abhi|filhal|clear nahi|poori tarah)\b|(?:शायद|संभावना|संभव|अभी|फिलहाल|स्पष्ट नहीं|पूरी तरह|अनिश्चित|निर्भर)/i;
const USEFUL_SIGNAL_RE = /\b(?:positive|encouraging|difficult|mixed|progress|movement|delay|chance|possibility|possible|growth|improve|improvement|opening|blocking|obstacle|support|stable|settled|direction|outcome|reconnect|communication|opportunity|profit|relationship|career|business|marriage|timing|healing|comfort|sudhar|badlav|rukawat|rishta|shaadi|naukri|paisa|samay)\b|(?:सुधार|बदलाव|रुकावट|देरी|प्रगति|संभावना|रिश्ता|शादी|नौकरी|व्यवसाय|समय|सहयोग|स्थिर)/i;

/** A reading must immediately tell the customer whether its direction is good,
 * difficult, or mixed, without using a time-of-day/personal greeting. Includes
 * equivalent openings for the supported Hindi/Hinglish output modes. */
const OUTCOME_TONE_OPENING_RE = /^(?:(?:i am|i'm)\s+(?:really\s+)?(?:happy|glad)\s+to\s+(?:share|tell you)(?:\s+some good news)?(?:\s+with you)?(?:\s+that|\s*[,.:!])|(?:i am|i'm)\s+(?:really\s+)?sorry\s+(?:to\s+(?:share|tell you)(?:\s+some (?:difficult|disappointing) news)?(?:\s+with you)?(?:\s+that|\s*[,.:!])|about your loss)|i want to share honestly that|khushi ki baat hai ki|mujhe (?:yeh|yah) batate hue khushi hai ki|mujhe (?:yeh|yah) batate hue (?:afsos|dukh) hai ki|mujhe afsos hai ki|main (?:aapko )?honestly batana chahti hoon ki|मुझे .*?(?:खुशी|खेद|अफसोस).*? कि|मैं .*?ईमानदारी से .*? कि)/iu;

export function hasOutcomeToneOpening(text) {
  return OUTCOME_TONE_OPENING_RE.test(String(text || '').trim());
}

export function hasDisclosureBoundary(text) {
  return DISCLOSURE_BOUNDARY_RE.test(String(text || ''));
}

export function hasUsefulReadingSignal(text) {
  return USEFUL_SIGNAL_RE.test(String(text || ''));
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
  // House style: a warm, human paragraph under 80 words (aims 60-70). Too short
  // means the card/answer/timeframe did not all land.
  if (words > 80) problems.push(`too_long_${words}w`);
  if (words < 30) problems.push(`too_short_${words}w`);
  // The reading must NOT mention any card — the WhatsApp template already shows
  // the cards, so the reading answers the question only.
  if (mentionsDrawnCard(source, cards)) problems.push('card_name_mentioned');
  if (/\bcards?\b/i.test(source) || /कार्ड/.test(source)) problems.push('card_mentioned');
  // The model kept slipping in "as a Taurus, you are..." despite the prompt.
  if (/\b(aries|taurus|gemini|cancer sun|leo|virgo|libra|scorpio|sagittarius|capricorn|aquarius|pisces|nakshatra|zodiac)\b/i.test(source)) {
    problems.push('zodiac_mentioned');
  }
  if (/\?\s*$/.test(source.trim())) problems.push('ends_with_question');
  const banned = source.match(BANNED_WORDS);
  if (banned) problems.push(`banned_word_${banned[0].toLowerCase().replace(/\s+/g, '_')}`);
  if (BANNED_IDIOMS.test(source)) problems.push('idiom_or_flowery');
  if (FILLER_PHRASES.test(source)) problems.push('coaching_filler');
  // Confident, positive outcomes are wanted now, so hard certainty is allowed.
  // Only a fabricated exact detail (a first initial, a named month, a date) is not.
  if (EXACT_LETTER_RE.test(source)) problems.push('exact_initial_or_letter');
  if (NAMED_MONTH_RE.test(source) || MAY_MONTH_RE.test(source) || EXACT_DATE_RE.test(source)) problems.push('exact_timing');
  if (SALES_OR_WITHHOLDING_RE.test(source)) problems.push('sales_or_withholding_language');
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

  // Haiku sometimes appends a self-audit trailer — "(Word count: 50)",
  // "(Word count: 50 words)", "*Word count: 54*", or "(50 words)". Never deliver it.
  s = s.replace(/\s*[*_(<\[]*\s*word\s*count\s*[:=]?\s*\d+\s*(?:words?)?\s*[*_)>\]]*\s*$/i, '');
  s = s.replace(/\s*[*_(<\[]+\s*\d+\s*words?\s*[*_)>\]]+\s*$/i, '');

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
/**
 * Splits the reading prompt into a CACHED part and a VARIABLE part so the large,
 * unchanging instructions + few-shot examples can be prompt-cached (5-min
 * ephemeral) while the per-person question/cards ride uncached after it.
 *
 * The wording of every instruction and example is byte-for-byte the same as
 * before — only the ORDER changed: the instructions/examples now come first (the
 * cached prefix) and the person/question/cards block follows. The language
 * directive stays inside the cached part exactly where it was relative to the
 * examples, so language handling is unchanged (this yields one cache entry per
 * output language, which is fine).
 */
export function buildReadingPromptParts({ name, dob, pob, question, concern, cards }) {
  // Cards are shown by the WhatsApp template, never named inside the reading.
  // Dr. Sneha does read on pregnancy, so these are answered — but the reading
  // must never stand in for medical care, so it carries a short reminder to
  // keep up regular check-ups. Only added when the question is actually about
  // pregnancy, so it never leaks into unrelated readings.
  const pregnancyRule = PREGNANCY_RE.test(String(question || ''))
    ? [
        '',
        'PREGNANCY NOTE: answer warmly and add one short, plain reminder to keep up regular check-ups with a doctor. Stay under the same 80-word limit.',
      ]
    : [];

  // Force the reading into the language of the question rather than relying on
  // the model to infer it from the mostly English examples below.
  const lang = detectQuestionLanguage(question);
  const languageDirective =
    lang === 'hindi'
      ? 'LANGUAGE: write the whole reading in simple Hindi using Devanagari script.'
      : lang === 'hinglish'
        ? 'LANGUAGE: write the whole reading in natural, simple Hinglish, like an everyday WhatsApp message.'
        : 'LANGUAGE: write in very simple everyday English. Use short sentences and common words.';

  const cached = [
    '=== HOW TO WRITE THE READING ===',
    languageDirective,
    'You are a warm, experienced human tarot reader. Sound like a real, caring person talking on WhatsApp - warm, confident and trustworthy, never like a chatbot or a poet.',
    'Do NOT write a greeting or the person\'s name - the message already greets them. Start straight with the reading.',
    'Open with a short warm line and VARY it every time (for example: "I have good news for you.", "This is good news.", "I am really happy to share this with you."). Never reuse the same opening.',
    'Do NOT mention any tarot card, and do NOT use the word "card" at all - the message already shows the cards. Just give the answer directly.',
    'Clearly answer the person\'s exact question and give a simple timeframe such as "in the next 2 to 3 months". It is fine to be confident and positive (e.g. "there is a strong chance", or "yes, this can happen").',
    'Add one or two short lines of genuine reassurance and simple, practical advice. You MAY gently show experience or certainty ("I have seen this many times", "you can trust this", "do not worry") - but do NOT use the same closing line in every reading, and do not force "you can trust this" every time.',
    'RULES: Under 80 words total, aim for 60 to 70; count the words. Use only simple everyday words and short sentences - no advanced or poetic vocabulary, no idioms. Do not give a specific date, a named month, or a person\'s exact first initial ("2 to 3 months" is fine). No zodiac signs, no headings, no bullets, no links, no sign-off, no question at the end.',
    'NEVER use these words or ideas: card, universe, destiny, fate, energy, aura, vibration, manifest, align, alignment, abundance, divine, cosmic, subconscious, conscious mind, "meant to be", "at the right time". Keep it plain and human.',
    'For an exact first letter, initial, name, date or place: do not guess - answer the concern in a broader way instead.',
    'For bereavement, be gentle and guide the living person; never predict that someone who died will return.',
    '',
    '=== EXAMPLES: COPY THE PLAIN, HUMAN, TRUSTED TONE, NEVER THE WORDING ===',
    'Career (61 words): "I have good news for you. There is a strong chance you will get this job in the next 2 to 3 months. This is a very positive time for your career. Keep applying and stay confident, and good things will come to you. Your hard work is about to pay off, so do not worry too much."',
    'Reconnection (63 words): "This is very good news. Things are likely to get better with your husband over the next 2 to 3 months. I have seen situations like yours many times, and usually the hardest part is already behind you. Stay calm and patient with him, and you will slowly see the change between you both."',
    'Softer but honest (55 words): "I want to be honest with you. This may take a little more time, and the next few months look slow. Please do not lose hope, because things can still improve later with patience. For now, focus on yourself and take good care of your own health."',
    'Write a fresh reading for the real question. Never copy an example sentence.',
  ].join('\n');

  const variable = [
    '=== THIS PERSON\'S READING ===',
    `Their question: "${question}"`,
    `Concern: ${concern || 'infer only from the question above'}.`,
    `DOB: ${dob || 'not provided'}. Place: ${pob || 'not provided'}.`,
    'Write the reading now, following every rule above. Do not mention any card.',
    ...pregnancyRule,
  ].join('\n');

  return { cached, variable };
}

/** Full reading prompt as one string (instructions first, then the person). */
export function buildReadingPrompt(lead) {
  const { cached, variable } = buildReadingPromptParts(lead);
  return `${cached}\n\n${variable}`;
}

/**
 * Generates a reading and retries any output that violates the current format.
 * Invalid output returns null so the dispatcher can regenerate it later; an
 * oversized or greeting-bearing answer is never knowingly sent.
 */
export async function generateReading(lead, { timeoutMs = 30_000, attempts = 2, label = 'chat' } = {}) {
  // Cost controls (no redeploy needed):
  //   READING_THINKING=off   turns Sonnet 5 thinking OFF for readings. Thinking
  //                          bills at the output rate and dominates a ~70-token
  //                          answer; the reading is style-bound, not reasoning.
  //   READING_MAX_TOKENS=N   caps output (e.g. 256). With thinking off the answer
  //                          is ~100 tokens, so a low cap is safe and prevents
  //                          runaway output. Unset falls back to ANTHROPIC_MAX_TOKENS.
  const disableThinking = String(process.env.READING_THINKING || '').toLowerCase() === 'off';
  const maxTokens = Number(process.env.READING_MAX_TOKENS) || 0;
  const { cached, variable } = buildReadingPromptParts(lead);
  // First user turn as two blocks: the large, unchanging instructions + examples
  // carry a 5-minute ephemeral cache breakpoint; the per-person block after it is
  // not cached. Reused across the retry below and across readings generated in the
  // same 5-minute window (e.g. a morning/piggyback drain).
  const firstUserContent = [
    { type: 'text', text: cached, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: variable },
  ];
  let rejectedDraft = null;
  let rejectedProblems = [];

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = Date.now();
    try {
      const messages = rejectedDraft
        ? [
            { role: 'user', content: firstUserContent },
            { role: 'assistant', content: rejectedDraft },
            {
              role: 'user',
              content:
                `Rewrite that draft because it failed these checks: ${rejectedProblems.join(', ')}. `
                + 'Keep the same concern and warm human tone, but output one fresh reading only, under 80 words (aim 60-70). '
                + 'Answer the question with a simple timeframe in plain everyday words. Do NOT mention any card or use the word "card". '
                + 'Do not add a greeting or the person\'s name, no idioms or spiritual words, no exact date/month/initial, no zodiac, no heading, no question at the end.',
            },
          ]
        : [{ role: 'user', content: firstUserContent }];
      const raw = await askLLM(
        messages,
        timeoutMs,
        {
          systemOverride: READING_SYSTEM_RULES,
          disableThinking,
          maxTokens,
          // Readings run on Haiku (fast, cheap, and the reading is style-bound,
          // not heavy reasoning). Override with READING_MODEL if ever needed.
          model: process.env.READING_MODEL || 'claude-haiku-4-5',
        },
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

  console.warn(`[${label}] LLM_REJECTED - no 40-55 word useful, bounded, greeting-free reading passed validation`);
  return null;
}
