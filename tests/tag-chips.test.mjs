import assert from "node:assert/strict";
import test from "node:test";

import { isHighlightedChip, orderTagChips } from "../src/features/library/tag-chips.ts";

const tag = (id, name) => ({ id, name, color: null });

test("without highlights the layout is a plain slice", () => {
  const tags = [tag(1, "纯爱"), tag(2, "NTR"), tag(3, "汉化"), tag(4, "剧情向")];
  assert.deepEqual(orderTagChips(tags, undefined, 3).visible.map((item) => item.id), [1, 2, 3]);
  assert.equal(orderTagChips(tags, undefined, 3).hidden, 1);
  assert.deepEqual(orderTagChips(tags, [], 4).hidden, 0);
});

test("matched tags take the visible slots first", () => {
  const tags = [tag(1, "纯爱"), tag(2, "NTR"), tag(3, "汉化"), tag(4, "剧情向"), tag(5, "校园")];
  const layout = orderTagChips(tags, [5, 4], 3);
  assert.deepEqual(layout.visible.map((item) => item.id), [4, 5, 1]);
  assert.equal(layout.hidden, 2);
});

test("more matches than slots keep every slot a match", () => {
  const tags = [tag(1, "纯爱"), tag(2, "NTR"), tag(3, "汉化"), tag(4, "剧情向")];
  const layout = orderTagChips(tags, [4, 3, 2, 1], 3);
  assert.deepEqual(layout.visible.map((item) => item.id), [1, 2, 3]);
  assert.equal(layout.hidden, 1);
});

test("an unknown highlight id changes nothing and never pads the row", () => {
  const tags = [tag(1, "纯爱"), tag(2, "NTR")];
  const layout = orderTagChips(tags, [99], 3);
  assert.deepEqual(layout.visible.map((item) => item.id), [1, 2]);
  assert.equal(layout.hidden, 0);
});

test("limit 0 hides every chip", () => {
  const tags = [tag(1, "纯爱"), tag(2, "NTR")];
  assert.deepEqual(orderTagChips(tags, [1], 0).visible, []);
  assert.equal(orderTagChips(tags, [1], 0).hidden, 2);
});

test("isHighlightedChip only answers for listed ids", () => {
  assert.equal(isHighlightedChip(tag(7, "纯爱"), [7, 8]), true);
  assert.equal(isHighlightedChip(tag(9, "纯爱"), [7, 8]), false);
  assert.equal(isHighlightedChip(tag(7, "纯爱"), undefined), false);
});