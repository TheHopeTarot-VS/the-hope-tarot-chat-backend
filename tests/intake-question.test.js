import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isBannedReadingQuestion,
  isHardRejectedIntakeQuestion,
  isIgnoredIntakeMessage,
  isOnlyIgnoredIntakeContent,
  isServiceMetaQuestion,
  isUsableQuestion,
  sanitizeQuestionCandidate,
  selectUsableQuestion,
} from '../lib/intakeQuestion.js';

test('service/reader meta-questions are rejected and never become a reading question', () => {
  const meta = [
    'I dont use facebook so will you give me guidance or not ?',
    'will you give me guidance or not?',
    'are you real?',
    'is this genuine or fake',
    'is this free or paid?',
    'do you use facebook?',
    'will you help me or not',
  ];
  for (const m of meta) {
    assert.equal(isServiceMetaQuestion(m), true, `meta not detected: ${m}`);
    assert.equal(isIgnoredIntakeMessage(m), true, `meta not ignored: ${m}`);
    assert.equal(isBannedReadingQuestion(m), true, `meta not banned: ${m}`);
    assert.equal(isUsableQuestion(m), false, `meta wrongly usable: ${m}`);
  }
});

test('a genuine concern is never mistaken for a service meta-question', () => {
  const genuine = [
    'guidance about my marriage',
    'Will I get money in my business?',
    'When will i get married?',
    'Love life kab tak shai ho sakti hai',
    'kya mera ex wapas aayega',
    'meri health kaisi rahegi',
  ];
  for (const g of genuine) {
    assert.equal(isServiceMetaQuestion(g), false, `genuine flagged as meta: ${g}`);
    assert.equal(isUsableQuestion(g), true, `genuine wrongly rejected: ${g}`);
  }
});

test('known Meta entry messages and acknowledgements are ignored exactly', () => {
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more info on this?'), true);
  assert.equal(isIgnoredIntakeMessage('  CAN I GET MORE INFO ON THIS... '), true);
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more inhaifo on this?'), true);
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more inhaifo on this?P'), true);
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more info on this? please'), true);
  assert.equal(isIgnoredIntakeMessage('Can I get more information on it!!!'), true);
  assert.equal(isIgnoredIntakeMessage("Hi, I'm interested in this?P"), true);
  assert.equal(isIgnoredIntakeMessage("I'd like more information about this."), true);
  assert.equal(isIgnoredIntakeMessage('Can I get more randomwords regarding it?'), true);
  assert.equal(isIgnoredIntakeMessage('I am interested in this'), true);
  assert.equal(isIgnoredIntakeMessage('sent'), true);
  assert.equal(isIgnoredIntakeMessage('Done ji'), true);
});

test('ad boilerplate is removed while a real appended question is preserved', () => {
  const combined = 'Hello! Can I get more inhaifo on this? meri shaadi kab hogi?';
  assert.equal(sanitizeQuestionCandidate(combined), 'meri shaadi kab hogi?');
  assert.equal(isIgnoredIntakeMessage(combined), false);
  assert.equal(selectUsableQuestion({ raw: combined }), 'meri shaadi kab hogi?');
  assert.equal(
    sanitizeQuestionCandidate("I'm interested in this. Will my business improve?"),
    'Will my business improve?',
  );
  assert.equal(
    sanitizeQuestionCandidate('Can I get more information about my marriage?'),
    'Can I get more information about my marriage?',
  );
});

test('a similar but substantive customer question is not over-blocked', () => {
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more information about my marriage?'), false);
  assert.equal(isUsableQuestion('Can I get more information about my marriage?'), true);
  assert.equal(isUsableQuestion('meri shaadi kab hogi'), true);
  assert.equal(isUsableQuestion('career?'), true);
  assert.equal(isBannedReadingQuestion('Guide me'), true);
});

