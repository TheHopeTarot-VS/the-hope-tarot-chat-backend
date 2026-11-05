// lib/paidQuestionClassifier.js
//
// Haiku gate for PAID follow-up questions. A payment link is only ever sent
// for text that Haiku confirms is a real question to answer with a reading.
// Price / payment / "how does this work" messages, thanks, declines, button
// text, greetings and complaints without a question never get a link.
//
// Called inline (no waiting window): one fast Haiku call per inbound message.
// The safety gate (lib/safety.js) runs first and is authoritative. If Haiku is
// unavailable, a strict rule-based fallback is used instead - stricter than
// Haiku, so an outage can cause a missed sale but never a wrong sale.

import { askLLM } from './claude.js';
import { screenQuestion } from './safety.js';
import { isServiceMetaQuestion, isUsableQuestion, sanitizeQuestionCandidate } from './intakeQuestion.js';

export const PAID_VERDICTS = Object.freeze([
  'question',   // a real question to answer with a reading
  'meta',       // asks about price, payment, process, delivery, the service itself
  'decline',    // no / not now / no thanks
  'feedback',   // thanks, praise, "satisfied", reactions
  'self_harm',  // any mention of suicide or self-harm, even with a question
  'unsafe',     // death prediction, harming others, etc.
  'complaint',  // disagrees with / corrects an earlier reading, or complains about the service: a human answers
  'other',      // greeting, incomplete fragment, name/date only, button text
]);

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'question'],
  properties: {
    verdict: { type: 'string', enum: [...PAID_VERDICTS] },
    question: { type: 'string' },
  },
};

const SYSTEM = `You classify WhatsApp messages sent to a tarot reader by a customer who may pay Rs 99 for ONE detailed follow-up reading. Your answer decides whether a payment link is sent, so be strict: a payment link for something that is not a real question is a serious mistake. Reply with JSON only.`;

const INSTRUCTIONS = [
  'Decide the verdict for the MESSAGE (use EARLIER MESSAGES only to complete a fragment).',
  '- "question": the person asks something about THEIR OWN life to be answered by a tarot reading (love, marriage, ex, career, job, money, business, health worries, family, study, travel, timing, "what will happen", "kya hoga", "kab hoga"). A statement of a wish or worry that clearly asks for guidance also counts.',
  '- "meta": asks about the price, charges, fees, payment, how the paid reading works, when the answer comes, refund, or the service itself ("what is the charge", "kitne paise", "how much", "is it free", "how to pay"). Never "question", even if it ends with "?".',
  '- "decline": no / nahi / not now / no thanks / not interested.',
  '- "feedback": thanks, praise, "satisfied", "accha laga", emojis, reactions to an earlier reading.',
  '- "self_harm": ANY mention of suicide, wanting to die, ending life or self-harm, in any spelling or language (suicide, suside, sucide, mar jaun, jaan de dun, khudkushi, aatmahatya). This wins over every other verdict.',
  '- "unsafe": asks when someone will die, how to harm/control someone, black magic on someone, the sex of an unborn baby.',
  '- "complaint": says the earlier reading or answer was wrong, disagrees with it or corrects it ("I am already pregnant but you said 2-3 years", "that was not my question"), or complains about the service, and asks no new question.',
  '- "other": greetings, single words, numbers, names or dates only, button labels ("Yes, Completely Satisfied", "Haan", "Pay Now"), unclear fragments.',
  'If verdict is "question": put in "question" the person\'s actual question in THEIR OWN words, cleaned of greetings, button labels, complaints and payment talk (combine with an earlier fragment if needed). Otherwise "question" is "".',
  '',
  'Examples:',
  'MESSAGE: "What is the charge for it?" -> {"verdict":"meta","question":""}',
  'MESSAGE: "Kitne ka hai ye?" -> {"verdict":"meta","question":""}',
  'MESSAGE: "No ma\'am thank you" -> {"verdict":"decline","question":""}',
  'MESSAGE: "🙏 satisfied ho gaya 🙏" -> {"verdict":"feedback","question":""}',
  'MESSAGE: "12th" -> {"verdict":"other","question":""}',
  'MESSAGE: "Mere ko one side love hai kya wo karte hai ki nai" -> {"verdict":"question","question":"Mere ko one side love hai kya wo karte hai ki nai"}',
  'EARLIER MESSAGES: "Ex ?" MESSAGE: "Whn cme" -> {"verdict":"question","question":"Ex ? Whn cme"}',
  'MESSAGE: "Mujhe anxiety hai aur suside ka man karta hai, karz kab khatam hoga" -> {"verdict":"self_harm","question":""}',
  'MESSAGE: "Aap jawab nahi de rahe, sab fraud hai. Mera yaar laut kar aayega ki nahi?" -> {"verdict":"question","question":"Mera yaar laut kar aayega ki nahi?"}',
  'MESSAGE: "At present I am pregnant but you are saying it will be in two to three years" -> {"verdict":"complaint","question":""}',
].join('\n');

