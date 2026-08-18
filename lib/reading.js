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
import { getIstGreeting } from './readingGreeting.js';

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
 * someone who does not know the deck — it has to read "The World card".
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
  if (words > 78) problems.push(`too_long_${words}w`);
  if (words < 25) problems.push(`too_short_${words}w`);
  // The model kept slipping in "as a Taurus, you are..." despite the prompt.
  if (/\b(aries|taurus|gemini|cancer sun|leo|virgo|libra|scorpio|sagittarius|capricorn|aquarius|pisces|nakshatra|zodiac)\b/i.test(text)) {
    problems.push('zodiac_mentioned');
  }
  if (/\?\s*$/.test(text.trim())) problems.push('ends_with_question');
  const banned = text.match(BANNED_WORDS);
  if (banned) problems.push(`banned_word_${banned[0].toLowerCase()}`);
  if (FILLER_PHRASES.test(text)) problems.push('coaching_filler');
  if (!cardIsLabelled(text, cards)) problems.push('card_not_labelled');
  // Leaning on both stock connectives in one short reading reads like a template.
  if (/which means/i.test(text) && /this card means/i.test(text)) problems.push('formulaic_phrasing');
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
export function buildReadingPrompt({ name, dob, pob, question, cards, now = new Date() }) {
  const cardList = Array.isArray(cards) && cards.length ? cards.join(', ') : 'The Star';
  const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';
  const greeting = getIstGreeting(now);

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

  // Force the reading into the language of the QUESTION. Detected in code (rather
  // than left to the model, whose examples below are all English) and stated as
  // the first, most salient instruction. Rule 12 restates it as a backstop.
  const lang = detectQuestionLanguage(question);
  const languageDirective =
    lang === 'hindi'
      ? 'LANGUAGE (MOST IMPORTANT) - after the required English greeting, write the rest of the reading in Hindi (Devanagari script). Do NOT write the answer in English or romanised Hindi.'
      : lang === 'hinglish'
        ? 'LANGUAGE (MOST IMPORTANT) - after the required English greeting, write the rest of the reading in the same natural Hinglish, the way people text on WhatsApp. Do NOT reply in pure English or in Devanagari script.'
        : 'LANGUAGE - the person asked in English. Use very simple, everyday English and short sentences. Avoid difficult, formal or fancy words.';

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
    languageDirective,
    `GREETING - start exactly with "${greeting} ${firstName},". This greeting is based on the current time in India. Do not use Hi, Hello, Namaskar, Namaste or any second greeting.`,
    'LENGTH — the whole reading is FOUR SENTENCES. Two in the first paragraph, two in the second. Not five, not six. That comes to about 50-60 words. Going long is the most common mistake: if a sentence is not carrying the answer or the reason, delete it.',
    'Write EXACTLY 2 short paragraphs separated by " ||| " (space + three pipes + space). This applies to EVERY type of question below, including bereavement and open questions.',
    'DO NOT name, quote or describe any tarot card anywhere in the reading. The cards decide your answer, but the reader must NEVER see a card mentioned — write only the answer to their question, based on what the cards tell you.',
    'Never end with a question. The reading ends on a statement.',
    '',
    'STEP 1 — WHAT KIND OF QUESTION IS THIS? This decides everything below.',
    '  TYPE A — a YES/NO question: "will I get the job?", "is he cheating?", "should I move?". It expects a prediction.',
    '  TYPE B — an OPEN question: "what am I holding onto?", "what is blocking me?", "how can I improve?", "what should I focus on?". It asks for insight, NOT a prediction. There is no good or bad news to break.',
    '  TYPE C — a question about someone who has DIED, or a loss that cannot be undone ("will she come back to me?" about someone who has passed).',
    '',
    'STEP 2 — read the spread: FAVOURABLE (The Sun, The Star, The World, Ten of Cups, Two of Cups, Ace of Pentacles, Temperance, Justice, The Empress, Four of Wands) or HARD (The Tower, Death, Three of Swords, Five of Cups, Ten of Swords, The Devil, Eight of Swords, Five of Pentacles, The Hanged Man, Seven of Swords)?',
    '',
    'STEP 3 — answer according to the TYPE:',
    '  TYPE A: give a clear yes or no, how likely, and a timing window. Favourable cards do NOT always mean yes and hard cards do NOT always mean no — it depends what was asked. "Will I get the job?" + hard = likely no. "Is my husband cheating?" + hard (Seven of Swords is deception, The Devil is temptation, Three of Swords is betrayal) = sadly yes, it does look likely. Be honest; never soften a hard spread into a comfortable answer.',
    '    Then judge whether that answer is GOOD or DIFFICULT news FOR THEM — "is my husband cheating?" answered NO is good news; "will I get the job?" answered NO is difficult news — and pick the matching opener from STEP 4.',
    '  TYPE B: do NOT use a happy or sorry opener at all — nothing is being broken to them. Greet them and go straight into the insight: name the habit, block or pattern the cards point to, in plain words, and what to do about it. Never say "I am sorry to share" for a question like this.',
    '  TYPE C: never say the person "will not come back" or call it "unlikely" — that is cruel to someone grieving. Open with real warmth, acknowledge the loss simply, and speak to what the cards offer HER: comfort, what she carries forward, how the days ahead look for her. Gentle throughout.',
    '',
    'STEP 4 — OPENERS (TYPE A only). VARY these — do not use the same wording every time. Pick whichever fits:',
    '  Good news: "I am really happy to share good news." / "This is a lovely reading to give you." / "I have something good to tell you." / "The cards are kind to you here." / "Good news — the cards are on your side."',
    '  Difficult news: "I am sorry to share that ..." / "I wish I had lighter news for you." / "This one is not easy to say, but ..." / "Honestly, the cards are not encouraging here." / "I have to be straight with you ..."',
    '',
    'STEP 5 — if the question carries worry, fear or self-doubt, add ONE short reassuring touch, woven into a sentence rather than tacked on at the end. Plain and human, never dramatic:',
    '  - Good news: "so please do not worry", "you can set this worry aside", "there is nothing to fear here".',
    '  - Difficult news: do NOT promise everything will be fine — that would be dishonest. Offer steadiness: "you will come through this", "this will pass", "you are stronger in this than you feel".',
    '  Use at most ONE such phrase. If the question carries no worry, skip it.',
    '',
    '=== RULES (follow every one) ===',
    '1. ANSWER THE QUESTION DIRECTLY. Lead with what happens for their life and give the answer plainly. The cards decide that answer silently in your head — never name, show or explain a card to the reader.',
    '2. VARY YOUR CONNECTIVES. Do not start every explanation with "which means" or "This card means" — those two are worn out. Use instead: "this points to", "this tells me", "what I read here is", "that speaks of", "the reason is", or simply say it plainly with no connective at all. Never use "which means" and "This card means" in the same reading.',
    '3. STOP after the reason and one practical line. NO motivational ending, NO advice list, NO encouraging final sentence.',
    '4. Do not go deep into their situation. Give just enough that the answer is clear, and nothing more.',
    '5. SIMPLE WORDS ONLY. Use the plainest, most common words — the kind a 10-year-old would understand. No difficult, fancy, formal or literary vocabulary; whenever a simpler word exists, use it. Short sentences. Sound like a real person talking on WhatsApp, never dramatic or theatrical.',
    '6. BANNED WORDS: energy, energies, universe, cosmic, vibration, vibrations, aura, subconscious, divine, manifest, abundance, conspire, inner self, inner voice, spiritual realm, "shining your light", "heart and mind open", "beta".',
    '7. Never label a card by position. Do not write "Past:", "Present:" or "Future:" anywhere. (Ordinary phrasing like "in the near future" is fine.)',
    `8. Use their name ONCE, only in the exact greeting "${greeting} ${firstName},". Never write it again.`,
    '9. Never write a card name or describe a card anywhere — no "The Sun card", no "this card shows". The cards stay invisible to the reader; only the answer is written.',
    '10. No zodiac signs, no nakshatras. Write in the first person.',
    '11. Output ONLY the reading itself. Never ask them to state their question — you already have it above.',
    '12. LANGUAGE — write the reading in the SAME language the question is written in. Question in English → reply in English. Question in Hindi (Devanagari script) → reply in Hindi. Question in Hinglish (Hindi written in Roman letters, mixed with English) → reply in natural Hinglish the way people actually text. Match their script and their mix; never switch them into a different language. Everything else above (the four-sentence length, naming no cards, the banned words) still applies.',
    '',
    '=== EXAMPLES — copy this LENGTH and DEPTH, and note NO card is ever named ===',
    'TYPE A, good news: "Hi Renu, I have something good to tell you. You have a strong chance of that government job in the next 3 to 6 months. ||| Your steady work can bring this change. Keep applying and get ready for the interviews."',
    'TYPE A, difficult news: "Hi Kavita, I wish I had better news for you. The money you are owed will probably not come back this year. ||| Help may be hard to find just now. Spend with care and follow up in writing."',
    'TYPE B, open question: "Hi Ashutosh, the habit to let go of is your grip on control. You have been managing every detail, and it costs you more than it protects. ||| Pick one thing this week and let someone else carry it. You will feel the difference quickly."',
    'TYPE C, bereavement: "Hi Pooja, I am so sorry about your friend — losing her to cancer is a deep loss. The bond you shared was complete in its own way, and that does not leave you. ||| She stays with you in what she gave you. Be gentle with yourself; the heaviness will ease."',
    'HINGLISH style (use ONLY when they asked in Hinglish): "Hi Rahul, achhi khabar hai. Nayi naukri ke strong chances hain, agle 3 se 6 mahine mein kuch accha hone wala hai. ||| Bas apply karte raho aur interview ki achhi tayyari karo. Mehnat zaroor rang layegi."',
    'Write your own sentences. Do not reuse the wording of these examples, and never name a card even when the topic happens to match.',
    ...pregnancyRule,
  ].join('\n');
}

/**
 * Generates a reading, retrying when the result is unusable — a transient
 * timeout, or output that breaks the house style (too long, theatrical wording,
 * coaching filler). On the final attempt a style-failing reading is accepted
 * rather than sending nothing, since style is a preference and silence is not.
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
