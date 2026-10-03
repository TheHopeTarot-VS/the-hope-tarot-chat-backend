/**
 * Structured direct-WhatsApp intake resolver.
 *
 * One Claude call extracts optional identity fields and reduces any collection
 * of user questions to one coherent concern before a lead, queue number, cards
 * or outbound template can be created. This is deliberately separate from the
 * tarot-reading prompt: it classifies only and never answers the customer.
 */

import { askLLM } from './claude.js';
import { isHardRejectedIntakeQuestion, sanitizeQuestionCandidate } from './intakeQuestion.js';

const INTAKE_BUFFER_MAX_CHARS = 6000;

const DECISIONS = new Set(['no_question', 'one_concern', 'multiple_concerns']);

const INTAKE_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    dob: { type: 'string' },
    decision: {
      type: 'string',
      enum: ['no_question', 'one_concern', 'multiple_concerns'],
    },
    question: { type: 'string' },
    concern: { type: 'string' },
    subject: { type: 'string' },
    direction: { type: 'string' },
    excluded_concerns: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: [
    'name', 'dob', 'decision', 'question', 'concern', 'subject', 'direction',
    'excluded_concerns',
  ],
  additionalProperties: false,
};

const RESOLVER_SYSTEM_PROMPT = `You are a strict intake classifier for a one-free-question tarot service.
You extract information but never answer the question, interpret tarot cards, give advice, or speak to the customer.
Your output must follow the supplied JSON schema.

A TAROT-ELIGIBLE real-life question is mandatory. Name and date of birth are optional.
Ignore greetings, form labels, screenshots, contact details, acknowledgements such as sent/done, and context-free Click-to-WhatsApp ad text such as "Can I get more info on this?", including spelling mistakes, edits and small trailing keyboard noise.
A question mark is punctuation, not proof of a question. Inputs such as "?Hii", "Hello?", "Done?", "When?", "Can I?" and other greetings, acknowledgements or incomplete fragments MUST be classified as no_question.
A service or administrative question is NOT a tarot question. Consultation availability, appointments, call scheduling, prices, payment, refunds, how the service works, whether the reader can help, requests to "do my reading", social-media links/handles, and copied welcome-message instructions MUST be no_question unless a separate genuine life question is actually present.
Reject equivalent service/default text in every language, including Hindi and Hinglish. "Do you offer online consultations?", "Can we have a call at 3pm?", "Kya aap meri madad kar sakte ho?", "Mera tarot reading kar dijiye", the Hindi translation of "Can I get more info on this?", and a URL are all no_question.
A biographical or contextual statement alone is not a question: "My son is 8 years old" is no_question. If later text asks about his schooling or behaviour, select that later genuine concern instead.
A clearly stated real-life concern IS a genuine question, even without a question mark or a full sentence. Messages such as "about my career", "meri shaadi ke baare mein", "please tell me about my health", "my future career", "career kaisa rahega", "pl share for my future career", "mere shadi ke bare me pucha na hai" each name a real concern (career, marriage, health, etc.) and MUST be one_concern, with the question copied from the customer's own words about that concern. Do NOT reject a real concern just because it is short, softly worded, or phrased as a request instead of a question. Use no_question ONLY when there is truly no real-life concern at all: a bare greeting, an acknowledgement, contact or platform chatter (Facebook, Instagram, "do you offer consultations"), or ad boilerplate.

Group questions by the real-world concern, person/subject and target outcome:
- Several parts about the same problem form ONE concern when they naturally belong to one answer. Status, timing, obstacle and likely progress for the same career, business, property or relationship may stay together.
- Treat questions as DIFFERENT concerns when their domain, person/subject or target outcome changes. An ex returning and future marriage are different target outcomes. A house and a relationship are different concerns. A job and a business are different concerns. The user's health and a parent's health have different subjects.
- Similar words do not make questions the same concern. Follow the direction of what the person actually wants to know.

If there are multiple concerns, select the FIRST complete genuine concern in chronological message order. Exclude every unrelated concern. Never choose what seems most important and never combine unrelated concerns.

VERBATIM QUESTION RULE (critical): the "question" field MUST be the customer's OWN words, copied exactly from their message — same language, same spelling, same wording, same punctuation. Do NOT rephrase, translate, summarise, correct spelling or grammar, reorder, merge separate sentences into new wording, or add or remove any words. You may only drop the parts that belong to OTHER concerns and the surrounding non-question text (name, date of birth, greetings, ad boilerplate). If the selected concern spans several of the customer's own sentences, copy that exact span as written. The concern, subject and direction fields are your short internal labels and may be in your own words, but the question is the customer's exact text and nothing else.

Set decision to no_question and question to an empty string when no genuine question remains. Never invent, translate or rewrite a question.`;

