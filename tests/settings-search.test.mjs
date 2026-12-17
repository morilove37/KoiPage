import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findSettingsSections,
  resolveSettingsSectionId,
  SECTION_GROUPS,
  SECTIONS,
} from '../src/features/settings/section-search.ts';

test('清空设置搜索恢复原顺序，未命中时不提供跳转目标', () => {
  assert.deepEqual(findSettingsSections('   '), SECTIONS);
  assert.deepEqual(findSettingsSections('不存在的分区'), []);
});

test('设置分组按视觉顺序覆盖全部分区且无遗漏或重复', () => {
  const groupIds = SECTION_GROUPS.map(group => group.id);
  const flattened = SECTION_GROUPS.flatMap(group => SECTIONS.filter(section => section.group === group.id));
  assert.deepEqual(flattened, SECTIONS);
  assert.equal(new Set(SECTIONS.map(section => section.id)).size, SECTIONS.length);
  for (const section of SECTIONS) {
    assert.ok(groupIds.includes(section.group));
  }
});

test('设置分区支持子项、拼音、首字母及组合词', () => {
  for (const query of ['备份', 'beifen', 'BF', '  数据  备份 ', '自动备份']) {
    assert.equal(findSettingsSections(query)[0].id, 'settings-data');
  }
  assert.equal(findSettingsSections('背景 模糊')[0].id, 'settings-appearance');
  assert.equal(findSettingsSections('清理 缓存')[0].id, 'settings-maintenance');
  assert.equal(findSettingsSections('日志 诊断')[0].id, 'settings-maintenance');
  assert.equal(findSettingsSections('同步人物')[0].id, 'settings-metadata');
  assert.equal(findSettingsSections('声优')[0].id, 'settings-metadata');
  assert.equal(findSettingsSections('标签汉化')[0].id, 'settings-metadata');
  assert.equal(findSettingsSections('webdav')[0].id, 'settings-webdav');
  assert.equal(findSettingsSections('去重')[0].id, 'settings-paths');
  assert.equal(findSettingsSections('语言')[0].id, 'settings-general');
  assert.equal(findSettingsSections('常规')[0].id, 'settings-general');
  assert.equal(findSettingsSections('基本偏好')[0].id, 'settings-general');
  assert.equal(findSettingsSections('窗口')[0].id, 'settings-general');
  assert.equal(findSettingsSections('生日')[0].id, 'settings-general');
  assert.equal(findSettingsSections('公告')[0].id, 'settings-about');
});

test('回车默认目标优先使用直接匹配，避免 AI 被其他分区的拼音抢先命中', () => {
  assert.equal(findSettingsSections('ai')[0].id, 'settings-ai');
  assert.equal(findSettingsSections('BANGUMI 同步')[0].id, 'settings-bangumi-sync');
});

test('锚点解析同时支持当前分区和合并后的子锚点', () => {
  assert.equal(resolveSettingsSectionId('#settings-ai'), 'settings-ai');
  assert.equal(resolveSettingsSectionId('settings-webdav'), 'settings-webdav');
  assert.equal(resolveSettingsSectionId('#settings-language'), 'settings-general');
  assert.equal(resolveSettingsSectionId('settings-window'), 'settings-general');
  assert.equal(resolveSettingsSectionId('settings-birthdays'), 'settings-general');
  assert.equal(resolveSettingsSectionId('settings-localization'), 'settings-metadata');
  assert.equal(resolveSettingsSectionId('settings-credits-sync'), 'settings-metadata');
  assert.equal(resolveSettingsSectionId('settings-auto-backup'), 'settings-data');
  assert.equal(resolveSettingsSectionId('#settings-collection-import'), 'settings-data');
  assert.equal(resolveSettingsSectionId('settings-logs'), 'settings-maintenance');
  assert.equal(resolveSettingsSectionId('#settings-announcements'), 'settings-about');
  assert.equal(resolveSettingsSectionId('#unknown-anchor'), null);
});
