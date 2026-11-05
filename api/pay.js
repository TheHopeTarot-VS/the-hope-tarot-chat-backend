/**
 * GET /pay/<token>  (rewritten to /api/pay?token=<token> in vercel.json)
 *
 * The "Pay now" button in the WhatsApp payment template points here. Looks up
 * the paid-question order by its random token and redirects to the Razorpay
 * payment link. An expired link is replaced with a fresh one first, so a
 * person who returns late can still pay without a new template.
 *
 * Shows no personal data. Unknown tokens get a plain page.
 */

import { db, insertEvent } from '../lib/supabase.js';
import { createPaymentLink, cancelPaymentLink } from '../lib/razorpay.js';
import { config as followupConfig, referenceIdFor } from '../lib/paidFollowup.js';
import { normalizePhone } from '../lib/phone.js';

const TOKEN_RE = /^[a-f0-9]{32}$/i;

function page(res, status, title, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;background:#faf7f2;color:#2b2233;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}main{max-width:420px;text-align:center}h1{font-size:1.3rem}</style></head>
<body><main><h1>${title}</h1><p>${message}</p></main></body></html>`);
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Opens the Razorpay page straight away (same as the old 302), but through a
 * tiny page so a customer whose WhatsApp in-app browser shows Razorpay blank
 * can press Back and still pay: "Open in Chrome" (Android intent), the plain
 * link to copy, and short Hinglish/English help.
 */
function payPage(res, url, amountPaise) {
  const safe = escapeHtml(url);
  const u = new URL(url);
  const intent = escapeHtml(`intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`);
  const rupees = Math.round(Number(amountPaise || 0) / 100);
  const js = JSON.stringify(url).replace(/</g, '\\u003c'); // safe inside <script>
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Pay ₹${rupees} - The Hope Tarot</title>
<style>body{font-family:system-ui,sans-serif;background:#faf7f2;color:#2b2233;margin:0;padding:24px 16px}main{max-width:420px;margin:0 auto;text-align:center}
h1{font-size:1.25rem;margin:8px 0 16px}a.btn,button{display:block;width:100%;box-sizing:border-box;padding:14px;margin:10px 0;border-radius:10px;font-size:1rem;font-weight:600;text-decoration:none;border:0;cursor:pointer}
.p{background:#1b5e4a;color:#fff}.s{background:#fff;color:#1b5e4a;border:2px solid #1b5e4a}.help{font-size:.92rem;line-height:1.45;text-align:left;background:#fff;border-radius:10px;padding:12px 14px;margin-top:18px}
.link{word-break:break-all;font-size:.85rem;color:#555}</style></head>
<body><main>
<h1>Pay ₹${rupees} for your detailed reading</h1>
<a class="btn p" href="${safe}">Pay ₹${rupees} now</a>
<a class="btn s" href="${intent}">Open in Chrome</a>
<button class="s" id="copy" type="button">Copy payment link</button>
<p class="link">${safe}</p>
<div class="help"><b>Page khali (blank) dikh raha hai?</b><br>Upar ⋮ (3 dots) dabaiye aur <b>"Open in Chrome" / "Open in browser"</b> chuniye. Ya upar wala link copy karke Chrome mein kholiye. Payment UPI (GPay, PhonePe, Paytm), card ya net banking se ho sakta hai.<br><br>
<b>Page is blank?</b> Tap ⋮ at the top and choose <b>Open in Chrome / browser</b>, or copy the link above into Chrome.</div>
</main>
<script>
var U=${js};
document.getElementById('copy').onclick=function(){function d(){document.getElementById('copy').textContent='Link copied ✓';}
try{navigator.clipboard.writeText(U).then(d,function(){prompt('Copy this link',U);});}catch(e){prompt('Copy this link',U);}};
// Go straight to Razorpay, as before; Back returns to this page with the options above.
var first=true;try{first=!sessionStorage.getItem('tht_pay_opened');sessionStorage.setItem('tht_pay_opened','1');}catch(e){}
if(first){setTimeout(function(){location.href=U;},400);}
</script>
</body></html>`);
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return page(res, 405, 'Not allowed', 'Please use the button in WhatsApp.');
  const token = String((req.query && req.query.token) || '').trim();
  if (!TOKEN_RE.test(token)) return page(res, 404, 'Link not found', 'Please message us on WhatsApp and we will help you.');

  try {
    const { data, error } = await db().from('paid_questions').select('*').eq('token', token).limit(1);
    if (error) throw new Error(error.message);
    const order = data && data[0];
    if (!order) return page(res, 404, 'Link not found', 'Please message us on WhatsApp and we will help you.');

    if (['paid', 'generating', 'delivered'].includes(order.status)) {
      return page(res, 200, 'Payment received 🙏', 'Your answer is on its way to you on WhatsApp. You can close this page.');
    }
    if (order.status === 'refunded') {
      return page(res, 200, 'Refund issued', 'This order was refunded. Please message us on WhatsApp if you need help.');
    }
    if (order.status !== 'awaiting_payment' || !order.plink_url) {
      return page(res, 410, 'This link has expired', 'Please send your question again on WhatsApp to get a new link.');
    }

    let url = order.plink_url;
    const expired = order.plink_expires_at && Date.parse(order.plink_expires_at) < Date.now() + 2 * 60 * 1000;
    const cfg = followupConfig();
    if (expired && !cfg.reissueExpiredLinks) {
      return page(res, 410, 'This offer has ended', 'This payment link has expired. Please message us on WhatsApp if you still want your reading.');
    }
    if (expired) {
      // Re-issue: Razorpay needs a unique reference_id, so suffix the attempt.
      const ref = `${referenceIdFor(order).slice(0, 35)}_r${(order.attempts || 0) + 1}`;
      const expireBy = Math.floor((Date.now() + cfg.linkHours * 3600 * 1000) / 1000);
      const link = await createPaymentLink({
        amountPaise: order.amount_paise,
        referenceId: ref,
        phone: normalizePhone(order.phone),
        description: 'The Hope Tarot - follow-up question',
        expireBy,
        notes: { kind: 'paid_question', order_ref: referenceIdFor(order) },
        callbackUrl: cfg.callbackUrl || undefined,
      });
      if (!link.ok) return page(res, 503, 'Please try again', 'We could not open the payment page right now. Please try again in a minute.');
      if (order.plink_id) await cancelPaymentLink(order.plink_id);
      await db().from('paid_questions').update({
        plink_id: link.id,
        plink_url: link.shortUrl,
        plink_expires_at: new Date((link.expireBy || expireBy) * 1000).toISOString(),
        attempts: (order.attempts || 0) + 1,
        updated_at: new Date().toISOString(),
      }).eq('id', order.id).eq('status', 'awaiting_payment');
      url = link.shortUrl;
    }

    if (order.lead_session_id) {
      await insertEvent(order.lead_session_id, 'paid_question_link_opened', 0, { order_id: order.id, reissued: Boolean(expired) }).catch(() => {});
    }
    return payPage(res, url, order.amount_paise);
  } catch (err) {
    console.error(`[pay] error=${err?.message || err}`);
    return page(res, 503, 'Please try again', 'We could not open the payment page right now. Please try again in a minute.');
  }
}
