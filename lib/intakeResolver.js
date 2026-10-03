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

const RESOLVER_SYSTEM_PROMPT = `You are a strict intake classifier for a one-free-question tarot service. You only extract information; you never answer, interpret cards, advise, or speak to the customer. Output must follow the supplied JSON schema.

A tarot-eligible real-life concern is mandatory; name and date of birth are optional. A question mark is punctuation, not proof — "?Hii", "Hello?", "Done?", "When?", "Can I?", and other greetings, acknowledgements (sent/done), EMPTY form-structure labels ("Full Name :-", "Date Of Birth :-", "One Free Question :-" with nothing filled in), screenshots, contact details, and context-free Click-to-WhatsApp ad text ("Can I get more info on this?", including spelling mistakes, edits and small trailing keyboard noise) are all no_question.

A service or administrative message is NOT a tarot question: consultation availability, appointments, call scheduling, prices, payment, refunds, how the service works, whether the reader can help, "do my reading", social-media links/handles, and copied welcome-message text — in ANY language including Hindi/Hinglish ("Kya aap meri madad kar sakte ho?", "Mera tarot reading kar dijiye", the Hindi form of "Can I get more info on this?"), and any URL. These are no_question unless a separate genuine life concern is also present.

A biographical or contextual statement alone is not a question: "My son is 8 years old" is no_question; if later text asks about his schooling or behaviour, select that concern instead.

A clearly stated real-life concern IS a genuine question even without a question mark or a full sentence, and even if short, softly worded, or phrased as a request. "about my career", "meri shaadi ke baare mein", "please tell me about my health", "career kaisa rahega", "pl share for my future career", "mere shadi ke bare me pucha na hai" each name a real concern and MUST be one_concern, with the question copied from the customer's own words. Use no_question ONLY when there is truly no real-life concern at all.

A bare life-topic the customer writes as their free question IS one_concern, even as a single word or a slash/comma list — "Career / job", "Career", "Love", "Marriage", "Shaadi", "Health", "Business", "Money", "Paisa", "Job problem". The concern is that topic and the question is their exact text. This is the VALUE of the free question, not an empty form label.

A life-domain named with a role, qualifier or short descriptor — submitted as the free question — is still one_concern for that domain, not a biographical statement: "Govt job primary teacher", "Govt job", "sarkari naukri", "government teacher job", "business property", "child study" each map to a real concern (career, career, career, career, business, children/education). Choose the domain and copy the customer's exact words as the question.

A general request to know one's future, life or overall guidance IS one_concern with concern "general future" — "Future bataiye", "future batao", "meri life ke baare mein batao", "mere baare kuch batayiye", "tell me about my future", "meri kundli dekhiye", "guidance chahiye", "meri zindagi kaisi rahegi". Copy their exact words as the question.

When ignorable text (ad boilerplate like "Can I get more info on this?", greetings, empty form labels, or a language request like "hindi me boliye") appears ALONGSIDE a genuine life concern, ignore the ignorable text and select the concern — the message is no_question ONLY when nothing but ignorable text remains.

Group by real-world concern, person/subject and target outcome:
- Several parts about the same problem are ONE concern when they belong to one answer (status, timing, obstacle and progress for the same career, business, property or relationship stay together).
- DIFFERENT concerns when domain, person/subject or target outcome changes (an ex returning vs future marriage; a house vs a relationship; a job vs a business; the user's health vs a parent's health). Similar words do not make the same concern — follow what the person actually wants to know.
- With multiple concerns, select the FIRST complete genuine concern in chronological order, exclude every other, and never combine unrelated concerns or pick what seems most important.

VERBATIM QUESTION RULE (critical): the "question" field MUST be the customer's OWN words, copied exactly — same language, spelling, wording, punctuation. Do NOT rephrase, translate, summarise, correct, reorder, merge sentences, or add or remove words. You may only drop parts belonging to OTHER concerns and surrounding non-question text (name, date of birth, greetings, ad boilerplate). Copy a multi-sentence concern exactly as written. The concern, subject and direction fields are your own short labels; the question is the customer's exact text and nothing else.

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
    '<example>',
    '<input>Prashant Sharma\n04-10-1987\n5.59 am\nJaipur\nCareer / job</input>',
    '<output>{"name":"Prashant Sharma","dob":"1987-10-04","decision":"one_concern","question":"Career / job","concern":"career","subject":"user career","direction":"general outlook","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Name -Pratima\nDate of birth -25/11/1989\nFuture bataiye</input>',
    '<output>{"name":"Pratima","dob":"1989-11-25","decision":"one_concern","question":"Future bataiye","concern":"general future","subject":"user life","direction":"general outlook","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Love</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"Love","concern":"love","subject":"user relationship","direction":"general outlook","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Hello! Can I get more info on this?\nMeri pati mere saath theek se baat nahi karte</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"Meri pati mere saath theek se baat nahi karte","concern":"relationship","subject":"husband","direction":"communication concern","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>mere baare kuch batayiye sister, hindi me boliye</input>',
    '<output>{"name":"","dob":"","decision":"one_concern","question":"mere baare kuch batayiye sister, hindi me boliye","concern":"general future","subject":"user life","direction":"general outlook","excluded_concerns":[]}</output>',
    '</example>',
    '<example>',
    '<input>Harpreet Kaur\n8/11/1999\nGovt..job primary teacher</input>',
    '<output>{"name":"Harpreet Kaur","dob":"1999-11-08","decision":"one_concern","question":"Govt..job primary teacher","concern":"career","subject":"government job","direction":"job prospects","excluded_concerns":[]}</output>',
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
