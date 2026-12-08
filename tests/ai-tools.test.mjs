import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolExecutor, TOOLS } from '../src/features/ai/agent.ts';
import { isDestructive } from '../src/features/ai/diff-model.ts';

/** 最小可用的依赖集合：只填新工具用到的部分，其余留空实现。 */
function fixture() {
  const writes = [];
  const confirmations = [];
  const games = [
    { id: 1, title: 'Alpha', status: 'unplayed', rating: 7, favorite: 0, developer: '原始开发商' },
    { id: 2, title: 'Beta', status: 'completed', rating: 9, favorite: 1 },
  ];
  let confirmAnswer = true;
  const deps = {
    list: async () => games,
    get: async id => ({ ...games.find(item => item.id === id), tags: [] }),
    tags: async () => [], stats: async () => ({ total: 2 }),
    update: async (id, patch) => { writes.push({ update: id, patch }); return { ...games[0], ...patch }; },
    open: async () => {}, launch: async () => ({ kind: 'started' }),
    confirmLaunch: async () => true, changed: () => {},
    confirm: async preview => { confirmations.push(preview); return confirmAnswer; },
    batchUpdate: async () => 0,
    searchMetadata: async query => ({
      candidates: [
        { provider: 'vndb', externalId: 'v1', title: `${query} 条目`, developer: '制作组', releaseDate: '2024-01-01', rating: 8, coverUrl: 'https://example.invalid/c.jpg' },
        { provider: 'bangumi', externalId: 'b1', title: `${query} 条目`, rating: 7 },
      ],
      errors: [],
    }),
    metadataDetail: async () => ({}), applyMetadata: async () => ({ fieldsApplied: 0, tagsAdded: 0 }),
    folders: async () => [], saveFolders: async () => true,
    createTag: async (name) => ({ id: 9, name }),
    playHistory: async (gameId, days) => {
      writes.push({ playHistory: gameId ?? null, days });
      return [
        { gameId: 1, title: 'Alpha', startedAt: '2026-01-02T10:00:00Z', endedAt: '2026-01-02T10:30:00Z', durationSeconds: 1800 },
        { gameId: 1, title: 'Alpha', startedAt: '2026-01-03T10:00:00Z', endedAt: '2026-01-03T11:00:00Z', durationSeconds: 3600 },
      ];
    },
    routeProgress: {
      list: async gameId => [{ id: 4, gameId, route: '主线', ending: '', achievedAt: null, notes: null, position: 0 }],
      save: async (gameId, input) => { writes.push({ routeSave: gameId, input }); return { id: 5, gameId, route: input.route, ending: '', achievedAt: null, notes: null, position: 1 }; },
      remove: async routeId => { writes.push({ routeRemove: routeId }); },
    },
    saveBackup: {
      list: async () => [{ id: 'b1', createdAt: '2026-01-01T00:00:00Z', reason: 'manual', files: 3, bytes: 1024, sourcePath: 'SECRET' }],
      create: async gameId => { writes.push({ backupCreate: gameId }); return { id: 'b2', createdAt: '2026-01-03T00:00:00Z', reason: 'manual', files: 4, bytes: 2048, sourcePath: 'SECRET' }; },
      diff: async (gameId, beforeId, afterId) => { writes.push({ backupDiff: gameId, beforeId, afterId }); return { before: beforeId, after: afterId, added: [], removed: [], changed: [], unchanged: 3 }; },
    },
  };
  return { writes, confirmations, deps, setConfirm: value => { confirmAnswer = value; }, execute: createToolExecutor(deps) };
}

const call = (name, args = {}, id = 'c1') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

/** 新工具必须先被 list_games 带出来的 ID 才算数。 */
async function primed(fixture) {
  await fixture.execute(call('list_games', {}));
  return fixture;
}

test('get_play_history defaults to the last 30 days', async () => {
  const f = await primed(fixture());
  const result = await f.execute(call('get_play_history', {}));
  assert.deepEqual(f.writes[0], { playHistory: null, days: 30 });
  assert.equal(result.days, 30);
  assert.equal(result.sessions.length, 2);
  assert.equal(result.sessions[1].minutes, 60);
  assert.equal(result.totalSeconds, 5400);
});

test('get_play_history rejects an unknown game id and out-of-range days', async () => {
  const f = await primed(fixture());
  await assert.rejects(f.execute(call('get_play_history', { gameId: 99 })), /请先查询游戏/);
  await assert.rejects(f.execute(call('get_play_history', { days: 0 })), /days/);
  await assert.rejects(f.execute(call('get_play_history', { days: 400 })), /days/);
});

test('get_play_history needs no confirmation because it only reads', async () => {
  const f = await primed(fixture());
  await f.execute(call('get_play_history', { gameId: 1, days: 7 }));
  assert.deepEqual(f.confirmations, []);
});

test('bulk_search_metadata caps the batch at ten games', async () => {
  const f = await primed(fixture());
  const tooMany = Array.from({ length: 11 }, (_, index) => (index % 2) + 1);
  await assert.rejects(f.execute(call('bulk_search_metadata', { gameIds: tooMany })), /最多查询 10 部/);
});