const clean = (value, max) => String(value == null ? '' : value)
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/\s{2,}/g, ' ')
  .trim()
  .slice(0, max);

function firstJsonObject(value) {
  const match = String(value || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

/** Lowercase, punctuation-collapsed form for verbatim matching (unicode-aware). */
function normalizeForMatch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns the exact original span of `source` whose normalised form equals the
 * classifier's `candidate` — recovering the customer's real casing, spelling and
 * punctuation and dropping anything (like a model-added "?") not in their text.
 * Returns '' when the candidate is not a contiguous part of the source.
 */
function originalSpan(source, candidate) {
  const nCand = normalizeForMatch(candidate);
  if (!nCand) return '';
  const raw = String(source);
  const chars = [];
  const map = [];
  let prevSpace = false;
  for (let i = 0; i < raw.length; i++) {
    if (/[\p{L}\p{M}\p{N}]/u.test(raw[i])) {
      chars.push(raw[i].toLowerCase());
      map.push(i);
      prevSpace = false;
    } else if (!prevSpace) {
      chars.push(' ');
      map.push(i);
      prevSpace = true;
    }
  }
  const idx = chars.join('').indexOf(nCand);
  if (idx < 0) return '';
  let end = map[idx + nCand.length - 1];
  // Keep the customer's OWN terminal punctuation when it immediately follows in
  // their text; never invent punctuation (a model-added "?") the source lacked.
  while (end + 1 < raw.length && /[?!।]/u.test(raw[end + 1])) end += 1;
  return raw.slice(map[idx], end + 1).trim();
}

/**
 * Guarantees the returned question is the customer's OWN words. If the model's
 * question appears verbatim in the source, the exact original span is returned;
 * otherwise (the model rephrased, translated or merged) the single source line
 * that shares the most words is returned. The reading never shows a rewrite.
 */
function verbatimQuestionFromSource(candidate, source) {
  const cand = String(candidate || '').trim();
  const src = String(source || '');
  if (!cand || !src) return cand;

  const exact = originalSpan(src, cand);
  if (exact) return exact;

  const candWords = new Set(normalizeForMatch(cand).split(' ').filter((w) => w.length > 1));
  if (candWords.size === 0) return cand;
  let best = '';
  let bestScore = 0;
  for (const line of src.split(/\r?\n|(?<=[?।!।])\s+/)) {
    const words = normalizeForMatch(line).split(' ').filter(Boolean);
    const score = words.filter((w) => candWords.has(w)).length;
    if (score > bestScore) { bestScore = score; best = line.trim(); }
  }
  return bestScore > 0 ? best : cand;
}

function normalizeResolvedObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const explicitDecision = DECISIONS.has(obj.decision);
  if (!explicitDecision) return null;
  const sanitized = sanitizeQuestionCandidate(clean(obj.question, 500));
  const decision = obj.decision;

  // A structured no-question decision is authoritative. This prevents a model
  // that correctly recognises ad boilerplate from being overridden by the raw
  // question-mark fallback used for older unstructured responses.
  const selectedQuestion = decision === 'no_question' || isHardRejectedIntakeQuestion(sanitized)
    ? ''
    : sanitized;
  const accepted = Boolean(selectedQuestion);

  return {
    ok: true,
    authoritative: true,
    name: clean(obj.name, 80),
    dob: clean(obj.dob, 20),
    decision: accepted ? decision : 'no_question',
    question: selectedQuestion,
    concern: accepted ? clean(obj.concern, 60) : '',
    subject: accepted ? clean(obj.subject, 80) : '',
    direction: accepted ? clean(obj.direction, 80) : '',
    excludedConcerns: accepted && Array.isArray(obj.excluded_concerns)
      ? obj.excluded_concerns.map((item) => clean(item, 60)).filter(Boolean).slice(0, 8)
      : [],
  };
}

/**
 * @returns {Promise<{
 *   ok:boolean, authoritative:boolean, name:string, dob:string,
 *   decision:string, question:string, concern:string, subject:string,
 *   direction:string, excludedConcerns:string[]
 * }>}
 */
export async function extractDirectFields(rawText, { timeoutMs = 15_000 } = {}) {
  const prompt = [
    'Classify these consecutive WhatsApp messages from the same person.',
    '',
    '<examples>',
    '<example>',
    '<input>Hello! Can I get more inhaifo on this?P</input>',
    '<output>{"name":"","dob":"","decision":"no_question","question":"","concern":"","subject":"","direction":"","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>?Hii</input>',
    '<output>{"name":"","dob":"","decision":"no_question","question":"","concern":"","subject":"","direction":"","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Do you offer online consultations?</input>',
    '<output>{"name":"","dob":"","decision":"no_question","question":"","concern":"","subject":"","direction":"","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>HiHello! Can I get more info on this?</input>',
    '<output>{"name":"","dob":"","decision":"no_question","question":"","concern":"","subject":"","direction":"","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>My son is 8 years old.\nStill not into schooling, gets angry very quickly.\nCan you please help me</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"Still not into schooling, gets angry very quickly.","concern":"child behaviour and education","subject":"user son","direction":"schooling and anger concern","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Mere bete k baare m btao</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"Mere bete k baare m btao","concern":"child","subject":"user son","direction":"general outlook","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Career kab banega? Kya chal raha hai mere career mein?</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"Career kab banega? Kya chal raha hai mere career mein?","concern":"career","subject":"user career","direction":"timing and current progress","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Mera ghar kab banega, aur Satyam se breakup hua hai, kya woh wapas aayega?</input>',
    '<output>{"name":"","dob":"","decision":"multiple_concerns","question":"Mera ghar kab banega","concern":"property","subject":"user home","direction":"completion timing","excluded_concerns":["relationship reconciliation"]}</output>',
    '</example>',
    '<example>',
    '<input>meri shaadi kab hogi aur ladka kaisa hoga</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"meri shaadi kab hogi aur ladka kaisa hoga","concern":"marriage","subject":"user marriage","direction":"timing and partner nature","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Rakesh Kumar, 19/04/1981\nPl share for my future career</input>',
    '<output>{"name":"Rakesh Kumar","dob":"1981-04-19","decision":"one_concern","question":"Pl share for my future career","concern":"career","subject":"user career","direction":"future outlook","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Name: Riya DOB: 12/08/1992 Will he return, and when will he contact me again?</input>',
    '<output>{"name":"Riya","dob":"1992-08-12","decision":"one_concern","question":"Will he return, and when will he contact me again?","concern":"relationship","subject":"same partner","direction":"reconciliation and contact timing","excluded_concerns":[]}</output>',
    '</example>',
    '</examples>',
    '',
    '<messages>',
    String(rawText || '').slice(0, INTAKE_BUFFER_MAX_CHARS),
    '</messages>',
  ].join('\n');

  try {
    // Classification is pure extraction, not tarot reasoning, so it runs on a
    // small, fast model instead of the reading model — cheaper and lower latency
    // per intake. Haiku 4.5 supports the strict JSON schema below. The reading
    // generator keeps using ANTHROPIC_MODEL; only this call is pinned. Override
    // with INTAKE_CLASSIFIER_MODEL (read at call time so redeploys aren't needed).
    const raw = await askLLM(
      [{ role: 'user', content: prompt }],
      timeoutMs,
      {
        systemOverride: RESOLVER_SYSTEM_PROMPT,
        jsonSchema: INTAKE_SCHEMA,
        model: process.env.INTAKE_CLASSIFIER_MODEL || 'claude-haiku-4-5-20251001',
      },
    );
    const resolved = normalizeResolvedObject(firstJsonObject(raw));
    if (!resolved) throw new Error('resolver_invalid_json');
    // Enforce the verbatim rule deterministically — the customer must see their
    // OWN words, never a model rewrite. Recover the exact source span, then
    // re-validate it is still a real question.
    if (resolved.question) {
      const verbatim = sanitizeQuestionCandidate(
        verbatimQuestionFromSource(resolved.question, rawText),
      );
      resolved.question = isHardRejectedIntakeQuestion(verbatim) ? '' : verbatim.slice(0, 500);
      if (!resolved.question) resolved.decision = 'no_question';
    }
    return resolved;
  } catch (error) {
    console.error('[wa-direct] intake resolver failed:', error?.message || error);
    return {
      ok: false,
      authoritative: false,
      name: '',
      dob: '',
      decision: 'resolver_failed',
      question: '',
      concern: '',
      subject: '',
      direction: '',
      excludedConcerns: [],
    };
  }
}
