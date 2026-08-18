import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReadingPrompt,
  checkReadingQuality,
  hasOutcomeToneOpening,
  mentionsDrawnCard,
  prepareReadingText,
  readingWordCount,
} from '../lib/reading.js';
import { stripReadingGreeting } from '../lib/readingText.js';

const words = (count) => Array.from({ length: count }, (_, index) => `word${index + 1}`).join(' ');
const tonedWords = (count) => `I am happy to share that ${words(count - 6)}`;

test('reading length is accepted only from 45 through 55 words with an outcome-tone opening', () => {
  assert.equal(checkReadingQuality(tonedWords(44), []).ok, false);
  assert.equal(checkReadingQuality(tonedWords(45), []).ok, true);
  assert.equal(checkReadingQuality(tonedWords(50), []).ok, true);
  assert.equal(checkReadingQuality(tonedWords(55), []).ok, true);
  assert.equal(checkReadingQuality(tonedWords(56), []).ok, false);
  assert.ok(checkReadingQuality(words(55), []).problems.includes('outcome_tone_opening_missing'));
  assert.equal(hasOutcomeToneOpening('I am sorry to tell you that there is a delay.'), true);
  assert.equal(hasOutcomeToneOpening('I want to share honestly that this looks mixed.'), true);
  assert.equal(hasOutcomeToneOpening('I am really happy to share some good news with you. Things look better.'), true);
  assert.equal(hasOutcomeToneOpening('I am really sorry to share some disappointing news with you. There is a delay.'), true);
});

test('old greetings and repeated names are removed before delivery', () => {
  assert.equal(stripReadingGreeting('Good Morning Asha, This looks positive.', { name: 'Asha Singh' }), 'This looks positive.');
  assert.equal(stripReadingGreeting('Hi Renu, There may be a short delay.', { name: 'Renu' }), 'There may be a short delay.');
  assert.equal(stripReadingGreeting('Namaskar! The answer looks mixed.', { name: '' }), 'The answer looks mixed.');
  assert.equal(stripReadingGreeting('Dear, Keep the agreement in writing.', { name: '' }), 'Keep the agreement in writing.');
});

test('preparation flattens old separators and validates after stripping greeting', () => {
  const prepared = prepareReadingText(`Hello Asha, I am happy to share that ${words(44)} ||| ${words(5)}`, { name: 'Asha', cards: [] });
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

test('few-shot prompt requests a balanced 45-55-word answer without a greeting', () => {
  const prompt = buildReadingPrompt({
    name: 'Asha Singh',
    question: 'Will I get the job?',
    cards: ['The Star', 'The World', 'Justice'],
  });
  const examples = prompt.split('=== FEW-SHOT EXAMPLES')[1];
  const exampleBodies = [...examples.matchAll(/\(\d+ words\): "([^"]+)"/g)].map((match) => match[1]);

  assert.match(prompt, /Write 45-55 words TOTAL\. Target 47-49 words and NEVER exceed 55/);
  assert.match(prompt, /not a full detailed life reading, but not vague or useless/);
  assert.match(prompt, /NO GREETING OR NAME/);
  assert.match(prompt, /START WITH THE OUTCOME TONE, NOT A GREETING/);
  assert.match(prompt, /NEVER name a card/);
  assert.doesNotMatch(examples, /\b(?:Hi|Hello|Namaskar|Namaste)\b/);
  assert.equal(exampleBodies.length, 6);
  assert.ok(exampleBodies.every((body) => {
    const count = readingWordCount(body);
    return count >= 45 && count <= 55;
  }));
});
