import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createImportRequestGate,
  filterImportItems,
  importItemKey,
  importQueryTerms,
  markImportItemsInLibrary,
  matchesImportTitle,
} from '../src/features/settings/collection-import-filter.ts';
import {
  addMergeTotals,
  applyLocalMerge,
  buildMergePlan,
  createMergeSelections,
  duplicateGroupKey,
  emptyMergeTotals,
  normalizeSelection,
} from '../src/features/settings/duplicate-merge-model.ts';
import {
  gameDetailPath,
  isRowActivationKey,
  isValidGameId,
  shouldOpenGameRow,
} from '../src/features/settings/game-row-link.ts';
import {
  isEditableSettingsTarget,
  shouldFocusSettingsSearch,
} from '../src/features/settings/settings-shortcut.ts';

/* ------------------------------------------------------------------ */
/* Account-collection import: title search, status filter, cancel gate */
/* ------------------------------------------------------------------ */

const ITEMS = [
  { source: 'bangumi', externalId: '1', title: 'Steins;Gate', originalTitle: 'シュタインズ・ゲート', developer: '5pb.', status: 'completed', alreadyInLibrary: false },
  { source: 'bangumi', externalId: '2', title: 'CLANNAD', originalTitle: 'CLANNAD', developer: 'Key', status: 'playing', alreadyInLibrary: true },
  { source: 'vndb', externalId: 'v17', title: 'Ever17 -the out of infinity-', originalTitle: 'Ever17', developer: 'KID', status: 'plan', alreadyInLibrary: false },
];

test('收藏导入：查询词按空白拆分并统一小写，空查询不产生词', () => {
  assert.deepEqual(importQueryTerms('   '), []);
  assert.deepEqual(importQueryTerms(' Ever17   KID '), ['ever17', 'kid']);
});

test('收藏导入：标题搜索匹配标题、原名、开发商与外部 ID，多词需全部命中', () => {
  assert.equal(matchesImportTitle(ITEMS[0], 'steins'), true);
  assert.equal(matchesImportTitle(ITEMS[0], 'シュタインズ'), true);
  assert.equal(matchesImportTitle(ITEMS[1], 'key'), true);
  assert.equal(matchesImportTitle(ITEMS[2], 'v17'), true);
  assert.equal(matchesImportTitle(ITEMS[2], 'kid ever17'), true);
  assert.equal(matchesImportTitle(ITEMS[2], 'kid steins'), false);
  assert.equal(matchesImportTitle({ title: 'Only title' }, 'only'), true);
  assert.equal(matchesImportTitle(ITEMS[0], '   '), true);
  assert.equal(matchesImportTitle(ITEMS[1], 'ever17'), false);
});

test('收藏导入：状态筛选与标题搜索可叠加，缺失状态的条目不受状态筛选影响', () => {
  assert.deepEqual(filterImportItems(ITEMS).map(item => item.externalId), ['1', '2', 'v17']);
  assert.deepEqual(filterImportItems(ITEMS, { status: 'all' }).map(item => item.externalId), ['1', '2', 'v17']);
  assert.deepEqual(filterImportItems(ITEMS, { status: 'completed' }).map(item => item.externalId), ['1']);
  assert.deepEqual(filterImportItems(ITEMS, { status: 'plan', query: 'ever' }).map(item => item.externalId), ['v17']);
  assert.deepEqual(filterImportItems(ITEMS, { query: 'key' }).map(item => item.externalId), ['2']);
  assert.deepEqual(filterImportItems(ITEMS, { status: 'playing', query: 'steins' }), []);
  const noStatus = [{ source: 'vndb', externalId: 'x', title: 'No status' }];
  assert.equal(filterImportItems(noStatus, { status: 'completed' }).length, 1);
});

test('收藏导入：导入成功后只标记命中的条目且不修改原对象', () => {
  assert.equal(importItemKey(ITEMS[0]), 'bangumi:1');
  const untouched = markImportItemsInLibrary(ITEMS, new Set());
  assert.notEqual(untouched, ITEMS);
  assert.deepEqual(untouched, ITEMS);
  const marked = markImportItemsInLibrary(ITEMS, new Set(['bangumi:1', 'vndb:v17']));
  assert.deepEqual(marked.map(item => item.alreadyInLibrary), [true, true, true]);
  assert.equal(ITEMS[0].alreadyInLibrary, false, '原数组中的对象不应被就地修改');
  assert.equal(marked[1], ITEMS[1], '未命中的条目保持原引用');
});

