import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReadingPrompt,
  detectQuestionLanguage,
  checkFreeReadingQuality,
  clientGenderFromQuestion,
  readingLanguageProblems,
  freeReadingWordCount,
  normalizeReading,
  prepareReadingText,
} from '../lib/reading.js';

const CARDS = ['Page of Cups', 'The Moon', 'Two of Cups'];
const QUESTION = 'Main ek ladke ko 2 saal se pasand karti hoon, kya woh bhi mujhe pasand karta hai?';

// A one-card reading in the 3-paragraph shape (theme, card, overall).
const GOOD = [
  'Aapke card mein ek emotional aur sensitive journey nazar aa rahi hai. 💕',
  'Page of Cups dikhata hai ki aapke dil mein is ladke ke liye sachchi feelings bani hui hain. Yeh do saal ka lagaav aapke liye kaafi mayne rakhta hai. Is card mein mutual attraction aur ek achhe connection ki possibility dikhata hai, lekin uske mann ki baat abhi saaf nahi hai.',
  '✨ Overall, yeh mumkin hai ki woh bhi aapko pasand karta ho, lekin yeh pakka nahi kehte. Aage ka rasta aap dono ki sachchi baatcheet par hi depend karega. 💖',
].join('\n\n');

test('a three-paragraph, 55-95 word one-card reading in everyday Hinglish passes', () => {
  const words = freeReadingWordCount(GOOD);
  assert.ok(words >= 55 && words <= 95, `words=${words}`);
  assert.deepEqual(checkFreeReadingQuality(GOOD, CARDS, { question: QUESTION }).problems, []);
});

test('length outside 55-95 words fails', () => {
  const long = GOOD.replace('depend karega.', 'depend karega, aur aap dono ko sach mein ek doosre ki baat dhyaan se sunni chahiye, kyunki khul kar baat karne se hi dil ki baat saamne aati hai, aur isi se rishte ki disha saaf hoti hai.');
  assert.ok(checkFreeReadingQuality(long, CARDS, { question: QUESTION }).problems.some((p) => p.startsWith('too_long_')));
  const short = GOOD.split('\n\n').map((p) => p.split('. ')[0]).join('\n\n');
  assert.ok(checkFreeReadingQuality(short, CARDS, { question: QUESTION }).problems.some((p) => p.startsWith('too_short_')));
});

test('the card paragraph must start with the one drawn card (only the first card is used)', () => {
  const swapped = GOOD.replace('Page of Cups dikhata', 'Two of Cups dikhata');
  assert.ok(checkFreeReadingQuality(swapped, CARDS, { question: QUESTION }).problems.includes('paragraph_2_must_start_with_Page of Cups'));
  assert.ok(checkFreeReadingQuality(GOOD.replace(/\n\n/g, ' '), CARDS, { question: QUESTION }).problems.includes('paragraphs_1_not_3'));
});

test('heavy Hindi words, rude forms and certainty fail', () => {
  const heavy = GOOD.replace('possibility dikhata', 'sambhavna dikhata');
  assert.ok(checkFreeReadingQuality(heavy, CARDS, { question: QUESTION }).problems.includes('heavy_hindi_word_use_everyday_word_sambhavna'));
  const rude = GOOD.replace('depend karega.', 'depend karega, toh baat karo.');
  assert.ok(checkFreeReadingQuality(rude, CARDS, { question: QUESTION }).problems.includes('disrespectful_use_aap_forms'));
  const certain = GOOD.replace('yeh pakka nahi kehte', 'yeh pakka hoga');
  assert.ok(checkFreeReadingQuality(certain, CARDS, { question: QUESTION }).problems.some((p) => p.startsWith('too_certain')));
});

test('an English question must get an English reading', () => {
  const problems = checkFreeReadingQuality(GOOD, CARDS, { question: 'Does he like me back?' }).problems;
  assert.ok(problems.some((p) => p.startsWith('english_question_reply_only_in_english_')));
});

test('a pregnancy reading may talk about a baby', () => {
  const text = GOOD.replace('mutual attraction', 'baby');
  assert.ok(!checkFreeReadingQuality(text, CARDS, { question: 'baby kab hoga?' }).problems.includes('disrespectful_use_aap_forms'));
});

test('paragraph breaks survive normalisation and old separators become breaks', () => {
  assert.equal(normalizeReading('One  two.\n\n\nThree ||| Four'), 'One two.\n\nThree\n\nFour');
  const prepared = prepareReadingText(`Hello Asha, ${GOOD}`, { name: 'Asha', cards: CARDS, question: QUESTION });
  assert.equal(prepared.usable, true);
  assert.doesNotMatch(prepared.text, /Hello/);
});

