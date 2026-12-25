import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  paginateScreenshots,
  pickQuickScreenshotsGame,
  readScreenshotsMode,
} from '../src/features/home/home-screenshots.ts';

test('readScreenshotsMode accepts random and defaults unknown values to recent', () => {
  assert.equal(readScreenshotsMode('random'), 'random');
  assert.equal(readScreenshotsMode('recent'), 'recent');
  assert.equal(readScreenshotsMode(null), 'recent');
  assert.equal(readScreenshotsMode('invalid'), 'recent');
});

test('paginateScreenshots clamps out-of-range pages and splits cleanly', () => {
  assert.deepEqual(paginateScreenshots([], 0, 6), { page: 0, pages: 1, items: [] });

  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(paginateScreenshots(items, 0, 6), { page: 0, pages: 2, items: [1, 2, 3, 4, 5, 6] });
  assert.deepEqual(paginateScreenshots(items, 1, 6), { page: 1, pages: 2, items: [7, 8] });
  assert.deepEqual(paginateScreenshots(items, 99, 6), { page: 1, pages: 2, items: [7, 8] });
  assert.deepEqual(paginateScreenshots(items, -3, 6), { page: 0, pages: 2, items: [1, 2, 3, 4, 5, 6] });
});

test('pickQuickScreenshotsGame prefers most recently played and falls back to createdAt', () => {
  assert.equal(pickQuickScreenshotsGame([]), null);
  assert.equal(
    pickQuickScreenshotsGame([
      { id: 1, lastPlayedAt: '2026-01-01T00:00:00Z', createdAt: '2026-03-01T00:00:00Z' },
      { id: 2, lastPlayedAt: '2026-02-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' },
    ]),
    2,
  );
  assert.equal(
    pickQuickScreenshotsGame([
      { id: 10, lastPlayedAt: null, createdAt: '2026-01-01T00:00:00Z' },
      { id: 11, lastPlayedAt: null, createdAt: '2026-02-01T00:00:00Z' },
    ]),
    11,
  );
});
