import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesTags, toggleTagId, TAG_MATCH_MODES } from '../src/features/library/tag-filter.ts';

test('an empty tag selection filters nothing', () => {
  assert.equal(matchesTags([], []), true);
  assert.equal(matchesTags([1, 2], []), true);
  // …including the "all" mode: no selection cannot mean "match every tag".
  assert.equal(matchesTags([], [], 'all'), true);
});

test('any mode widens: one shared tag is enough', () => {
  assert.equal(matchesTags([1, 9], [1, 2], 'any'), true);
  assert.equal(matchesTags([2], [1, 2], 'any'), true);
  assert.equal(matchesTags([9], [1, 2], 'any'), false);
  assert.equal(matchesTags([], [1], 'any'), false);
});

test('all mode narrows: every selected tag must be present', () => {
  assert.equal(matchesTags([1, 2], [1, 2], 'all'), true);
  assert.equal(matchesTags([2, 1, 7], [1, 2], 'all'), true);
  assert.equal(matchesTags([1], [1, 2], 'all'), false);
  assert.equal(matchesTags([], [1], 'all'), false);
  // No mode argument reads as the default, which is "any".
  assert.equal(matchesTags([1], [1, 2]), true);
});

test('toggle adds in click order and removes only the requested tag', () => {
  assert.deepEqual(toggleTagId([], 7), [7]);
  assert.deepEqual(toggleTagId([3], 7), [3, 7]);
  assert.deepEqual(toggleTagId([3, 7, 9], 7), [3, 9]);
  // Idempotent on a missing id rather than appending it twice.
  assert.deepEqual(toggleTagId([3, 7], 7), [3]);
});

test('toggle refuses ids that cannot come from the database', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(toggleTagId([4], bad), [4]);
  }
});

test('every mode is reachable from the exported list', () => {
  assert.deepEqual([...TAG_MATCH_MODES], ['any', 'all']);
});