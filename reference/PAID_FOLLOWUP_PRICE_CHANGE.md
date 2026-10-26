# Changing the price of the paid follow-up question

The price is one Vercel setting. The WhatsApp templates also show the price in their fixed text, so a price change has **two parts**: the setting (what Razorpay charges) and the templates (what the customer reads). Both must match.

## Quick reference

| What | Where | Value format |
|---|---|---|
| Amount charged | Vercel → project **the-hope-tarot-chatbot** → Settings → Environment Variables → `PAID_FOLLOWUP_PRICE_PAISE` (Production) | **Paise** = rupees × 100. ₹99 → `9900`, ₹149 → `14900`, ₹199 → `19900` |
| Price shown to the customer | AiSensy templates `followup_payment_eng_v1`, `followup_payment_hng_v1`, `followup_payment_reminder_eng_v1`, `followup_payment_reminder_hng_v1` (fixed text "₹99", "regular price ₹1100") | Needs new template versions |

## Step by step

### 1. Prepare the templates first (if the shown price changes)
1. In AiSensy, create new versions of the 4 payment and reminder templates with the new price, for example `followup_payment_eng_v2`. Keep the same variables and the same **Pay Now** dynamic button (`https://api.thehopetarot.in/pay/{{1}}`).
2. Wait for Meta approval.
3. Create one **API campaign** per template with exactly the same name, and set it to **Live**.

### 2. Change the setting in Vercel
1. Open Vercel → **the-hope-tarot-chatbot** → **Settings → Environment Variables**.
2. Find `PAID_FOLLOWUP_PRICE_PAISE` → **Edit** → enter the new amount in paise (e.g. `14900`) → Save.
3. If the template names changed, edit these too:
   - `AISENSY_CAMPAIGN_NAME_FOLLOWUP_PAYMENT_ENG` / `_HNG`
   - `AISENSY_CAMPAIGN_NAME_FOLLOWUP_REMINDER_ENG` / `_HNG`

### 3. Redeploy (settings only take effect after a deploy)
Vercel → **Deployments** → open the latest **Production** deployment → **⋯ → Redeploy** → confirm. Wait until it shows **Ready**.

(Or ask Claude to redeploy from the command line.)

### 4. Check it worked
1. **Watch the next payment message:** the Razorpay page should show the new amount.
2. **Or run this in the Supabase SQL editor (read-only):**
   ```sql
   select created_at, amount_paise / 100 as rupees, status
   from public.paid_questions
   order by created_at desc limit 10;
   ```
   New orders show the new price.

## Good to know

- **Orders already in progress keep their old price.** The price is fixed on each order when it is created (at feedback or question time), so nobody is charged a different amount than the link they were sent. Only new orders get the new price.
- **The payment webhook checks the amount per order,** so old and new prices can safely exist at the same time.
- **Temporary test price:** set `100` (₹1), redeploy, test, then set the real price back and redeploy again.
- **Do not change** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET` for a price change.
- **Pricing claims:** "regular price ₹1100" and "2 hours only" must stay true under consumer-protection rules. Update the template text if either changes.
