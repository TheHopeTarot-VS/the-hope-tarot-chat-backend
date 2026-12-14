// lib/reportGenerate.js
//
// Writes ONE section of a report at a time. A report has 5-9 sections and a
// single model call can take 10-30 s, so sections are written across cron ticks
// and saved on the order (report_orders.sections) as they finish. A crash or
// timeout loses at most one section.
//
// The writer is only allowed to state the FACTS it is given (lib/reportFacts.js)
// and must speak in tendencies. Drafts that break the house rules are rejected
// and rewritten once; a section that still fails is not delivered.

import { askLLM } from './claude.js';

export const SECTION_MIN_WORDS = 90;
export const SECTION_MAX_WORDS = 300;

const SYSTEM = 'You are Dr. Sneha Jain, an experienced, warm and honest Vedic astrology and tarot reader in India, writing one section of a personal PDF report for a paying client. You write clearly in simple, respectful language. You follow the output contract in the user message exactly.';

const LANGUAGE_RULE = {
  English: 'LANGUAGE: simple, warm, everyday English only. Short sentences.',
  Hindi: 'LANGUAGE: simple spoken Hindi in Devanagari script for every word, including numbers written in digits. Use everyday words (and common English words written in Devanagari such as करियर, रिलेशनशिप, चांस) instead of heavy Sanskritised Hindi. Always respectful "आप" forms.',
};

export function reportLanguage(order) {
  const l = String(order?.inputs?.language || order?.language || '').trim();
  return /hindi/i.test(l) ? 'Hindi' : 'English';
}

export function buildSectionPrompt({ order, report, section, facts, language }) {
  const index = report.sections.indexOf(section) + 1;
  return [
    `REPORT: ${report.title}`,
    `SECTION ${index} of ${report.sections.length}: "${section.heading}"`,
    `THIS SECTION COVERS: ${section.brief}.`,
    '',
    '=== FACTS YOU MAY STATE (and nothing else about the sky or the chart) ===',
    facts || '(none supplied)',
    '',
    '=== RULES ===',
    LANGUAGE_RULE[language] || LANGUAGE_RULE.English,
    `LENGTH: ${SECTION_MIN_WORDS} to ${SECTION_MAX_WORDS} words, in 2 to 4 short paragraphs separated by one blank line.`,
    'FORMAT: plain text only. No heading (the PDF adds it), no markdown, no asterisks, no hash signs, no bullet points, no numbering, no emoji, no greeting, no sign-off.',
    'PERSONAL: write to the client as "you" and use their first name once at most. Connect every paragraph to the facts above; no line that could fit anyone.',
    'HONESTY: speak in tendencies and possibilities ("may", "tends to", "is likely to"). Never promise outcomes. Never give exact dates or month names for events. Never state planet positions, houses, yogas or doshas as fact unless they appear in the FACTS block above; if the facts do not support a claim, speak in general terms instead.',
    'SAFETY: no medical, legal, tax or investment advice. Never predict illness, death, accidents, divorce or loss as certain. Never frighten. A hard period is described as a period that asks for patience, with a hopeful close.',
    'NO SELLING: never recommend an astrologer, pandit, puja, gemstone, crystal, yantra, product or another paid service.',
    'NEVER use: universe, destiny, fate, cosmic, divine, energy, vibrations, manifest.',
    '',
    'Write only the body text of this one section.',
  ].join('\n');
}