test('an old one-paragraph stored reading is not usable (it gets regenerated)', () => {
  const old = 'I have good news for you. There is a strong chance you will get this job in the next 2 to 3 months.';
  assert.equal(prepareReadingText(old, { cards: CARDS, question: 'Will I get the job?' }).usable, false);
});

test('prompt carries the three-paragraph contract, the ONE card and the style example', () => {
  const prompt = buildReadingPrompt({ question: QUESTION, concern: 'love', cards: CARDS });
  assert.match(prompt, /exactly 3 paragraphs/);
  assert.match(prompt, /hard limits 55 to 95/);
  assert.match(prompt, /The ONE card drawn: Page of Cups/);
  assert.doesNotMatch(prompt, /The Moon|Two of Cups/);
  assert.match(prompt, /Judgement ek hopeful card hai/);
  assert.match(prompt, /in Hinglish\.$/);
});


test('the reader speaks as a woman and the client gender comes from every question', () => {
  assert.ok(readingLanguageProblems('Ab jo main dekh raha hoon, usme clarity hai.', [], 'Shaadi kab hogi').some((p) => p.startsWith('reader_is_a_woman')));
  assert.deepEqual(readingLanguageProblems('Ab jo main dekh rahi hoon, usme clarity hai.', [], 'Shaadi kab hogi'), []);
  assert.equal(clientGenderFromQuestion('Ladka shadi ke liye dekh kr gya he, reply ha hoga ya na'), 'woman');
  const fem = 'Aap is baat ko lekar soch rahi hain.';
  assert.ok(readingLanguageProblems(fem, [], 'Visa kab milega').some((p) => p.startsWith('assumed_client_is_woman')));
  assert.deepEqual(readingLanguageProblems(fem, [], 'Visa kab milega', 'Visa kab milega? Mere husband ke saath rishta kaisa rahega?'), []);
});

test('no advice and no promotion: the reading only describes and concludes', () => {
  const promo = GOOD.replace('pakka nahi kehte.', 'pakka nahi kehte. Isliye kisi experienced jyotish se kundli dikhana bhi acchi idea hogi.');
  assert.ok(checkFreeReadingQuality(promo, CARDS, { question: QUESTION }).problems.some((p) => p.startsWith('promotion_remove_it_')));
  const has = (text, q) => readingLanguageProblems(text, [], q).some((p) => p.startsWith('advice_remove_it_'));
  assert.ok(has('Aap usse khul kar baat kijiye.', QUESTION));
  assert.ok(has('Aapko thoda sabr rakhna chahiye.', QUESTION));
  assert.ok(has('Seedhi baat karna best rahega.', QUESTION));
  assert.ok(has('आप उनसे बात कीजिए।', 'क्या वह मुझे पसंद करता है?'));
  assert.ok(has('The chance is real. Try to talk to him openly.', 'Does he like me?'));
  assert.ok(has('You should give it some time.', 'Does he like me?'));
  assert.deepEqual(readingLanguageProblems('Aage ka rasta aap dono ki khuli baatcheet par depend karega.', [], QUESTION), []);
  assert.deepEqual(readingLanguageProblems('The answer is crystal clear in the cards. Trust between you is growing.', [], 'Does he like me?'), []);
});

test('misspelled Hinglish is Hinglish, real English stays English', () => {
  for (const q of ['Mam muje kush asa btao ki voo bapis aa jya', 'Job kb tk lagega', 'Career ke bare me', 'Parlour chal nhi rha h', 'Kob tak wo ayenge dost milne']) {
    assert.equal(detectQuestionLanguage(q), 'hinglish', q);
  }
  for (const q of ['Will my boyfriend come back and marry me?', 'What should I do to make things better', 'Career growth', 'My job status', 'Healthy pregnancy successful pregnancy']) {
    assert.equal(detectQuestionLanguage(q), 'english', q);
  }
  assert.equal(detectQuestionLanguage('मेरी शादी कब होगी'), 'hindi');
});

test('a Hinglish question may not get an English reply', () => {
  const english = 'The cards show that he may return in the next few months, and your family will support you.';
  assert.ok(readingLanguageProblems(english, [], 'Mam muje kush asa btao ki voo bapis aa jya').includes('hinglish_question_reply_in_hinglish_not_english'));
});

test('an English answer may not slip in Hinglish words', () => {
  assert.ok(readingLanguageProblems('It will depend on your own koshish.', [], 'Will I get a job abroad?').length > 0);
  assert.deepEqual(readingLanguageProblems('It will depend on your effort and timing.', [], 'Will I get a job abroad?'), []);
});
