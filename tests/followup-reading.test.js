import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFollowUpQuality, splitParagraphs, buildFollowUpPromptParts } from '../lib/followupReading.js';

const GOOD = [
  'Aapki pichli reading mein shaadi ke yog agle 6 se 8 mahine mein dikh rahe the, aur yeh disha abhi bhi bani hui hai. Aaj ki reading batati hai ki jo insaan aayega, woh soch-samajh kar faisla lene wala aur rishton ko gambhirta se lene wala hoga.',
  'Woh shaant swabhav ka hoga, zyada dikhawa nahi karega, lekin apni baat ka pakka hoga. Aap dono ki mulakat kisi jaan-pehchaan wale ya parivaar ke zariye hone ki sambhavna zyada hai, aur pehli baaton mein hi apnapan mehsoos hoga.',
  'Abhi ke liye, jab ghar mein koi rishta ya milne ka sujhav aaye, to use jaldi mana mat kijiye aur ek baar khule mann se baat kijiye. Apni pasand saaf rakhiye. Aapka dhairya hi aapko sahi insaan tak le jayega.',
];

test('three good paragraphs pass', () => {
  const q = checkFollowUpQuality(GOOD, ['The Lovers', 'King of Cups', 'Ten of Cups'], []);
  assert.deepEqual(q.problems, []);
});

test('wrong paragraph count, card names and copied sentences fail', () => {
  assert.ok(checkFollowUpQuality(GOOD.slice(0, 2), [], []).problems.includes('paragraphs_2'));
  const withCard = [...GOOD];
  withCard[1] = `${withCard[1]} The Lovers shows this clearly.`;
  assert.ok(checkFollowUpQuality(withCard, ['The Lovers'], []).problems.includes('card_name_mentioned'));
  assert.ok(checkFollowUpQuality(GOOD, [], [GOOD[2]]).problems.includes('repeats_earlier_answer'));
});

test('labels and word-count trailers are stripped when splitting', () => {
  const raw = `Paragraph 1: ${GOOD[0]}\n\nParagraph 2: ${GOOD[1]}\n\n${GOOD[2]} (Word count: 130)`;
  assert.deepEqual(splitParagraphs(raw), GOOD);
});

test('prompt carries the earlier reading and asks for three paragraphs', () => {
  const { cached, variable } = buildFollowUpPromptParts({
    question: 'Meri shaadi kis tarah ke insaan se hogi?',
    originalQuestion: 'Meri shaadi kab hogi?',
    originalReading: 'Shaadi 6 se 8 mahine mein.',
  });
  assert.match(cached, /EXACTLY three paragraphs/);
  assert.match(cached, /Hinglish/);
  assert.match(variable, /Shaadi 6 se 8 mahine mein/);
});
