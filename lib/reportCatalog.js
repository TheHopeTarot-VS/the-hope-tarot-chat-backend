// lib/reportCatalog.js
//
// The 18 paid reports sold on thehopetarot.org/pages/report-checkout-*.
// Each report is written section by section (see lib/reportGenerate.js), so a
// report is just a title plus an ordered list of sections. A section needs a
// heading and a one-line brief that tells the writer what that section covers.
//
// SLUGS MUST MATCH the `types` list in the theme's assets/report-intake.js
// (data-report-type on the checkout page). Do not rename one without the other.
//
// PRICE: never hard-coded. Set it per report in Vercel as
//   REPORT_PRICE_PAISE_<SLUG>   e.g. REPORT_PRICE_PAISE_YEARLY_2027=49900
// (slug upper-cased, "-" becomes "_"), or one REPORT_PRICE_PAISE_DEFAULT for all.
// The checkout page refuses to pay when this differs from the Shopify price, so
// keep the two the same.

const S = (heading, brief) => ({ heading, brief });

export const REPORTS = {
  'yearly-2027': {
    title: '2027 Yearly Horoscope Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Your Year at a Glance', 'the overall theme and mood of 2027 for this person, in plain words'),
      S('Career and Work', 'work, growth, changes and opportunities through 2027, quarter by quarter'),
      S('Money and Finance', 'income, savings, spending patterns and money themes through 2027'),
      S('Love and Relationships', 'love, marriage, family bonds and friendships through 2027'),
      S('Health and Energy', 'general wellbeing themes and routines through 2027, with no medical claims'),
      S('Best and Challenging Months', 'which parts of the year feel easier and which need patience, as tendencies'),
      S('Closing Reflection', 'a warm summary and three things to keep in mind through the year'),
    ],
  },
  'premium-kundli': {
    title: 'Premium Kundli Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Your Birth Chart Overview', 'what a birth chart is and the broad picture of this person'),
      S('Personality and Nature', 'temperament, strengths, habits of mind'),
      S('Career and Purpose', 'suitable fields, working style, growth path'),
      S('Money and Wealth', 'earning style, saving habits, money themes over life'),
      S('Love and Marriage', 'relationship style, partner qualities, timing as tendencies'),
      S('Family and Home', 'family bonds, home life, parents and children themes'),
      S('Health and Wellbeing', 'general wellbeing themes, with no medical claims'),
      S('Life Phases and Timing', 'how the main life phases may feel, as tendencies'),
      S('Closing Reflection', 'a warm summary of the chart'),
    ],
  },
  'soul-purpose': {
    title: 'Soul Purpose Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Who You Are at Your Core', 'the deeper nature and values of this person'),
      S('Your Natural Gifts', 'talents and strengths they carry'),
      S('Lessons You Keep Meeting', 'repeating life lessons and patterns, kindly framed'),
      S('Your Purpose and Direction', 'what meaningful work and a meaningful life may look like'),
      S('Relationships and Soul Bonds', 'how they connect with others and what they need'),
      S('Closing Reflection', 'an encouraging summary'),
    ],
  },
  'saturn-transit': {
    title: 'Saturn Transit Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('What Saturn Transit Means', 'a simple explanation of Saturn transit and how long it stays in a sign'),
      S('Effect on Career and Work', 'work themes during the current Saturn transit'),
      S('Effect on Money', 'money themes during the current Saturn transit'),
      S('Effect on Relationships and Family', 'relationship and family themes during the transit'),
      S('Effect on Health and Mind', 'general wellbeing themes, with no medical claims'),
      S('Ways to Stay Steady', 'practical, non-religious habits that help during a Saturn period'),
      S('Closing Reflection', 'a calm, hopeful summary'),
    ],
  },
  'sade-sati': {
    title: 'Sade Sati Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('What Sade Sati Is', 'a plain explanation of Sade Sati and its three phases, without fear'),
      S('Is Sade Sati Active for You', 'state clearly whether it can be judged from the facts supplied; if not, say so'),
      S('Career and Money During Sade Sati', 'work and money themes in this period'),
      S('Relationships and Family', 'relationship and family themes in this period'),
      S('Mind and Wellbeing', 'general wellbeing themes, with no medical claims'),
      S('Ways to Stay Steady', 'practical, non-religious habits for a long testing period'),
      S('Closing Reflection', 'a calm, hopeful summary'),
    ],
  },
  'rahu-ketu': {
    title: 'Rahu Ketu Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Understanding Rahu and Ketu', 'what Rahu and Ketu represent, in plain words'),
      S('Their Influence on Your Chart', 'how these themes may show in this person, as tendencies'),
      S('Career and Ambition', 'ambition, change and work themes'),
      S('Relationships and Family', 'bonds, attachments and distance'),
      S('Mind and Habits', 'restlessness, focus, habits and routines'),
      S('Ways to Stay Balanced', 'practical, non-religious habits'),
      S('Closing Reflection', 'a calm, hopeful summary'),
    ],
  },
  'lal-kitab': {
    title: 'Lal Kitab Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Introduction to Lal Kitab', 'what Lal Kitab is and how this report reads it'),
      S('Your Main Life Themes', 'strengths and sensitive areas as tendencies'),
      S('Career and Money', 'work and money themes'),
      S('Marriage and Family', 'relationship and family themes'),
      S('Health and Wellbeing', 'general wellbeing themes, with no medical claims'),
      S('Simple Everyday Habits', 'simple, safe, low-cost habits; never costly items, gemstones or rituals'),
      S('Closing Reflection', 'a hopeful summary'),
    ],
  },
  'kaal-sarp-manglik': {
    title: 'Kaal Sarp and Manglik Dosh Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('What These Doshas Are', 'plain explanation of Kaal Sarp and Manglik, and how common they are'),
      S('Do They Apply to You', 'say clearly what can and cannot be judged from the facts supplied'),
      S('Effect on Marriage and Relationships', 'how these are usually discussed, without fear'),
      S('Effect on Career and Life', 'wider life themes'),
      S('Calm Perspective', 'why a dosh is not a verdict, and how families usually handle it'),
      S('Closing Reflection', 'a reassuring summary'),
    ],
  },
  'jupiter-transit': {
    title: 'Jupiter Transit Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('What Jupiter Transit Means', 'a simple explanation of Jupiter transit and its usual duration in a sign'),
      S('Growth and Career', 'work and growth themes during the current Jupiter transit'),
      S('Money and Opportunity', 'money themes and opportunities'),
      S('Marriage, Family and Children', 'family themes'),
      S('Learning and Wisdom', 'education, mentors and inner growth'),
      S('Making the Most of This Period', 'practical habits that suit an expansive period'),
      S('Closing Reflection', 'an encouraging summary'),
    ],
  },
  dhanyog: {
    title: 'Dhan Yog Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('What Dhan Yog Means', 'plain explanation of wealth yogas in Vedic astrology'),
      S('Your Wealth Pattern', 'earning style and money themes as tendencies'),
      S('Best Paths to Income', 'work, business or investment temperament; no investment advice'),
      S('Money Habits That Help', 'saving, patience and planning habits'),
      S('Periods That May Favour Money', 'broad phases as tendencies, no exact dates'),
      S('Closing Reflection', 'a grounded, encouraging summary'),
    ],
  },
  fortune: {
    title: 'Fortune Report',
    needs: ['name', 'dob', 'place'],
    sections: [
      S('Your Core Numbers', 'life path number and name number from the supplied facts, and what they suggest'),
      S('Personality and Strengths', 'nature and strengths linked to these numbers'),
      S('Career and Money', 'work and money tendencies'),
      S('Love and Relationships', 'relationship tendencies'),
      S('Lucky Directions of Effort', 'where effort tends to pay off; no lottery or gambling talk'),
      S('Closing Reflection', 'an encouraging summary'),
    ],
  },
  'fortune-plus': {
    title: 'Fortune Report Plus',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Your Core Numbers', 'life path number and name number from the supplied facts, and what they suggest'),
      S('Personality and Strengths', 'nature and strengths'),
      S('Career and Money', 'work and money tendencies'),
      S('Love and Marriage', 'relationship tendencies'),
      S('Family and Home', 'family themes'),
      S('Health and Wellbeing', 'general wellbeing themes, with no medical claims'),
      S('The Year Ahead', 'broad themes for the coming year as tendencies'),
      S('Closing Reflection', 'an encouraging summary'),
    ],
  },
  varshphal: {
    title: 'Varshphal (Annual Forecast) Report',
    needs: ['name', 'dob', 'tob', 'place', 'target_year'],
    sections: [
      S('Your Year at a Glance', 'the overall theme of the chosen year'),
      S('Career and Work', 'work themes through the chosen year'),
      S('Money and Finance', 'money themes through the chosen year'),
      S('Love and Relationships', 'relationship themes through the chosen year'),
      S('Health and Energy', 'general wellbeing themes, with no medical claims'),
      S('Month by Month Mood', 'a short note for each quarter, as tendencies'),
      S('Closing Reflection', 'an encouraging summary'),
    ],
  },
  love: {
    title: 'Love Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Your Love Nature', 'how this person loves and what they need'),
      S('What You Attract', 'partner qualities that tend to suit them'),
      S('Patterns to Understand', 'repeating relationship patterns, kindly framed'),
      S('Marriage Outlook', 'marriage themes and timing as tendencies, never exact dates'),
      S('Building a Lasting Bond', 'communication and trust habits'),
      S('Closing Reflection', 'a warm summary'),
    ],
  },
  career: {
    title: 'Career Report',
    needs: ['name', 'dob', 'tob', 'place'],
    sections: [
      S('Your Work Nature', 'working style, strengths and motivation'),
      S('Suitable Fields', 'fields and roles that suit them, using the supplied role and industry if given'),
      S('Growth Over the Planning Horizon', 'how the supplied planning horizon may unfold, as tendencies'),
      S('Money and Career Link', 'earning growth themes; no investment advice'),
      S('Obstacles and How to Handle Them', 'common blocks, kindly framed'),
      S('Closing Reflection', 'an encouraging summary'),
    ],
  },
  couple: {
    title: 'Personalised Couple Kundli Report',
    needs: ['a_name', 'a_dob', 'a_place', 'b_name', 'b_dob', 'b_place'],
    sections: [
      S('Your Bond at a Glance', 'the overall nature of this couple, using both names'),
      S('Strengths of the Bond', 'where the two fit well'),
      S('Differences to Understand', 'where they differ, kindly framed; never a verdict on the match'),
      S('Communication and Trust', 'communication habits that help'),
      S('Marriage and Family Outlook', 'marriage and family themes as tendencies'),
      S('Closing Reflection', 'a warm, balanced summary'),
    ],
  },
  'name-correction': {
    title: 'Name Correction Report',
    needs: ['name', 'dob'],
    sections: [
      S('What Your Name Carries', 'the name number of the current spelling and what it suggests'),
      S('Spelling Options', 'two or three spelling options with their numbers, as suggestions to consider'),
      S('Best Fit for Your Use', 'which option suits the stated main use (legal, professional, business or social)'),
      S('How to Adopt a Change', 'practical, safe steps; mention that legal name changes follow official rules'),
      S('Closing Reflection', 'a calm summary'),
    ],
  },
  'baby-name': {
    title: 'Baby Name Report',
    needs: ['dob', 'place', 'gender_pref'],
    sections: [
      S('Your Baby Name Guide', 'how the report chooses names, in plain words'),
      S('Suggested Names', 'eight to twelve names that fit the stated preference and style, each with meaning'),
      S('Names With Strong Numbers', 'which suggestions carry harmonious numbers'),
      S('Names to Avoid', 'names to skip based on the supplied avoid list, if any'),
      S('Closing Reflection', 'a warm summary'),
    ],
  },
};

export const REPORT_SLUGS = Object.keys(REPORTS);

export function getReport(slug) {
  return Object.prototype.hasOwnProperty.call(REPORTS, slug) ? REPORTS[slug] : null;
}

/** Price in paise for a report, from env. Returns 0 when not configured. */
export function priceFor(slug) {
  const key = `REPORT_PRICE_PAISE_${String(slug).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
  const raw = process.env[key] || process.env.REPORT_PRICE_PAISE_DEFAULT || '';
  const n = Number(raw);
  return Number.isInteger(n) && n >= 100 ? n : 0;
}
