import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReadingPrompt,
  checkReadingQuality,
  mentionsDrawnCard,
  prepareReadingText,
  readingWordCount,
} from '../lib/reading.js';
import { stripReadingGreeting } from '../lib/readingText.js';

const words = (count) => Array.from({ length: count }, (_, index) => `word${index + 1}`).join(' ');

test('v5 reading length is accepted only from 45 through 65 words', () => {
  assert.equal(checkReadingQuality(words(44), []).ok, false);
  assert.equal(checkReadingQuality(words(45), []).ok, true);
  assert.equal(checkReadingQuality(words(55), []).ok, true);
  assert.equal(checkReadingQuality(words(65), []).ok, true);
  assert.equal(checkReadingQuality(words(66), []).ok, false);
});

test('old greetings and repeated names are removed before delivery', () => {
  assert.equal(stripReadingGreeting('Good Morning Asha, This looks positive.', { name: 'Asha Singh' }), 'This looks positive.');
  assert.equal(stripReadingGreeting('Hi Renu, There may be a short delay.', { name: 'Renu' }), 'There may be a short delay.');
  assert.equal(stripReadingGreeting('Namaskar! The answer looks mixed.', { name: '' }), 'The answer looks mixed.');
  assert.equal(stripReadingGreeting('Dear, Keep the agreement in writing.', { name: '' }), 'Keep the agreement in writing.');
});

test('preparation flattens old separators and validates after stripping greeting', () => {
  const prepared = prepareReadingText(`Hello Asha, ${words(50)} ||| ${words(5)}`, { name: 'Asha', cards: [] });
  assert.equal(prepared.usable, true);
  assert.equal(readingWordCount(prepared.text), 55);
  assert.doesNotMatch(prepared.text, /Hello|\|\|\|/);
});

test('drawn card names and direct card explanations fail validation', () => {
  const base = words(52);
  assert.equal(mentionsDrawnCard(`${base} The Star`, ['The Star']), true);
  assert.ok(checkReadingQuality(`${base} The Star`, ['The Star']).problems.includes('card_name_mentioned'));
  assert.ok(checkReadingQuality(`${base} This card represents delay.`, []).problems.includes('card_discussion'));
});

test('few-shot prompt requests a balanced 55-word answer without a greeting', () => {
  const prompt = buildReadingPrompt({
    name: 'Asha Singh',
    question: 'Will I get the job?',
    cards: ['The Star', 'The World', 'Justice'],
  });
  const examples = prompt.split('=== FEW-SHOT EXAMPLES')[1];

  assert.match(prompt, /Write 45-65 words TOTAL\. Aim for about 55 words/);
  assert.match(prompt, /not a full detailed life reading, but not vague or useless/);
  assert.match(prompt, /NO GREETING OR NAME/);
  assert.match(prompt, /NEVER name a card/);
  assert.doesNotMatch(examples, /\b(?:Hi|Hello|Namaskar|Namaste)\b/);
});
