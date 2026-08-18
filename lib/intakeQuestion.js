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
  'tell me more about this',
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

// Meta ad entry text is not always delivered byte-for-byte. Users edit it,
// keyboards autocorrect it, and the production failure that prompted this guard
// arrived as "Can I get more inhaifo on this?". Match the generic intent and
// its context-free "this/it" target instead of trusting the spelling of "info".
const GENERIC_META_ENTRY_PATTERNS = [
  /^(?:can|could|may) i (?:please )?(?:get|have|know) more(?: [\p{L}\p{N}]+){0,4} (?:on|about|regarding) (?:this|it)$/u,
  /^(?:can|could|would) you (?:please )?(?:tell|send|share|give) me more(?: [\p{L}\p{N}]+){0,3}(?: (?:about|on) (?:this|it))?$/u,
  /^(?:i m|im|i am) interested(?: in (?:this|it))?$/u,
  /^(?:please )?(?:send|share|give) (?:me )?(?:more )?(?:info\w*|information|details)(?: (?:about|on) (?:this|it))?$/u,
];

const QUESTION_INTENT_RE = /\b(?:what|when|where|why|who|which|how|can|could|will|would|should|is|are|am|do|does|did|may|guide|advise|kya|kyu|kyun|kaise|kab|kahan|kaun|hoga|hogi|honge|milega|milegi|milenge|aayega|aayegi|jayega|jayegi|karu|karoon|chahiye)\b/i;
const RAW_QUESTION_START_RE = /^(?:what|when|where|why|who|which|how|can|could|will|would|should|is|are|am|do|does|did|may|kya|kyu|kyun|kaise|kab|kahan|kaun)\b/i;
const OUTCOME_WORD_RE = /\b(?:hoga|hogi|honge|milega|milegi|milenge|aayega|aayegi|jayega|jayegi|karu|karoon|chahiye)\b/i;
const PERSONAL_CONTEXT_RE = /\b(?:my|about|regarding|mera|meri|mere|mujhe|mujhko)\b/i;
const CONCERN_RE = /\b(?:love|lover|relationship|marriage|married|shaadi|shadi|career|job|promotion|business|money|finance|financial|paisa|paise|health|pregnan\w*|family|husband|wife|partner|boyfriend|girlfriend|future|bhavishya|naukri|kaam|rishta|pyaar|pyar|visa|travel|abroad|property|court|case|study|studies|exam|education|child|children|son|daughter|divorce|reconciliation)\b/i;
const QUERY_DETAIL_RE = /\b(?:chance|chances|possibility|possible|timing|future|profit|profitable|success|successful|growth|grow|improve|improvement|recover|recovery|return|come back|contact|communication|change|problem|issue|help|guidance|result|outcome)\b/i;

/** Stable comparison form for short ad/default messages. */
export function normalizeIntakeText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2019`]/g, "'")
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function withoutGreeting(value) {
  return normalizeIntakeText(value)
    .replace(/^(?:hi+|hello+|hey+|helo+|namaste|namaskar)\b\s*/i, '')
    .trim();
}

/** True only for control/entry text that must not become a tarot question. */
export function isIgnoredIntakeMessage(value) {
  const normalized = withoutGreeting(value);
  if (!normalized) return false;
  return AD_PLACEHOLDERS.has(normalized)
    || ACKNOWLEDGEMENTS.has(normalized)
    || GENERIC_META_ENTRY_PATTERNS.some((pattern) => pattern.test(normalized));
}

function hasQuestionSignal(raw, normalized) {
  const words = normalized.split(' ').filter(Boolean);
  if (raw.includes('?')) return true;
  if (QUESTION_INTENT_RE.test(normalized) || OUTCOME_WORD_RE.test(normalized)) return true;
  return words.length >= 2
    && CONCERN_RE.test(normalized)
    && (PERSONAL_CONTEXT_RE.test(normalized) || QUERY_DETAIL_RE.test(normalized));
}

/** Final guard suitable for both website and WhatsApp dispatch. */
export function isBannedReadingQuestion(value) {
  const raw = String(value || '').trim();
  const normalized = normalizeIntakeText(raw);
  if (!normalized || isIgnoredIntakeMessage(raw) || FORM_LABELS.has(normalized)) return true;
  if (/^[\d\s/-]+$/.test(normalized)) return true;
  return !hasQuestionSignal(raw, normalized);
}

/**
 * A conservative final check for an extracted question.
 * Question marks are not mandatory because many valid Hindi/Hinglish questions
 * are written as plain statements.
 */
export function isUsableQuestion(value) {
  const raw = String(value || '').trim();
  const normalized = normalizeIntakeText(raw);
  if (isBannedReadingQuestion(raw)) return false;
  if (/^[\d\s/-]+$/.test(normalized)) return false;
  return hasQuestionSignal(raw, normalized);
}

/**
 * Strict fallback used only when structured extraction did not return a usable
 * question. It accepts a full question typed directly from an ad, but never a
 * generic long sentence merely because it has several words.
 */
export function rawMessageLooksLikeQuestion(value) {
  const raw = String(value || '').trim();
  const normalized = normalizeIntakeText(raw);
  if (!isUsableQuestion(raw)) return false;
  return raw.includes('?') ||
    RAW_QUESTION_START_RE.test(normalized) ||
    OUTCOME_WORD_RE.test(normalized) ||
    (CONCERN_RE.test(normalized) && PERSONAL_CONTEXT_RE.test(normalized));
}

/** Select a valid current question first, then a valid stored question. */
export function selectUsableQuestion({ extracted = '', raw = '', stored = '' } = {}) {
  if (isUsableQuestion(extracted)) return String(extracted).trim().slice(0, 500);
  if (rawMessageLooksLikeQuestion(raw)) return String(raw).trim().slice(0, 500);
  if (isUsableQuestion(stored)) return String(stored).trim().slice(0, 500);
  return '';
}
