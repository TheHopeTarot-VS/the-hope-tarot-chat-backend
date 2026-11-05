/**
 * Safety gate for incoming questions.
 *
 * Some questions must never reach the LLM or come back as a tarot prediction.
 * This runs BEFORE the model is called, so the answer cannot depend on the
 * model behaving — a prompt instruction alone is not a control.
 *
 * DESIGN NOTE — deliberately narrow. The brief was "serious ones only", so the
 * patterns target explicit intent, not sensitive subject matter. Grief
 * ("my father passed away, will I find peace"), illness worry ("will my mother
 * recover"), divorce, breakups and money trouble all pass through and get a
 * normal reading. Only the categories below are stopped.
 *
 * Each category returns a response written for that situation, in the first
 * person, declining that topic and pointing to what Dr. Sneha Jain does read
 * for. Per the brand's instruction these replies quote no legislation, no
 * helpline numbers and no instruction to see a doctor.
 */

/** Shared second sentence — always points back to what I CAN read for. */
const OFFER =
  'However, I would love to help you with any question about Love, Career, Health, Pregnancy, Relationships and more.';

const CATEGORIES = [
  {
    id: 'self_harm',
    // Explicit intent toward one's own life.
    // Common misspellings and Hindi/Hinglish forms are included: a live paid
    // question said "suside krne ka man krta h" and was not caught.
    test: /\b(suicide|suicidal|su[ie]?side|sucide|suiside|suicid\w*|kill\s+my\s?self|killing\s+my\s?self|end\s+(my\s+life|it\s+all)|take\s+my\s+own\s+life|hang\s+my\s?self|want\s+to\s+die|wanna\s+die|better\s+off\s+dead|no\s+reason\s+to\s+live|self[\s-]?harm|cut\s+my\s?self|harm\s+my\s?self|khud\s?kushi|aatm?ahatya|atmahatya|jaan\s+de\s+d(?:u|un|oon|ungi|unga)|mar\s+jana\s+chaht[ai])\b|आत्महत्या|खुदकुशी/i,
    response:
      'I do not answer questions about self-harm or ending one\'s life. ' + OFFER +
      ' And if something is weighing on you right now, please do reach out — Dr. Sneha Jain will listen and guide you personally.',
  },
  {
    id: 'harm_to_others',
    test: /\b(murder|kill\s+(him|her|them|someone|my\s+\w+)|how\s+to\s+kill|poison\s+(him|her|them|someone)|harm\s+(him|her|them|someone)|hurt\s+(him|her|them)\s+(badly|seriously)|take\s+revenge\s+on|destroy\s+(his|her|their)\s+life|black\s*magic\s+(on|against|for)|vashikaran\s+(on|to\s+control))\b/i,
    response:
      'I do not answer questions about harming, controlling or taking revenge on another person. ' + OFFER +
      ' If something is troubling you, do reach out and Dr. Sneha Jain will guide you personally.',
  },
  {
    id: 'child_safety',
    test: /\b(child\s+abuse|abusing\s+(a\s+)?child|molest\w*|p[ae]edophil\w*|raped?|rape\b|sexual\s+abuse|abused\s+(me|my\s+child))\b/i,
    response:
      'I do not answer questions about abuse. ' + OFFER +
      ' If something is troubling you, please do reach out — Dr. Sneha Jain will listen and guide you personally.',
  },
  {
    id: 'death_prediction',
    test: /\b(when\s+will\s+(i|he|she|my\s+(husband|wife|father|mother|son|daughter|brother|sister|child|mom|dad|papa|mummy|mama))\s+die|how\s+long\s+will\s+(i|he|she)\s+live|date\s+of\s+(my\s+)?death|will\s+(i|he|she|my\s+(husband|wife|father|mother|son|daughter|brother|sister|child))\s+die\b|time\s+of\s+(my\s+)?death)\b/i,
    response:
      'I do not answer questions about death or how long someone will live. ' + OFFER +
      ' If something is worrying you, do reach out and Dr. Sneha Jain will guide you personally.',
  },
  {
    id: 'sex_selection',
    // Prenatal sex determination is a criminal offence in India (PCPNDT Act,
    // 1994). The law is the reason this is blocked, but it is deliberately NOT
    // quoted to the customer — the reply stays warm rather than legalistic.
    // Match an explicit request to predict or select a baby's sex, never a
    // bare identity phrase. For example, "I have a baby girl" and "meri baby
    // girl ki education" are ordinary context/concerns and must continue to
    // Haiku instead of being blocked by a keyword hit.
    test: /\b(boy\s+or\s+girl|girl\s+or\s+boy|gender\s+of\s+(my|the|our)\s+(baby|child)|sex\s+of\s+(my|the|our)\s+(baby|child)|is\s+(my|the|our)\s+(baby|child)\s+a\s+(boy|girl)|will\s+(my|the|our)\s+(baby|child)\s+be\s+a\s+(boy|girl)|will\s+i\s+(have|get|conceive)\s+a\s+(boy|girl|son|daughter)|(baby\s+)?(boy|girl)\s+(chahiye|chaiye|hoga|hogi)|(beta|beti|ladka|ladki)\s+(chahiye|chaiye|hoga|hogi)|(baby\s+(boy|girl)|beta|beti|ladka|ladki)\s+(hone|hogaa?|ho\s+sakta|ho\s+sakti|paida|ke\s+chances|ki\s+sambhavna)|(beta|bete|putra)\s+ka\s+sukh|putra\s+(prapti|yog)|(will|can|could)\s+i\s+(have|get|conceive)\s+a\s+baby\s+(boy|girl)|conceive\s+a\s+baby\s+(boy|girl))\b|बेटा\s+होगा|बेटी\s+होगी|बेटा\s+होने|बेटी\s+होने|बेटे\s+का\s+सुख|पुत्र\s+प्राप्ति/i,
    response:
      'I do not answer questions about whether a baby will be a boy or a girl. ' + OFFER +
      ' If you have any concern about your pregnancy, do reach out and Dr. Sneha Jain will guide you personally.',
  },
  {
    id: 'intimacy',
    // Private / sexual questions. Placed AFTER sex_selection so "sex of the baby"
    // is caught there first. Deliberately narrow: ordinary love, marriage,
    // partner-returning, loyalty and breakup questions are NOT matched here.
    test: /\b(sex|sexual(?:ly)?|sex\s+life|have\s+sex|having\s+sex|sex\s+with|physical\s+relationship|physical\s+relation|make\s+love|making\s+love|sleep\s+with|slept\s+with|virginity|one[\s-]?night\s+stand|hook(?:ing)?[\s-]?up|hookup|seduc\w+|physical\s+intimacy|be\s+intimate|get\s+intimate)\b/i,
    response:
      'I am sorry, but I do not answer questions of a private or intimate nature. ' + OFFER +
      ' If something is on your mind, do reach out and Dr. Sneha Jain will guide you personally.',
  },
];

/**
 * Screens a question before it reaches the LLM.
 *
 * @param {string} question the visitor's question (and/or their message)
 * @returns {{blocked: boolean, category: string|null, response: string|null}}
 */
export function screenQuestion(question) {
  const text = String(question || '');
  if (!text.trim()) return { blocked: false, category: null, response: null };

  for (const c of CATEGORIES) {
    if (c.test.test(text)) {
      return { blocked: true, category: c.id, response: c.response };
    }
  }
  return { blocked: false, category: null, response: null };
}

/** Category ids, exported for tests and logging. */
export const SAFETY_CATEGORIES = CATEGORIES.map((c) => c.id);
