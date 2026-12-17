import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_STARTUP_PREFERENCES,
  parseStartupPreferences,
  serializeStartupPreferences,
  STARTUP_SKIP_THEATER_KEY,
  startupPreferencesFromSnapshot,
} from '../src/lib/startup-preferences.ts';
import { findSettingsSections } from '../src/features/settings/section-search.ts';

test('极速启动偏好：缺省与非法值一律关闭，只有明确的真值才开启', () => {
  assert.equal(DEFAULT_STARTUP_PREFERENCES.skipTheater, false);
  for (const raw of [undefined, null, '', '  ', '0', 'false', 'off', 'yes', '2']) {
    assert.equal(parseStartupPreferences(raw).skipTheater, false, `raw=${String(raw)}`);
  }
  for (const raw of ['1', 'true', ' TRUE ', 'True']) {
    assert.equal(parseStartupPreferences(raw).skipTheater, true, `raw=${String(raw)}`);
  }
});

test('极速启动偏好：序列化后可无损还原，且启动快照读取的是同一个设置键', () => {
  assert.equal(STARTUP_SKIP_THEATER_KEY, 'startup_skip_theater');
  for (const skipTheater of [true, false]) {
    const serialized = serializeStartupPreferences({ skipTheater });
    assert.equal(parseStartupPreferences(serialized).skipTheater, skipTheater);
    const snapshot = new Map([[STARTUP_SKIP_THEATER_KEY, serialized]]);
    assert.equal(startupPreferencesFromSnapshot(snapshot).skipTheater, skipTheater);
  }
  // 空快照 / 缺键时关闭，不影响旧版本升级上来的库。
  assert.equal(startupPreferencesFromSnapshot(new Map()).skipTheater, false);
  assert.equal(startupPreferencesFromSnapshot(null).skipTheater, false);
});

test('设置搜索可以定位到「极速启动」开关所在的基本偏好分区', () => {
  for (const query of ['极速启动', '跳过开场动画', '开场动画', '启动速度']) {
    assert.equal(findSettingsSections(query)[0]?.id, 'settings-general', `query=${query}`);
  }
});
