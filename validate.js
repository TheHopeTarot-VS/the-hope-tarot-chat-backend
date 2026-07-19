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

  return {
    ok: true,
    value: {
      sessionId,
      message,
      history,
      consent: body.consent === true,
      visitCount,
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

  return { ok: true, value: { sessionId, event } };
}
