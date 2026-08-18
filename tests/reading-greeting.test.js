import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyIstGreeting, getIstGreeting } from '../lib/readingGreeting.js';
import { buildReadingPrompt } from '../lib/reading.js';

test('IST greeting uses the documented morning, afternoon and evening boundaries', () => {
  assert.equal(getIstGreeting('2026-08-18T00:00:00.000Z'), 'Good Morning'); // 05:30 IST
  assert.equal(getIstGreeting('2026-08-18T06:29:59.000Z'), 'Good Morning'); // 11:59 IST
  assert.equal(getIstGreeting('2026-08-18T06:30:00.000Z'), 'Good Afternoon'); // 12:00 IST
  assert.equal(getIstGreeting('2026-08-18T11:29:59.000Z'), 'Good Afternoon'); // 16:59 IST
  assert.equal(getIstGreeting('2026-08-18T11:30:00.000Z'), 'Good Evening'); // 17:00 IST
  assert.equal(getIstGreeting('2026-08-18T20:00:00.000Z'), 'Good Evening'); // 01:30 IST
});

test('IST greeting replaces model greetings without duplicating them', () => {
  const morning = new Date('2026-08-18T03:30:00.000Z');
  assert.equal(
    applyIstGreeting('Hi Renu, I have good news. ||| Keep applying.', { name: 'Renu Sharma', now: morning }),
    'Good Morning Renu, I have good news. ||| Keep applying.',
  );
  assert.equal(
    applyIstGreeting('Namaskar! Your reading is ready. ||| Thank you.', { name: '', now: morning }),
    'Good Morning there, Your reading is ready. ||| Thank you.',
  );
  assert.equal(
    applyIstGreeting('Hello Priya, This looks positive. ||| Take one step.', { name: 'Asha', now: morning }),
    'Good Morning Asha, This looks positive. ||| Take one step.',
  );
});

test('IST greeting corrects a stale time-of-day at the send boundary', () => {
  const evening = new Date('2026-08-18T13:00:00.000Z');
  assert.equal(
    applyIstGreeting('Good Morning Asha, This looks positive. ||| Take the next step.', { name: 'Asha', now: evening }),
    'Good Evening Asha, This looks positive. ||| Take the next step.',
  );
});

test('reading prompt requires the IST greeting and very simple English', () => {
  const prompt = buildReadingPrompt({
    name: 'Asha Singh',
    question: 'Will I get the job?',
    cards: ['The Star', 'The World', 'Justice'],
    now: new Date('2026-08-18T06:30:00.000Z'),
  });

  assert.match(prompt, /start exactly with "Good Afternoon Asha,"/);
  assert.match(prompt, /very simple, everyday English and short sentences/);
  assert.match(prompt, /No difficult, fancy, formal or literary vocabulary/);
});
