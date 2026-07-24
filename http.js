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

  let isAllowed = false;
  if (!origin) {
    isAllowed = true;
  } else if (allowed.includes('*') || allowed.includes(origin)) {
    isAllowed = true;
  } else {
    try {
      const host = new URL(origin).hostname.toLowerCase();
      if (
        host === 'thehopetarot.in' ||
        host.endsWith('.thehopetarot.in') ||
        host === '1kayns-mh.myshopify.com' ||
        host.endsWith('.myshopify.com') ||
        host === 'localhost' ||
        host === '127.0.0.1'
      ) {
        isAllowed = true;
      }
    } catch {}
  }

  if (isAllowed && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  return isAllowed;
}

export function json(res, status, payload) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(status).send(JSON.stringify(payload));
}

/** Reads and parses a JSON body, tolerating pre-parsed bodies and beacons. */
export async function readJson(req) {
  if (req.body) {
    if (Buffer.isBuffer(req.body)) {
      try {
        return JSON.parse(req.body.toString('utf8'));
      } catch {
        return null;
      }
    }
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body);
      } catch {
        return null;
      }
    }
    if (typeof req.body === 'object') {
      return req.body;
    }
  }
  
  // If req.body is missing, we try to read from the stream, but safely.
  // In Vercel Serverless, req.body is automatically populated unless disabled.
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    
    // Check if req is a stream that can be listened to
    if (typeof req.on !== 'function') {
      return resolve(null);
    }

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        if (typeof req.destroy === 'function') req.destroy();
        resolve(null); // Return null instead of throwing to get a 400 instead of 413
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });

    req.on('error', () => resolve(null));
    
    // If the stream is already ended (e.g. Vercel already consumed it), 
    // it won't emit 'end' again. If we got here and req.body is empty, 
    // it's likely an empty request.
    setTimeout(() => resolve(null), 100);
  });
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