test('bulk_search_metadata returns trimmed candidates per game', async () => {
  const f = await primed(fixture());
  const result = await f.execute(call('bulk_search_metadata', { gameIds: [1, 2] }));
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].title, 'Alpha');
  assert.deepEqual(result.results[0].candidates[0], {
    source: 'vndb', externalId: 'v1', title: 'Alpha 条目', developer: '制作组',
    releaseDate: '2024-01-01', score: 8, coverUrl: 'https://example.invalid/c.jpg',
  });
  assert.equal(result.results[1].candidates.length, 2);
});

test('manage_route_progress lists without asking and confirms before saving', async () => {
  const f = await primed(fixture());
  const listed = await f.execute(call('manage_route_progress', { action: 'list', gameId: 1 }));
  assert.equal(listed.routes.length, 1);
  assert.deepEqual(f.confirmations, []);

  const saved = await f.execute(call('manage_route_progress', { action: 'save', gameId: 1, name: '真结局', achieved: true }));
  assert.equal(f.confirmations.length, 1);
  assert.match(f.confirmations[0].title, /真结局/);
  assert.deepEqual(f.writes.find(item => item.routeSave), { routeSave: 1, input: { route: '真结局', achieved: true } });
  assert.equal(saved.route.route, '真结局');
});

test('manage_route_progress cancels the save when the user declines', async () => {
  const f = await primed(fixture());
  f.setConfirm(false);
  const result = await f.execute(call('manage_route_progress', { action: 'save', gameId: 1, name: '真结局' }));
  assert.equal(result.cancelled, true);
  assert.equal(f.writes.some(item => item.routeSave), false);
});

test('manage_route_progress delete needs an existing route id', async () => {
  const f = await primed(fixture());
  await assert.rejects(f.execute(call('manage_route_progress', { action: 'delete', gameId: 1, routeId: 404 })), /路线记录不存在/);
  const result = await f.execute(call('manage_route_progress', { action: 'delete', gameId: 1, routeId: 4 }));
  assert.equal(result.deleted, 4);
  assert.deepEqual(f.writes.find(item => item.routeRemove), { routeRemove: 4 });
});

test('manage_save_backup only exposes list, create and diff', async () => {
  const tool = TOOLS.find(item => item.function.name === 'manage_save_backup');
  assert.deepEqual(tool.function.parameters.properties.action.enum, ['list', 'create', 'diff']);
  const f = await primed(fixture());
  await assert.rejects(f.execute(call('manage_save_backup', { action: 'restore', gameId: 1, backupId: 'b1' })), /备份操作无效/);
});

test('manage_save_backup diffs two backups in order', async () => {
  const f = await primed(fixture());
  await f.execute(call('manage_save_backup', { action: 'diff', gameId: 1, backupId: 'b2', otherBackupId: 'b1' }));
  assert.deepEqual(f.writes.find(item => item.backupDiff), { backupDiff: 1, beforeId: 'b1', afterId: 'b2' });
});

test('manage_save_backup rejects comparing a backup with itself', async () => {
  const f = await primed(fixture());
  await assert.rejects(f.execute(call('manage_save_backup', { action: 'diff', gameId: 1, backupId: 'b1', otherBackupId: 'b1' })), /两个不同的备份/);
});

test('manage_save_backup confirms before creating a snapshot', async () => {
  const f = await primed(fixture());
  f.setConfirm(false);
  const result = await f.execute(call('manage_save_backup', { action: 'create', gameId: 1 }));
  assert.equal(result.cancelled, true);
  assert.equal(f.writes.some(item => item.backupCreate), false);
});

test('write tools show a field diff before touching the database', async () => {
  const f = await primed(fixture());
  await f.execute(call('update_game', { id: 1, title: '新标题', rating: 9 }));
  const preview = f.confirmations.at(-1);
  assert.equal(preview.diffs.length, 2);
  assert.equal(preview.detail, '将修改 2 项：标题、评分');
  assert.deepEqual(preview.diffs.map(diff => diff.field), ['title', 'rating']);
});

test('clearing a field is flagged as destructive in the preview', async () => {
  const f = await primed(fixture());
  // 标题不允许清空（会被参数校验拦下），所以用开发商验证「清空」这一路。
  await f.execute(call('update_game', { id: 1, developer: null }));
  const preview = f.confirmations.at(-1);
  assert.equal(preview.diffs[0].field, 'developer');
  assert.equal(preview.diffs[0].after, '');
  assert.equal(preview.detail, '将修改 1 项：开发商');
  assert.equal(isDestructive(preview.diffs), true);
});

test('bulk_update merges the same field across games into one row', async () => {
  const f = await primed(fixture());
  await f.execute(call('bulk_update', { ids: [1, 2], status: 'on_hold' }));
  const preview = f.confirmations.at(-1);
  assert.equal(preview.diffs.length, 1);
  assert.equal(preview.diffs[0].field, 'status');
  assert.equal(preview.diffs[0].after, '搁置');
  // 两部游戏的原状态不同，合并后应当两个都列出来。
  assert.match(preview.diffs[0].before, /未游玩/);
  assert.match(preview.diffs[0].before, /已通关/);
});
