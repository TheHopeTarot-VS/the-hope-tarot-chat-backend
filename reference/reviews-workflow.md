# Reading → Review-Images Workflow

**Status: BUILT, NOT LIVE.** The feature is a no-op until `AISENSY_CAMPAIGN_NAME_REVIEWS`
is set. To go live: set `AISENSY_CAMPAIGN_NAME_REVIEWS=review_image_v1`, redeploy,
then send one controlled test before enabling for all leads.

## Goal
Right after a customer receives their tarot reading, send **3 social-proof review
images** matched to the concern they asked about. Images arrive as **native
WhatsApp image messages** (not a URL as text), sent consecutively after the reading.

## How "image, not URL" works
`review_image_v1` is an **image-header** template. The backend passes the image as
`media: { url, filename }` (the header) and `params: []` (no body variables). AiSensy
fetches the URL and delivers it as the message's image; the recipient sees the
**image**, never the link. The one-line template body is the only text.

## Consecutive send sequence (per customer)

```
[ reading_ready_v11 ]  →  [ review image 1 ]  →  [ review image 2 ]  →  [ review image 3 ]
      the reading            ~0.8s later            ~0.8s later            ~0.8s later
```

All four are sent in the **same dispatch run**, in order, ~800 ms apart, so the
reading lands first and the three images follow immediately.

## Full flow

```mermaid
flowchart TD
    A[Lead due: reading_status=pending] --> B[Dispatcher claims lead\npending → sending]
    B --> C{Reading text usable?\nstored or regenerate on Haiku}
    C -->|no| B
    C -->|yes| D[sendReadingTemplate\nreading_ready_v11\n name, question, cards, reading, horoscope ]
    D --> E{AiSensy accepted?}
    E -->|no| F[reading_status=failed/pending\nretry later]
    E -->|yes| G[reading_status=sent\nevent: whatsapp_reading_delivered]
    G --> H{AISENSY_CAMPAIGN_NAME_REVIEWS set?\nAND reviews_sent flag not set?}
    H -->|no| Z[done - reading only]
    H -->|yes| I[reviewBucket concern + question]
    I --> J[pick 3 random image URLs from bucket]
    J --> K[send review_image_v1\nmedia=image url, params=empty\nimage 1]
    K --> L[wait ~800ms]
    L --> M[image 2]
    M --> N[wait ~800ms]
    N --> O[image 3]
    O --> P[set star_matches.reviews_sent = true\nprevents repeats]
    P --> Z2[done - reading + 3 images]
```

## Concern → bucket mapping (`reviewBucket`)
Checked most-specific first:

| Bucket | Triggers (English + Hinglish/Hindi) |
|---|---|
| **pregnancy** | pregnancy, conceive, garbh, baby, bacha, childbirth, ivf, santaan, aulad, … |
| **love** | love, marriage, shaadi, rishta, husband, wife, breakup, divorce, pyaar, … |
| **career** | career, job, naukri, business, money, paisa, debt, karza, study, visa, … |
| **general** | anything else (fallback) |

Source of concern text: `lead.star_matches.selected_concern` + the customer's question.

## Guarantees / safety
- **Best-effort:** review sending never throws; a failed image can never disturb the
  already-delivered reading.
- **Once per lead:** `star_matches.reviews_sent` is set after a successful batch, so a
  re-dispatch never re-sends the images.
- **Only after a delivered reading:** reviews fire only when the reading send returned OK.
- **Two entry points, identical behavior:** the scheduled dispatcher
  (`lib/dispatchReadings.js`, after `READING_SENT`) and the instant path
  (`api/chat.js`, after `INSTANT_SEND ok`).

## Go-live checklist (when ready)
1. Confirm `review_image_v1` is an **image-header** template, **Approved**, with a
   **per-send** image URL (dynamic header) and **no body variables**.
2. Confirm AiSensy's media field is `media: { url, filename }` (the one assumption in
   `lib/aisensy.js`). If AiSensy names it differently, adjust that one line.
3. Set `AISENSY_CAMPAIGN_NAME_REVIEWS=review_image_v1` in Vercel + redeploy.
4. Trigger one reading to a test number; confirm the reading + 3 images arrive as
   images (watch `[reviews] bucket=… sent=3/3` in logs). Only then leave it on.
5. Watch WhatsApp quality rating + AiSensy wallet — this is 3 extra messages/lead.

## Files
- `lib/reviewImages.js` — buckets, `reviewBucket`, `pickReviewImages`, `sendReviewImages`.
- `lib/aisensy.js` — `sendWhatsAppTemplate` `media` header support.
- `lib/dispatchReadings.js` — calls `sendReviewImages` after `READING_SENT`.
- `api/chat.js` — calls `sendReviewImages` after instant `INSTANT_SEND`.
