// lib/followupReading.js
//
// Writes the answer to a PAID follow-up question. Unlike the free reading it
// sees the person's earlier reading (and earlier paid answers) so the new
// answer builds on them instead of starting from zero.
//
// FORMAT: exactly three short paragraphs, delivered as three separate
// template variables (WhatsApp variables cannot contain line breaks):
//   1. how things have moved since the earlier reading
//   2. the answer to the new question, with a gentle timeframe
//   3. one practical step and reassurance
// Each paragraph 30-60 words, 100-150 words in total. Same house style and
// safety rules as lib/reading.js, plus a check that no sentence is copied from
// an earlier answer. Returns null when no draft passes, so the caller retries
// later or refunds; a weak answer is never knowingly sent.

import { askLLM } from './claude.js';
import { checkReadingQuality, detectQuestionLanguage, readingWordCount } from './reading.js';
import { stripReadingGreeting } from './readingText.js';

const PARA_MIN = 30;
const PARA_MAX = 60;
const TOTAL_MIN = 100;
const TOTAL_MAX = 150;

const SYSTEM_RULES = `You are Dr. Sneha Jain, a warm and experienced tarot reader replying on WhatsApp to a client who has PAID for a follow-up question. Write ONE answer in EXACTLY three short paragraphs that sounds like a real, caring human expert and is clearly worth paying for. Follow the output contract in the user message exactly: answer the new question in simple everyday words, stay consistent with the earlier reading, never mention any card or the word "card", and no greeting or name.`;

const PREGNANCY_RE = /\b(pregnan\w*|conceiv\w*|conception|baby|babies|childbirth|delivery|due date|ivf|miscarriage|garbh\w*)\b/i;

function languageDirective(question) {
  const lang = detectQuestionLanguage(question);
  if (lang === 'hindi') return 'LANGUAGE: write the whole answer in simple Hindi using Devanagari script.';
  if (lang === 'hinglish') return 'LANGUAGE: write the whole answer in natural, simple Hinglish, like an everyday WhatsApp message.';
  return 'LANGUAGE: write in very simple everyday English. Use short sentences and common words.';
}

/**
 * Prompt in two parts: a cached instruction block (one entry per language)
 * and the per-person context. Context order: earlier reading, earlier paid
 * answers (oldest first), then the new question.
 *
 * @param {object} ctx
 * @param {string} ctx.question        the new paid question
 * @param {string} [ctx.dob]
 * @param {string} [ctx.concern]
 * @param {string} [ctx.originalQuestion]
 * @param {string} [ctx.originalReading]
 * @param {{question:string, reading:string}[]} [ctx.previous] earlier paid answers
 */
export function buildFollowUpPromptParts(ctx) {
  const cached = [
    '=== HOW TO WRITE THIS PAID FOLLOW-UP ANSWER ===',
    languageDirective(ctx.question),
    'This person already received a free reading from you and has now PAID to ask one more question. Treat it as the next message in the same conversation, and make it clearly more detailed and useful than the free reading.',
    'Write EXACTLY three paragraphs, separated by one blank line:',
    'Paragraph 1: connect to the earlier reading in one or two sentences, then say what the situation shows now.',
    'Paragraph 2: answer the NEW question directly and specifically, with a gentle timeframe such as "in the next 2 to 3 months" and what they can expect.',
    'Paragraph 3: one clear, practical step they can take now, and one line of warm reassurance.',
    'Each paragraph 35 to 50 words, about 120 to 140 words in total. Count them.',
    'STAY CONSISTENT with the earlier reading. Build on it and never contradict its timeframe. If the situation now looks different, describe it gently as things shifting, never as the earlier reading being wrong.',
    'Do not repeat sentences or phrases from the earlier reading or earlier answers. Say something new.',
    'Do NOT write a greeting or the person\'s name. Do NOT mention any tarot card, and do NOT use the word "card" at all - the message already shows the cards.',
    'Simple everyday words and short sentences, no idioms or poetic vocabulary. No specific date, no named month, no exact first initial ("2 to 3 months" is fine). No zodiac signs, headings, labels like "Paragraph 1", bullets, emojis, links, sign-off, and no question at the end.',
    'NEVER use these words or ideas: card, universe, destiny, fate, energy, aura, vibration, manifest, align, alignment, abundance, divine, cosmic, subconscious, conscious mind, "meant to be", "at the right time".',
    'Never predict death, illness or a medical outcome, never promise a pregnancy, and never guarantee an outcome. Never suggest buying anything or booking anything.',
    'For an exact name, letter, date or place: do not guess - answer the concern in a broader way instead.',
    '',
    '=== EXAMPLE: COPY THE STRUCTURE, TONE AND DEPTH, NEVER THE WORDING ===',
    'Earlier reading said a job would likely come in 2 to 3 months. New question: "Which field will be best for me?" Answer:',
    'Your earlier reading showed a new job opening for you in the next 2 to 3 months, and that still holds. This reading adds clarity on direction: you do your best work when you are guiding, explaining or helping people, not when you sit alone with routine tasks.',
    '',
    'Roles in teaching, training, sales or customer support look strongest for you. A job where you speak with people every day will build your confidence quickly, and the first real offer is likely to come through a referral or an online application.',
    '',
    'This week, update your profile to highlight your communication skills, and apply to two or three such roles every few days. Each interview will make the next one easier, and the right offer will feel clear and natural when it comes.',
    '',
    'Write a fresh answer for the real question. Never copy the example.',
  ].join('\n');

  const previous = (ctx.previous || []).filter((p) => p && p.question && p.reading);
  const variable = [
    '=== THIS PERSON ===',
    `DOB: ${ctx.dob || 'not provided'}. Concern: ${ctx.concern || 'infer from the questions'}.`,
    '',
    '=== EARLIER READING ===',
    `Their first question: "${ctx.originalQuestion || 'not available'}"`,
    `Your answer then: "${ctx.originalReading || 'not available'}"`,
    ...(previous.length
      ? ['', '=== EARLIER PAID ANSWERS (oldest first) ===',
        ...previous.flatMap((p, i) => [`${i + 1}. Question: "${p.question}"`, `   Your answer: "${String(p.reading).replace(/\s*\n+\s*/g, ' ')}"`])]
      : []),
    '',
    '=== NEW QUESTION (answer this) ===',
    `"${ctx.question}"`,
    ...(PREGNANCY_RE.test(String(ctx.question || ''))
      ? ['PREGNANCY NOTE: answer warmly, make no promise, and add one short reminder to keep up regular check-ups with a doctor.']
      : []),
    'Write the three paragraphs now, following every rule above. Do not mention any card.',
  ].join('\n');

  return { cached, variable };
}

