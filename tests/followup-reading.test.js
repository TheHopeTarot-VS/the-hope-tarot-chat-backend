import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFollowUpQuality, splitParagraphs, buildFollowUpPromptParts } from '../lib/followupReading.js';

const CARDS = ['The Lovers', 'King of Cups', 'Ten of Cups'];
const GOOD = [
  'Aapka sawaal main samajh sakti hoon. 💕 Shaadi ka intezaar aapke mann mein kaafi samay se hai.',
  '*The Lovers (Past):* Yeh card dikhata hai ki pehle rishton ko lekar aapke saamne kuch bade decisions aaye the. Isi wajah se baat aage nahi badh paayi.',
  '*King of Cups (Present):* Yeh card ek shaant aur samajhdar insaan dikhata hai. Aapke aas paas family ke zariye aisa rishta aane ka chance ban raha hai.',
  '*Ten of Cups (Future):* Yeh card ghar ki khushi dikhata hai. Agle 6 se 8 mahine mein rishta pakka hone ka achha chance dikh raha hai.',
  '✨ *Overall Reading:* Aapki shaadi shaant swabhav wale insaan se hone ka chance zyada hai, aur yeh rishta family ke zariye aata dikh raha hai. Exact date confirm nahi ki ja sakti.',
  '💖 Main dil se wish karti hoon ki aapko sukoon bhara rishta mile.',
];

test('six good parts pass', () => {
  assert.deepEqual(checkFollowUpQuality(GOOD, CARDS, []).problems, []);
});

test('wrong part count, wrong card label and copied sentences fail', () => {
  assert.ok(checkFollowUpQuality(GOOD.slice(0, 2), [], []).problems.includes('paragraphs_2'));
  const swapped = [GOOD[0], GOOD[2], GOOD[1], ...GOOD.slice(3)];
  assert.ok(checkFollowUpQuality(swapped, CARDS, []).problems.some((p) => p.startsWith('part_2_must_start_with')));
  assert.ok(checkFollowUpQuality(GOOD, [], [GOOD[4]]).problems.includes('repeats_earlier_answer'));
});

test('labels and word-count trailers are stripped when splitting', () => {
  const raw = `Paragraph 1: ${GOOD.join('\n\n')} (Word count: 130)`;
  assert.deepEqual(splitParagraphs(raw), GOOD);
});

test('prompt carries the earlier reading, the cards and the six-part format', () => {
  const { cached, variable } = buildFollowUpPromptParts({
    question: 'Meri shaadi kis tarah ke insaan se hogi?',
    originalQuestion: 'Meri shaadi kab hogi?',
    originalReading: 'Shaadi 6 se 8 mahine mein.',
    cards: CARDS,
  });
  assert.match(cached, /EXACTLY six parts/);
  assert.match(cached, /Hinglish/);
  assert.match(variable, /Shaadi 6 se 8 mahine mein/);
  assert.match(variable, /Cards in order: 1\) The Lovers/);
});

test('lines from real weak answers fail: hidden promise, hidden advice, heavy word, English phrase', () => {
  const withLine = (line) => checkFollowUpQuality([...GOOD.slice(0, 2), `${GOOD[2]} ${line}`, ...GOOD.slice(3)], [], [], 'Shaadi kab hogi').problems;
  assert.ok(withLine('Aapka intezaar zaroor rang laayega.').some((p) => p.startsWith('too_certain')));
  assert.ok(withLine('Dono ke beech khul kar baat hona zaroori hai.').some((p) => p.startsWith('advice_remove_it')));
  assert.ok(withLine('Is situation ka sandesh saaf hai.').some((p) => p.startsWith('heavy_hindi')));
  assert.ok(withLine('Aapke earlier reading mein yeh dikha tha.').includes('say_pichli_reading_not_earlier_reading'));
});

test('readings using tu/tum or bare commands, or predicting a baby\'s sex, fail the quality gate', async () => {
  const { checkReadingQuality, isDisrespectful } = await import('../lib/reading.js');
  assert.ok(isDisrespectful('Pehle apne doctor se baat kar lo. Aap relax raho aur positive socho.'));
  assert.ok(isDisrespectful('Tu chinta mat kar, tera kaam ho jayega.'));
  assert.ok(isDisrespectful('तुम चिंता मत करो, सब ठीक होगा।'));
  assert.equal(isDisrespectful('Aap doctor se baat kar lijiye aur khush rahiye. Apne bete ki padhai par dhyan dijiye.'), false);
  const rude = checkReadingQuality('Aapke liye acha samay aa raha hai aur agle 2 se 3 mahine mein sudhar dikhega. Pehle apne doctor se baat kar lo aur positive socho, sab theek hoga, bas thoda sabr rakhiye aur apna dhyan rakhiye.', []);
  assert.ok(rude.problems.includes('disrespectful_use_aap_forms'), rude.problems.join(','));
  const sex = checkReadingQuality('Aapke liye acha samay aa raha hai. Agle 6 se 8 mahine mein aapko ek beta hone ke acche chances dikhai de rahe hain. Doctor se regular check-up karwate rahiye aur sabr rakhiye, sab acha hoga.', []);
  assert.ok(sex.problems.includes('predicts_baby_sex'), sex.problems.join(','));
});
