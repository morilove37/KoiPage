import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeWindow,
  estimateGridRowHeight,
  LIST_ROW_HEIGHT,
} from '../src/features/library/virtual-window.ts';

const base = {
  scrollTop: 0,
  viewportHeight: 900,
  itemHeight: 300,
  columns: 4,
  total: 100,
  overscan: 0,
};

test('首屏从 0 开始并渲染满一屏（网格按行对齐）', () => {
  const range = computeWindow(base);
  assert.equal(range.start, 0);
  // 视口 900 / 行高 300 = 3 行，4 列 → 12 个条目。
  assert.equal(range.end, 12);
  assert.equal(range.topPadding, 0);
  // 100 条 / 4 列 = 25 行，已渲染 3 行 → 22 行占位。
  assert.equal(range.bottomPadding, 22 * 300);
});

test('中段滚动时上下都有占位且区间长度恒定', () => {
  const range = computeWindow({ ...base, scrollTop: 3000 });
  // 3000 / 300 = 第 10 行开始可见。
  assert.equal(range.start, 40);
  assert.equal(range.end, 52);
  assert.equal(range.topPadding, 10 * 300);
  assert.equal(range.bottomPadding, (25 - 13) * 300);
});

test('滚到底部时下占位为 0 且区间不越界', () => {
  const range = computeWindow({ ...base, scrollTop: 25 * 300 });
  assert.equal(range.end, 100);
  assert.equal(range.bottomPadding, 0);
  assert.ok(range.start < range.end);
  assert.ok(range.end <= 100);
});

test('总数小于一屏时全部渲染且没有占位', () => {
  const range = computeWindow({ ...base, total: 5 });
  assert.deepEqual(range, { start: 0, end: 5, topPadding: 0, bottomPadding: 0 });
});

test('空列表返回全零区间', () => {
  assert.deepEqual(computeWindow({ ...base, total: 0 }), {
    start: 0,
    end: 0,
    topPadding: 0,
    bottomPadding: 0,
  });
});

test('columns = 1 时按列表模式逐条计算', () => {
  const range = computeWindow({
    ...base,
    columns: 1,
    itemHeight: LIST_ROW_HEIGHT,
    total: 500,
    viewportHeight: 640,
  });
  // 640 / 64 = 10 行。
  assert.equal(range.start, 0);
  assert.equal(range.end, 10);
  assert.equal(range.bottomPadding, (500 - 10) * LIST_ROW_HEIGHT);
});

test('overscan 向外扩张但不会越过首尾', () => {
  const head = computeWindow({ ...base, scrollTop: 0, overscan: 2 });
  assert.equal(head.start, 0, '首屏上方不能再往前扩张');
  assert.equal(head.end, 20, '下方多渲染 2 行 = 8 个条目');

  const tail = computeWindow({ ...base, scrollTop: 25 * 300, overscan: 5 });
  assert.equal(tail.end, 100, '末尾之后不能越界');
  assert.equal(tail.bottomPadding, 0);
});

test('负数与 NaN 输入被夹住而不是算出负区间', () => {
  const range = computeWindow({
    ...base,
    scrollTop: -500,
    viewportHeight: -100,
    itemHeight: 0,
    columns: 0,
    total: 10,
    overscan: -3,
  });
  assert.ok(range.start >= 0);
  assert.ok(range.end > range.start);
  assert.ok(range.end <= 10);
  assert.ok(range.topPadding >= 0);
  assert.ok(range.bottomPadding >= 0);
});

test('列数变化时同一 scrollTop 会落到不同条目', () => {
  const four = computeWindow({ ...base, scrollTop: 300, columns: 4 });
  const two = computeWindow({ ...base, scrollTop: 300, columns: 2 });
  // 两者都从第 1 行开始，但每行条目数不同，起点下标不同。
  assert.equal(four.start, 4);
  assert.equal(two.start, 2);
});

test('末行不满时 end 收敛到 total 而不是补齐整行', () => {
  const range = computeWindow({ ...base, total: 10, scrollTop: 2 * 300 });
  // 10 条 / 4 列 = 3 行，最后一行只有 2 条。
  assert.equal(range.end, 10);
  assert.equal(range.bottomPadding, 0);
});

test('滚动位置恰好在行边界时不重复渲染上一行', () => {
  const range = computeWindow({ ...base, scrollTop: 900 });
  // 900 / 300 = 正好第 3 行，起点必须是 12 而不是 8。
  assert.equal(range.start, 12);
  assert.equal(range.topPadding, 900);
});

test('estimateGridRowHeight 随列数变窄而变高', () => {
  const wide = estimateGridRowHeight({ containerWidth: 1200, columns: 6 });
  const narrow = estimateGridRowHeight({ containerWidth: 1200, columns: 2 });
  assert.ok(narrow > wide, '列少 → 卡片宽 → 封面更高');
  // 封面 3:4 + 文字区，行高必须大于文字区本身。
  assert.ok(wide > 110);
});