test('收藏导入：取消令牌让迟到的结果与错误全部失效，且计数只统计在途取消', () => {
  const gate = createImportRequestGate();
  assert.equal(gate.isCurrent(0), false);
  const first = gate.begin();
  assert.equal(gate.isCurrent(first), true);
  const second = gate.begin();
  assert.equal(gate.isCurrent(first), false, '新请求开始后旧请求自动过期');
  assert.equal(gate.isCurrent(second), true);
  gate.cancel();
  assert.equal(gate.isCurrent(second), false, '取消后在途请求的结果必须被忽略');
  assert.equal(gate.cancelledCount(), 1);
  gate.cancel();
  assert.equal(gate.cancelledCount(), 1, '没有在途请求时重复取消不增加计数');
  const third = gate.begin();
  assert.equal(gate.isCurrent(third), true);
  assert.equal(gate.isCurrent(second), false);
  assert.equal(gate.cancelledCount(), 1);
});

/* ------------------------------------------------------------------ */
/* Duplicate merge: batch plan, local snapshot update, totals          */
/* ------------------------------------------------------------------ */

const GROUPS = [
  { reason: 'sameInstall', entries: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }, { id: 3, title: 'C' }] },
  { reason: 'sameVndb', entries: [{ id: 10, title: 'X' }, { id: 11, title: 'Y' }] },
  { reason: 'sameBangumi', entries: [{ id: 20, title: 'P' }, { id: 21, title: 'Q' }] },
];

test('去重：默认选中每组第一条为主条目，其余为待合并重复项', () => {
  const selections = createMergeSelections(GROUPS);
  assert.deepEqual(selections, {
    0: { primaryId: 1, duplicateIds: [2, 3] },
    1: { primaryId: 10, duplicateIds: [11] },
    2: { primaryId: 20, duplicateIds: [21] },
  });
  assert.deepEqual(createMergeSelections([]), {});
});

test('去重：选择归一化只保留仍存在且未重复的重复项，缺失选择不自动勾选', () => {
  assert.deepEqual(normalizeSelection([], { primaryId: 1, duplicateIds: [2] }), { primaryId: -1, duplicateIds: [] });
  assert.deepEqual(normalizeSelection(GROUPS[0].entries, undefined), { primaryId: 1, duplicateIds: [] });
  assert.deepEqual(
    normalizeSelection(GROUPS[0].entries, { primaryId: 3, duplicateIds: [3, 2, 2, 99] }),
    { primaryId: 3, duplicateIds: [2] },
  );
  assert.deepEqual(
    normalizeSelection(GROUPS[0].entries, { primaryId: 99, duplicateIds: [1, 3] }),
    { primaryId: 1, duplicateIds: [3] },
  );
});

test('去重：批量计划包含所有勾选了重复项的组，并跳过未勾选或选择缺失的组', () => {
  const selections = createMergeSelections(GROUPS);
  selections[1] = { primaryId: 11, duplicateIds: [] };
  delete selections[2];
  const plan = buildMergePlan(GROUPS, selections);
  assert.deepEqual(plan, [{ groupIndex: 0, primaryId: 1, primaryTitle: 'A', duplicateIds: [2, 3] }]);
  selections[1] = { primaryId: 11, duplicateIds: [10] };
  selections[2] = { primaryId: 21, duplicateIds: [20] };
  assert.deepEqual(buildMergePlan(GROUPS, selections).map(item => [item.groupIndex, item.primaryId, item.primaryTitle, item.duplicateIds]), [
    [0, 1, 'A', [2, 3]],
    [1, 11, 'Y', [10]],
    [2, 21, 'Q', [20]],
  ]);
});

test('去重：组标识与条目顺序无关，用于在本地更新后保留批量勾选', () => {
  assert.equal(duplicateGroupKey(GROUPS[0]), 'sameInstall::1,2,3');
  assert.equal(
    duplicateGroupKey({ reason: 'sameInstall', entries: [{ id: 3, title: 'C' }, { id: 1, title: 'A' }, { id: 2, title: 'B' }] }),
    duplicateGroupKey(GROUPS[0]),
  );
  assert.notEqual(duplicateGroupKey(GROUPS[0]), duplicateGroupKey(GROUPS[1]));
});

