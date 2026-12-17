import assert from 'node:assert/strict';
import test from 'node:test';
import { camelSegment, settingsAnchorKey, settingsSectionKey } from '../src/features/settings/section-i18n.ts';
import { SECTIONS } from '../src/features/settings/section-search.ts';
import { SETTINGS_SUB_ANCHORS } from '../src/features/settings/section-anchors.ts';

test('设置页词典 key：kebab 的 DOM id 换算为 dot-separated camelCase', () => {
  assert.equal(camelSegment('settings-general'), 'settingsGeneral');
  assert.equal(camelSegment('settings-bangumi-sync'), 'settingsBangumiSync');
  assert.equal(camelSegment('general'), 'general');
  assert.equal(settingsSectionKey('settings-proxy'), 'settingsUi.section.settingsProxy');
  assert.equal(settingsAnchorKey('settings-credits-sync'), 'settingsUi.anchor.settingsCreditsSync');
  const pattern = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
  for (const section of SECTIONS) {
    assert.match(settingsSectionKey(section.id), pattern);
  }
  for (const anchor of SETTINGS_SUB_ANCHORS) {
    assert.match(settingsAnchorKey(anchor.id), pattern);
    assert.match(settingsSectionKey(anchor.section), pattern);
  }
});
