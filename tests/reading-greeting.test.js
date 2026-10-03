import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReadingPrompt,
  checkReadingQuality,
  hasDisclosureBoundary,
  hasOutcomeToneOpening,
  hasUsefulReadingSignal,
  mentionsDrawnCard,
  prepareReadingText,
  readingWordCount,
} from '../lib/reading.js';
import { stripReadingGreeting } from '../lib/readingText.js';

const words = (count) => Array.from({ length: count }, (_, index) => `word${index + 1}`).join(' ');
const boundedWords = (count) => `I am happy to share that progress looks possible but one condition remains unclear for now ${words(count - 16)}`;

test('reading length is accepted only from 40 through 60 words with useful direction and a boundary', () => {
  assert.equal(checkReadingQuality(boundedWords(39), []).ok, false);
  assert.equal(checkReadingQuality(boundedWords(40), []).ok, true);
  assert.equal(checkReadingQuality(boundedWords(50), []).ok, true);
  assert.equal(checkReadingQuality(boundedWords(55), []).ok, true);
  assert.equal(checkReadingQuality(boundedWords(60), []).ok, true);
  assert.equal(checkReadingQuality(boundedWords(61), []).ok, false);
  assert.ok(checkReadingQuality(words(55), []).problems.includes('outcome_tone_opening_missing'));
  assert.equal(hasDisclosureBoundary('The outcome remains unclear for now.'), true);
  assert.equal(hasUsefulReadingSignal('There is possible progress after a delay.'), true);
  assert.equal(hasDisclosureBoundary('Abhi final result clear nahi hai.'), true);
  assert.equal(hasUsefulReadingSignal('Rishte mein sudhar ke saath thodi rukawat hai.'), true);
  assert.equal(hasDisclosureBoundary('अभी परिणाम पूरी तरह स्पष्ट नहीं है।'), true);
  assert.equal(hasUsefulReadingSignal('रिश्ते में सुधार के साथ कुछ देरी है।'), true);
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
  const prepared = prepareReadingText(`Hello Asha, ${boundedWords(50)} ||| ${words(5)}`, { name: 'Asha', cards: [] });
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

test('prompt asks for one committed probable direction, no greeting, no card names', () => {
  const prompt = buildReadingPrompt({
    name: 'Asha Singh',
    question: 'Will I get the job?',
    cards: ['The Star', 'The World', 'Justice'],
  });
  const examples = prompt.split('=== EXAMPLES')[1];
  const exampleBodies = [...examples.matchAll(/\(\d+ words\): "([^"]+)"/g)].map((match) => match[1]);

  assert.match(prompt, /Target 46-50, never exceed 60/);
  assert.match(prompt, /GIVE ONE CLEAR PROBABLE DIRECTION/);
  assert.match(prompt, /NEVER REVERSE OR CONTRADICT/);
  assert.match(prompt, /exact first letter, initial, name, date, place, appearance or identity/);
  assert.match(prompt, /no greeting, no name/i);
  assert.match(prompt, /START WITH THE OUTCOME TONE/);
  assert.match(prompt, /NEVER name a card/);
  assert.doesNotMatch(examples, /\b(?:Hi|Hello|Namaskar|Namaste)\b/);
  assert.equal(exampleBodies.length, 3);
  assert.ok(exampleBodies.every((body) => {
    const count = readingWordCount(body);
    return count >= 40 && count <= 60;
  }));
});

test('quality gate rejects complete certainty, exact initials, exact dates and sales bait', () => {
  const base = boundedWords(45);
  assert.ok(checkReadingQuality(`${base} definitely`, []).problems.includes('hard_certainty'));
  assert.ok(checkReadingQuality(`${base} The initial will be 'S'.`, []).problems.includes('exact_initial_or_letter'));
  assert.ok(checkReadingQuality(`${base} This happens in August.`, []).problems.includes('exact_timing'));
  assert.ok(checkReadingQuality(`${base} A paid reading will reveal it.`, []).problems.includes('sales_or_withholding_language'));
});
