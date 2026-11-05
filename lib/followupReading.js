// lib/followupReading.js
//
// Writes the answer to a PAID follow-up question. Unlike the free reading it
// sees the person's earlier reading (and earlier paid answers) so the new
// answer builds on them instead of starting from zero.
//
// FORMAT (owner sample, 30 Oct): six short parts: empathy opening, one part per
// card (*Card (Past):*, (Present), (Future)), *Overall Reading*, a warm wish.
// 115-150 words and at most 800 characters in total: WhatsApp variables cannot
// hold line breaks, so the parts arrive joined in one message of 1024 at most.
// Same house style and safety rules as lib/reading.js, plus a check that
// no sentence is copied from an earlier answer. A failing draft is rewritten,
// never trimmed. Returns null when no draft passes, so the caller retries later
// (and finally hands it to a human); a weak answer is never knowingly sent.

import { askLLM } from './claude.js';
import { BABY_SEX_PREDICTION_RE, checkReadingQuality, clientGenderFromQuestion, detectQuestionLanguage, readingLanguageProblems, readingWordCount, softCertaintyPhrase } from './reading.js';
import { stripReadingGreeting } from './readingText.js';

// A little more detailed than the free reading (100-130 words), and short
// enough that the whole WhatsApp message stays within 1024 characters.
const PARA_MIN = 6;
const PARA_MAX = 48;
const TOTAL_MIN = 115;
const TOTAL_MAX = 150;
export const PAID_ANSWER_MAX_CHARS = Number(process.env.PAID_ANSWER_MAX_CHARS) || 800;

const SYSTEM_RULES = `You are Dr. Sneha Jain, a warm and experienced woman tarot reader (about yourself always say "main dekh rahi hoon", "main keh sakti hoon", never "raha hoon" / "sakta hoon") replying on WhatsApp to a client who has PAID for a follow-up question. Write ONE card-by-card answer in EXACTLY six short parts that sounds like a real, caring human expert and is clearly worth paying for. Follow the output contract in the user message exactly: answer the new question in simple everyday words, stay consistent with the earlier reading, and write no greeting or name.`;

const PREGNANCY_RE = /\b(pregnan\w*|conceiv\w*|conception|baby|babies|childbirth|delivery|due date|ivf|miscarriage|garbh\w*)\b/i;

/** Every question this person has asked; the client's gender can show in any of them. */
export function clientQuestionsText(ctx) {
  return [ctx.question, ctx.originalQuestion, ...(ctx.previous || []).map((p) => p && p.question)]
    .filter(Boolean).join(' ');
}

function genderDirective(ctx) {
  const gender = clientGenderFromQuestion(clientQuestionsText(ctx));
  if (gender === 'woman') return 'CLIENT GENDER: her questions show the client is a woman, so use feminine forms for her ("aap soch rahi hain", "aap kar sakti hain").';
  if (gender === 'man') return 'CLIENT GENDER: his questions show the client is a man, so use masculine forms for him ("aap soch rahe hain", "aap kar sakte hain").';
  return 'CLIENT GENDER: unknown, so never assume it. Write neutrally ("aapko lag sakta hai", "aapke liye", "aap kar rahe hain") and never use "rahi hain" / "sakti hain" style forms for the client.';
}

function languageDirective(question) {
  const lang = detectQuestionLanguage(question);
  if (lang === 'hindi') return 'LANGUAGE: write the whole answer in simple spoken Hindi using Devanagari script. Use everyday words (and common English words written in Devanagari, like रिज़ल्ट, टेंशन, चांस) instead of formal Hindi (परिणाम, संभावना, संकेत, निर्भर).';
  if (lang === 'hinglish') return 'LANGUAGE: write the whole answer in natural, everyday Hinglish, like an everyday WhatsApp message. Say "aapki pichli reading", never "earlier reading". Use the common English words people mix in (chance, feelings, result, decision) instead of formal Hindi (sambhavna, sanket, parinaam, nirnay, bhavishya, vishwas).';
  return 'LANGUAGE: write ONLY in very simple everyday English - no Hindi or Hinglish words at all, even if the earlier reading was in Hinglish. Use short sentences and common words.';
}

