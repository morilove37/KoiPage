import assert from 'node:assert/strict';
import test from 'node:test';
import { findSettingsSections, SECTIONS } from '../src/features/settings/section-search.ts';

test('清空设置搜索恢复原顺序，未命中时不提供跳转目标', () => {
  assert.deepEqual(findSettingsSections('   '), SECTIONS);
  assert.deepEqual(findSettingsSections('不存在的分区'), []);
});

test('设置分区支持子项、拼音、首字母及组合词', () => {
  for (const query of ['备份', 'beifen', 'BF', '  数据  备份 ']) {
    assert.equal(findSettingsSections(query)[0].id, 'settings-data');
  }
  assert.equal(findSettingsSections('背景 模糊')[0].id, 'settings-appearance');
  assert.equal(findSettingsSections('清理 缓存')[0].id, 'settings-maintenance');
});

test('回车默认目标优先使用直接匹配，避免 AI 被其他分区的拼音抢先命中', () => {
  assert.equal(findSettingsSections('ai')[0].id, 'settings-ai');
  assert.equal(findSettingsSections('BANGUMI 同步')[0].id, 'settings-bangumi-sync');
});
