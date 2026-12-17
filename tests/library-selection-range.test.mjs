import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rangeSelectedIds } from '../src/features/library/selection-range.ts';

test('range covers both ends in the visible order', () => {
  assert.deepEqual(rangeSelectedIds([10, 20, 30, 40], 20, 40), [20, 30, 40]);
});

test('range works backwards when the target sits before the anchor', () => {
  assert.deepEqual(rangeSelectedIds([10, 20, 30, 40], 40, 10), [10, 20, 30, 40]);
  assert.deepEqual(rangeSelectedIds([10, 20, 30, 40], 30, 20), [20, 30]);
});

test('a range of one is the anchor itself', () => {
  assert.deepEqual(rangeSelectedIds([10, 20], 10, 10), [10]);
});

test('without an anchor or with a hidden endpoint the caller falls back to a plain click', () => {
  assert.deepEqual(rangeSelectedIds([10, 20], null, 20), []);
  // 锚点已被筛选隐藏：不能跨过看不见的行去连选。
  assert.deepEqual(rangeSelectedIds([10, 20], 99, 20), []);
  // 目标不在当前可见集合里。
  assert.deepEqual(rangeSelectedIds([10, 20], 10, 99), []);
  assert.deepEqual(rangeSelectedIds([], 10, 10), []);
});
