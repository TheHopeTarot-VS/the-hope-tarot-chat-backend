// lib/starClassify.js
//
// Star-based lead classifier (1★/2★/3★) used purely for AiSensy agent routing.
// This is ADDITIVE — the existing 0–100 lead score (new/cold/warm/hot) is
// untouched. Stars are computed from three factors compared against the target
// ideal-customer profile in lib/starTargets.js. Every lead gets at least 1★.
import { STAR_TARGET } from './starTargets.js';

const CONCERN_KEYWORDS = {
  love: ['love', 'partner', 'boyfriend', 'girlfriend', 'crush', 'ex'],
  marriage: ['marriage', 'shaadi', 'husband', 'wife', 'divorce'],
  relationship: ['relationship', 'family', 'conflict', 'communication'],
  career: ['career', 'job', 'work', 'promotion', 'interview', 'appraisal'],
  business: ['business', 'startup', 'venture', 'clients', 'revenue', 'partner']
};

function detectConcern(question = '') {
  const q = String(question || '').toLowerCase();
  for (const [concern, kws] of Object.entries(CONCERN_KEYWORDS)) {
    if (kws.some(k => q.includes(k))) return concern;
  }
  return null;
}

function ageFromDob(dob) {
  if (!dob) return null;
  const d = new Date(dob);
  if (isNaN(d)) return null;
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age;
}

function cityMatch(place = '') {
  const p = String(place || '').toLowerCase();
  return STAR_TARGET.cities.some(c => p.includes(c));
}

export function classifyStars({ question, dob, place_of_birth }) {
  const concern = detectConcern(question);
  const age = ageFromDob(dob);

  const matches = {
    concern: concern ? STAR_TARGET.concern.includes(concern) : false,
    age: age != null && age >= STAR_TARGET.age.min && age <= STAR_TARGET.age.max,
    city: cityMatch(place_of_birth || '')
  };

  const hits = Object.values(matches).filter(Boolean).length;
  const stars = hits === 3 ? 3 : hits === 2 ? 2 : 1; // Never zero — every lead gets at least 1★
  return {
    stars,
    star_tag: `${stars}-star`,          // AiSensy tag name
    matches,                             // For debug + Supabase audit
    detected: { concern, age, city_matched: matches.city }
  };
}
