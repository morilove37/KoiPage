import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homeCards, readHiddenHomeCards } from '../src/features/home/card-preferences.ts';

test('new and invalid preferences show the original cards', () => {
  for (const value of [null, 'invalid json', '{}', '[1,null]']) assert.deepEqual(readHiddenHomeCards(value), []);
});

test('hidden cards round-trip and unknown or duplicate keys are ignored', () => {
  assert.deepEqual(readHiddenHomeCards(JSON.stringify(['friends', 'bogus', 'friends', 'statistics'])), ['statistics', 'friends']);
  const allHidden = homeCards.map(card => card.id);
  assert.deepEqual(readHiddenHomeCards(JSON.stringify(allHidden)), allHidden);
});
import { defaultOrder, exchangeCards, readOrder } from '../src/features/home/card-preferences.ts';

test('home swaps persist across columns and keep hidden slots in place', () => {
  const next = exchangeCards(defaultOrder, 'goal', 'progress');
  assert.equal(next[4], 'progress');
  assert.equal(next[10], 'goal');
  assert.equal(next[5], 'snapshot');
  assert.deepEqual(readOrder(JSON.stringify(next)), next);
  assert.equal(defaultOrder[4], 'goal');
});

test('metrics swap separately and the hero stays fixed', () => {
  assert.equal(exchangeCards(defaultOrder, 'hero', 'goal'), defaultOrder);
  assert.equal(exchangeCards(defaultOrder, 'total', 'progress'), defaultOrder);
  assert.equal(exchangeCards(defaultOrder, 'total', 'playing')[0], 'playing');
  for (const raw of ['{', 'null', '[]', JSON.stringify(defaultOrder.toReversed()), JSON.stringify(defaultOrder.with(0, 'playing'))]) {
    assert.deepEqual(readOrder(raw), defaultOrder);
  }
});
