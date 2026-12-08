import assert from "node:assert/strict";
import test from "node:test";

import { canReorder, moveItem, orderedIds } from "../src/features/library/manual-order.ts";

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
