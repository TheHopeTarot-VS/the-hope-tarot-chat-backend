/**
 * Phone normalisation — shared by duplicate detection and WhatsApp delivery.
 *
 * Numbers reach us in several shapes for the SAME person:
 *   '7017647487'  '+917017647487'  '917017647487'  '+91 70176 47487'
 * Comparing the raw strings therefore misses duplicates, which is how one
 * number ended up with 8 free-question submissions.
 */

/** Digits only, e.g. '+91 70176 47487' → '917017647487'. */
export function digitsOnly(phone) {
  return String(phone || '').replace(/\D/g, '');
}

/**
 * The last 10 digits — the stable identity of an Indian mobile number,
 * independent of country-code prefix. Returns '' when there aren't 10 digits.
 */
export function last10(phone) {
  const d = digitsOnly(phone);
  return d.length >= 10 ? d.slice(-10) : '';
}

/**
 * Canonical dialling form: '91' + the 10-digit subscriber number.
 * Falls back to the raw digits when the input isn't a 10-digit-style number.
 */
export function normalizePhone(phone) {
  const d = digitsOnly(phone);
  if (!d) return '';
  const tail = last10(d);
  return tail ? `91${tail}` : d;
}

/** Masks a number for logs — keeps only the last 4 digits. Never log the full number. */
export function maskPhone(phone) {
  const d = digitsOnly(phone);
  return d ? `***${d.slice(-4)}` : 'none';
}
