/**
 * Input validation. Everything crossing the wire is checked here before it
 * reaches Claude or the database.
 *
 * v2: `message` is now optional for form submissions. When not provided,
 *     a structured message is auto-generated from the form fields.
 *     Cards are now parsed from the payload.
 */

export const LIMITS = {
  message: 2000,
  sessionId: 80,
  historyTurns: 40,
  historyItem: 4000,
  sourcePage: 300,
  campaignValue: 100,
};

const SESSION_RE = /^[a-zA-Z0-9_-]{6,80}$/;

export function validateChatPayload(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Malformed request.' };

  const sessionId = String(body.sessionId || '');
  if (!SESSION_RE.test(sessionId)) return { ok: false, error: 'Invalid session.' };

  // ── Extract user fields ──────────────────────────────────────────────────
  const rawName = body.name || body.contactName || body.contact_name || '';
  const name = String(rawName || '').trim().slice(0, 80) || null;

  const rawPhone = body.phone || body.contactPhone || body.contact_phone || '';
  const phone = String(rawPhone || '').trim().slice(0, 32) || null;

  const rawEmail = body.email || body.contactEmail || body.contact_email || '';
  const email = String(rawEmail || '').trim().slice(0, 254) || null;

  const rawDob = body.dob || body.contactDob || body.contact_dob || '';
  const dob = String(rawDob || '').trim().slice(0, 30) || null;

  const rawPob = body.pob || body.place_of_birth || body.current_place || body.current_city || body.currently_living_in || '';
  const pob = String(rawPob || '').trim().slice(0, 100) || null;

  const rawTob = body.tob || body.time_of_birth || '';
  const tob = String(rawTob || '').trim().slice(0, 50) || null;

  const rawQuestion = body.question || body.user_question || '';
  const question = String(rawQuestion || '').trim().slice(0, 1000) || null;

  const rawConcern = body.concern || '';
  const concern = String(rawConcern || '').trim().slice(0, 60) || null;

  // ── Cards (array of {n, i} or {name, image} objects) ─────────────────────
  const rawCards = Array.isArray(body.cards) ? body.cards : [];
  const cards = rawCards.slice(0, 3).map((c) => {
    if (typeof c === 'string') return c;
    return c.n || c.name || String(c);
  });
  const cardSummary = body.cardSummary
    ? String(body.cardSummary).trim().slice(0, 500)
    : null;

  // ── Message: optional for form submissions, auto-generated if absent ─────
  let message = String(body.message || '').trim();

  if (!message && (name || phone || question)) {
    // Auto-generate a structured message from form fields
    const lines = ['Free Question Lead Submission:'];
    lines.push('• Name: ' + (name || 'Not provided'));
    lines.push('• Date of Birth: ' + (dob || 'Not provided'));
    lines.push('• CITY: ' + (pob || 'Not provided'));
    lines.push('• Time of Birth: ' + (tob || 'Not provided'));
    lines.push('• Phone / WhatsApp: ' + (phone || 'Not provided'));
    lines.push('• Question: ' + (question || 'General reading'));
    if (concern) lines.push('• Concern: ' + concern);
    if (cardSummary) {
      lines.push('• Drawn Cards: ' + cardSummary);
    } else if (cards.length > 0) {
      lines.push('• Drawn Cards: ' + cards.map((c, i) => (i + 1) + '. ' + c).join(', '));
    }
    message = lines.join('\n');
  }

  if (!message) return { ok: false, error: 'Message cannot be empty.' };
  if (message.length > LIMITS.message) {
    message = message.slice(0, LIMITS.message);
  }

  // ── History ──────────────────────────────────────────────────────────────
  const rawHistory = Array.isArray(body.history) ? body.history : [];
  const history = rawHistory
    .slice(-LIMITS.historyTurns)
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, LIMITS.historyItem) }));

  // ── Context ──────────────────────────────────────────────────────────────
  const ctx = (body.context && typeof body.context === 'object') ? body.context : {};
  const campaign = (ctx.campaign && typeof ctx.campaign === 'object') ? ctx.campaign : {};

  const visitCount = Number.isFinite(body.visitCount)
    ? Math.max(1, Math.min(999, Math.trunc(body.visitCount)))
    : 1;

  // The queue number the web thank-you screen showed the visitor, echoed back so
  // the WhatsApp thank-you (thank_you_reply_v1) can display the SAME number.
  const queueNumber = Number.isFinite(body.queueNumber)
    ? Math.max(1, Math.min(9999, Math.trunc(body.queueNumber)))
    : null;

  return {
    ok: true,
    value: {
      sessionId,
      message,
      history,
      consent: body.consent === true || Boolean(phone || email || name || dob),
      visitCount,
      queueNumber,
      phone,
      email,
      name,
      dob,
      pob,
      tob,
      question,
      concern,
      cards,
      cardSummary,
      context: {
        sourcePage: String(ctx.sourcePage || '').slice(0, LIMITS.sourcePage),
        pageType: String(ctx.pageType || '').slice(0, 60),
        referrer: String(ctx.referrer || '').slice(0, 120),
        utmSource: String(campaign.utm_source || '').slice(0, LIMITS.campaignValue),
        utmMedium: String(campaign.utm_medium || '').slice(0, LIMITS.campaignValue),
        utmCampaign: String(campaign.utm_campaign || '').slice(0, LIMITS.campaignValue),
      },
    },
  };
}

export function validateEventPayload(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Malformed request.' };

  const sessionId = String(body.sessionId || '');
  if (!SESSION_RE.test(sessionId)) return { ok: false, error: 'Invalid session.' };

  const event = String(body.event || '');
  if (!/^[a-z_]{3,40}$/.test(event)) return { ok: false, error: 'Invalid event.' };

  const rawPhone = body.phone || body.contactPhone || body.contact_phone || '';
  const phone = String(rawPhone || '').trim().slice(0, 32);

  return { ok: true, value: { sessionId, event, phone: phone || null } };
}
