import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildArchivedDrafts,
  buildEmptyArchivedDraft,
  findExistingTitleMatches,
  parseArchivedTitles,
} from '../src/features/scan/archived-drafts.ts';

test('parseArchivedTitles trims lines, skips blanks, and collapses case-insensitive duplicates', () => {
  const result = parseArchivedTitles('  CLANNAD \r\n\r\n命运石之门\nclannad\n  \n  CLANNAD  \n千恋＊万花\r\n');
  assert.deepEqual(result, {
    titles: ['CLANNAD', '命运石之门', '千恋＊万花'],
    duplicateInputCount: 2,
  });
});

test('findExistingTitleMatches matches existing titles case-insensitively and preserves order', () => {
  const matches = findExistingTitleMatches(
    ['Clannad', '千恋＊万花', 'Steins;Gate'],
    ['', '  steins;gate ', 'CLANNAD', 'Air'],
  );
  assert.deepEqual(matches, ['Clannad', 'Steins;Gate']);
});

test('buildArchivedDrafts and buildEmptyArchivedDraft produce fileless archived GameInputs', () => {
  const drafts = buildArchivedDrafts(['CLANNAD', 'Air'], 'completed');
  assert.deepEqual(drafts, [
    {
      title: 'CLANNAD',
      installPath: '',
      exePath: null,
      coverPath: null,
      status: 'completed',
      archived: true,
    },
    {
      title: 'Air',
      installPath: '',
      exePath: null,
      coverPath: null,
      status: 'completed',
      archived: true,
    },
  ]);

  assert.deepEqual(buildEmptyArchivedDraft('on_hold'), {
    title: '',
    installPath: '',
    exePath: null,
    coverPath: null,
    status: 'on_hold',
    archived: true,
  });
});
