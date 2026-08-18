/**
 * Returns the greeting for the current time in India, regardless of the
 * timezone used by the server running the application.
 *
 * Morning:   05:00-11:59 IST
 * Afternoon: 12:00-16:59 IST
 * Evening:   17:00-04:59 IST
 */
export function getIstGreeting(now = new Date()) {
  let date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) date = new Date();

  const hourPart = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).find((part) => part.type === 'hour');
  const hour = Number(hourPart?.value);

  if (hour >= 5 && hour < 12) return 'Good Morning';
  if (hour >= 12 && hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Makes the greeting deterministic at the moment a reading is sent. Existing
 * model greetings are replaced so customers never receive two greetings.
 */
export function applyIstGreeting(readingText, { name, now = new Date() } = {}) {
  const source = String(readingText || '').trim();
  if (!source) return source;

  const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';
  const greeting = `${getIstGreeting(now)} ${firstName},`;
  const greetingWords = '(?:good\\s+(?:morning|afternoon|evening)|hi|hello|namaskar|namaste)';
  const expectedName = escapeRegExp(firstName);

  let body = source.replace(
    new RegExp(`^${greetingWords}\\s+(?:${expectedName}|there)(?:\\s*[,!:.\\-]+\\s*|\\s+)`, 'iu'),
    '',
  );

  // If the model used a different one-word name, remove that clearly delimited
  // greeting too. The comma/mark requirement prevents ordinary prose loss.
  if (body === source) {
    body = source.replace(
      new RegExp(`^${greetingWords}\\s+[^,\\s.!?]{1,40}\\s*[,!]\\s*`, 'iu'),
      '',
    );
  }

  // Greetings such as "Namaskar!" may intentionally omit the person's name.
  if (body === source) {
    body = source.replace(
      new RegExp(`^${greetingWords}\\s*[,!:.\\-]+\\s*`, 'iu'),
      '',
    );
  }

  return body ? `${greeting} ${body}` : greeting;
}