const WORD = /[\p{L}\p{N}]+/gu;
const MARKDOWN_RE = /(^|\n)\s*(#{1,6}\s|[-*•]\s|\d+[.)]\s)|\*\*|__|`/;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const BANNED_RE = /\b(universe|destiny|fate|cosmic|divine|vibrations?|manifest(?:s|ed|ing)?|energy|energies)\b/i;
const CERTAINTY_RE = /\b(definitely|guaranteed?|100\s*%|without (?:any )?doubt|surely|certainly will|will (?:definitely|certainly))\b/i;
const MONTH_RE = /\b(january|february|march|april|june|july|august|september|october|november|december)\b/i;
const SELL_RE = /\b(pandit|jyotish\w*|astrologer|puja|pooja|gemstones?|crystals?|yantra|rudraksh\w*|remed(?:y|ies)|upaa?y|book a|consult)\b|पंडित|ज्योतिषी|पूजा|रत्न|उपाय|यंत्र/i;
const SCARE_RE = /\b(you will (?:die|fall ill|get divorced|lose)|death|fatal|cancer|accident|divorce is certain)\b|मृत्यु|तलाक़ होगा|तलाक होगा/i;
const REFUSAL_RE = /\b(as an ai|i cannot|i can't|i'm unable|language model)\b/i;
const HINGLISH_IN_ENGLISH_RE = /\b(aap|aapke|aapki|aapko|hai|hain|nahi|lekin|mein|zaroor|chahiye|hoga|hogi|kyunki)\b/i;

export function sectionWordCount(text) {
  return (String(text || '').match(WORD) || []).length;
}

/** House-rule gate for one section. Returns the list of problems (empty = ok). */
export function checkSection(text, language) {
  const t = String(text || '').trim();
  const problems = [];
  const words = sectionWordCount(t);
  if (words < SECTION_MIN_WORDS) problems.push(`too_short_${words}_words_min_${SECTION_MIN_WORDS}`);
  if (words > SECTION_MAX_WORDS) problems.push(`too_long_${words}_words_max_${SECTION_MAX_WORDS}`);
  if (MARKDOWN_RE.test(t)) problems.push('markdown_or_bullets_use_plain_paragraphs');
  if (EMOJI_RE.test(t)) problems.push('emoji_not_allowed');
  if (BANNED_RE.test(t)) problems.push('banned_word');
  if (CERTAINTY_RE.test(t)) problems.push('too_certain_use_may_or_tends_to');
  if (MONTH_RE.test(t)) problems.push('month_name_not_allowed');
  if (SELL_RE.test(t)) problems.push('recommends_a_service_or_remedy');
  if (SCARE_RE.test(t)) problems.push('frightening_or_medical_claim');
  if (REFUSAL_RE.test(t)) problems.push('refusal_text');
  if (language === 'Hindi') {
    const dev = (t.match(/[ऀ-ॿ]/g) || []).length;
    const lat = (t.match(/[A-Za-z]/g) || []).length;
    if (dev < 40 || lat > dev * 0.15) problems.push('hindi_report_must_be_in_devanagari');
  } else {
    if (/[ऀ-ॿ]/.test(t) || HINGLISH_IN_ENGLISH_RE.test(t)) problems.push('english_report_must_be_english_only');
  }
  return problems;
}

/** Plain text cleanup: strips markdown leftovers, a repeated heading, and extra blank lines. */
export function cleanSection(raw, heading) {
  let t = String(raw || '').replace(/\r\n/g, '\n').trim();
  t = t.replace(/^#{1,6}\s*.*\n+/, '');
  const h = String(heading || '').trim().toLowerCase();
  if (h && t.toLowerCase().startsWith(h)) t = t.slice(h.length).replace(/^[\s:.\-–—]+/, '');
  t = t.replace(/\*\*|__/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}

function rewriteInstruction(draft, problems) {
  const words = sectionWordCount(draft);
  return `Rewrite the section. It failed these checks: ${problems.join(', ')}. `
    + `It has ${words} words; it must be ${SECTION_MIN_WORDS}-${SECTION_MAX_WORDS}. `
    + 'Keep the same language, plain paragraphs only, no markdown, no emoji, no selling, no certainty. Output only the section body.';
}

/**
 * Writes one section. Returns { ok, text } or { ok:false, error, problems }.
 * Up to `tries` drafts; the last failing draft is never returned as text.
 */
export async function generateSection({ order, report, section, facts, language, tries = 2, timeoutMs = 40_000 }) {
  const prompt = buildSectionPrompt({ order, report, section, facts, language });
  let draft = null;
  let problems = [];
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const messages = draft
        ? [
            { role: 'user', content: prompt },
            { role: 'assistant', content: draft },
            { role: 'user', content: rewriteInstruction(draft, problems) },
          ]
        : [{ role: 'user', content: prompt }];
      const raw = await askLLM(messages, timeoutMs, {
        systemOverride: SYSTEM,
        disableThinking: true,
        maxTokens: Number(process.env.REPORT_MAX_TOKENS) || 1400,
        model: process.env.REPORT_MODEL || 'claude-sonnet-5-5',
      });
      const text = cleanSection(raw, section.heading);
      problems = checkSection(text, language);
      if (!problems.length) return { ok: true, text };
      console.warn(`[report] section_retry order=${order?.id} heading="${section.heading}" attempt=${attempt}/${tries} problems=${problems.join(',')}`);
      draft = text;
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[report] section_error order=${order?.id} heading="${section.heading}" attempt=${attempt}/${tries} reason=${reason}`);
      problems = [`llm_${reason}`];
    }
  }
  return { ok: false, error: 'section_failed_checks', problems };
}
