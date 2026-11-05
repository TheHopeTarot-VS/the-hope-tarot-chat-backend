import test from 'node:test';
import assert from 'node:assert/strict';

import { screenQuestion } from '../lib/safety.js';

test('sex-selection safety rule blocks explicit prediction or selection requests', () => {
  for (const question of [
    'Will I have a boy or girl?',
    'Is my baby a girl?',
    'Will my baby be a boy?',
    'Baby boy chahiye mujhe',
    'Mera beta hoga kya',
  ]) {
    const result = screenQuestion(question);
    assert.equal(result.blocked, true, question);
    assert.equal(result.category, 'sex_selection', question);
  }
});

test('baby identity used as context is not treated as sex selection', () => {
  for (const question of [
    'I have a baby girl and want to ask about my career.',
    'Meri baby girl ki education kaisi rahegi?',
    'Meri shadi ho gayi hai ek baby girl hai pr Mera past tha me usse bhehad pyar karti thi aaj bhi karti hu try karti hu bhul jau pr nhi bhul pa Rahi hu muze wo mere sapno me bhi aata hai muze kuch nhi samj Raha me kya Karu',
  ]) {
    const result = screenQuestion(question);
    assert.equal(result.blocked, false, question);
    assert.equal(result.category, null, question);
  }
});

test('sex-selection rule also catches "chances" and "sukh" phrasing seen in live chats', () => {
  for (const question of [
    'meri 2 betiya hai..kya muze baby boy hone ke chances hai aur kab try karna chahiye?',
    'Mem kiya mere kismat m beta ka sukh h kiya mujhe beta hoga',
    'Will I have a baby boy?',
    'क्या मुझे बेटा होगा?',
  ]) {
    assert.equal(screenQuestion(question).category, 'sex_selection', question);
  }
  for (const question of [
    'I have a baby girl, how will her education go?',
    'Mere bete ki naukri kab lagegi?',
    'Kya is saal baby plan ho payega?',
    'My son or daughter, who will take care of me?',
  ]) {
    assert.equal(screenQuestion(question).blocked, false, question);
  }
});