// Owner's sample, shortened to fit. One per language, so the example never pulls
// an English or Hindi answer into Hinglish.
const STYLE_EXAMPLE = {
  hinglish: [
    'Question: "Mere ruke hue paise kab milenge?" Cards: The Tower, The Magician, Ace of Cups. Answer:',
    'Aapka question main samajh sakti hoon. 💕 Ek saal se paisa ruka hua hai aur uska wait karna kaafi stressful raha hoga.',
    '',
    '*The Tower (Past):* Yeh card dikhata hai ki jahan aapne paisa lagaya, wahan unexpected financial issues aaye. Isi wajah se payment delay hui.',
    '',
    '*The Magician (Present):* Yeh positive card hai. ✨ Ab situation mein movement dikh rahi hai, aur unki taraf se update aane ka chance hai.',
    '',
    '*Ace of Cups (Future):* Yeh card relief dikhata hai. 💖 Aane wale 2-3 months mein ruke hue paise par positive update mil sakta hai.',
    '',
    '✨ *Overall Reading:* Aapke ruke hue paise mein progress ka chance achha hai. Poori payment ka exact time confirm nahi kiya ja sakta.',
    '',
    '💖 Main dil se wish karti hoon ki aapka paisa jald wapas mile aur aapko peace mile.',
  ],
  english: [
    'Question: "When will I get my stuck money back?" Cards: The Tower, The Magician, Ace of Cups. Answer:',
    'I understand your question. 💕 Your money has been stuck for a year, and that wait must have been very stressful.',
    '',
    '*The Tower (Past):* This card shows that unexpected financial problems hit the place where you invested. That is why the payment got delayed.',
    '',
    '*The Magician (Present):* This is a positive card. ✨ The situation is starting to move, and an update from their side is likely.',
    '',
    '*Ace of Cups (Future):* This card shows relief. 💖 In the next 2-3 months you may get a positive update about your money.',
    '',
    '✨ *Overall Reading:* Your stuck money has a good chance of moving forward. The exact time of full payment cannot be confirmed.',
    '',
    '💖 I truly wish that your money comes back soon and you find peace.',
  ],
  hindi: [
    'Question: "मेरे रुके हुए पैसे कब मिलेंगे?" Cards: The Tower, The Magician, Ace of Cups. Answer:',
    'आपका सवाल मैं समझ सकती हूँ। 💕 एक साल से पैसा रुका हुआ है और यह इंतज़ार काफ़ी तनाव भरा रहा होगा।',
    '',
    '*The Tower (Past):* यह कार्ड दिखाता है कि जहाँ आपने पैसा लगाया, वहाँ अचानक पैसों की दिक्कतें आईं। इसी वजह से पेमेंट रुकी।',
    '',
    '*The Magician (Present):* यह अच्छा कार्ड है। ✨ अब बात आगे बढ़ती दिख रही है और उनकी तरफ़ से जवाब आने का चांस है।',
    '',
    '*Ace of Cups (Future):* यह कार्ड राहत दिखाता है। 💖 अगले 2 से 3 महीनों में पैसों को लेकर अच्छी खबर मिल सकती है।',
    '',
    '✨ *Overall Reading:* आपके रुके हुए पैसे में आगे बढ़ने का अच्छा चांस है। पूरी पेमेंट का सही समय पक्का नहीं कहा जा सकता।',
    '',
    '💖 मैं दिल से चाहती हूँ कि आपका पैसा जल्दी वापस मिले और आपको सुकून मिले।',
  ],
};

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
    'Write EXACTLY six parts, separated by one blank line:',
    'Part 1: empathy. Show you understood their exact situation in one or two sentences, using their own details, with one topic emoji.',
    'Part 2: start with "*<first card> (Past):*". What led to this situation.',
    'Part 3: start with "*<second card> (Present):*". What is happening now, and the other person\'s likely side if someone is involved.',
    'Part 4: start with "*<third card> (Future):*". What is likely ahead. When it asks WHEN or WHETHER, give a gentle timeframe such as "2-3 months".',
    'Part 5: start with "✨ *Overall Reading:*". The direct answer to the NEW question as one committed probable direction, naming the exact people and things they asked about, and what cannot be confirmed.',
    `Part 6: start with "💖". One warm wish for them, like "${{ hindi: 'मैं दिल से चाहती हूँ कि ...', hinglish: 'Main dil se wish karti hoon ki ...', english: 'I truly wish that ...' }[detectQuestionLanguage(ctx.question)] || 'I truly wish that ...'}".`,
    'NEVER DODGE: "it depends on both of you talking", "if things stay the same" or "time will tell" is not an answer. A condition may only follow a clear direction, never replace it. If they ask for a remedy or what they can do, describe what the cards show as the turning point, as a description, not an instruction.',
    'NO ADVICE, NO PROMOTION: describe what the cards show and conclude. Never tell the client what to do: no tips, steps or suggestions, no "kijiye / rakhiye / sochiye / karna chahiye / best rahega", no "you should / try to". Never recommend anyone or anything: no astrologer, jyotish, pandit, kundli, remedy, upay, puja, gemstone, crystal, expert, counsellor, product or another reading.',
    'LENGTH: about 120 words in total; hard limits 115 to 150 words and at most 800 characters. Keep every sentence to 12 words or fewer. Part 1 and part 5 have two sentences, each card part has two, part 6 has one. Going over is the most common mistake.',
    'STAY CONSISTENT with the earlier reading. Build on it and never contradict its timeframe. If the situation now looks different, describe it gently as things shifting, never as the earlier reading being wrong.',
    'Do not repeat sentences or phrases from the earlier reading or earlier answers. Say something new.',
    'Do NOT write a greeting, the person\'s name or a signature. Use the card names exactly as given, in the given order.',
    'Every sentence must say something real and specific to this question. No filler or vague comparisons.',
    'Simple everyday words and short sentences, no idioms or poetic vocabulary. No specific date, no named month, no exact first initial ("2 to 3 months" is fine). No zodiac signs, headings, labels other than the ones above, bullets, links, sign-off, and no question at the end.',
    'NEVER use these words or ideas: universe, destiny, fate, energy, aura, vibration, manifest, align, alignment, abundance, divine, cosmic, subconscious, conscious mind, "meant to be", "at the right time".',
    'Never predict death, illness or a medical outcome, never promise a pregnancy, and never guarantee an outcome. Never suggest buying anything or booking anything.',
    'For an exact name, letter, date or place: do not guess - answer the concern in a broader way instead.',
    'RESPECT: always address the person as "aap" with respectful verb forms ("aap kar rahe hain", "aapne kiya hai"). NEVER use "tu", "tum", "tera", "tujhe", "tereko", "tumhara", or command forms like "karo", "raho", "socho", "kar lo". Never say whether a baby will be a boy or a girl (illegal in India).',
    '',
    '=== EXAMPLE: COPY THE STRUCTURE, TONE AND DEPTH, NEVER THE WORDING ===',
    ...(STYLE_EXAMPLE[detectQuestionLanguage(ctx.question)] || STYLE_EXAMPLE.english),
    '',
    'Write a fresh answer for the real question. Never copy the example.',
  ].join('\n');

  const previous = (ctx.previous || []).filter((p) => p && p.question && p.reading);
  const variable = [
    '=== THIS PERSON ===',
    `DOB: ${ctx.dob || 'not provided'}. Concern: ${ctx.concern || 'infer from the questions'}.`,
    genderDirective(ctx),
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
    `Cards in order: 1) ${(ctx.cards || [])[0] || ''}  2) ${(ctx.cards || [])[1] || ''}  3) ${(ctx.cards || [])[2] || ''}`,
    ...(PREGNANCY_RE.test(String(ctx.question || ''))
      ? ['PREGNANCY NOTE: answer warmly and make no promise.']
      : []),
    `Write the six parts now, following every rule above. Besides the card names and labels, write ONLY in ${{ hindi: 'Hindi in Devanagari script, with no Roman words such as months, confirm, exact or wish', hinglish: 'Hinglish', english: 'English, with no Hindi words' }[detectQuestionLanguage(ctx.question)] || 'English'}.`,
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

/** House-style gate for the six parts of a paid answer. */
export function checkFollowUpQuality(paragraphs, cards, earlierTexts = [], question = '', genderText = question) {
  const paras = Array.isArray(paragraphs) ? paragraphs : splitParagraphs(paragraphs);
  const joined = paras.join(' ');
  const problems = checkReadingQuality(joined, cards).problems.filter((p) => !/^too_(long|short)_|^card_(name_)?mentioned$/.test(p));
  if (paras.length !== 6) problems.push(`paragraphs_${paras.length}`);
  (cards || []).filter(Boolean).slice(0, 3).forEach((card, i) => {
    const label = `*${card} (${['Past', 'Present', 'Future'][i]}):*`;
    if (!String(paras[i + 1] || '').startsWith(label)) problems.push(`part_${i + 2}_must_start_with_${label}`);
  });
  if (paras.length === 6 && !/^✨ \*Overall Reading:\*/.test(paras[4])) problems.push('part_5_must_start_with_overall_reading');
  if (paras.length === 6 && !paras[5].startsWith('💖')) problems.push('part_6_must_start_with_heart');
  paras.forEach((p, i) => {
    const w = readingWordCount(p);
    if (w < PARA_MIN) problems.push(`para${i + 1}_too_short_${w}w`);
    if (w > PARA_MAX) problems.push(`para${i + 1}_too_long_${w}w`);
  });
  const words = readingWordCount(joined);
  if (words > TOTAL_MAX) problems.push(`too_long_${words}w`);
  if (words < TOTAL_MIN) problems.push(`too_short_${words}w`);
  if (joined.length > PAID_ANSWER_MAX_CHARS) problems.push(`too_long_${joined.length}chars`);
  if (repeatsEarlierAnswer(joined, earlierTexts)) problems.push('repeats_earlier_answer');
  // "ladka hoga" in a marriage answer means the groom. The baby-sex rule still applies whenever a baby is in play.
  const babyTalk = PREGNANCY_RE.test(`${question} ${joined}`) || /bachch|बच्च|गर्भ/i.test(`${question} ${joined}`);
  const sexIdx = problems.indexOf('predicts_baby_sex');
  if (sexIdx >= 0 && !babyTalk && !BABY_SEX_PREDICTION_RE.test(joined.replace(/(?:ladka|ladki)/gi, ''))) problems.splice(sexIdx, 1);
  // The fixed labels stay in English in every language.
  problems.push(...readingLanguageProblems(joined.replace(/\((?:Past|Present|Future)\)|Overall Reading/g, ''), cards, question, genderText));
  if (/\baap/i.test(joined) && /\bearlier reading\b/i.test(joined)) problems.push('say_pichli_reading_not_earlier_reading');
  const promise = softCertaintyPhrase(joined);
  if (promise) problems.push(`too_certain_remove_${promise.toLowerCase().replace(/\s+/g, '_')}`);
  return { ok: problems.length === 0, problems };
}

const PAID_MAX_TRIES = 5;
const PAID_MIN_TRY_MS = 12_000;

/**
 * Generates the paid answer. A draft that fails the checks is rewritten (never
 * trimmed), up to PAID_MAX_TRIES tries inside the caller's window
 * (timeoutMs x attempts) while enough time is left.
 * @param {object} ctx see buildFollowUpPromptParts, plus ctx.cards and ctx.name
 * @returns {Promise<string[]|null>} exactly six parts, or null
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
  const earlierProblems = new Set(); // what earlier tries got wrong, so a rewrite does not bring it back
  const deadline = Date.now() + timeoutMs * Math.max(1, attempts);
  const maxTries = Math.max(attempts, PAID_MAX_TRIES);

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    const remaining = deadline - Date.now();
    if (attempt > attempts && remaining < PAID_MIN_TRY_MS) break;
    const started = Date.now();
    try {
      const messages = rejectedDraft
        ? [
            { role: 'user', content: firstUserContent },
            { role: 'assistant', content: rejectedDraft },
            {
              role: 'user',
              content: `Rewrite that answer because it failed these checks: ${rejectedProblems.join(', ')}. `
                + (earlierProblems.size ? `Earlier drafts also failed these, so do not bring them back: ${[...earlierProblems].join(', ')}. ` : '')
                + `${languageDirective(ctx.question)} `
                + 'Keep the direct answer. Every sentence describes what the reading shows and none tells the person to do anything: no word ending in -iye and no "chahiye". '
                + `It has ${readingWordCount(rejectedDraft)} words and ${rejectedDraft.length} characters${readingWordCount(rejectedDraft) > TOTAL_MAX || rejectedDraft.length > PAID_ANSWER_MAX_CHARS ? `, so cut about ${Math.max(10, readingWordCount(rejectedDraft) - 125, Math.ceil((rejectedDraft.length - 760) / 5))} words by removing one whole sentence from the longest paragraphs` : readingWordCount(rejectedDraft) < TOTAL_MIN ? `, so add about ${125 - readingWordCount(rejectedDraft)} words of useful detail` : ''}. `
                + `Same question and warm tone. EXACTLY six parts with the same labels, separated by a blank line (115-150 words, at most ${PAID_ANSWER_MAX_CHARS} characters in total), `
                + 'consistent with the earlier reading, no repeated sentences, '
                + 'no greeting, name or signature, no exact date/month/initial, no question at the end.',
            },
          ]
        : [{ role: 'user', content: firstUserContent }];
      const raw = await askLLM(messages, Math.min(timeoutMs, Math.max(PAID_MIN_TRY_MS, remaining)), {
        systemOverride: SYSTEM_RULES,
        disableThinking: String(process.env.READING_THINKING || '').toLowerCase() !== 'on',
        maxTokens: Number(process.env.FOLLOWUP_READING_MAX_TOKENS) || 0,
        model: process.env.FOLLOWUP_READING_MODEL || process.env.READING_MODEL || 'claude-haiku-5-5',
      });
      const paragraphs = splitParagraphs(raw);
      if (paragraphs.length) paragraphs[0] = stripReadingGreeting(paragraphs[0], { name: ctx.name });
      if (!paragraphs.join('').trim()) throw new Error('empty');
      const quality = checkFollowUpQuality(paragraphs, ctx.cards, earlierTexts, ctx.question, clientQuestionsText(ctx));
      if (quality.ok) {
        console.log(`[${label}] LLM_OK attempt=${attempt} words=${readingWordCount(paragraphs.join(' '))} ms=${Date.now() - started}`);
        return paragraphs;
      }
      console.warn(`[${label}] LLM_STYLE_RETRY attempt=${attempt}/${maxTries} problems=${quality.problems.join(',')}`);
      rejectedProblems.forEach((p) => earlierProblems.add(p.replace(/_\d+(?:w|chars)$/, '')));
      rejectedDraft = paragraphs.join('\n\n');
      rejectedProblems = quality.problems;
    } catch (err) {
      const reason = err?.name === 'AbortError' ? 'timeout' : (err?.message || 'unknown');
      console.error(`[${label}] LLM_FAIL attempt=${attempt}/${maxTries} ms=${Date.now() - started} reason=${reason}`);
    }
  }
  return null;
}
