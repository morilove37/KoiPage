import assert from "node:assert/strict";
import test from "node:test";

import {
  STEP,
  canMoveDown,
  canMoveUp,
  dedupeById,
  indexOfId,
  isQueued,
  moveById,
  moveItem,
  normalizePositions,
  newBacklogGameIds,
  queueCandidates,
  totalPlayTime,
} from "../src/features/backlog/model.ts";

const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
const ids = (list) => list.map((item) => item.id);

test("拖入队列只追加新游戏，并保持拖动批次的顺序", () => {
  assert.deepEqual(newBacklogGameIds([4, 2, 4, 5, 1, 8], items), [4, 5, 8]);
  assert.deepEqual(newBacklogGameIds([3, 1, 3], items), []);
  assert.deepEqual(newBacklogGameIds([], items), []);
});

test("STEP 是 1，一次只走一格", () => {
  assert.equal(STEP, 1);
});

test("moveItem 上移一格", () => {
  assert.deepEqual(ids(moveItem(items, 1, -1)), [2, 1, 3]);
});

test("moveItem 下移一格", () => {
  assert.deepEqual(ids(moveItem(items, 1, 1)), [1, 3, 2]);
});

test("moveItem 在顶部上移时保持原顺序", () => {
  assert.deepEqual(ids(moveItem(items, 0, -1)), [1, 2, 3]);
});

test("moveItem 在队尾下移时保持原顺序", () => {
  assert.deepEqual(ids(moveItem(items, 2, 1)), [1, 2, 3]);
});

test("moveItem 不修改入参数组", () => {
  const source = [{ id: 1 }, { id: 2 }];
  moveItem(source, 0, 1);
  assert.deepEqual(ids(source), [1, 2]);
});

test("moveItem 对越界下标与 0 位移不抛错", () => {
  assert.deepEqual(ids(moveItem(items, -1, 1)), [1, 2, 3]);
  assert.deepEqual(ids(moveItem(items, 9, 1)), [1, 2, 3]);
  assert.deepEqual(ids(moveItem(items, 1, 0)), [1, 2, 3]);
  assert.deepEqual(ids(moveItem([], 0, 1)), []);
});

test("indexOfId 找到与找不到", () => {
  assert.equal(indexOfId(items, 2), 1);
  assert.equal(indexOfId(items, 99), -1);
});

test("moveById 报告是否真的移动了", () => {
  const up = moveById(items, 2, -1);
  assert.deepEqual(ids(up.items), [2, 1, 3]);
  assert.equal(up.moved, true);

  const blocked = moveById(items, 1, -1);
  assert.deepEqual(ids(blocked.items), [1, 2, 3]);
  assert.equal(blocked.moved, false);

  const missing = moveById(items, 99, 1);
  assert.equal(missing.moved, false);
  assert.deepEqual(ids(missing.items), [1, 2, 3]);
});

test("canMoveUp / canMoveDown 反映边界", () => {
  assert.equal(canMoveUp(items, 1), false);
  assert.equal(canMoveUp(items, 2), true);
  assert.equal(canMoveDown(items, 2), true);
  assert.equal(canMoveDown(items, 3), false);
  assert.equal(canMoveUp(items, 99), false);
  assert.equal(canMoveDown(items, 99), false);
  assert.equal(canMoveUp([], 1), false);
});

test("dedupeById 只保留第一次出现的项", () => {
  const dirty = [{ id: 1 }, { id: 2 }, { id: 1 }, { id: 3 }, { id: 2 }];
  assert.deepEqual(ids(dedupeById(dirty)), [1, 2, 3]);
  assert.deepEqual(dedupeById([]), []);
});

test("isQueued 判断是否已在队列", () => {
  assert.equal(isQueued(items, 2), true);
  assert.equal(isQueued(items, 4), false);
  assert.equal(isQueued([], 1), false);
});

test("normalizePositions 把序号压实成 1..n", () => {
  const result = normalizePositions([{ id: 7 }, { id: 3 }, { id: 9 }]);
  assert.deepEqual(
    result.map((item) => [item.id, item.position]),
    [
      [7, 1],
      [3, 2],
      [9, 3],
    ],
  );
  assert.deepEqual(normalizePositions([]), []);
});

test("normalizePositions 保留额外字段", () => {
  const [first] = normalizePositions([{ id: 1, title: "A", position: 99 }]);
  assert.equal(first.title, "A");
  assert.equal(first.position, 1);
});

test("totalPlayTime 累加并忽略负数", () => {
  assert.equal(totalPlayTime([{ playTimeSeconds: 60 }, { playTimeSeconds: 120 }]), 180);
  assert.equal(totalPlayTime([{ playTimeSeconds: -50 }, { playTimeSeconds: 30 }]), 30);
  assert.equal(totalPlayTime([]), 0);
});

test("queueCandidates 排除已排队的游戏", () => {
  const library = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
  assert.deepEqual(ids(queueCandidates(library, [{ id: 2 }, { id: 4 }])), [1, 3]);
  assert.deepEqual(ids(queueCandidates(library, [])), [1, 2, 3, 4]);
  assert.deepEqual(queueCandidates([], items), []);
});

test("连续上移可以把队尾元素推到队首", () => {
  let list = [{ id: 1 }, { id: 2 }, { id: 3 }];
  list = moveById(list, 3, -1).items;
  list = moveById(list, 3, -1).items;
  assert.deepEqual(ids(list), [3, 1, 2]);
  assert.equal(moveById(list, 3, -1).moved, false);
});
