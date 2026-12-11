import assert from "node:assert/strict";
import test from "node:test";

import { canReorder, dropIndex, moveItem, moveToSlot, orderedIds, projectedIndex } from "../src/features/library/manual-order.ts";

test("moving forward lands the item at the requested visual slot", () => {
  const items = ["a", "b", "c", "d"];
  // Dropping "a" on slot 3 must produce a,b,c,d -> b,c,a,d, not b,c,d,a.
  assert.deepEqual(moveItem(items, 0, 3), ["b", "c", "a", "d"]);
});

test("moving backward does not need the off-by-one correction", () => {
  assert.deepEqual(moveItem(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
});

test("a no-op move returns an equal array without mutating the source", () => {
  const items = ["a", "b", "c"];
  const next = moveItem(items, 1, 1);
  assert.deepEqual(next, items);
  assert.notEqual(next, items);
});

test("out-of-range sources are ignored instead of corrupting the order", () => {
  const items = ["a", "b"];
  assert.deepEqual(moveItem(items, -1, 0), ["a", "b"]);
  assert.deepEqual(moveItem(items, 9, 0), ["a", "b"]);
});

test("targets past the end clamp to the last slot", () => {
  assert.deepEqual(moveItem(["a", "b", "c"], 0, 99), ["b", "c", "a"]);
});

test("only manual sorting accepts a drag", () => {
  assert.equal(canReorder("manual"), true);
  assert.equal(canReorder("title"), false);
  assert.equal(canReorder("rating"), false);
});

test("the submitted order contains only the visible rows", () => {
  assert.deepEqual(orderedIds([{ id: 7 }, { id: 3 }]), [7, 3]);
});

// 拖放拿到的是「指针压在哪一格、压在该格的前半还是后半」，换算成插入位置时
// 差一个 1 就会让卡片稳定落在鼠标的另一侧，所以两个方向都要钉住。
test("dropping on the front half inserts before the target", () => {
  assert.deepEqual(moveToSlot(["a", "b", "c", "d"], 3, 0, false), ["d", "a", "b", "c"]);
});

test("dropping on the back half inserts after the target", () => {
  assert.deepEqual(moveToSlot(["a", "b", "c", "d"], 0, 2, true), ["b", "c", "a", "d"]);
});

test("dropping on the back half of the next card swaps them", () => {
  // 拖 a 压到 b 的后半：a 要落到 b 后面，变成 b,a,c。
  assert.deepEqual(moveToSlot(["a", "b", "c"], 0, 1, true), ["b", "a", "c"]);
});

test("dropping on the front half of the previous card swaps them back", () => {
  // 拖 c 压到 b 的前半：c 要落到 b 前面，变成 a,c,b。
  assert.deepEqual(moveToSlot(["a", "b", "c"], 2, 1, false), ["a", "c", "b"]);
});

test("dropping a card on its own halves never changes the order", () => {
  // 指针还压在自己身上时调用方会先过滤掉落点，这里也确认换算不会自伤。
  assert.deepEqual(moveToSlot(["a", "b", "c"], 1, 1, false), ["a", "b", "c"]);
  assert.deepEqual(moveToSlot(["a", "b", "c"], 1, 1, true), ["a", "b", "c"]);
});

test("an out-of-range target slot appends to the end", () => {
  assert.deepEqual(moveToSlot(["a", "b", "c"], 0, 9, false), ["b", "c", "a"]);
});

test("the drop gap and shifted cards match the saved order in both directions", () => {
  const items = ["a", "b", "c", "d", "e"];
  for (const from of items.keys()) {
    for (const target of items.keys()) {
      for (const after of [false, true]) {
        const to = dropIndex(items.length, from, target, after);
        const preview = [];
        items.forEach((item, index) => { preview[projectedIndex(index, from, to)] = item; });
        assert.equal(preview[to], items[from]);
        assert.deepEqual(preview, moveToSlot(items, from, target, after));
      }
    }
  }
});
