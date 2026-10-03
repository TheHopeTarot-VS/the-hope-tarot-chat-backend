import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TAROT_DECK } from '../lib/tarotDeck.js';
import { drawThreeCards } from '../lib/waDirect.js';

test('backend draws use exactly 77 unique cards and never include Death', () => {
  assert.equal(TAROT_DECK.length, 77);
  assert.equal(new Set(TAROT_DECK).size, 77);
  assert.equal(TAROT_DECK.includes('Death'), false);

  for (let attempt = 0; attempt < 250; attempt += 1) {
    const drawn = drawThreeCards();
    assert.equal(drawn.length, 3);
    assert.equal(new Set(drawn).size, 3);
    assert.ok(drawn.every((card) => TAROT_DECK.includes(card)));
    assert.equal(drawn.includes('Death'), false);
  }
});

test('active Shopify intake uses the same 77-card Death-free deck', () => {
  const source = readFileSync(
    new URL('../shopify-theme/assets/tht-tarot-intake.js', import.meta.url),
    'utf8',
  );
  const deckBlock = source.match(/var TAROT_DECK = \[([\s\S]*?)\n  \];/);
  assert.ok(deckBlock, 'active website deck declaration was not found');

  const names = [...deckBlock[1].matchAll(/\{\s*n:\s*'([^']+)'\s*,\s*i:\s*'([^']+)'\s*\}/g)]
    .map((match) => ({ name: match[1], image: match[2] }));

  assert.equal(names.length, 77);
  assert.equal(new Set(names.map((card) => card.name)).size, 77);
  assert.equal(new Set(names.map((card) => card.image)).size, 77);
  assert.equal(names.some((card) => card.name === 'Death' || card.image === 'm13.jpg'), false);
  assert.ok(names.every((card) => existsSync(
    new URL(`../shopify-theme/assets/tarot-${card.image}`, import.meta.url),
  )));
});