/** Splits model output into clean paragraphs (labels and self-audits removed). */
export function splitParagraphs(raw) {
  return String(raw || '')
    .replace(/\r/g, '')
    .split(/\n\s*\n+/)
    .map((p) => p
      .replace(/^[ \t]*(?:paragraph|para|part)[ \t]*\d[ \t]*[:.\-—][ \t]*/i, '')
      .replace(/\s*[*_(<\[]*\s*word\s*count\s*[:=]?\s*\d+\s*(?:words?)?\s*[*_)>\]]*\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim())
    .filter(Boolean);
}

function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.split(' ').length >= 8);
}

/** True when any 8+ word sentence of `text` also appears in an earlier answer. */
export function repeatsEarlierAnswer(text, earlierTexts = []) {
  const earlier = new Set(earlierTexts.flatMap(sentences));
  return sentences(text).some((s) => earlier.has(s));
}

/** House-style gate for the three paragraphs of a paid answer. */
export function checkFollowUpQuality(paragraphs, cards, earlierTexts = []) {
  const paras = Array.isArray(paragraphs) ? paragraphs : splitParagraphs(paragraphs);
  const joined = paras.join(' ');
  const problems = checkReadingQuality(joined, cards).problems.filter((p) => !/^too_(long|short)_/.test(p));
  if (paras.length !== 3) problems.push(`paragraphs_${paras.length}`);
  paras.forEach((p, i) => {
    const w = readingWordCount(p);
    if (w < PARA_MIN) problems.push(`para${i + 1}_too_short_${w}w`);
    if (w > PARA_MAX) problems.push(`para${i + 1}_too_long_${w}w`);
  });
  const words = readingWordCount(joined);
  if (words > TOTAL_MAX) problems.push(`too_long_${words}w`);
  if (words < TOTAL_MIN) problems.push(`too_short_${words}w`);
  if (/[\u{1F300}-\u{1FAFF}]/u.test(joined)) problems.push('emoji_in_answer');
  if (repeatsEarlierAnswer(joined, earlierTexts)) problems.push('repeats_earlier_answer');
  return { ok: problems.length === 0, problems };
}

/**
 * Generates the paid answer with one repair attempt.
 * @param {object} ctx see buildFollowUpPromptParts, plus ctx.cards and ctx.name
 * @returns {Promise<string[]|null>} exactly three paragraphs, or null
 */
export async function generateFollowUpReading(ctx, { timeoutMs = 30_000, attempts = 2, label = 'followup' } = {}) {
  const { cached, variable } = buildFollowUpPromptParts(ctx);
  const firstUserContent = [
    { type: 'text', text: cached, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: variable },
  ];
  const earlierTexts = [ctx.originalReading, ...(ctx.previous || []).map((p) => p.reading)].filter(Boolean);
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
              content: `Rewrite that answer because it failed these checks: ${rejectedProblems.join(', ')}. `
                + 'Same question and warm tone. EXACTLY three paragraphs separated by a blank line, each 35 to 50 words, '
                + 'consistent with the earlier reading, no repeated sentences, no card names or the word "card", '
                + 'no greeting, name, labels or emojis, no exact date/month/initial, no question at the end.',
            },
          ]
        : [{ role: 'user', content: firstUserContent }];
      const raw = await askLLM(messages, timeoutMs, {
        systemOverride: SYSTEM_RULES,
        disableThinking: String(process.env.READING_THINKING || '').toLowerCase() === 'off',
        maxTokens: Number(process.env.FOLLOWUP_READING_MAX_TOKENS) || 0,
        model: process.env.FOLLOWUP_READING_MODEL || process.env.READING_MODEL || 'claude-haiku-4-5',
      });
      const paragraphs = splitParagraphs(raw);
      if (paragraphs.length) paragraphs[0] = stripReadingGreeting(paragraphs[0], { name: ctx.name });
      if (!paragraphs.join('').trim()) throw new Error('empty');
      const quality = checkFollowUpQuality(paragraphs, ctx.cards, earlierTexts);
      if (quality.ok) {
        console.log(`[${label}] LLM_OK attempt=${attempt} words=${readingWordCount(paragraphs.join(' '))} ms=${Date.now() - started}`);
        return paragraphs;
      }
      console.warn(`[${label}] LLM_STYLE_RETRY attempt=${attempt}/${attempts} problems=${quality.problems.join(',')}`);
      rejectedDraft = paragraphs.join('\n\n');
      rejectedProblems = quality.problems;
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[${label}] LLM_FAIL attempt=${attempt}/${attempts} ms=${Date.now() - started} reason=${reason}`);
    }
  }
  return null;
}
