import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightedTagIds } from '../src/features/library/tag-filter.ts';

const TAGS = [
  { id: 1, name: '纯爱' },
  { id: 2, name: '凌辱' },
  { id: 3, name: 'Adventure' },
];

test('active filters stay highlighted even with an empty search', () => {
  assert.deepEqual(highlightedTagIds(TAGS, [2], ''), [2]);
  assert.deepEqual(highlightedTagIds(TAGS, [2], '   '), [2]);
});

test('tags whose localized name contains the search word light up', () => {
  assert.deepEqual(highlightedTagIds(TAGS, [], '纯爱'), [1]);
  // 英文标签按当前语言的小写名匹配。
  assert.deepEqual(highlightedTagIds(TAGS, [], 'vent'), [3]);
});

test('pinyin search lights up the matching Chinese tag', () => {
  assert.deepEqual(highlightedTagIds(TAGS, [], 'chunai'), [1]);
});

test('active filters and search hits merge without duplicates', () => {
  assert.deepEqual(highlightedTagIds(TAGS, [1, 2], '纯爱'), [1, 2]);
  // 先保留当前筛选中的标签顺序，再追加搜索命中的标签。
  assert.deepEqual(highlightedTagIds(TAGS, [3], 'lingru'), [3, 2]);
});

test('a search that matches no tag highlights nothing', () => {
  assert.deepEqual(highlightedTagIds(TAGS, [], 'zzzz'), []);
  assert.deepEqual(highlightedTagIds([], [5], 'x'), [5]);
});
