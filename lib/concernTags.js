// lib/concernTags.js
//
// Concern-based AiSensy contact tags, replacing 1/2/3-star routing
// (reference/REMARKETING_SERVICE_PROJECT_PLAN.md §8). The mapping MUST stay
// identical to cam-remarketing/src/concern/normalize.ts so both systems tag a
// lead the same way.
//
// Inputs: the website form's fixed concern options, or the direct-WhatsApp
// classifier's short concern label (star_matches.selected_concern). Never the
// generated reading.
//
// ROLLOUT SWITCHES (Vercel env; a redeploy applies a change):
//   CONCERN_TAGS_ENABLED=true  -> add the concern tag to thank-you and reading
//                                 sends. Default OFF. Create all seven tags in
//                                 AiSensy BEFORE turning this on.
//   STAR_TAGS_ENABLED=false    -> stop sending the N-star tag. Default ON.
//                                 Turn off only after AiSensy rules use concern tags.

export const CONCERN_TAGS = [
  'concern_relationship',
  'concern_career_finance',
  'concern_travel_visa',
  'concern_pregnancy',
  'concern_family',
  'concern_health',
  'concern_other',
];

const WEBSITE_OPTIONS = {
  'love/relationships and marriage': 'concern_relationship',
  'career and finance': 'concern_career_finance',
  'divorce': 'concern_relationship',
  'visa': 'concern_travel_visa',
  'family': 'concern_family',
  'others': 'concern_other',
};

// Most specific first: pregnancy before family/relationship, travel before
// career, family before career ("child education" is family).
const KEYWORD_RULES = [
  [/\b(pregnan\w*|conceiv\w*|conception|ivf|fertilit\w*|baby|santaan|santan|aulad|garbh\w*)\b/i, 'concern_pregnancy'],
  [/\b(visa|travel\w*|abroad|foreign|immigrat\w*|settle\w*|pr\b|green\s*card)\b/i, 'concern_travel_visa'],
  [/\b(health|illness|disease|wellbeing|well-being|sickness|bimari|surgery|recovery)\b/i, 'concern_health'],
  [/\b(love|marriage|marry|shaad?i|relationship|partner|husband|wife|boyfriend|girlfriend|ex\b|breakup|divorce|talaq|rishta|engagement|crush|affair)\b/i, 'concern_relationship'],
  [/\b(family|child\w*|son|daughter|kids?|parents?|mother|father|sibling\w*|beta|beti|in-?laws?)\b/i, 'concern_family'],
  [/\b(career|job|naukri|business|money|finance\w*|financial|debt|loan|salary|promotion|profit|income|study|studies|exam|education|property)\b/i, 'concern_career_finance'],
  [/\b(general|future|life|overall|guidance)\b/i, 'concern_other'],
];

/** Concern tag for a raw label; unknown or empty labels become concern_other. */
export function concernTag(rawLabel) {
  const label = String(rawLabel || '').trim().toLowerCase();
  if (!label) return 'concern_other';
  if (WEBSITE_OPTIONS[label]) return WEBSITE_OPTIONS[label];
  for (const [re, tag] of KEYWORD_RULES) if (re.test(label)) return tag;
  return 'concern_other';
}

const flag = (name, fallback) => {
  const v = String(process.env[name] ?? '').trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'off') return false;
  return fallback;
};

/**
 * AiSensy tags for a thank-you or reading send. With both switches at their
 * defaults this returns exactly what the code sent before: ['N-star'].
 */
export function routingTags({ starRating, concern } = {}) {
  const tags = [];
  if (starRating && flag('STAR_TAGS_ENABLED', true)) tags.push(`${starRating}-star`);
  if (flag('CONCERN_TAGS_ENABLED', false)) tags.push(concernTag(concern));
  return tags;
}