test('去重：局部合并移除重复条目、重排后续组索引并保留其自定义选择', () => {
  const selections = createMergeSelections(GROUPS);
  selections[1] = { primaryId: 11, duplicateIds: [10] };
  const first = applyLocalMerge(GROUPS, selections, 1, [2]);
  assert.deepEqual(first.groups.map(group => group.entries.map(entry => entry.id)), [[1, 3], [10, 11], [20, 21]]);
  assert.deepEqual(first.selections, {
    0: { primaryId: 1, duplicateIds: [3] },
    1: { primaryId: 11, duplicateIds: [10] },
    2: { primaryId: 20, duplicateIds: [21] },
  });
  // Simulate the backend continuing from the merged snapshot: group 0 now fully merges and disappears.
  const second = applyLocalMerge(first.groups, first.selections, 1, [3]);
  assert.deepEqual(second.groups.map(group => group.entries.map(entry => entry.id)), [[10, 11], [20, 21]]);
  assert.deepEqual(second.selections, {
    0: { primaryId: 11, duplicateIds: [10] },
    1: { primaryId: 20, duplicateIds: [21] },
  });
});

test('去重：部分合并不自动勾选用户未勾选的条目，主条目被并入他组时回退', () => {
  const selection = { 0: { primaryId: 2, duplicateIds: [1] } };
  const result = applyLocalMerge([GROUPS[0]], selection, 2, [1]);
  assert.deepEqual(result.groups[0].entries.map(entry => entry.id), [2, 3]);
  assert.deepEqual(result.selections[0], { primaryId: 2, duplicateIds: [] });

  const fallback = applyLocalMerge([GROUPS[0]], { 0: { primaryId: 2, duplicateIds: [1, 3] } }, 2, [1, 3]);
  assert.deepEqual(fallback.groups, []);
  assert.deepEqual(fallback.selections, {});

  const primaryRemoved = applyLocalMerge([GROUPS[0]], { 0: { primaryId: 2, duplicateIds: [3] } }, 3, [2]);
  assert.deepEqual(primaryRemoved.groups[0].entries.map(entry => entry.id), [1, 3]);
  assert.deepEqual(primaryRemoved.selections[0], { primaryId: 3, duplicateIds: [] });
});

test('去重：本地更新忽略把自己列为主条目重复项、不修改入参', () => {
  const snapshot = JSON.stringify(GROUPS);
  const selections = createMergeSelections(GROUPS);
  const malformed = applyLocalMerge(GROUPS, selections, 1, [1]);
  assert.deepEqual(malformed.groups.map(group => group.entries.map(entry => entry.id)), GROUPS.map(group => group.entries.map(entry => entry.id)));
  assert.deepEqual(malformed.selections, selections);
  const merged = applyLocalMerge(GROUPS, selections, 1, [2]);
  assert.equal(JSON.stringify(GROUPS), snapshot, '原组列表不应被修改');
  assert.deepEqual(selections[0], { primaryId: 1, duplicateIds: [2, 3] }, '原选择不应被修改');
  assert.notEqual(merged.groups[0], GROUPS[0]);
  assert.deepEqual(merged.groups[2], GROUPS[2], '未受影响的组条目保持不变');
  assert.equal(merged.groups[2].entries[0], GROUPS[2].entries[0], '未受影响的组复用原条目对象');
  assert.deepEqual(merged.selections[2], selections[2], '未受影响的组保留原选择');
});

test('去重：批量累计报告把每组结果折叠成总数', () => {
  let totals = emptyMergeTotals();
  assert.deepEqual(totals, { groups: 0, mergedCount: 0, sessionsMoved: 0, tagsAdded: 0, routesAdded: 0, presetsAdded: 0 });
  totals = addMergeTotals(totals, { primaryId: 1, mergedCount: 2, sessionsMoved: 3, tagsAdded: 4, routesAdded: 1, presetsAdded: 2 });
  totals = addMergeTotals(totals, { mergedCount: 1, sessionsMoved: 0, tagsAdded: 2, routesAdded: 0, presetsAdded: 1 });
  assert.deepEqual(totals, { groups: 2, mergedCount: 3, sessionsMoved: 3, tagsAdded: 6, routesAdded: 1, presetsAdded: 3 });
});

/* ------------------------------------------------------------------ */
/* Issue/title row → game detail navigation                            */
/* ------------------------------------------------------------------ */

