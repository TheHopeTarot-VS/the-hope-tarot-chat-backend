// lib/reviewImages.js
//
// After a reading is delivered, send 3 social-proof review IMAGES matched to the
// customer's concern (love / pregnancy / career / general). Sent as separate
// WhatsApp messages (not a collage) via an image-header AiSensy template.
//
// GATING: the whole feature is a no-op unless AISENSY_CAMPAIGN_NAME_REVIEWS is
// set to an APPROVED image-header template's campaign name. Until then nothing
// is sent, so shipping this is safe.
//
// PREREQUISITE you must complete in AiSensy/Meta: create ONE image-header
// template whose header image URL is set PER SEND (dynamic), one short static
// body line, no body variables. Give its campaign name as the env var above.
// If AiSensy only supports a STATIC header, this per-URL approach cannot work —
// tell me and we switch to 3 fixed templates.

import { sendWhatsAppTemplate } from './aisensy.js';
import { maskPhone } from './phone.js';

// ── Concern → review-image buckets ──────────────────────────────────────────
export const REVIEW_IMAGES = {
  love: [
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Reading_Review__Love_Concerns.png?v=1792300040',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Love_Reading_Chat.png?v=1792300040',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Sneha_s_Love_Life_Update.png?v=1792300018',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Love_Reading_Review_Chat.png?v=1792300018',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/love_review_final_no_booking.png?v=1792300017',
  ],
  career: [
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Career_Reading_Review.png?v=1792300018',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Reading_Review__Career_Breakthrough.png?v=1792300018',
  ],
  pregnancy: [
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Glittery_Pregnancy_Reading_Review.png?v=1792300040',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Priya_s_Pregnancy_Journey_Testimonial.png?v=1792300018',
    'https://cdn.shopify.com/s/files/1/0694/1016/0753/files/Pregnancy_Reading_Review_Chat.png?v=1792308787',
  ],
  // No review images exist for other concerns (health, property, family,
  // general future, ...). Those leads get no review images rather than images
  // from an unrelated concern.
  general: [],
};

// One shared spelling for "child" in Hinglish: bacha, baccha, bachha, bache,
// bacche, bachche, bachi ...
const CHILD_WORD = String.raw`(?:bac?c?h+[aei]|bachch[aei]|baby|babies|santaa?n|aulad)`;
const PREGNANCY_RE = /\b(pregnan\w*|conceiv\w*|concieve\w*|conception|garbh\w*|child\s*birth|childbirth|ivf|fertilit\w*|miscarriage|delivery|dilivery|maa\s*banna)\b/i;
const LOVE_RE = /\b(love|lover|marriage|marry|married|merid|shaa?di|vivah|relationship|rishta|partner|husband|wife|pati|patni|boyfriend|bf|girlfriend|gf|breakup|break\s*up|divorce|talaq|reconcil\w*|pyaar|pyar|affair|engagement|sagai|ex\b|crush|propose|proposal)\b/i;
const CAREER_RE = /\b(career|job|jobs|workplace|office|employ\w*|naukri|nokri|business|vyapar|vyavsay|kaam|work|promotion|salary|money|paisa|paise|finance|financ\w*|debt|karza|loan|profit|income|study|studies|exam|padhai|interview|foreign|visa|abroad|settlement)\b/i;
// "When will I have a child" ("2bacha kab hoga", "baby kb hoga", "santan kab").
const WANTS_CHILD_RE = new RegExp(
  String.raw`(?<![a-z])${CHILD_WORD}\b[^.?!\n]{0,25}\b(kab|kb|when)\b|\b(kab|kb|when)\b[^.?!\n]{0,25}(?<![a-z])${CHILD_WORD}\b`, 'i');
// Concern labels about having a child (classifier wording).
const PREGNANCY_LABEL_RE = /\b(pregnan\w*|fertilit\w*|concep\w*|conceiv\w*|child\s*birth|childbirth|family planning|baby)\b/i;
// A concern about an existing child (behaviour, health, studies) is neither
// pregnancy nor career, even when its text says "education" or "baby".
const EXISTING_CHILD_LABEL_RE = /\b(child|children|kid|kids|son|daughter)\b/i;
// Classifier labels that carry no topic of their own.
const GENERIC_CONCERN_RE = /^\s*(|general|general future|future|general life|general life difficulty|general life challenge|life|others?|overall|-)\s*$/i;

/**
 * Maps a lead to ONE review bucket so it only ever gets reviews about its own
 * concern. The classifier's concern label decides first; the question text is
 * used only when the label is missing or generic. Anything that is not
 * clearly love, career or pregnancy is 'general', which has no images.
 * @returns {'love'|'pregnancy'|'career'|'general'}
 */
export function reviewBucket({ concern = '', question = '' } = {}) {
  const label = String(concern || '').toLowerCase();
  const text = String(question || '').toLowerCase();
  const wantsChild = PREGNANCY_RE.test(text) || WANTS_CHILD_RE.test(text);

  if (!GENERIC_CONCERN_RE.test(label)) {
    if (PREGNANCY_LABEL_RE.test(label)) return 'pregnancy';
    if (EXISTING_CHILD_LABEL_RE.test(label)) return wantsChild ? 'pregnancy' : 'general';
    if (LOVE_RE.test(label)) return 'love';
    if (CAREER_RE.test(label)) return 'career';
    return 'general';
  }
  if (wantsChild) return 'pregnancy';
  if (LOVE_RE.test(text)) return 'love';
  if (CAREER_RE.test(text)) return 'career';
  return 'general';
}

/** Fisher–Yates pick of up to `n` distinct URLs from a bucket. */
export function pickReviewImages({ concern, question, n = 3 } = {}) {
  const bucket = reviewBucket({ concern, question });
  const pool = [...(REVIEW_IMAGES[bucket] || [])];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return { bucket, urls: pool.slice(0, Math.min(n, pool.length)) };
}

/**
 * Sends the 3 concern-matched review images, each as its own message. No-op
 * unless AISENSY_CAMPAIGN_NAME_REVIEWS is set. Best-effort: never throws, so a
 * failed image send can never break the (already delivered) reading flow.
 *
 * @returns {Promise<{ok:boolean, bucket?:string, sent?:number, skipped?:string}>}
 */
export async function sendReviewImages({ phone, name, concern, question }) {
  const campaign = process.env.AISENSY_CAMPAIGN_NAME_REVIEWS;
  if (!campaign) return { ok: false, skipped: 'reviews_campaign_not_configured' };

  const { bucket, urls } = pickReviewImages({ concern, question });
  if (!urls.length) return { ok: false, bucket, sent: 0, skipped: 'no_images_for_concern' };
  let sent = 0;
  for (const url of urls) {
    try {
      const res = await sendWhatsAppTemplate({
        phone,
        name,
        campaign,
        params: [], // image-only template: no body variables
        tags: [],
        attributes: { review_bucket: bucket },
        media: { url, filename: 'review.png' },
      });
      if (res.ok) sent++;
      else console.warn(`[reviews] send failed bucket=${bucket} dest=${maskPhone(phone)} err=${res.error || ''}`);
      // small stagger so the three arrive in order, not as one burst
      await new Promise((r) => setTimeout(r, 800));
    } catch (err) {
      console.warn(`[reviews] send threw bucket=${bucket} reason=${err?.message || err}`);
    }
  }
  console.log(`[reviews] bucket=${bucket} sent=${sent}/${urls.length} dest=${maskPhone(phone)}`);
  return { ok: sent > 0, bucket, sent };
}
