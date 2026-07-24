# Cart Permalinks — Setup Guide

Your tier "Book Now" buttons use Shopify Cart Permalinks. The tier card is
custom-designed marketing UI; the actual checkout is native Shopify.

## Step 1 — Create the session products in Shopify

For each service, create one product with each tier as a variant.

**Example product: "Tarot Reading"**

| Variant     | Price   |
|-------------|---------|
| Quick       | ₹ 4,500 |
| Regular     | ₹ 6,500 |
| Deep Dive   | ₹ 9,500 |
| Urgent      | ₹ 8,500 |

Product settings:
- **Track quantity**: OFF (unless you cap sessions per day)
- **This product requires shipping**: OFF (digital service)
- **Charge tax**: match your GST setup

Repeat per service — Face Reading, Crystal Healing, Reiki all get their own
product with tier variants.

## Step 2 — Find each variant's ID

In Shopify Admin:

1. **Products** → open the product
2. Scroll to **Variants** → click the variant name
3. Look at the URL: `.../variants/45123456789` — the number at the end is
   your variant ID.

Alternative: on the product page, right-click a variant and copy the URL.

## Step 3 — Build the Cart Permalink

Basic format:

    /cart/{variant_id}:{quantity}

For a single Regular Session tier:

    /cart/45123456789:1

Paste that into the tier's **Button link** field in the Theme Editor.

## Optional URL extras

**Auto-apply a discount:**

    /cart/45123456789:1?discount=FIRSTREADING

**Attach a note (e.g. preferred time — collected on the cart page):**

    /cart/45123456789:1?attributes[Preferred%20Time]=Morning

**Add multiple items to the same cart:**

    /cart/45123456789:1,45987654321:1

**Skip the cart page and go straight to checkout:**

    /cart/45123456789:1?checkout

Full reference: <https://help.shopify.com/en/manual/products/details/checkout-permalinks>

## Payments (Razorpay)

Razorpay is available as a payment gateway in Shopify India:

**Settings → Payments → Add payment method → search "Razorpay"** → connect.

Once connected, checkout automatically offers Razorpay's payment methods
(UPI, cards, wallets, net banking). You don't need to touch the tier code
for this — the tier link takes the visitor to Shopify checkout, and Shopify
routes payment through Razorpay.

## Collecting a preferred session time

Shopify doesn't natively include a date/time picker in checkout. Two options:

1. **Cart-page property** — pass a URL attribute like
   `?attributes[Preferred%20Time]=Morning`, but this only works if you set
   a value up front. Doesn't help if you want the visitor to *choose*.
2. **Cart page date picker** — install a free app like *Zapiet Store Pickup*
   or a lightweight scheduling app that adds a date field on the cart page.
   Choice appears in the order details.

For low volume, just handle scheduling over WhatsApp after the order comes
through — the visitor's phone number is captured at checkout and you can
follow up to lock a time.

## Testing your links

Before going live, on a test browser:

1. Click a "Book Now" button → confirm it lands on `/cart` with the correct
   variant and price.
2. Complete checkout with a test Razorpay key or a real ₹1 charge.
3. Confirm the order appears in **Orders** with the correct variant,
   customer details, and any URL attributes attached as a note.
