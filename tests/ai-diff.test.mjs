import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffGame, diffSummary, isDestructive, destructiveFields, EMPTY_VALUE } from '../src/features/ai/diff-model.ts';

/** 一部字段齐全的游戏，测试只覆盖关心的那几个键。 */
function game(overrides = {}) {
  return {
    id: 1, title: '原始标题', originalTitle: null, developer: '原始开发商',
    releaseDate: '2024-01-01', status: 'unplayed', rating: 7, favorite: 0,
    coverPath: null, description: '原始简介', installPath: '/games/a', exePath: '/games/a/a.exe',
    launchArgs: null, workdir: null, savePath: null, playTimeSeconds: 0, lastPlayedAt: null,
    notes: '原始备注', vndbId: null, bangumiId: null, twodfanId: null, sortOrder: 0,
    createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

test('diffGame reports a single changed field with a Chinese label', () => {
  const diffs = diffGame(game(), { title: '新标题' });
  assert.equal(diffs.length, 1);
  assert.deepEqual(diffs[0], { field: 'title', label: '标题', before: '原始标题', after: '新标题', changed: true });
});

test('diffGame keeps the field order used by the confirmation table', () => {
  const diffs = diffGame(game(), { rating: 9, developer: '新开发商', title: '新标题' });
  assert.deepEqual(diffs.map(diff => diff.field), ['title', 'developer', 'rating']);
});

test('diffGame ignores keys that are absent from the patch', () => {
  // 工具补丁只带要改的字段；把缺失键当成清空会让确认层显示一堆假修改。
  const diffs = diffGame(game(), { rating: 8 });
  assert.deepEqual(diffs.map(diff => diff.field), ['rating']);
});

test('diffGame drops fields whose value does not actually change', () => {
  assert.deepEqual(diffGame(game(), { title: '原始标题', rating: 7 }), []);
});

test('diffGame treats null and empty string as the same value', () => {
  // 后端把「没填」存成 null，界面清空后提交的是空串，两者不该算一次修改。
  assert.deepEqual(diffGame(game({ notes: null }), { notes: '' }), []);
  assert.deepEqual(diffGame(game({ notes: '' }), { notes: null }), []);
});

test('diffGame translates game status into readable Chinese', () => {
  const diffs = diffGame(game({ status: 'unplayed' }), { status: 'completed' });
  assert.equal(diffs[0].label, '状态');
  assert.equal(diffs[0].before, '未游玩');
  assert.equal(diffs[0].after, '已通关');
});

test('diffGame formats rating with one decimal and favorite as words', () => {
  const diffs = diffGame(game({ rating: 7, favorite: 0 }), { rating: 9.5, favorite: 1 });
  const byField = Object.fromEntries(diffs.map(diff => [diff.field, diff]));
  assert.equal(byField.rating.before, '7.0');
  assert.equal(byField.rating.after, '9.5');
  assert.equal(byField.favorite.before, '未收藏');
  assert.equal(byField.favorite.after, '已收藏');
});

test('diffGame reads boolean favorite from tool arguments the same way', () => {
  const diffs = diffGame(game({ favorite: 0 }), { favorite: true });
  assert.equal(diffs[0].after, '已收藏');
});

test('diffGame still detects a change hidden beyond the display limit', () => {
  // 两段简介前 240 字完全相同、后面才不同：若用截断文本比较就会被判成没变化而漏改。
  const shared = 'A'.repeat(240);
  const before = game({ description: `${shared}${'B'.repeat(60)}` });
  const diffs = diffGame(before, { description: `${shared}${'C'.repeat(60)}` });
  assert.equal(diffs.length, 1);
  assert.match(diffs[0].before, /共 300 字/);
  assert.match(diffs[0].after, /共 300 字/);
});

test('diffGame shows paths and launch arguments with their own labels', () => {
  const diffs = diffGame(game(), { installPath: '/games/b', launchArgs: '-windowed', workdir: '/games/b' });
  assert.deepEqual(diffs.map(diff => diff.label), ['安装路径', '启动参数', '工作目录']);
});

test('diffSummary names every changed field', () => {
  const diffs = diffGame(game(), { title: '新标题', rating: 9, status: 'playing' });
  assert.equal(diffSummary(diffs), '将修改 3 项：标题、评分、状态');
});

test('diffSummary handles a single field and an empty list', () => {
  assert.equal(diffSummary(diffGame(game(), { title: '新标题' })), '将修改 1 项：标题');
  assert.equal(diffSummary([]), '没有需要修改的项');
});

test('isDestructive flags clearing a field that had content', () => {
  const diffs = diffGame(game(), { notes: '' });
  assert.equal(isDestructive(diffs), true);
  assert.deepEqual(destructiveFields(diffs), ['备注']);
});

test('isDestructive ignores filling an empty field and plain edits', () => {
  assert.equal(isDestructive(diffGame(game({ notes: null }), { notes: '补一句' })), false);
  assert.equal(isDestructive(diffGame(game(), { title: '新标题' })), false);
  assert.equal(isDestructive([]), false);
});

test('isDestructive lists every cleared field', () => {
  const diffs = diffGame(game(), { developer: '', notes: '', savePath: null });
  assert.equal(isDestructive(diffs), true);
  assert.deepEqual(destructiveFields(diffs), ['开发商', '备注']);
});

test('EMPTY_VALUE is the shared placeholder used by the confirmation table', () => {
  // 组件直接用这个常量渲染空格子，避免两处文案漂移。
  assert.equal(EMPTY_VALUE, '（空）');
});
