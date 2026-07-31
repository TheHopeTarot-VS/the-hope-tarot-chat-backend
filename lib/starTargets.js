// lib/starTargets.js
//
// Ideal-customer target profile used by the star classifier (lib/starClassify.js).
// Tune these to match your paying-customer profile (based on existing lead data
// or your Meta Ads audience). This is an ADDITIVE routing signal — it does not
// touch the existing 0–100 lead score.
export const STAR_TARGET = {
  concern: [
    // Match if user's question maps to any of these categories
    'love', 'marriage', 'relationship', 'career', 'business'
  ],
  age: { min: 25, max: 55 },       // Match if age (derived from DOB) falls in this window
  cities: [
    'delhi', 'gurgaon', 'gurugram', 'noida', 'mumbai',
    'bangalore', 'bengaluru', 'pune', 'hyderabad', 'chennai'
  ]
};
