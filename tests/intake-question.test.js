import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isBannedReadingQuestion,
  isIgnoredIntakeMessage,
  isUsableQuestion,
  selectUsableQuestion,
} from '../lib/intakeQuestion.js';

test('known Meta entry messages and acknowledgements are ignored exactly', () => {
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more info on this?'), true);
  assert.equal(isIgnoredIntakeMessage('  CAN I GET MORE INFO ON THIS... '), true);
  assert.equal(isIgnoredIntakeMessage('sent'), true);
  assert.equal(isIgnoredIntakeMessage('Done ji'), true);
});

test('a similar but substantive customer question is not over-blocked', () => {
  assert.equal(isIgnoredIntakeMessage('Hello! Can I get more information about my marriage?'), false);
  assert.equal(isUsableQuestion('Can I get more information about my marriage?'), true);
  assert.equal(isUsableQuestion('meri shaadi kab hogi'), true);
  assert.equal(isUsableQuestion('career?'), true);
  assert.equal(isBannedReadingQuestion('Guide me'), false);
});

test('names, locations, dates, and empty form labels are not questions', () => {
  assert.equal(isUsableQuestion('Amritsar'), false);
  assert.equal(isUsableQuestion('30/04/1976'), false);
  assert.equal(isUsableQuestion('One Free Question:'), false);
});

test('a real current message replaces a contaminated stored placeholder', () => {
  assert.equal(selectUsableQuestion({
    extracted: '',
    raw: 'Will my business recover?',
    stored: 'Can I get more info on this?',
  }), 'Will my business recover?');
});
