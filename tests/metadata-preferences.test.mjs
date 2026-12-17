import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDefaultSource, normalizeEnabledSources } from '../src/features/metadata/preferences.ts';

test('enabled sources default only when missing and preserve a valid subset', () => {
  // A missing preference means "search everywhere", so every provider the app
  // ships must be in this list; adding a source is a deliberate change here.
  assert.deepEqual(normalizeEnabledSources(null), ['nextmoe', 'vndb', 'bangumi', '2dfan', 'dlsite']);
  assert.deepEqual(normalizeEnabledSources('["2dfan","vndb","vndb","unknown"]'), ['2dfan', 'vndb']);
  for (const value of ['', 'invalid', '[]', '{}', '["unknown"]']) assert.deepEqual(normalizeEnabledSources(value), []);
});

test('removed sources are ignored in saved preferences', () => {
  assert.deepEqual(normalizeEnabledSources('["dlsite"]'), ['dlsite']);
  assert.deepEqual(normalizeEnabledSources('["getchu","dlsite","getchu"]'), ['dlsite']);
  assert.deepEqual(normalizeEnabledSources('["getchu"]'), []);
  assert.equal(normalizeDefaultSource('getchu', ['bangumi']), 'bangumi');
  assert.equal(normalizeDefaultSource('dlsite'), 'dlsite');
  assert.equal(normalizeDefaultSource(' GETCHU '), 'vndb');
  assert.equal(normalizeDefaultSource('getchu', ['vndb']), 'vndb');
});

test('a disabled default falls back to the first enabled source', () => {
  assert.equal(normalizeDefaultSource('vndb', ['bangumi', '2dfan']), 'bangumi');
  assert.equal(normalizeDefaultSource('2dfan', ['bangumi', '2dfan']), '2dfan');
});

test('missing, empty and invalid default source settings use VNDB', () => {
  for (const value of [null, undefined, '', '  ', 'unknown']) assert.equal(normalizeDefaultSource(value), 'vndb');
});
test('all supported sources survive stored-setting reload and normalization', () => {
  for (const [value, expected] of [['vndb','vndb'],['bangumi','bangumi'],['nextmoe','nextmoe'],['2dfan','2dfan'],[' VNDB ','vndb'],[' 2DFAN ','2dfan']]) {
    assert.equal(normalizeDefaultSource(value), expected);
  }
});
