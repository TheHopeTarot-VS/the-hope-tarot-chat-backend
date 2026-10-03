/**
 * Direct-WhatsApp intake question validation.
 *
 * Click-to-WhatsApp ads can send a pre-filled entry message such as
 * "Can I get more info on this?" (or a one-word acknowledgement such as
 * "sent" / "done"). Those messages open the conversation; they are not the
 * tarot question and must never reach the reading LLM.
 */

const AD_PLACEHOLDERS = new Set([
  'can i get more info on this',
  'can i get more information on this',
  'i want to know more about this',
  'i would like to know more about this',
  'i would like more information about this',
  'i d like more information about this',
  'i d like to know more about this',
  'i need more information about this',
  'tell me more about this',
  'do you offer online consultations',
  'do you provide online consultations',
  'can i book an online consultation',
  'kya mujhe is bare mein aur pata chal sakta hai',
  'kya mujhe is baare mein aur pata chal sakta hai',
  'नमस्ते क्या मुझे इस बारे में और पता चल सकता है',
  'क्या मुझे इस बारे में और पता चल सकता है',
]);

const ACKNOWLEDGEMENTS = new Set([
  'sent',
  'sent it',
  'sent sir',
  'sent mam',
  'sent maam',
  'sent madam',
  'sent ji',
  'done',
  'done sir',
  'done mam',
  'done maam',
  'done madam',
  'done ji',
  'shared',
  'shared it',
  'submitted',
  'completed',
  'ok',
  'okay',
  'yes',
  'no',
  'thanks',
  'thank you',
  'thankyou',
  'please',
]);

const FORM_LABELS = new Set([
  'question',
  'one free question',
  'free question',
  'full name',
  'name',
  'date of birth',
  'dob',
]);

// A pasted form label can sit directly in front of the customer's real
// question ("Question... meri shaadi kab hogi"). Strip only the label and its
// punctuation; rejecting the whole line loses the genuine concern that follows.
const FORM_LABEL_PREFIX_RE = /^(?:free questions?|one free question|your question|question)\s*(?:about|regarding)?\s*[-:.–—]*\s*/i;
const FORM_HEADING_ONLY_RE = /^(?:free questions?|one free question)\s+(?:about|regarding)\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,3}$/iu;

// Meta ad entry text is not always delivered byte-for-byte. Users edit it,
// keyboards autocorrect it, and the production failure that prompted this guard
// arrived as "Can I get more inhaifo on this?". Match the generic intent and
// its context-free "this/it" target instead of trusting the spelling of "info".
const GENERIC_META_ENTRY_PATTERNS = [
  /^(?:can|could|may) i (?:please )?(?:get|have|know|learn) more(?: [\p{L}\p{N}]+){0,4} (?:on|about|regarding) (?:this|it)(?: [\p{L}\p{N}]{1,2}){0,2}$/u,
  /^(?:can|could|would) you (?:please )?(?:tell|send|share|give) me more(?: [\p{L}\p{N}]+){0,3}(?: (?:about|on) (?:this|it))?$/u,
  /^(?:i m|im|i am) interested(?: in (?:this|it))?$/u,
  /^(?:please )?(?:send|share|give) (?:me )?(?:more )?(?:info\w*|information|details)(?: (?:about|on) (?:this|it))?$/u,
];

