import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  batchUndoPatches,
  canUndoBatch,
  createBatchUndoSnapshot,
  planBatchUndo,
} from '../src/features/library/batch-undo.ts';

/** 只带 batch-undo 需要的字段；其余字段对快照逻辑无意义。 */
const game = (id, status, favorite) => ({ id, status, favorite });

test('only patches that touch restorable fields can be undone', () => {
  assert.equal(canUndoBatch({}), false);
  assert.equal(canUndoBatch({ addTagIds: [] }), false);
  assert.equal(canUndoBatch({ status: 'playing' }), true);
  assert.equal(canUndoBatch({ favorite: true }), true);
  assert.equal(canUndoBatch({ addTagIds: [3] }), true);
  assert.equal(canUndoBatch({ removeTagIds: [3] }), true);
});

test('status snapshot records each game\'s own previous status', () => {
  const games = [game(1, 'playing', 0), game(2, 'completed', 1)];
  const snapshot = createBatchUndoSnapshot(7, { status: 'backlog' }, [1, 2], games, new Map());
  assert.equal(snapshot.revision, 7);
  assert.equal(snapshot.count, 2);
  assert.deepEqual(snapshot.targets, [
    { id: 1, status: 'playing' },
    { id: 2, status: 'completed' },
  ]);
  // 两个游戏原来状态不同 → 必须拆成两条 patch，各自写回自己的旧值。
  assert.deepEqual(batchUndoPatches(snapshot), [
    { ids: [1], patch: { status: 'playing' } },
    { ids: [2], patch: { status: 'completed' } },
  ]);
});

test('favorite snapshot maps the old 0/1 back to a boolean patch', () => {
  const games = [game(1, 'playing', 0), game(2, 'playing', 1)];
  const snapshot = createBatchUndoSnapshot(1, { favorite: true }, [1, 2], games, new Map());
  assert.deepEqual(planBatchUndo(snapshot), [
    { id: 1, favorite: 0 },
    { id: 2, favorite: 1 },
  ]);
  assert.deepEqual(batchUndoPatches(snapshot), [
    { ids: [1], patch: { favorite: false } },
    { ids: [2], patch: { favorite: true } },
  ]);
});

test('untouched fields are not captured and not written back', () => {
  const games = [game(1, 'playing', 1)];
  const tags = new Map([[1, [4, 5]]]);
  const statusOnly = createBatchUndoSnapshot(1, { status: 'completed' }, [1], games, tags);
  assert.deepEqual(statusOnly.targets, [{ id: 1, status: 'playing' }]);
  const tagsOnly = createBatchUndoSnapshot(2, { addTagIds: [9] }, [1], games, tags);
  assert.deepEqual(tagsOnly.targets, [{ id: 1, tagIds: [4, 5] }]);
});

test('tag undo swaps add and remove instead of restoring a whole set', () => {
  const games = [game(1, 'playing', 0)];
  const tags = new Map([[1, [4, 5]]]);
  const snapshot = createBatchUndoSnapshot(3, { addTagIds: [9], removeTagIds: [4] }, [1], games, tags);
  // 原本加的 9 要减掉；原本减的 4 要加回；没动过的 5 不出现在计划里。
  assert.deepEqual(planBatchUndo(snapshot), [{ id: 1, addTagIds: [4], removeTagIds: [9] }]);
  assert.deepEqual(batchUndoPatches(snapshot), [
    { ids: [1], patch: { addTagIds: [4], removeTagIds: [9] } },
  ]);
  // 快照里的旧标签集合不能被后续修改污染。
  assert.deepEqual(tags.get(1), [4, 5]);
  assert.notEqual(snapshot.targets[0].tagIds, tags.get(1));
});

test('a tag that was both added and removed is only subtracted on undo', () => {
  const snapshot = createBatchUndoSnapshot(1, { addTagIds: [9], removeTagIds: [9, 4] }, [1], [game(1, 'playing', 0)], new Map([[1, []]]));
  // 9 同时加又减时「加」优先（后端语义），所以撤销只减 9；4 只减过，撤销加回。
  assert.deepEqual(planBatchUndo(snapshot), [{ id: 1, addTagIds: [4], removeTagIds: [9] }]);
});

test('rows missing from memory are skipped, matching the backend skip', () => {
  const snapshot = createBatchUndoSnapshot(1, { status: 'backlog' }, [1, 2, 3], [game(1, 'playing', 0)], new Map());
  assert.deepEqual(snapshot.targets.map((target) => target.id), [1]);
});

test('empty targets produce no write-back patches', () => {
  const snapshot = createBatchUndoSnapshot(1, { status: 'backlog' }, [1], [], new Map());
  assert.deepEqual(planBatchUndo(snapshot), []);
  assert.deepEqual(batchUndoPatches(snapshot), []);
});

test('status and favorite and tags in one patch are restored together', () => {
  const games = [game(1, 'playing', 1)];
  const snapshot = createBatchUndoSnapshot(1, { status: 'backlog', favorite: false, addTagIds: [8] }, [1], games, new Map([[1, [2]]]));
  assert.deepEqual(batchUndoPatches(snapshot), [
    { ids: [1], patch: { status: 'playing', favorite: true, removeTagIds: [8] } },
  ]);
});
