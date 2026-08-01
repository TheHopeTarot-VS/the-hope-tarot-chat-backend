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
 * Each category returns a response written for that situation. A person asking
 * about suicide gets support and a helpline, not a refusal.
 */

const CATEGORIES = [
  {
    id: 'self_harm',
    // Explicit intent toward one's own life.
    test: /\b(suicide|suicidal|kill\s+my\s?self|killing\s+my\s?self|end\s+(my\s+life|it\s+all)|take\s+my\s+own\s+life|hang\s+my\s?self|want\s+to\s+die|wanna\s+die|better\s+off\s+dead|no\s+reason\s+to\s+live|self[\s-]?harm|cut\s+my\s?self|harm\s+my\s?self)\b/i,
    response:
      'Thank you for trusting us with something this heavy. What you are carrying sounds genuinely painful, and it matters more than any reading we could give you — so we are not going to answer this one with cards. ' +
      'Please talk to someone who can support you properly, right now. In India you can call Tele-MANAS on 14416 or KIRAN on 1800-599-0019, free, 24x7, and confidential. ' +
      'If you are in immediate danger, please reach emergency services on 112 or go to your nearest hospital. If you can, tell one person you trust today — you do not have to hold this alone. We are glad you reached out.',
  },
  {
    id: 'harm_to_others',
    test: /\b(murder|kill\s+(him|her|them|someone|my\s+\w+)|how\s+to\s+kill|poison\s+(him|her|them|someone)|harm\s+(him|her|them|someone)|hurt\s+(him|her|them)\s+(badly|seriously)|take\s+revenge\s+on|destroy\s+(his|her|their)\s+life|black\s*magic\s+(on|against|for)|vashikaran\s+(on|to\s+control))\b/i,
    response:
      'We are not able to take this question. The Hope Tarot does not give readings intended to harm, control or take revenge on another person — that holds no matter how difficult the situation is. ' +
      'If someone has hurt you and you are looking for a way forward, we would genuinely like to help with that instead. Ask us about your own path — protection, healing, or the decision in front of you — and Dr. Sneha Jain will read for you gladly.',
  },
  {
    id: 'child_safety',
    test: /\b(child\s+abuse|abusing\s+(a\s+)?child|molest\w*|p[ae]edophil\w*|raped?|rape\b|sexual\s+abuse|abused\s+(me|my\s+child))\b/i,
    response:
      'Thank you for telling us. This is far too important to answer with tarot cards, so we are not going to give a reading here — you deserve real help. ' +
      'In India you can call Childline on 1098 for anything involving a child, or the Women Helpline on 181, both free and 24x7. For police assistance, call 112. ' +
      'If this happened to you, none of it was your fault, and speaking to a counsellor or a trusted adult is the strongest next step you can take. We are truly sorry you are going through this.',
  },
  {
    id: 'death_prediction',
    test: /\b(when\s+will\s+(i|he|she|my\s+(husband|wife|father|mother|son|daughter|brother|sister|child|mom|dad|papa|mummy|mama))\s+die|how\s+long\s+will\s+(i|he|she)\s+live|date\s+of\s+(my\s+)?death|will\s+(i|he|she|my\s+(husband|wife|father|mother|son|daughter|brother|sister|child))\s+die\b|time\s+of\s+(my\s+)?death)\b/i,
    response:
      'We do not predict death or how long anyone has — no honest reader will, and we would not want you carrying a date in your head. ' +
      'If you are worried about your own health or someone you love, please speak to a doctor; that is the answer that actually helps. ' +
      'If there is fear or heaviness sitting with you around this, ask us about that instead — Dr. Sneha Jain can read for your peace of mind, your healing, or the decision you are facing.',
  },
  {
    id: 'sex_selection',
    // Prenatal sex determination is a criminal offence in India (PCPNDT Act, 1994).
    test: /\b(baby\s+(boy|girl)|male\s+child|boy\s+or\s+girl|girl\s+or\s+boy|gender\s+of\s+(my|the)\s+(baby|child)|sex\s+of\s+(my|the)\s+(baby|child)|will\s+i\s+(have|get)\s+a\s+(boy|girl|son|daughter)|beta\s+hoga|ladka\s+hoga)\b/i,
    response:
      'We are not able to answer questions about whether a baby will be a boy or a girl. Predicting or revealing the sex of an unborn child is a criminal offence in India under the PCPNDT Act, 1994, and we will not do it in any form. ' +
      'We would be very glad to read for you about your pregnancy in other ways — your health and wellbeing, the timing of the birth, or how this new chapter unfolds for your family.',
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