test('names, locations, dates, and empty form labels are not questions', () => {
  assert.equal(isUsableQuestion('Amritsar'), false);
  assert.equal(isUsableQuestion('30/04/1976'), false);
  assert.equal(isUsableQuestion('One Free Question:'), false);
  assert.equal(isUsableQuestion('Priyanka Sharma 12 August 1990'), false);
  assert.equal(isUsableQuestion('Screenshot shared'), false);
  assert.equal(isUsableQuestion('Full Name Priyanka Date Of Birth'), false);
});

test('a pasted question label is removed without discarding the real concern after it', () => {
  assert.equal(
    sanitizeQuestionCandidate('Question... marriage life bht kharab chal rhi uska upay btaiye'),
    'marriage life bht kharab chal rhi uska upay btaiye',
  );
  assert.equal(
    isHardRejectedIntakeQuestion('Question... marriage life bht kharab chal rhi uska upay btaiye'),
    false,
  );
  assert.equal(isUsableQuestion('One Free Question:'), false);
});

test('punctuation cannot turn greetings, acknowledgements, or fragments into questions', () => {
  const invalid = [
    '?Hii', '?Hi', 'Hii?', 'Hello?', '?? hello ??', 'Hi ji?',
    'Done?', 'Sent?', 'Thanks?', 'Okay?', 'Can I?', 'When?', 'Guide me', 'abc?', 'help?', '???',
  ];
  for (const value of invalid) {
    assert.equal(isUsableQuestion(value), false, value);
    assert.equal(selectUsableQuestion({ extracted: value, raw: value }), '', value);
  }
});

test('service, scheduling, social links, translated defaults and context-only lines are rejected', () => {
  const invalid = [
    'Do you offer online consultations?',
    'Can we have a call at 3pm sharp?',
    'Kya aap meri madad kr skte ho',
    'Kya aap meri help krengi?',
    'HiHello! Can I get more info on this?',
    'नमस्ते! क्या मुझे इस बारे में और पता चल सकता है?',
    'Facebook handle :-https://www.facebook.com/example?mibextid=abc',
    'My son is 8 years old.',
    'Free Questions - About Health',
    'Mera bhi kar dijiye taro card reading paise nai mere paas abi dene ko',
    'Kya aap bata sakte ho',
    'Mere bare me batao',
    'Muje apne bare me jan na he',
  ];
  for (const value of invalid) {
    assert.equal(isHardRejectedIntakeQuestion(value), true, value);
    assert.equal(isUsableQuestion(value), false, value);
  }
});

test('soft genuine Hinglish concerns remain valid after stronger service filtering', () => {
  const valid = [
    'Mere bete k baare m btao',
    'careear kaisa rahay ga',
    'marriage life bht kharab chal rhi uska upay btaiye',
    'Pl share for my future career',
  ];
  for (const value of valid) {
    assert.equal(isHardRejectedIntakeQuestion(value), false, value);
    assert.equal(isUsableQuestion(value), true, value);
  }
});

test('mixed multi-line content reaches the classifier when any line may be genuine', () => {
  assert.equal(isOnlyIgnoredIntakeContent('Do you offer online consultations?'), true);
  assert.equal(isOnlyIgnoredIntakeContent(
    'Do you offer online consultations?\nJaideep 30.12.2002 careear kaisa rahay ga',
  ), false);
});

test('strong validation preserves genuine short and natural questions', () => {
  const valid = [
    'Career?',
    'Shaadi kab?',
    'Will he return?',
    'Does Amit like me?',
    'My husband is cheating?',
    'Business profit hoga?',
    'What should I focus on next?',
  ];
  for (const value of valid) assert.equal(isUsableQuestion(value), true, value);
});

test('a real current message replaces a contaminated stored placeholder', () => {
  assert.equal(selectUsableQuestion({
    extracted: '',
    raw: 'Will my business recover?',
    stored: 'Can I get more info on this?',
  }), 'Will my business recover?');
});
