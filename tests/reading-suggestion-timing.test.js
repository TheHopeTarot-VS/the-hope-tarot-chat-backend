import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestionTiming } from '../lib/readingSuggestion.js';

const HOUR = 60 * 60 * 1000;
const now = new Date('2026-10-28T12:00:00Z');

test('suggestion waits until 24h after the last message sent', () => {
  assert.equal(suggestionTiming(new Date(now - 23 * HOUR).toISOString(), now), 'not_yet');
  assert.equal(suggestionTiming(new Date(now - 24 * HOUR).toISOString(), now), 'due');
  assert.equal(suggestionTiming(new Date(now - 30 * HOUR).toISOString(), now), 'due');
});

test('a payment reminder sent an hour ago pushes the suggestion back', () => {
  assert.equal(suggestionTiming(new Date(now - 1 * HOUR).toISOString(), now), 'not_yet');
});

test('no recorded outbound message counts as quiet', () => {
  assert.equal(suggestionTiming(null, now), 'due');
});
