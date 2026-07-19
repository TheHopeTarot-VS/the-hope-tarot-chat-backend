/**
 * Lead scoring configuration.
 *
 * This is the ONLY file you edit to retune scoring. Point values, caps,
 * thresholds and keyword sets all live here; lib/scoring.js reads them and
 * contains no numbers of its own. Nothing in api/chat.js needs to change.
 *
 * Every value may also be overridden per-environment without a redeploy by
 * setting SCORING_OVERRIDES to a JSON object in Vercel, e.g.
 *   SCORING_OVERRIDES={"thresholds":{"hot":80},"points":{"urgency":25}}
 */

export const BASE_CONFIG = {
  /** Points awarded per signal. */
  points: {
    pricing_question: 15,
    consultation_intent: 25,
    booking_intent: 30,
    service_interest: 10,
    urgency: 20,
    contact_provided: 35,
    message_sent: 2,
    quality_message: 5,
    repeat_visitor: 15,
    booking_click: 30,
    whatsapp_click: 25,
    consultation_click: 25,
  },

  /**
   * Ceilings on repeatable signals, so a chatty visitor cannot grind their
   * way to "hot" on volume alone.
   */
  caps: {
    message_sent: 20,
    quality_message: 20,
    service_interest: 30,
    pricing_question: 30,
    urgency: 20,
    repeat_visitor: 15,
  },

  /** Score at or above which a lead earns each status. */
  thresholds: {
    warm: 30,
    hot: 70,
  },

  /** Scores are clamped to this ceiling. */
  maxScore: 100,

  /** A message longer than this counts as a "quality" message. */
  qualityMessageMinLength: 80,

  /**
   * Keyword sets, matched case-insensitively against the visitor's message.
   * Word-boundary matched, so "price" will not fire on "priceless".
   */
  keywords: {
    pricing_question: [
      'price', 'pricing', 'cost', 'costs', 'fee', 'fees', 'charge', 'charges',
      'how much', 'rate', 'rates', 'expensive', 'affordable', 'budget', 'payment', 'pay',
    ],
    consultation_intent: [
      'consultation', 'consult', 'session', 'reading for me', 'speak to',
      'talk to', 'appointment', 'available', 'availability', 'schedule',
    ],
    booking_intent: [
      'book', 'booking', 'reserve', 'sign up', 'sign me up', 'enroll',
      'want a reading', 'get a reading', 'when can i',
    ],
    urgency: [
      'urgent', 'urgently', 'asap', 'immediately', 'right now', 'today',
      'tonight', 'tomorrow', 'emergency', 'as soon as possible', 'quickly', 'soon',
    ],
  },

  /**
   * Service interest detection. The FIRST set with a keyword hit wins and is
   * stored on the session, so order these from most to least specific.
   */
  services: [
    { id: 'face_reading', keywords: ['face reading', 'physiognomy', 'facial'] },
    { id: 'crystal_healing', keywords: ['crystal', 'crystals', 'healing', 'reiki', 'energy healing'] },
    { id: 'visa_settlement', keywords: ['visa', 'immigration', 'relocate', 'relocation', 'settlement', 'abroad', 'foreign'] },
    { id: 'career_business', keywords: ['career', 'job', 'business', 'work', 'promotion', 'salary', 'startup'] },
    { id: 'love_relationships', keywords: ['love', 'relationship', 'partner', 'marriage', 'married', 'husband', 'wife', 'romance', 'breakup', 'divorce'] },
    { id: 'family', keywords: ['family', 'parents', 'children', 'household', 'mother', 'father', 'son', 'daughter'] },
    { id: 'education', keywords: ['study', 'studies', 'education', 'exam', 'college', 'university', 'degree'] },
    { id: 'tarot_reading', keywords: ['tarot', 'oracle', 'cards', 'spread', 'reading'] },
  ],

  /** Interaction events accepted by /api/event, mapped to their point key. */
  eventPoints: {
    booking_click: 'booking_click',
    whatsapp_click: 'whatsapp_click',
    consultation_click: 'consultation_click',
  },
};

/** Deep-merges SCORING_OVERRIDES (if present and valid) over BASE_CONFIG. */
function withOverrides(base) {
  const raw = process.env.SCORING_OVERRIDES;
  if (!raw) return base;

  let patch;
  try {
    patch = JSON.parse(raw);
  } catch {
    console.warn('[scoring] SCORING_OVERRIDES is not valid JSON — ignoring it.');
    return base;
  }

  const merged = structuredClone(base);
  for (const [group, values] of Object.entries(patch)) {
    if (values && typeof values === 'object' && !Array.isArray(values) && merged[group] && typeof merged[group] === 'object') {
      Object.assign(merged[group], values);
    } else {
      merged[group] = values;
    }
  }
  return merged;
}

export const SCORING = withOverrides(BASE_CONFIG);
