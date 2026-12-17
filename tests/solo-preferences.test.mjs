import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCKED_NAV_PATHS,
  SIDEBAR_HIDDEN_KEY,
  SOLO_MODE_KEY,
  filterVisibleNavPaths,
  parseHiddenNavPaths,
  readHiddenNavPaths,
  readSoloMode,
  writeHiddenNavPaths,
  writeSoloMode,
} from '../src/lib/sidebar-preference.ts';
import {
  DEFAULT_SAFE_MODE_PREFS,
  SAFE_MODE_KEY,
  isNsfwTagName,
  normalizeSafeModePrefs,
  readSafeModePrefs,
  writeSafeModePrefs,
} from '../src/lib/safe-mode.ts';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

test('pure local mode and sidebar filtering hide friends and keep locked routes', () => {
  const all = ['/home', '/library', '/folders', '/tools', '/tags', '/friends', '/player', '/insights', '/settings'];
  assert.deepEqual(
    filterVisibleNavPaths(all, true, ['/home', '/library', '/settings', '/player']),
    ['/home', '/library', '/folders', '/tools', '/tags', '/insights', '/settings'],
  );
  assert.equal(LOCKED_NAV_PATHS.has('/home'), true);
  assert.equal(LOCKED_NAV_PATHS.has('/library'), true);
  assert.equal(LOCKED_NAV_PATHS.has('/settings'), true);

  const storage = memoryStorage();
  assert.equal(readSoloMode(storage), false);
  writeSoloMode(true, storage);
  assert.equal(storage.map.get(SOLO_MODE_KEY), '1');
  assert.equal(readSoloMode(storage), true);

  writeHiddenNavPaths(['/home', '/player', '/player', '/tools'], storage);
  assert.deepEqual(parseHiddenNavPaths(storage.map.get(SIDEBAR_HIDDEN_KEY)), ['/player', '/tools']);
  assert.deepEqual(readHiddenNavPaths(storage), ['/player', '/tools']);
  assert.deepEqual(parseHiddenNavPaths('{not-json'), []);
});

test('safe mode preferences round-trip and tolerate corrupted values', () => {
  const storage = memoryStorage();
  assert.deepEqual(readSafeModePrefs(storage), DEFAULT_SAFE_MODE_PREFS);
  storage.setItem(SAFE_MODE_KEY, '{broken');
  assert.deepEqual(readSafeModePrefs(storage), DEFAULT_SAFE_MODE_PREFS);

  const next = { enabled: true, scope: 'nsfw', blurScreenshots: false, disguiseTitle: true };
  writeSafeModePrefs(next, storage);
  assert.deepEqual(readSafeModePrefs(storage), next);
  assert.deepEqual(normalizeSafeModePrefs({ scope: 'weird', enabled: 1 }), DEFAULT_SAFE_MODE_PREFS);
});

test('NSFW tag detection matches adult tags without flagging regular tags', () => {
  for (const tag of ['R18', 'NSFW', '18+', '拔作', '成人向', 'Eroge']) {
    assert.equal(isNsfwTagName(tag), true, tag);
  }
  for (const tag of ['纯爱', '悬疑', '校园', '剧情作', 'SF']) {
    assert.equal(isNsfwTagName(tag), false, tag);
  }
});
