import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SIDEBAR_COLLAPSED_KEY, SIDEBAR_LAYOUT,
  parseCollapsed, readSidebarCollapsed, serializeCollapsed, writeSidebarCollapsed,
} from '../src/lib/sidebar-preference.ts';

test('collapsed state parsing defaults to expanded and only accepts explicit true values', () => {
  assert.equal(parseCollapsed('true'), true);
  assert.equal(parseCollapsed('1'), true);
  assert.equal(parseCollapsed('false'), false);
  assert.equal(parseCollapsed('0'), false);
  for (const bad of [null, undefined, '', 'yes', 'TRUE ', 1, {}]) assert.equal(parseCollapsed(bad), false);
});

test('read/write round-trips through the injected storage and tolerates failures', () => {
  const map = new Map();
  const storage = { getItem: key => map.has(key) ? map.get(key) : null, setItem: (key, value) => map.set(key, String(value)) };
  assert.equal(readSidebarCollapsed(storage), false);
  writeSidebarCollapsed(true, storage);
  assert.equal(map.get(SIDEBAR_COLLAPSED_KEY), '1');
  assert.equal(readSidebarCollapsed(storage), true);
  writeSidebarCollapsed(false, storage);
  assert.equal(readSidebarCollapsed(storage), false);

  const broken = { getItem() { throw new Error('storage disabled'); }, setItem() { throw new Error('quota'); } };
  assert.equal(readSidebarCollapsed(broken), false);
  assert.doesNotThrow(() => writeSidebarCollapsed(true, broken));
});

test('layout constants describe the expanded and collapsed widths in px', () => {
  assert.equal(SIDEBAR_LAYOUT.expandedWidthRem, 13);
  assert.equal(SIDEBAR_LAYOUT.collapsedWidthRem, 4);
  assert.equal(SIDEBAR_LAYOUT.rowHeightRem + SIDEBAR_LAYOUT.rowGapRem, 2.5, 'slider pitch matches the 36px row + 4px gap');
  assert.equal(serializeCollapsed(true), '1');
  assert.equal(serializeCollapsed(false), '0');
});