// Match only a context-free Click-to-WhatsApp entry phrase. The explicit
// this/it target protects real questions such as "more information about my
// marriage". The middle words are intentionally loose because Meta payloads,
// user edits and keyboards have produced variants such as "inhaifo".
const RAW_META_ENTRY_PREFIXES = [
  /^(?:\s*(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*[!,.\-:]*)?\s*(?:can|could|may)\s+i\s+(?:please\s+)?(?:get|have|know|learn)\s+more(?:\s+[\p{L}\p{N}]+){0,4}\s+(?:on|about|regarding)\s+(?:this|it)\b/iu,
  /^(?:\s*(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*[!,.\-:]*)?\s*i\s+(?:would\s+like|want)\s+to\s+know\s+more\s+about\s+(?:this|it)\b/iu,
  /^(?:\s*(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*[!,.\-:]*)?\s*i(?:\s+would|['’]d)\s+like\s+(?:to\s+know\s+more|more\s+(?:info\w*|information|details))\s+(?:on|about|regarding)\s+(?:this|it)\b/iu,
  /^(?:\s*(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*[!,.\-:]*)?\s*i(?:['’]m|\s+am)\s+interested\s+in\s+(?:this|it)\b/iu,
  /^(?:\s*(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*[!,.\-:]*)?\s*i\s+need\s+more\s+(?:info\w*|information|details)\s+(?:on|about|regarding)\s+(?:this|it)\b/iu,
  /^(?:\s*(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*[!,.\-:]*)?\s*(?:please\s+)?tell\s+me\s+more\s+about\s+(?:this|it)\b/iu,
];

const TRIVIAL_AD_SUFFIXES = new Set([
  'p', 'pl', 'pls', 'plz', 'please', 'ji', 'sir', 'mam', 'maam', 'madam',
  'ok', 'okay', 'yes', 'sent', 'done', 'shared', 'interested', 'learn more',
  'more info', 'more information',
]);

const QUESTION_INTENT_RE = /\b(?:what|when|where|why|who|which|how|can|could|will|would|should|is|are|am|do|does|did|may|guide|advise|kya|kiya|kyu|kyun|kaisa|kaisi|kaise|kab|kahan|kaun|batao|btao|bataye|btaye|janna|jaanna|puchna|pucha|hoga|hogi|honge|milega|milegi|milenge|aayega|aayegi|jayega|jayegi|rahega|rahegi|rhega|rhegi|banega|banegi|bnega|bnegi|lagega|lagegi|lgega|lgegi|karu|karoon|chahiye)\b/i;
const RAW_QUESTION_START_RE = /^(?:what|when|where|why|who|which|how|can|could|will|would|should|is|are|am|do|does|did|may|kya|kyu|kyun|kaise|kab|kahan|kaun)\b/i;
const OUTCOME_WORD_RE = /\b(?:hoga|hogi|honge|milega|milegi|milenge|aayega|aayegi|jayega|jayegi|karu|karoon|chahiye)\b/i;
const PERSONAL_CONTEXT_RE = /\b(?:my|about|regarding|mera|meri|mere|mujhe|mujhko)\b/i;
const CONCERN_RE = /\b(?:love|lover|relationship|marriage|married|shaadi|shadi|career|job|promotion|business|money|finance|financial|paisa|paise|health|pregnan\w*|family|husband|wife|partner|boyfriend|girlfriend|future|bhavishya|naukri|kaam|rishta|pyaar|pyar|visa|travel|abroad|property|court|case|study|studies|exam|education|school|schooling|child|children|son|daughter|beta|bete|beti|baccha|bachcha|divorce|reconciliation)\b/i;
const QUERY_DETAIL_RE = /\b(?:about|regarding|bare|baare|chance|chances|possibility|possible|timing|future|profit|profitable|success|successful|growth|grow|improve|improvement|recover|recovery|return|come back|contact|communication|change|problem|issue|help|guidance|result|outcome|delay|obstacle|solution|remedy|upay|upaay|hal|kharab|theek|thik|sahi)\b/i;
const GREETING_ONLY_RE = /^(?:hi+|h+e+l+o+|hey+|helo+|namaste|namaskar|start|menu|good (?:morning|afternoon|evening|night))(?: (?:ji|sir|mam|maam|madam))?$/i;
const SMALL_TALK_RE = /^(?:how are you|how r u|what is your name|what s your name|who are you|where are you|are you there|can you help me|please help me)$/i;
const INCOMPLETE_QUESTION_RE = /^(?:what|when|where|why|who|which|how|can|could|will|would|should|is|are|am|do|does|did|may|kya|kyu|kyun|kaise|kab|kahan|kaun|hoga|hogi|milega|milegi|help|more|details|info|information)$/i;

// Messages that only interrogate the READER or the SERVICE — its price, whether
// it is genuine, which platform it uses, "will you give me guidance or not" —
// rather than asking about a real-life concern. These are not tarot questions;
// they open the conversation so a human/agent can respond, and must never be
// captured as the reading question. Matched on the greeting-stripped, normalised
// (lowercase, single-spaced, alnum) text, and only when NO concern word is present
// (see isServiceMetaQuestion), so genuine questions like "guidance about my
// marriage" or "will I get money in business" are never affected.
const SERVICE_META_RE = new RegExp(
  '\\b(?:will|would|can|could|do|does|did|are|is)\\s+(?:you|u|we|this|it|your|ur)\\b' +
  '[a-z0-9 ]*\\b(?:guidance|help|helps|real|genuine|fake|trust|trustworthy|' +
  'facebook|insta|instagram|whatsapp|free|paid|charge|charges|cost|price|fees?|refund|' +
  'consultations?|appointments?|booking|book|calls?|sessions?|available|availability|offer|online)\\b' +
  '|\\b(?:guidance\\s+or\\s+not|help\\s+(?:me\\s+)?or\\s+not|free\\s+or\\s+paid|' +
  'paid\\s+or\\s+free|how\\s+much\\s+(?:do|will)\\s+you\\s+(?:charge|cost)|' +
  '(?:kya|kiya)\\s+aap\\b[a-z0-9 ]*(?:madad|help|consult|appointment|call|reading))\\b',
  'i',
);

const URL_OR_SOCIAL_RE = /(?:https?:\/\/|www\.|fb\.me\b|wa\.me\b|instagram\.com\b|facebook\.com\b|youtu(?:\.be|be\.com)\b|\b(?:facebook|instagram|insta)\s+handle\b)/i;
const PURE_READING_REQUEST_RE = /(?:\b(?:kar|karo|karwao|dijiye|kijiye|do)\b.*\b(?:tarot|taro)\s*(?:card\s*)?reading\b|\b(?:tarot|taro)\s*(?:card\s*)?reading\b.*\b(?:kar|karo|karwao|dijiye|kijiye|do)\b)/i;
const CONTEXT_ONLY_RE = /^(?:my\s+)?(?:son|daughter|child|husband|wife|partner)\s+is\s+\d+\s+years?\s+old$/i;
const GENERIC_READER_REQUEST_RE = /^(?:kya\s+)?aap\s+(?:mujhe\s+)?(?:bata|bta)\s+sakte\s+(?:ho|hain)|^(?:mere|meri|mera|mujhe|muje)\s+(?:apne\s+)?bare\s+m(?:e|ein)\s+(?:batao|btao|janna\s+h(?:ai|e)|jan\s+na\s+h(?:ai|e))$/i;

// Function words do not establish that a message contains a real subject or
// outcome. This lets us distinguish "How are you?" and "Can I?" from an actual
// request such as "Will Rahul contact me?" without depending on punctuation.
const NON_SUBSTANTIVE_WORDS = new Set([
  'a', 'an', 'the', 'i', 'me', 'my', 'mine', 'we', 'us', 'our', 'you', 'your',
  'he', 'him', 'his', 'she', 'her', 'hers', 'they', 'them', 'their', 'it',
  'this', 'that', 'these', 'those', 'to', 'of', 'for', 'from', 'on', 'in', 'at',
  'with', 'and', 'or', 'but', 'if', 'then', 'please', 'pls', 'plz', 'ji', 'sir',
  'mam', 'maam', 'madam', 'what', 'when', 'where', 'why', 'who', 'which', 'how',
  'can', 'could', 'will', 'would', 'should', 'is', 'are', 'am', 'do', 'does',
  'did', 'may', 'kya', 'kyu', 'kyun', 'kaise', 'kab', 'kahan', 'kaun', 'mera',
  'meri', 'mere', 'mujhe', 'mujhko', 'hai', 'hain', 'tha', 'thi', 'hoga', 'hogi',
  'honge', 'tell', 'say', 'ask',
]);

/** Stable comparison form for short ad/default messages. */
export function normalizeIntakeText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2019`]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function withoutGreeting(value) {
  return normalizeIntakeText(value)
    .replace(/^(?:hi+hello+|hello+hi+|hi+|h+e+l+o+|hey+|helo+|namaste|namaskar|good (?:morning|afternoon|evening|night))\b\s*/i, '')
    .replace(/^(?:ji|sir|mam|maam|madam)\b\s*/i, '')
    .trim();
}

function cleanLeadingNoise(value) {
  return String(value || '')
    .replace(/^[\s?!.,:;|/\\\-–—_]+/u, '')
    .trim();
}

function trivialAdSuffix(value) {
  const normalized = normalizeIntakeText(value);
  if (!normalized) return true;
  if (CONCERN_RE.test(normalized) || QUESTION_INTENT_RE.test(normalized) || OUTCOME_WORD_RE.test(normalized)) {
    return false;
  }
  if (TRIVIAL_AD_SUFFIXES.has(normalized) || ACKNOWLEDGEMENTS.has(normalized)) return true;
  const words = normalized.split(' ').filter(Boolean);
  return words.length <= 2 && normalized.replace(/\s/g, '').length <= 4;
}

/**
 * Removes a known context-free Meta entry phrase while preserving any genuine
 * question the person appended to it. If the only remainder is keyboard noise
 * (the production example ended in "?P"), an empty string is returned.
 */
export function sanitizeQuestionCandidate(value) {
  let raw = String(value || '').trim();
  if (!raw) return '';

  for (const pattern of RAW_META_ENTRY_PREFIXES) {
    const match = raw.match(pattern);
    if (!match) continue;
    const residual = cleanLeadingNoise(raw.slice(match[0].length));
    return trivialAdSuffix(residual) ? '' : residual;
  }

  // Keep the customer's content after a pasted form label. An empty label by
  // itself still becomes an empty candidate and is rejected downstream.
  raw = raw.replace(FORM_LABEL_PREFIX_RE, '').trim();

  return raw;
}

/**
 * True for a message that only asks about the reader/service — price,
 * authenticity, platform, or a bare "will you help/guide me or not" — instead of
 * a real-life concern. A genuine concern word anywhere in the message overrides
 * the meta signal, so real questions are never mistaken for service chatter.
 */
export function isServiceMetaQuestion(value) {
  const normalized = withoutGreeting(value); // normalises + strips a leading greeting
  if (!normalized) return false;
  if (PURE_READING_REQUEST_RE.test(normalized)) return true;
  if (CONCERN_RE.test(normalized)) return false;
  return SERVICE_META_RE.test(normalized);
}

/**
 * Deterministic vetoes for text that can never be a tarot question. Semantic
 * classification belongs to the intake model; these rules only block objective
 * control/admin content so model output cannot turn a URL or service request
 * into a reading.
 */
export function isHardRejectedIntakeQuestion(value) {
  const originalNormalized = normalizeIntakeText(value);
  if (FORM_HEADING_ONLY_RE.test(originalNormalized)) return true;
  const raw = sanitizeQuestionCandidate(value);
  const normalized = normalizeIntakeText(raw);
  if (!normalized || FORM_LABELS.has(normalized)) return true;
  if (/^[\d\s/-]+$/.test(normalized)) return true;
  if (URL_OR_SOCIAL_RE.test(raw)) return true;
  if (CONTEXT_ONLY_RE.test(normalized)) return true;
  if (GENERIC_READER_REQUEST_RE.test(withoutGreeting(raw))) return true;
  if (isIgnoredIntakeMessage(raw)) return true;
  const withoutLeadingGreeting = withoutGreeting(raw);
  if (!withoutLeadingGreeting || GREETING_ONLY_RE.test(normalized)) return true;
  if (SMALL_TALK_RE.test(withoutLeadingGreeting) || INCOMPLETE_QUESTION_RE.test(withoutLeadingGreeting)) {
    return true;
  }
  return false;
}

/** True only for control/entry text that must not become a tarot question. */
export function isIgnoredIntakeMessage(value) {
  const sanitized = sanitizeQuestionCandidate(value);
  if (!sanitized) return true;
  const normalized = normalizeIntakeText(sanitized);
  const withoutLeadingGreeting = withoutGreeting(sanitized);
  if (!normalized) return true;
  // Greetings are handled as a distinct "wait for details" state by the
  // WhatsApp workflow. They are still rejected by isUsableQuestion below.
  if (!withoutLeadingGreeting || GREETING_ONLY_RE.test(normalized)) return false;
  return SMALL_TALK_RE.test(withoutLeadingGreeting)
    || AD_PLACEHOLDERS.has(normalized)
    || AD_PLACEHOLDERS.has(withoutLeadingGreeting)
    || ACKNOWLEDGEMENTS.has(normalized)
    || ACKNOWLEDGEMENTS.has(withoutLeadingGreeting)
    || isServiceMetaQuestion(sanitized)
    || GENERIC_META_ENTRY_PATTERNS.some(
      (pattern) => pattern.test(normalized) || pattern.test(withoutLeadingGreeting),
    );
}

/**
 * True only when every non-empty line is known control/noise text. Mixed
 * messages must reach the semantic classifier so an appended real concern is
 * not discarded merely because the first line is a service/ad default.
 */
export function isOnlyIgnoredIntakeContent(value) {
  const lines = String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return true;
  if (lines.length === 1) return isIgnoredIntakeMessage(lines[0]);
  return lines.every((line) => isIgnoredIntakeMessage(line));
}

function hasQuestionSignal(raw, normalized) {
  const analysisText = withoutGreeting(normalized);
  const words = analysisText.split(' ').filter(Boolean);
  const substantiveWords = words.filter((word) => (
    !NON_SUBSTANTIVE_WORDS.has(word) && word.length > 1 && !/^\d+$/.test(word)
  ));
  const hasQuestionMark = String(raw || '').includes('?');
  const hasConcern = CONCERN_RE.test(analysisText);
  const hasIntent = QUESTION_INTENT_RE.test(analysisText);
  const hasOutcome = OUTCOME_WORD_RE.test(analysisText);
  const hasContext = PERSONAL_CONTEXT_RE.test(analysisText);
  const hasDetail = QUERY_DETAIL_RE.test(analysisText);

  if (!analysisText || GREETING_ONLY_RE.test(analysisText) || SMALL_TALK_RE.test(analysisText)) {
    return false;
  }
  if (INCOMPLETE_QUESTION_RE.test(analysisText)) return false;

  // A recognised concern may be a deliberately short question ("Career?").
  // Without punctuation, it still needs intent, an outcome, or a detail so
  // labels and isolated profile values are not mistaken for queries.
  if (hasConcern && (hasQuestionMark || hasIntent || hasOutcome || hasDetail)) {
    return true;
  }

  // Explicit question/outcome language needs a meaningful target. A question
  // word alone ("When?") or auxiliaries alone ("Can I?") are incomplete.
  if ((hasIntent || hasOutcome) && (
    substantiveWords.length >= 2 || hasContext || hasDetail
  )) return true;

  // Support natural free-form questions outside the concern vocabulary, such
  // as "Does Amit like me?". The question mark is only supporting evidence;
  // at least two substantive words are still mandatory.
  return hasQuestionMark && words.length >= 3 && substantiveWords.length >= 2;
}

/** Final guard suitable for both website and WhatsApp dispatch. */
export function isBannedReadingQuestion(value) {
  if (isHardRejectedIntakeQuestion(value)) return true;
  const raw = sanitizeQuestionCandidate(value);
  const normalized = normalizeIntakeText(raw);
  if (!normalized) return true;
  if (/^[\d\s/-]+$/.test(normalized)) return true;
  return !hasQuestionSignal(raw, normalized);
}

/**
 * A conservative final check for an extracted question.
 * Question marks are not mandatory because many valid Hindi/Hinglish questions
 * are written as plain statements.
 */
export function isUsableQuestion(value) {
  if (isBannedReadingQuestion(value)) return false;
  const raw = sanitizeQuestionCandidate(value);
  const normalized = normalizeIntakeText(raw);
  if (/^[\d\s/-]+$/.test(normalized)) return false;
  return hasQuestionSignal(raw, normalized);
}

/**
 * Strict fallback used only when structured extraction did not return a usable
 * question. It accepts a full question typed directly from an ad, but never a
 * generic long sentence merely because it has several words.
 */
export function rawMessageLooksLikeQuestion(value) {
  if (!isUsableQuestion(value)) return false;
  const raw = sanitizeQuestionCandidate(value);
  const normalized = normalizeIntakeText(raw);
  return raw.includes('?') ||
    RAW_QUESTION_START_RE.test(normalized) ||
    OUTCOME_WORD_RE.test(normalized) ||
    (CONCERN_RE.test(normalized) && PERSONAL_CONTEXT_RE.test(normalized));
}

/** Select a valid current question first, then a valid stored question. */
export function selectUsableQuestion({ extracted = '', raw = '', stored = '' } = {}) {
  const extractedOriginal = String(extracted || '').trim();
  const rawOriginal = String(raw || '').trim();
  const storedOriginal = String(stored || '').trim();
  const extractedQuestion = sanitizeQuestionCandidate(extracted);
  const rawQuestion = sanitizeQuestionCandidate(raw);
  const storedQuestion = sanitizeQuestionCandidate(stored);
  if (isUsableQuestion(extractedOriginal)) return extractedQuestion.slice(0, 500);
  if (rawMessageLooksLikeQuestion(rawOriginal)) return rawQuestion.slice(0, 500);
  if (isUsableQuestion(storedOriginal)) return storedQuestion.slice(0, 500);
  return '';
}
