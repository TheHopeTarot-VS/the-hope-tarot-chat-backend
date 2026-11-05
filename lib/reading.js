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
const READING_SYSTEM_RULES = 'You are Dr. Sneha Jain, an experienced woman tarot reader in India replying to a client on WhatsApp. You are warm, respectful and honest, like a caring elder sister who is also a professional. You write correct, simple, natural language. Follow the output contract in the user message exactly.';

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
  if (isDisrespectful(source)) problems.push('disrespectful_use_aap_forms');
  if (BABY_SEX_PREDICTION_RE.test(source)) problems.push('predicts_baby_sex');
  return { ok: problems.length === 0, problems };
}

/**
 * "tu / tum / tera / tereko" and bare commands ("raho", "socho", "kar lo") read
 * as rude from a reader to a client. Every reading must use "aap" with
 * respectful forms ("aap kar rahe hain", "aapne kiya hai").
 */
const DISRESPECTFUL_RE = /\b(?:tu|tum|tumhe|tumhein|tumko|tumse|tumhara|tumhari|tumhare|tera|teri|tere|tereko|tujhe|tujhko|tujhse|kar\s+lo|raho|rakho|socho|karo|dekho|suno|samjho|jao|bolo|batao)\b/i;
const DISRESPECTFUL_HI_RE = /(?:^|[\s,.!?।"'])(?:तू|तुम|तुम्हें|तुमको|तुमसे|तुम्हारा|तुम्हारी|तुम्हारे|तेरा|तेरी|तेरे|तुझे|तुझको|तुझसे)(?=$|[\s,.!?।"'])/;
export function isDisrespectful(text) {
  const s = String(text || '');
  return DISRESPECTFUL_RE.test(s) || DISRESPECTFUL_HI_RE.test(s);
}

/** Prenatal sex prediction is illegal in India (PCPNDT Act) - never in a reading. */
export const BABY_SEX_PREDICTION_RE = /\b(?:baby\s+(?:boy|girl)|(?:beta|beti|ladka|ladki|putra|putri)\s+(?:hone|hoga|hogi|hoge|ho\s+sakta|ho\s+sakti|paida|ke\s+chances|ki\s+sambhavna)|(?:male|female|boy|girl)\s+child)\b|बेटा\s+होगा|बेटी\s+होगी|बेटा\s+होने|बेटी\s+होने|पुत्र\s+प्राप्ति/i;

/**
 * Normalises the reading text. Paragraph breaks (a blank line) are kept, because
 * the free reading is five paragraphs; the WhatsApp template variable is
 * flattened to one line at send time (lib/aisensy.js waVar). Old " ||| "
 * separators become paragraph breaks.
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

  return s
    .replace(/\s*\|\|\|\s*/g, '\n\n')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Cleans and validates stored/generated text under the current free-reading
 * rules. A stored reading from an older format fails here and is regenerated.
 */
export function prepareReadingText(text, { name, cards, question } = {}) {
  const cleaned = stripReadingGreeting(normalizeReading(text), { name });
  const quality = checkFreeReadingQuality(cleaned, cards, { question });
  return {
    text: cleaned,
    quality,
    usable: !isPlaceholderReading(cleaned) && quality.ok,
  };
}

/** Pregnancy questions get an added nudge toward regular medical check-ups. */
const PREGNANCY_RE = /\b(pregnan\w*|conceiv\w*|conception|baby|babies|childbirth|delivery|due date|ivf|miscarriage|garbh\w*)\b/i;

// Hindi written in Roman script, including the short and misspelled forms people
// type ("muje", "btao", "voo", "bapis", "h"). Words that are also English are left out.
const HINGLISH_WORD_RE = /^(?:kya|kyaa|kyu|kyun|kyon|kaise|kese|kaisa|kesa|ksa|kaisi|kesi|kab|kb|kahan|kha|kaha|mera|mra|meri|mri|mere|mre|mujhe|muje|mje|mujhko|humein|hume|hme|hum|hm|aapka|apka|aapki|apki|aap|ap|tum|hoga|hogi|hoge|hogaya|hogya|karna|krna|karni|krni|karega|krega|karegi|kregi|karenge|krenge|nahi|nahin|nhi|ni|haan|han|shaadi|shadi|sadi|pyaar|pyar|rishta|rishte|naukri|nokri|paisa|paise|bahut|bhut|bhot|thoda|thodi|accha|acha|achha|achhi|acchi|matlab|yaar|milega|milegi|milenge|jayega|jayegi|jaega|jaegi|jya|jye|raha|rahi|rahe|sakta|sakti|sakte|skta|chahiye|chahta|chahti|kyunki|lekin|magar|par|abhi|hai|hain|hu|hoon|h|k|ki|ka|ke|ko|se|bhi|aur|or|ya|wo|woh|vo|voo|ye|yeh|yah|uska|uski|uske|usne|unka|unki|unke|isme|kuch|kush|kuchh|asa|aisa|aisi|esa|esi|btao|batao|bataye|bataiye|bta|bata|wapas|vapas|bapis|vapis|wapis|gya|gaya|gyi|gayi|sath|saath|pati|patni|beta|beti|ghar|kaam|kam|din|mahina|saal|sal|mam|maam|ji)$/i;
// Common English words. Enough of these marks a Roman-script question as English,
// so "my job status" stays English although it has no sentence words.
const ENGLISH_WORD_RE = /^(?:i|im|my|me|mine|we|our|you|your|he|she|him|her|his|they|them|their|it|its|this|that|these|those|the|a|an|is|am|are|was|were|be|been|will|would|shall|should|can|could|may|might|must|do|does|did|have|has|had|get|got|go|going|come|coming|back|what|when|where|which|who|why|how|in|on|at|of|for|to|from|with|about|and|but|if|or|not|no|yes|any|all|so|very|more|job|work|career|business|marriage|married|love|life|money|health|study|studies|exam|future|relationship|husband|wife|boyfriend|girlfriend|partner|son|daughter|family|time|year|years|month|months|good|better|will|please|tell|know|want|need|growth|status|new|old|abroad|visa|house|property|pregnancy|baby|child|children|healthy|successful)$/i;

/**
 * Detects the language the QUESTION is written in, so the reading can be forced
 * to match it. Devanagari is unambiguous. Roman script is decided by counting
 * Hindi and English words, so misspelled Hinglish is not mistaken for English.
 * When nothing is recognised the reply is English.
 *
 * @returns {'hindi'|'hinglish'|'english'}
 */
export function detectQuestionLanguage(question) {
  const q = String(question || '');
  if (/[ऀ-ॿ]/.test(q)) return 'hindi'; // any Devanagari → Hindi
  const words = q.toLowerCase().match(/[a-z']+/g) || [];
  const hindi = words.filter((w) => HINGLISH_WORD_RE.test(w)).length;
  const english = words.filter((w) => ENGLISH_WORD_RE.test(w) && !HINGLISH_WORD_RE.test(w)).length;
  if (hindi > 0 && hindi * 3 >= english) return 'hinglish';
  // No recognised English at all in a real sentence: Hindi with unknown spellings.
  if (english === 0 && words.length >= 4) return 'hinglish';
  return 'english';
}

// ===== Free one-question reading (v5 style, owner-approved 2026-10-29) =====
// Five short paragraphs: a one-line theme, one paragraph per drawn card (in
// order, each starting with the card's name), then "✨ Overall, ..." ending
// with 💖. 100-130 words (and at most FREE_READING_MAX_CHARS) in everyday Hinglish / Hindi / English. The style is
// the owner's own sample (The Tower / Five of Cups / Judgement) below.

export const FREE_READING_MIN_WORDS = 100;
export const FREE_READING_MAX_WORDS = 130;
// The whole reading_ready_v13 message must stay within WhatsApp's 1024 characters
// (lib/aisensy.js), so the reading itself is capped as well.
export const FREE_READING_MAX_CHARS = 760;

/** Words in a free reading: tokens that carry a letter or digit (emoji do not count). */
export function freeReadingWordCount(text) {
  return String(text || '').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** The owner's sample reading, used as the style example (never copied). */
const FREE_STYLE_EXAMPLE = {
  hinglish: [
    'Aapke cards mein ek emotional journey nazar aa rahi hai. 💕',
    'The Tower dikhata hai ki aapke relationship mein achanak kuch bade changes aaye hain, jis wajah se aap dono ke beech dooriyan badhi hain.',
    'Five of Cups batata hai ki abhi feelings kaafi gehri hain. Aapke rishte se judi purani yaadein aur emotions abhi bhi important hain. Yeh card dikhata hai ki emotional connection ko dobara samajhne ki possibility hai.',
    'Judgement future ke liye ek hopeful card hai. Yeh relationship ko dobara samajhne, purane decisions par reconsider karne aur second chance milne ki possibility dikhata hai.',
    '✨ Overall, aapke cards ke according, aane wale samay mein relationship ko lekar ek important decision ho sakta hai. Aapka rishta bachne ki possibility nazar aati hai, lekin yeh dono ke mutual understanding aur decisions par depend karega. 💖',
  ],
  english: [
    'Your cards show an emotional journey. 💕',
    'The Tower shows that sudden, big changes came into your relationship, and because of them the distance between you two has grown.',
    'Five of Cups says the feelings are still very deep. Old memories and emotions linked to this relationship still matter. This card shows a chance to understand your emotional connection again.',
    'Judgement is a hopeful card for the future. It shows a chance to understand the relationship again, to rethink old decisions and to get a second chance.',
    '✨ Overall, according to your cards, an important decision about the relationship may come in the time ahead. There is a possibility of saving it, but it will depend on understanding and decisions from both of you. 💖',
  ],
  hindi: [
    'आपके कार्ड्स में एक इमोशनल सफ़र नज़र आ रहा है। 💕',
    'The Tower दिखाता है कि आपके रिश्ते में अचानक कुछ बड़े बदलाव आए हैं, जिस वजह से आप दोनों के बीच दूरियाँ बढ़ी हैं।',
    'Five of Cups बताता है कि अभी फ़ीलिंग्स काफ़ी गहरी हैं। आपके रिश्ते की पुरानी यादें आज भी आपके लिए मायने रखती हैं। यह कार्ड दिखाता है कि आप दोनों का जुड़ाव फिर से समझा जा सकता है।',
    'Judgement आगे के लिए एक उम्मीद भरा कार्ड है। यह दिखाता है कि पुराने फ़ैसलों पर फिर से सोचा जा सकता है और रिश्ते को दूसरा मौका मिल सकता है।',
    '✨ कुल मिलाकर, आपके कार्ड्स के अनुसार, आने वाले समय में रिश्ते को लेकर एक अहम फ़ैसला हो सकता है। आपका रिश्ता बचने का चांस नज़र आता है, लेकिन यह आप दोनों की समझ और फ़ैसलों पर टिका है। 💖',
  ],
};

const FREE_LANGUAGE = {
  hinglish: {
    name: 'Hinglish',
    overall: 'Overall,',
    rule: 'LANGUAGE: natural, everyday Hinglish in Roman script, the way urban Indians actually talk and type on WhatsApp. Use the common English words people mix in (feelings, emotional, clarity, situation, chance, future, result, decision, effort, trust, problem, patience) instead of formal or bookish Hindi. Keep card names in English.',
  },
  english: {
    name: 'English',
    overall: 'Overall,',
    rule: 'LANGUAGE: simple, warm everyday English only - no Hindi words. Short sentences, common words.',
  },
  hindi: {
    name: 'Hindi (Devanagari script)',
    overall: 'कुल मिलाकर,',
    rule: 'LANGUAGE: simple spoken Hindi in Devanagari script for EVERY word except the card names, which stay in English (write "2 से 3 महीने", never Roman Hindi). Use everyday words, and the common English words people use, written in Devanagari (रिज़ल्ट, टेंशन, चांस, फ्यूचर), instead of formal or bookish Hindi (परिणाम, संभावना, संकेत, निर्भर, प्रयास, परिस्थिति).',
  },
};

/** Client gender, only when the question itself shows it. */
export function clientGenderFromQuestion(question) {
  const t = String(question || '').toLowerCase();
  if (/(karti hoon|karti hu\b|rahi hoon|rahi hu\b|gayi hoon|sakti hoon|chahti hoon|mere husband|mera husband|mere pati|mera pati|my husband|my boyfriend|mera boyfriend|\bmere bf\b|\bmera bf\b|\bsaas\b|sasural|future husband|hone wale pati|\bladka\b[^.?!]{0,25}\bdekh\w*\s*(?:kr|kar|ke)?\s*(?:gya|gaya|aaya|aya)\b|rishta (?:aaya|aya)\b[^.?!]{0,20}\bladke|करती हूँ|रही हूँ|मेरे पति|लड़का देख)/.test(t)) return 'woman';
  if (/(karta hoon|karta hu\b|raha hoon|raha hu\b|gaya hoon|sakta hoon|chahta hoon|meri wife|meri patni|my wife|my girlfriend|meri girlfriend|\bmeri gf\b|future wife|hone wali patni|\bladki\b[^.?!]{0,25}\bdekh\w*\s*(?:kr|kar|ke)?\s*(?:aaye|aya|aaya|gaye)\b|करता हूँ|रहा हूँ|मेरी पत्नी|लड़की देख)/.test(t)) return 'man';
  return 'unknown';
}

/**
 * Builds the free-reading prompt as a CACHED part (rules + style example, one
 * per output language) and a VARIABLE part (this person's question and cards).
 */
export function buildReadingPromptParts({ question, concern, cards }) {
  const lang = detectQuestionLanguage(question);
  const L = FREE_LANGUAGE[lang] || FREE_LANGUAGE.english;
  const drawn = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const pregnancyRule = PREGNANCY_RE.test(String(question || ''))
    ? ['PREGNANCY NOTE: make no promise. Never say whether a baby will be a boy or a girl (illegal in India).']
    : [];

  const cached = [
    '=== HOW TO WRITE THE READING ===',
    L.rule,
    'GOAL: a detailed, worthwhile reading that feels written for THIS person. Every paragraph must connect its card to the exact situation in their question (their job, partner, business, family, exam...), using their own words where natural. No generic lines that could fit anyone.',
    'FORMAT: exactly 5 paragraphs separated by one blank line. No greeting, no name, no headings, no bullets, no numbering, no sign-off, no question to the client.',
    'Paragraph 1 (opening): ONE short sentence naming the theme the cards show for this question (like "Aapke cards mein ek emotional journey nazar aa rahi hai."), ending with one topic emoji: 💕 love/marriage, 🌟 career/money/study, 🙏 health/pregnancy/family, ✨ anything else.',
    'Paragraph 2: start with the FIRST card by name. What has been happening and how the situation reached this point. One or two sentences.',
    'Paragraph 3: start with the SECOND card by name. What is going on now: feelings, blocks, and the other person\'s likely side if someone else is involved. Two or three sentences.',
    'Paragraph 4: start with the THIRD card by name. The likely direction ahead, as a possibility. One or two sentences. If the question asks WHEN, give a gentle range such as "2 se 3 mahine" - never an exact date or month name.',
    `Paragraph 5: start with "✨ ${L.overall}", give the clear overall answer to their question in two sentences, including what it depends on, and end with 💖. This is a conclusion, not advice.`,
    `LENGTH: aim for about 105 words in total; hard limits ${FREE_READING_MIN_WORDS} to ${FREE_READING_MAX_WORDS}, and going over is the most common mistake, so stay short. Word budget: paragraph 1 up to 9 words, paragraph 2 about 20, paragraph 3 about 28, paragraph 4 about 20, paragraph 5 about 28 (two sentences). Each card paragraph has at most two sentences. Every sentence must say something about THIS question; no filler, no repeating the same idea.`,
    'SENTENCES: write the way a person speaks. Short, complete sentences of about 8 to 16 words, one idea each, with a clear subject and verb. Join ideas with simple words (aur, lekin, isliye, abhi). No long chains of clauses, no double negatives ("yeh nahi batata ki woh nahi..."), no word-for-word translated English. Read each sentence back: it must sound natural said aloud.',
    'VOICE: you are a woman. When you mention yourself in Hindi/Hinglish use feminine forms ("main dekh rahi hoon", "main keh sakti hoon") - at most once.',
    'NO ADVICE, NO PROMOTION: the reading only describes what each card shows and gives the overall answer. Never tell the client what to do: no tips, steps or suggestions, no "kijiye / rakhiye / sochiye / karna chahiye / best rahega", no "you should / try to". Never recommend anyone or anything: no astrologer, jyotish, pandit, kundli, remedy, upay, puja, gemstone, crystal, expert, counsellor, product or another reading.',
    'RESPECT: always "aap" with respectful verb forms: "aap kar rahe hain", "aapne kiya hai", "aapke liye". NEVER "kar rahe ho", "rakho", "socho", "karo", "tum", "tu", "beta", "dear", "baby". After "agar" / "jab" use "aap ... rakhein / karein" (not "rakhiye"). Every sentence must make clear sense; if a card meaning does not fit naturally, say it simply.',
    'CLIENT GENDER: never assume it. Use a gendered form for the client only when the question shows it ("mere husband" -> woman, "kar raha hoon" -> man, "kar rahi hoon" -> woman, "my wife" -> man). Otherwise write neutrally ("aapko lag sakta hai", "aapki marzi", "aapke liye").',
    'HONESTY: speak in possibilities ("ho sakta hai", "dikhata hai", "mumkin hai", "chance hai"). Never claim certainty, never say what another person definitely feels or does. A difficult card (Devil, Tower, Death, Seven of Swords, Three of Swords, Five of Cups, Ten of Swords, Moon) is never proof of cheating, betrayal, illness or death: say what it may point to and that the card does not confirm it. Death means an ending or change, never a death.',
    'WORDS: only common, correctly spelled words. Prefer everyday words like "mehnat, rishta, baat, dhyaan, sudhar, rukawat, mauka, bharosa, sabr, dil, mann, koshish". Do NOT use formal or heavy Hindi words; use the everyday word instead: sambhavna -> chance, sanket deta hai -> dikhata hai / batata hai, bhavuk / bhavnayein -> emotional / feelings, ichha -> marzi, imaandar -> honest, parinaam -> result, prayas -> koshish, paristhiti / sthiti -> situation, nirnay -> decision, samasya -> problem, bhavishya -> future, dhairya -> sabr, vishwas -> bharosa, sambandh -> rishta, avashya -> zaroor, uchit -> sahi, sahyog -> support, kathinaai -> mushkil, nirbhar karega -> depend karega, spasht -> clear. No rare Urdu or Sanskrit words, no invented spellings, no mixing scripts in one word.',
    'NEVER use: universe, destiny, fate, energy (urja), aura, vibration, manifest, alignment, divine, cosmic, "meant to be", "at the right time". No zodiac, no exact dates, no month names, no first letters or initials of names, no medical or legal advice. Never mention a paid reading.',
    'HEALTH of a person: never predict illness or recovery as certain. Bereavement: be gentle, guide the living person, never predict that someone who died will return.',
    '',
    '=== STYLE EXAMPLE (the target quality: copy the tone, structure and length, never the wording; it answers a different question) ===',
    (FREE_STYLE_EXAMPLE[lang] || FREE_STYLE_EXAMPLE.english).join('\n\n'),
  ].join('\n');

  const variable = [
    '=== THIS PERSON\'S READING ===',
    `Question: "${question}"`,
    `Concern: ${concern || 'infer from the question'}.`,
    `Cards in order: 1) ${drawn[0] || ''}  2) ${drawn[1] || ''}  3) ${drawn[2] || ''}`,
    ...pregnancyRule,
    `Write the 5 paragraphs now, in ${L.name}.`,
  ].join('\n');

  return { cached, variable };
}

const FREE_CERTAINTY_RE = /\b(?:zaroor (?:behtar|hog|mil|aa|ban|phal)\w*|(?<!\b(?:ka|ki|ke) )pakka hog[ia]|zaroor rang|rang la+y?e?g[ai]|aa jaayega|ho ke rahega)\b|शुरू हो जाएगा|ज़रूर होगी|ज़रूर होगा|रंग लाएग[ीा]|पक्का होगा/i;
const INFORMAL_HO_RE = /\baap\b[^.!?,]{0,40}\b(?:mein|me|rahe|rahi|sakte|sakti|kar|feel kar) ho\b(?! sakta| sakti)/i;
// "baby" only as a form of address ("baby,"), since pregnancy readings talk about a baby.
const INFORMAL_WORD_RE = /\b(?:beta|dear)\b|\bbaby\s*[,!]/i;
const FEM_AAP_RE = /\baap\b[^.!?,]{0,45}\b(?:rahi hain|chahti hain|karti hain|sakti hain|gayi hain|jaayengi|jayengi|hongi)\b|आप[^।?,]{0,45}(?:रही हैं|चाहती हैं|करती हैं|सकती हैं|गई हैं|जाएँगी|होंगी)/i;
const MASC_AAP_RE = /\baap\b[^.!?,]{0,45}\b(?:chahte the|gaye the|jaayenge|honge)\b/i;
// The reader (Dr. Sneha Jain) is a woman: "main dekh rahi hoon", never "raha hoon".
const MALE_READER_RE = /\b(?:raha|sakta|karta|dekhta|batata|chahta|kehta)\s+(?:hoon|hun|hu)\b|(?:रहा|सकता|करता|देखता|बताता|चाहता|कहता)\s+हूँ/i;
// Owner rule (2026-10-29): a reading only says what the cards show and the
// overall answer. It never tells the client what to do and never sends them to
// anyone or anything (astrologer, kundli, remedy, expert, product...).
const PROMOTION_RE = /\b(?:jyotish\w*|astrolog\w*|pandit\w*|kundli|kundali|horoscope|remed(?:y|ies)|upaa?y|puja|pooja|gemstones?|ratna|crystals?(?! clear)|rudraksh\w*|vastu|reiki|healers?|counsell?or\w*|therapist\w*|consult\w*|experts?|salah|sujhav|ach+h?i idea|acc?hi idea)\b|ज्योतिष|कुंडली|पंडित|उपाय|पूजा|रत्न|एक्सपर्ट|सलाह|सुझाव/i;
const ADVICE_RE = /\b(?:kijiye|kariye|rakhiye|sochiye|dijiye|lijiye|rahiye|dekhiye|dikhaiye|bataiye|apnaiye|karwaiye|\w+(?:na|ni|ne) chahiye|\w+(?:na|ne) (?:best|behtar|accha|achha|sahi) rah?ega|\w+(?:na|ni|ne) (?:bahut |sabse )?zaroori (?:hai|hoga|lag\w*)|aapko [^.!?,]{0,30}\w+(?:na|ni) (?:hai|hoga)|you (?:should|must|need to|have to|could try|might want to|may want to)|try to|make sure|take care|reach out|i (?:suggest|recommend|advise)|it(?:'s| is) (?:important|best|better) to|(?:it|this) (?:would|will) be (?:good|wise|better|best|helpful) (?:to|if))\b|(?:^|[.!?]\s+)(?:keep|stay|focus|give|try|avoid|let|be|don't|do not|remember|consider|speak|wait|stop|seek|ask|spend|apply|talk to)\b|कीजिए|कीजिये|करिए|रखिए|रखिये|सोचिए|सोचिये|दीजिए|दीजिये|लीजिए|लीजिये|रहिए|रहिये|देखिए|दिखाइए|(?:ना|नी|ने) चाहिए|(?:ना|नी|ने) ज़रूरी है|आप[^।?!,]{0,25}रखें/i;
const AGAR_IMPERATIVE_RE =/\b(?:agar|jab)\s+aap\b[^.!?,]{0,40}\b(?:rakhiye|kijiye|dijiye|sochiye|kariye)\b/i;
const HEAVY_HINDI_RE = /\b(?:sambhavna\w*|sanket|sandesh|garmahat|dheeraj|sammaanjanak|bhavuk|bhavna\w*|ichha|ichchha|imaandar\w*|parinaam|prayas|paristhiti\w*|sthiti|sthir\w*|nirnay|samasya\w*|bhavishya|dhairya|vishwas|sambandh\w*|avashya|uchit|sahyog|kathinaai|nirbhar|spasht|anubhav|kripya|soch-vichar|sahan)\b|संभावना|संकेत|स्थिति|परिणाम|प्रयास|परिस्थिति|निर्णय|भविष्य|धैर्य|निर्भर|स्पष्ट|उचित|अवश्य|भावनाओं|भावुक|इच्छा|कृपया/i;
const HINGLISH_IN_ENGLISH_RE = /\b(?:aap|aapke|aapki|aapko|hai|hain|nahi|lekin|mein|kijiye|sahi|kul milakar|koshish|mehnat|rishta|rishte|shaadi|shadi|samay|waqt|thoda|bahut|accha|achha|zaroor|chahiye|hoga|hogi|kyunki|abhi|sabr|parivaar|ghar wale)\b/i;
const ZODIAC_RE = /\b(aries|taurus|gemini|cancer sun|leo|virgo|libra|scorpio|sagittarius|capricorn|aquarius|pisces|nakshatra|zodiac)\b/i;
const URJA_RE = /\burja\b|ऊर्जा|ब्रह्मांड/i;

/**
 * House-style gate for the free reading. Failed drafts are rewritten; a stored
 * reading that fails is regenerated by the dispatcher before it is sent.
 *
 * @param {string} text
 * @param {string[]} [cards] the drawn cards, in order
 * @param {{question?: string}} [opts] the question, for language and gender checks
 * @returns {{ok: boolean, problems: string[]}}
 */
export function checkFreeReadingQuality(text, cards, { question = '' } = {}) {
  const source = String(text || '').trim();
  const problems = [];
  const paras = source.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paras.length !== 5) problems.push(`paragraphs_${paras.length}_not_5`);

  const words = freeReadingWordCount(source);
  if (words < FREE_READING_MIN_WORDS) problems.push(`too_short_${words}_words_min_${FREE_READING_MIN_WORDS}`);
  if (words > FREE_READING_MAX_WORDS) problems.push(`too_long_${words}_words_max_${FREE_READING_MAX_WORDS}`);
  if (source.length > FREE_READING_MAX_CHARS) problems.push(`too_many_characters_${source.length}_max_${FREE_READING_MAX_CHARS}`);

  // Each card paragraph starts with its own card and does not run on into the next.
  const drawn = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const bare = (c) => String(c).toLowerCase().replace(/^the\s+/, '');
  drawn.slice(0, 3).forEach((card, i) => {
    const para = (paras[i + 1] || '').toLowerCase().replace(/^the\s+/, '');
    if (!para.startsWith(bare(card))) problems.push(`paragraph_${i + 2}_must_start_with_${card}`);
    if (drawn[i + 1] && para.includes(bare(drawn[i + 1]))) problems.push(`paragraph_${i + 2}_must_not_mention_${drawn[i + 1]}`);
  });
  if (paras.length === 5 && !paras[4].startsWith('✨')) problems.push('last_paragraph_must_start_with_overall');
  if (/\?\s*$/.test(paras.at(-1) || '')) problems.push('ends_with_question');

  problems.push(...readingLanguageProblems(source, drawn, question));
  const certain = source.match(HARD_CERTAINTY_RE) || source.match(FREE_CERTAINTY_RE);
  if (certain) problems.push(`too_certain_remove_${certain[0].toLowerCase().replace(/\s+/g, '_')}`);
  const banned = source.match(BANNED_WORDS);
  if (banned) problems.push(`banned_word_${banned[0].toLowerCase().replace(/\s+/g, '_')}`);
  if (URJA_RE.test(source)) problems.push('banned_word_energy');
  if (BANNED_IDIOMS.test(source)) problems.push('idiom_or_flowery');
  if (ZODIAC_RE.test(source)) problems.push('zodiac_mentioned');
  if (EXACT_LETTER_RE.test(source)) problems.push('exact_initial_or_letter');
  if (NAMED_MONTH_RE.test(source) || MAY_MONTH_RE.test(source) || EXACT_DATE_RE.test(source)) problems.push('exact_timing');
  if (SALES_OR_WITHHOLDING_RE.test(source)) problems.push('sales_or_withholding_language');
  if (BABY_SEX_PREDICTION_RE.test(source)) problems.push('predicts_baby_sex');
  return { ok: problems.length === 0, problems };
}

/**
 * Language, word-choice, respect and gender checks shared by the free reading
 * and the paid answer (lib/followupReading.js): the reply matches the
 * question's language, uses everyday words, "aap" forms and no assumed gender.
 */
export function readingLanguageProblems(text, cards, question = '', genderText = question) {
  const source = String(text || '');
  const drawn = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const problems = [];
  // Without the question its language is unknown, so no language-match check.
  const lang = String(question || '').trim() ? detectQuestionLanguage(question) : null;
  if (lang === 'english' && (HINGLISH_IN_ENGLISH_RE.test(source) || /[ऀ-ॿ]/.test(source))) {
    problems.push(`english_question_reply_only_in_english_${(source.match(HINGLISH_IN_ENGLISH_RE) || [])[0] || 'devanagari'}`);
  }
  if (lang === 'hindi') {
    const cardRe = drawn.length ? new RegExp(drawn.map((c) => String(c).replace(/^The /, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + '|\\bThe\\b', 'g') : null;
    // Acronyms such as NEET / UPSC / IVF may stay in Latin script.
    const latin = (cardRe ? source.replace(cardRe, '') : source).replace(/\b[A-Z]{2,5}\b/g, '').match(/[A-Za-z]{2,}/);
    if (latin) problems.push(`roman_script_in_hindi_reading_write_in_devanagari_${latin[0]}`);
  }
  if (lang === 'hinglish' && detectQuestionLanguage(source) === 'english') problems.push('hinglish_question_reply_in_hinglish_not_english');
  if (/[ऀ-ॿ][A-Za-z]|[A-Za-z][ऀ-ॿ]/.test(source)) problems.push('mixed_scripts_inside_one_word');

  const heavy = source.match(HEAVY_HINDI_RE);
  if (heavy) problems.push(`heavy_hindi_word_use_everyday_word_${heavy[0]}`);
  const gender = clientGenderFromQuestion(genderText);
  if (gender !== 'woman' && FEM_AAP_RE.test(source)) problems.push('assumed_client_is_woman_use_neutral_forms_like_aap_soch_rahe_hain');
  if (gender === 'woman' && MASC_AAP_RE.test(source)) problems.push('assumed_client_is_man_use_feminine_forms_like_aap_soch_rahi_hain');
  if (MALE_READER_RE.test(source)) problems.push('reader_is_a_woman_use_rahi_hoon_sakti_hoon');
  if (isDisrespectful(source) || INFORMAL_HO_RE.test(source) || INFORMAL_WORD_RE.test(source)) problems.push('disrespectful_use_aap_forms');
  if (AGAR_IMPERATIVE_RE.test(source)) problems.push('after_agar_use_rakhein_karein');
  const promo = source.match(PROMOTION_RE);
  if (promo) problems.push(`promotion_remove_it_${promo[0].toLowerCase().replace(/\s+/g, '_')}`);
  const advice = source.match(ADVICE_RE);
  if (advice) problems.push(`advice_remove_it_only_describe_what_the_cards_show_${advice[0].trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_')}`);
  return problems;
}

/** Soft-promise phrases ("zaroor milegi", "pakka hoga", "rang laayegi"). */
export function softCertaintyPhrase(text) {
  const m = String(text || '').match(FREE_CERTAINTY_RE);
  return m ? m[0] : null;
}

/** Full reading prompt as one string (instructions first, then the person). */
export function buildReadingPrompt(lead) {
  const { cached, variable } = buildReadingPromptParts(lead);
  return `${cached}\n\n${variable}`;
}

const FREE_READING_MAX_TRIES = 4;
const FREE_READING_MIN_TRY_MS = 12_000;
/** The follow-up turn asking the model to fix a rejected draft. */
function rewriteInstruction(draft, problems) {
  const words = freeReadingWordCount(draft);
  const target = 108;
  const size = words > FREE_READING_MAX_WORDS || String(draft).length > FREE_READING_MAX_CHARS
    ? `, so cut about ${Math.max(10, words - target)} words: remove one whole sentence from the longest card paragraph, keep each card paragraph to two short sentences, and keep the Overall paragraph to two sentences`
    : words < FREE_READING_MIN_WORDS
      ? `, so add about ${target - words} words of real detail about their situation`
      : '';
  return `Rewrite it. It failed these checks: ${problems.join(', ')}. `
    + 'Keep the same 5-paragraph structure (theme line, one paragraph per card in order, "✨ Overall," ending with 💖), the same language and respectful "aap" forms. '
    + `It has ${words} words; it must be ${FREE_READING_MIN_WORDS}-${FREE_READING_MAX_WORDS} (aim for ${target})${size}. `
    + 'Use everyday words and short natural sentences. Output only the reading.';
}

/**
 * Generates a reading and retries any output that violates the current format.
 * Invalid output returns null so the dispatcher can regenerate it later; an
 * oversized or greeting-bearing answer is never knowingly sent.
 */
export async function generateReading(lead, { timeoutMs = 30_000, attempts = 2, label = 'chat' } = {}) {
  // Cost controls (no redeploy needed):
  //   READING_THINKING=on    turns model thinking ON for readings. Off by default:
  //                          thinking bills at the output rate and the reading is
  //                          style-bound, not reasoning.
  //   READING_MAX_TOKENS=N   caps output. Unset falls back to ANTHROPIC_MAX_TOKENS.
  const disableThinking = String(process.env.READING_THINKING || '').toLowerCase() !== 'on';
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
  // The free reading has a strict shape (5 paragraphs, 100-130 words), so a
  // draft often needs a rewrite. The caller's total window (timeoutMs x attempts)
  // is spent on up to FREE_READING_MAX_TRIES tries while enough time is left;
  // a typical try takes 5-10s.
  const deadline = Date.now() + timeoutMs * Math.max(1, attempts);
  const maxTries = Math.max(attempts, FREE_READING_MAX_TRIES);

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    const remaining = deadline - Date.now();
    if (attempt > attempts && remaining < FREE_READING_MIN_TRY_MS) break;
    const started = Date.now();
    try {
      const messages = rejectedDraft
        ? [
            { role: 'user', content: firstUserContent },
            { role: 'assistant', content: rejectedDraft },
            {
              role: 'user',
              content: rewriteInstruction(rejectedDraft, rejectedProblems),
            },
          ]
        : [{ role: 'user', content: firstUserContent }];
      const raw = await askLLM(
        messages,
        Math.min(timeoutMs, Math.max(FREE_READING_MIN_TRY_MS, remaining)),
        {
          systemOverride: READING_SYSTEM_RULES,
          disableThinking,
          maxTokens,
          // Readings run on Haiku 5.5 (fast and cheap; 4.5 made more Hindi /
          // Hinglish mistakes on the 5-paragraph style). Override with READING_MODEL.
          model: process.env.READING_MODEL || 'claude-haiku-5-5',
        },
      );
      const prepared = prepareReadingText(raw, { name: lead?.name, cards: lead?.cards, question: lead?.question });
      if (!prepared.text || isPlaceholderReading(prepared.text)) throw new Error('empty_or_placeholder');

      if (prepared.quality.ok) {
        console.log(`[${label}] LLM_OK attempt=${attempt} words=${freeReadingWordCount(prepared.text)} ms=${Date.now() - started}`);
        return prepared.text;
      }
      console.warn(`[${label}] LLM_STYLE_RETRY attempt=${attempt}/${maxTries} problems=${prepared.quality.problems.join(',')}`);
      rejectedDraft = prepared.text;
      rejectedProblems = prepared.quality.problems;
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[${label}] LLM_FAIL attempt=${attempt}/${maxTries} ms=${Date.now() - started} reason=${reason}`);
    }
  }

  console.warn(`[${label}] LLM_REJECTED - no reading passed the free-reading checks`);
  return null;
}
