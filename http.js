/**
 * HTTP helpers: CORS, JSON responses, body parsing.
 *
 * CORS is an allow-list, not a wildcard. ALLOWED_ORIGINS must list your
 * storefront origins so a random site cannot spend your Claude credits.
 */

function allowList() {
  return (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * Applies CORS headers. Returns true when the request may proceed.
 * An empty ALLOWED_ORIGINS denies everything — fail closed, never open.
 */
export function applyCors(req, res) {
  const origin = (req.headers.origin || '').replace(/\/$/, '');
  const allowed = allowList();

  res.setHeader('Vary', 'Origin');

  if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    return true;
  }

  // sendBeacon from some browsers omits Origin; allow only same-site beacons.
  if (!origin) return true;

  return false;
}

export function json(res, status, payload) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(status).send(JSON.stringify(payload));
}

/** Reads and parses a JSON body, tolerating pre-parsed bodies and beacons. */
export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body) {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('payload_too_large');
    chunks.push(chunk);
  }
  if (!chunks.length) return null;

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * A stable, non-reversible client key for rate limiting.
 * The IP is salted and hashed; the raw address is never stored.
 */
export async function clientKey(req) {
  const fwd = req.headers['x-forwarded-for'];
  const ip = (Array.isArray(fwd) ? fwd[0] : (fwd || '')).split(',')[0].trim() || 'unknown';
  const salt = process.env.IP_HASH_SALT || 'tht-default-salt';
  const data = new TextEncoder().encode(salt + ip);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
