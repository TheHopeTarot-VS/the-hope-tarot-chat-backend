/**
 * Removes a greeting or direct name address from the start of a reading.
 *
 * This is applied both after generation and immediately before the template is
 * sent. The second pass also cleans readings that were generated and queued by
 * an older deployment, before the template itself owned the greeting.
 */
export function stripReadingGreeting(readingText, { name } = {}) {
  const source = String(readingText || '').trim();
  if (!source) return source;

  const firstName = String(name || '').trim().split(/\s+/)[0];
  const escapedName = firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const knownNames = [escapedName, 'dear', 'there'].filter(Boolean).join('|');
  const greetingWords = '(?:good\\s+(?:morning|afternoon|evening|night)|hi|hello|namaskar|namaste)';

  let body = source;
  if (knownNames) {
    body = body.replace(
      new RegExp(`^${greetingWords}\\s+(?:${knownNames})(?:\\s*[,!:.\\-]+\\s*|\\s+)`, 'iu'),
      '',
    );
  }

  // Also remove an invented one-word name when the model did not use the
  // captured name. The punctuation requirement protects ordinary prose.
  if (body === source) {
    body = source.replace(
      new RegExp(`^${greetingWords}\\s+[^,\\s.!?]{1,40}\\s*[,!]\\s*`, 'iu'),
      '',
    );
  }

  if (body === source) {
    body = source.replace(
      new RegExp(`^${greetingWords}\\s*[,!:.\\-]+\\s*`, 'iu'),
      '',
    );
  }

  // The old prompt sometimes started with just "Renu,". The v5 template now
  // owns the name, so remove this direct address as well.
  if (body === source && knownNames) {
    body = source.replace(
      new RegExp(`^(?:${knownNames})\\s*[,!:.\\-]+\\s*`, 'iu'),
      '',
    );
  }

  return body.trim();
}