test('游戏行跳转：生成 /library/:id 路径并校验正整数 ID', () => {
  assert.equal(gameDetailPath(42), '/library/42');
  assert.equal(isValidGameId(1), true);
  assert.equal(isValidGameId(0), false);
  assert.equal(isValidGameId(-3), false);
  assert.equal(isValidGameId(1.5), false);
  assert.equal(isValidGameId(Number.NaN), false);
  assert.equal(isValidGameId(Number.MAX_SAFE_INTEGER + 1), false);
  assert.equal(isValidGameId('42'), false);
  assert.equal(isValidGameId(null), false);
});

test('游戏行跳转：仅普通左键点击非交互内容时跳转，控件与修饰键保持原行为', () => {
  const plain = { closest: () => null };
  const insideControl = { closest: (selector) => (selector.includes('input') ? {} : null) };
  assert.equal(shouldOpenGameRow({ button: 0 }, plain), true);
  assert.equal(shouldOpenGameRow({}, null), true);
  assert.equal(shouldOpenGameRow({ button: 0 }, { closest: () => null }), true);
  assert.equal(shouldOpenGameRow({ button: 0 }, insideControl), false);
  assert.equal(shouldOpenGameRow({ button: 0 }, { closest: () => { throw new Error('detached'); } }), true);
  assert.equal(shouldOpenGameRow({ button: 0, defaultPrevented: true }, plain), false);
  assert.equal(shouldOpenGameRow({ button: 1 }, plain), false);
  assert.equal(shouldOpenGameRow({ button: 0, ctrlKey: true }, plain), false);
  assert.equal(shouldOpenGameRow({ button: 0, metaKey: true }, plain), false);
  assert.equal(shouldOpenGameRow({ button: 0, shiftKey: true }, plain), false);
  assert.equal(shouldOpenGameRow({ button: 0, altKey: true }, plain), false);
});

test('游戏行跳转：键盘仅 Enter/空格 在非控件上触发', () => {
  assert.equal(isRowActivationKey({ key: 'Enter', target: { tagName: 'DIV' } }), true);
  assert.equal(isRowActivationKey({ key: ' ', target: undefined }), true);
  assert.equal(isRowActivationKey({ key: 'a', target: { tagName: 'DIV' } }), false);
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'input', 'button']) {
    assert.equal(isRowActivationKey({ key: 'Enter', target: { tagName } }), false, tagName);
    assert.equal(isRowActivationKey({ key: ' ', target: { tagName } }), false, tagName);
  }
});

/* ------------------------------------------------------------------ */
/* "/" search shortcut rules                                           */
/* ------------------------------------------------------------------ */

test('设置搜索快捷键：/ 聚焦搜索框，Shift 允许而 Ctrl/Meta/Alt 与其他键不触发', () => {
  const div = { tagName: 'DIV', closest: () => null };
  assert.equal(shouldFocusSettingsSearch({ key: '/' }, div), true);
  assert.equal(shouldFocusSettingsSearch({ key: '/', shiftKey: true }, div), true);
  assert.equal(shouldFocusSettingsSearch({ key: '/' }, null), true);
  assert.equal(shouldFocusSettingsSearch({ key: '/', ctrlKey: true }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: '/', metaKey: true }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: '/', altKey: true }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: 'a' }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: 'Enter' }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: '/', isComposing: true }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: '/', repeat: true }, div), false);
  assert.equal(shouldFocusSettingsSearch({ key: '/', defaultPrevented: true }, div), false);
});

test('设置搜索快捷键：输入框、可编辑区域与对话框内不抢占 /', () => {
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'input', 'textarea', 'select']) {
    assert.equal(isEditableSettingsTarget({ tagName }), true, tagName);
    assert.equal(shouldFocusSettingsSearch({ key: '/' }, { tagName }), false, tagName);
  }
  assert.equal(isEditableSettingsTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(shouldFocusSettingsSearch({ key: '/' }, { tagName: 'DIV', isContentEditable: true }), false);
  const inDialog = { tagName: 'DIV', closest: (selector) => (selector.includes('role="dialog"') ? {} : null) };
  assert.equal(isEditableSettingsTarget(inDialog), true);
  assert.equal(shouldFocusSettingsSearch({ key: '/' }, inDialog), false);
  const detached = { tagName: 'DIV', closest: () => { throw new Error('detached'); } };
  assert.equal(isEditableSettingsTarget(detached), false);
  assert.equal(shouldFocusSettingsSearch({ key: '/' }, detached), true);
  assert.equal(isEditableSettingsTarget(null), false);
  assert.equal(isEditableSettingsTarget(undefined), false);
  assert.equal(isEditableSettingsTarget({ tagName: 'DIV', closest: () => null }), false);
});
