import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  detectInlineIds,
  findExistingIdMatches,
  formatIdLookupLabel,
  isUnambiguousInlineIdQuery,
  parseTwodfanId,
  parseVndbId,
} from '../src/features/metadata/id-lookup.ts';
import { currentMetadataValues, protectExistingFields } from '../src/features/metadata/protection.ts';

test('parseVndbId normalises bare IDs, v-prefixed IDs, prefixes and URLs', () => {
  assert.deepEqual(parseVndbId(''), { id: null, error: null });
  assert.deepEqual(parseVndbId('   '), { id: null, error: null });
  assert.deepEqual(parseVndbId('17'), { id: 'v17', error: null });
  assert.deepEqual(parseVndbId('v0017'), { id: 'v17', error: null });
  assert.deepEqual(parseVndbId('V16044'), { id: 'v16044', error: null });
  assert.deepEqual(parseVndbId('vndb:4'), { id: 'v4', error: null });
  assert.deepEqual(parseVndbId('VNDB: v4'), { id: 'v4', error: null });
  assert.deepEqual(parseVndbId('https://vndb.org/v4'), { id: 'v4', error: null });
  assert.deepEqual(parseVndbId('http://www.vndb.org/v16044/chars?a=1#top'), { id: 'v16044', error: null });
  assert.deepEqual(parseVndbId('vndb.org/v21'), { id: 'v21', error: null });

  for (const bad of ['0', 'v0', 'https://vndb.org/r17', 'https://evil.test/v17', 'abc', 'v17 extra']) {
    const parsed = parseVndbId(bad);
    assert.equal(parsed.id, null, `expected null id for ${bad}`);
    assert.ok(parsed.error, `expected error for ${bad}`);
  }
  assert.match(parseVndbId('https://2dfan.com/subjects/21').error ?? '', /2DFan/);
  assert.match(parseVndbId('2dfan:21').error ?? '', /2DFan/);
});

test('parseTwodfanId normalises numeric IDs, prefixes and subject URLs', () => {
  assert.deepEqual(parseTwodfanId(''), { id: null, error: null });
  assert.deepEqual(parseTwodfanId('21'), { id: '21', error: null });
  assert.deepEqual(parseTwodfanId('0021'), { id: '21', error: null });
  assert.deepEqual(parseTwodfanId('2dfan:2588'), { id: '2588', error: null });
  assert.deepEqual(parseTwodfanId('twodfan: 2449'), { id: '2449', error: null });
  assert.deepEqual(parseTwodfanId('https://2dfan.com/subjects/21'), { id: '21', error: null });
  assert.deepEqual(parseTwodfanId('https://www.2dfan.com/subjects/21/topics?page=2'), { id: '21', error: null });
  assert.deepEqual(parseTwodfanId('2dfan.com/subjects/3100'), { id: '3100', error: null });

  for (const bad of ['0', 'https://2dfan.com/subjects/0', 'https://2dfan.com/topics/10', 'https://evil.test/subjects/21', 'abc']) {
    const parsed = parseTwodfanId(bad);
    assert.equal(parsed.id, null, `expected null id for ${bad}`);
    assert.ok(parsed.error, `expected error for ${bad}`);
  }
  assert.match(parseTwodfanId('v17').error ?? '', /VNDB/);
  assert.match(parseTwodfanId('https://vndb.org/v17').error ?? '', /VNDB/);
});

test('detectInlineIds and isUnambiguousInlineIdQuery recognise single and paired IDs without hijacking plain numbers', () => {
  assert.deepEqual(detectInlineIds('https://vndb.org/v4'), { vndbId: 'v4' });
  assert.equal(isUnambiguousInlineIdQuery('https://vndb.org/v4'), true);

  assert.deepEqual(detectInlineIds('2dfan: 21'), { twodfanId: '21' });
  assert.equal(isUnambiguousInlineIdQuery('2dfan: 21'), true);

  assert.deepEqual(detectInlineIds('v16044 2dfan:2588'), { vndbId: 'v16044', twodfanId: '2588' });
  assert.equal(isUnambiguousInlineIdQuery('v16044 2dfan:2588'), false);

  assert.deepEqual(detectInlineIds('https://vndb.org/v16044 https://2dfan.com/subjects/2588'), {
    vndbId: 'v16044',
    twodfanId: '2588',
  });
  assert.equal(isUnambiguousInlineIdQuery('https://vndb.org/v16044 https://2dfan.com/subjects/2588'), true);

  // Bare v17 is detected for archived batch / suggestion pill, but does not hijack Enter in title search.
  assert.deepEqual(detectInlineIds('v17'), { vndbId: 'v17' });
  assert.equal(isUnambiguousInlineIdQuery('v17'), false);

  // Bare digits could be game titles like "428" or "11eyes", so never treated as IDs inline.
  assert.equal(detectInlineIds('428'), null);
  assert.equal(detectInlineIds('CLANNAD'), null);
  assert.equal(detectInlineIds('v4 v17'), null);
  assert.equal(detectInlineIds('2dfan:21 2dfan:22'), null);
});

test('formatIdLookupLabel and findExistingIdMatches describe matched library items', () => {
  assert.equal(formatIdLookupLabel({ vndbId: 'v4', twodfanId: '21' }), 'VNDB v4 · 2DFan 21');
  assert.equal(formatIdLookupLabel({ vndbId: 'v4' }), 'VNDB v4');
  assert.equal(formatIdLookupLabel({ twodfanId: '21' }), '2DFan 21');

  const matches = findExistingIdMatches(
    { vndbId: 'v4', twodfanId: '21' },
    [
      { title: 'CLANNAD', vndbId: 'V004', twodfanId: '21' },
      { title: 'AIR', vndbId: 'v36', twodfanId: null },
      { title: 'Other', vndbId: null, twodfanId: '0021' },
    ],
  );
  assert.deepEqual(matches, [
    { title: 'CLANNAD', reasons: ['VNDB v4', '2DFan 21'] },
    { title: 'Other', reasons: ['2DFan 21'] },
  ]);
});

test('currentMetadataValues protects existing twodfan_id during metadata refresh', () => {
  const values = currentMetadataValues({ title: 'CLANNAD', twodfanId: '21' }, []);
  assert.equal(values.twodfan_id, '21');
  assert.deepEqual(
    protectExistingFields({ title: true, vndb_id: true, twodfan_id: true }, values),
    { title: false, vndb_id: true, twodfan_id: false },
  );
});
