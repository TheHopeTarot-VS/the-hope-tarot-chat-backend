/**
 * Input validation. Everything crossing the wire is checked here before it
 * reaches Claude or the database.
 */

export const LIMITS = {
  message: 1000,
  sessionId: 64,
  historyTurns: 40,
  historyItem: 4000,
  sourcePage: 300,
  campaignValue: 100,
};

const SESSION_RE = /^[a-zA-Z0-9-]{8,64}$/;

export function validateChatPayload(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Malformed request.' };

  const sessionId = String(body.sessionId || '');
  if (!SESSION_RE.test(sessionId)) return { ok: false, error: 'Invalid session.' };

  const message = String(body.message || '').trim();
  if (!message) return { ok: false, error: 'Message cannot be empty.' };
  if (message.length > LIMITS.message) return { ok: false, error: 'Message is too long.' };

  const rawHistory = Array.isArray(body.history) ? body.history : [];
  const history = rawHistory
    .slice(-LIMITS.historyTurns)
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, LIMITS.historyItem) }));

  const ctx = (body.context && typeof body.context === 'object') ? body.context : {};
  const campaign = (ctx.campaign && typeof ctx.campaign === 'object') ? ctx.campaign : {};

  const visitCount = Number.isFinite(body.visitCount)
    ? Math.max(1, Math.min(999, Math.trunc(body.visitCount)))
    : 1;

  const rawPhone = body.phone || body.contactPhone || body.contact_phone || (body.contact && body.contact.phone) || (ctx && ctx.phone) || '';
  const phone = String(rawPhone || '').trim().slice(0, 32);

  const rawEmail = body.email || body.contactEmail || body.contact_email || (body.contact && body.contact.email) || (ctx && ctx.email) || '';
  const email = String(rawEmail || '').trim().slice(0, 254);

  const rawName = body.name || body.contactName || body.contact_name || (body.contact && body.contact.name) || (ctx && ctx.name) || '';
  const name = String(rawName || '').trim().slice(0, 80);

  const rawDob = body.dob || body.contactDob || body.contact_dob || (body.contact && body.contact.dob) || '';
  const dob = String(rawDob || '').trim().slice(0, 30);

  const rawPob = body.pob || body.place_of_birth || (body.contact && body.contact.place_of_birth) || '';
  const pob = String(rawPob || '').trim().slice(0, 100);

  const rawTob = body.tob || body.time_of_birth || (body.contact && body.contact.time_of_birth) || '';
  const tob = String(rawTob || '').trim().slice(0, 50);

  const rawQuestion = body.question || body.user_question || '';
  const question = String(rawQuestion || '').trim().slice(0, 1000);

  return {
    ok: true,
    value: {
      sessionId,
      message,
      history,
      consent: body.consent === true || Boolean(phone || email || name || dob),
      visitCount,
      phone: phone || null,
      email: email || null,
      name: name || null,
      dob: dob || null,
      pob: pob || null,
      tob: tob || null,
      question: question || null,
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

  const rawPhone = body.phone || body.contactPhone || body.contact_phone || (body.contact && body.contact.phone) || '';
  const phone = String(rawPhone || '').trim().slice(0, 32);

  return { ok: true, value: { sessionId, event, phone: phone || null } };
}