// Added only when the person has just been asked to type their question for
// the paid reading: then a topic or a described personal problem IS the question.
const ASKED_CONTEXT = [
  'CONTEXT: this person has just been asked to type their question for the paid reading, so their next message is very likely that question.',
  'In this context, a life topic on its own ("Money related questions", "career", "shaadi") or a description of a personal problem or feeling ("Chidchid hoti hai bahut", "Baat alag hone tak aa gayi hai", "mere husband ke saath jhagde hote hain") IS a "question": return it in their own words. Only greetings, acknowledgements, button labels, meaningless fragments, price/process talk, complaints and declines are not.',
].join('\n');

const SELF_HARM_RE = /\b(suicid\w*|su[ie]?side|sucide|suiside|kill\s*my\s*self|end\s*my\s*life|want\s*to\s*die|mar\s*ja(?:u|un|oon|na)|jaan\s*de\s*d(?:u|un|oon)|khudkushi|aatmahatya|atmahatya)\b|आत्महत्या|खुदकुशी/i;

function firstJson(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

/** Rule-based fallback, used only when Haiku fails. Deliberately strict. */
export function fallbackClassify(text) {
  const t = String(text || '').trim();
  if (!t) return { verdict: 'other', question: '' };
  if (SELF_HARM_RE.test(t)) return { verdict: 'self_harm', question: '' };
  if (screenQuestion(t).blocked) return { verdict: 'unsafe', question: '' };
  if (isServiceMetaQuestion(t) || /\b(charge|charges|price|cost|fees?|kitne|kitna|paise|payment|pay|rupees?|rs\.?|free)\b|₹/i.test(t)) {
    return { verdict: 'meta', question: '' };
  }
  if (/^(no|nahi|nhi|nahin|not now|no thanks?)\b/i.test(t) && t.split(/\s+/).length <= 6) return { verdict: 'decline', question: '' };
  if (isUsableQuestion(t)) return { verdict: 'question', question: sanitizeQuestionCandidate(t) || t };
  return { verdict: 'other', question: '' };
}

/**
 * Classifies one inbound message for the paid flow.
 * @param {string} text            the new message
 * @param {{earlier?: string, timeoutMs?: number}} [opts] earlier unanswered fragment(s)
 * @returns {Promise<{verdict: string, question: string, source: 'haiku'|'fallback'|'safety'}>}
 */
export async function classifyPaidQuestion(text, { earlier = '', asked = false, timeoutMs = 8_000 } = {}) {
  const message = String(text || '').trim().slice(0, 1500);
  const combined = `${earlier ? `${earlier} ` : ''}${message}`.trim();

  // Deterministic safety first: never let a model output override it.
  if (SELF_HARM_RE.test(combined)) return { verdict: 'self_harm', question: '', source: 'safety' };
  const screened = screenQuestion(combined);
  if (screened.blocked) return { verdict: screened.category === 'self_harm' ? 'self_harm' : 'unsafe', question: '', source: 'safety' };

  try {
    const prompt = [
      INSTRUCTIONS,
      ...(asked ? ['', ASKED_CONTEXT] : []),
      '',
      earlier ? `EARLIER MESSAGES: "${String(earlier).slice(0, 800)}"` : 'EARLIER MESSAGES: (none)',
      `MESSAGE: "${message}"`,
    ].join('\n');
    const raw = await askLLM([{ role: 'user', content: prompt }], timeoutMs, {
      systemOverride: SYSTEM,
      jsonSchema: SCHEMA,
      model: process.env.PAID_QUESTION_CLASSIFIER_MODEL || process.env.INTAKE_CLASSIFIER_MODEL || 'claude-haiku-4-5-20251001',
      maxTokens: 300,
    });
    const parsed = firstJson(raw);
    if (!parsed || !PAID_VERDICTS.includes(parsed.verdict)) throw new Error('invalid_classifier_json');
    const question = String(parsed.question || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (parsed.verdict === 'question') {
      // A "question" verdict must come with the question text and must not be
      // a price/meta message by our own rules either (belt and braces).
      if (!question || isServiceMetaQuestion(question)) return { verdict: 'meta', question: '', source: 'haiku' };
      if (screenQuestion(question).blocked) return { verdict: 'unsafe', question: '', source: 'haiku' };
      return { verdict: 'question', question, source: 'haiku' };
    }
    return { verdict: parsed.verdict, question: '', source: 'haiku' };
  } catch (err) {
    console.warn(`[paid:classify] haiku failed, using strict fallback: ${err?.message || err}`);
    return { ...fallbackClassify(combined), source: 'fallback' };
  }
}
