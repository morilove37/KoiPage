import assert from "node:assert/strict";
import test from "node:test";

import { highlightRanges, splitHighlight } from "../src/features/search/highlight.ts";

test("无命中返回空数组", () => {
  assert.deepEqual(highlightRanges("恋与制作人", "zzz"), []);
});

test("空 needle 返回空数组", () => {
  assert.deepEqual(highlightRanges("恋与制作人", ""), []);
  assert.deepEqual(highlightRanges("恋与制作人", "   "), []);
});

test("空文本返回空数组", () => {
  assert.deepEqual(highlightRanges("", "恋"), []);
});

test("单命中返回一段区间", () => {
  // 「恋与制作人」逐字下标：恋0 与1 制2 作3 人4
  assert.deepEqual(highlightRanges("恋与制作人", "制作"), [[2, 4]]);
});

test("多命中返回多段区间", () => {
  assert.deepEqual(highlightRanges("abcXabc", "abc"), [[0, 3], [4, 7]]);
  assert.deepEqual(highlightRanges("恋爱恋爱", "恋"), [[0, 1], [2, 3]]);
});

test("大小写不敏感", () => {
  assert.deepEqual(highlightRanges("AliceSoft", "alice"), [[0, 5]]);
  assert.deepEqual(highlightRanges("alicesoft", "ALICE"), [[0, 5]]);
});

test("重叠命中被合并，不产生相邻的两个 mark", () => {
  // "aaaa" 里搜 "aa"：位置 0-2 与 1-3、2-4 全部相交，应合并成 [0,4]。
  assert.deepEqual(highlightRanges("aaaa", "aa"), [[0, 4]]);
  // "abcabc" 搜 "bca"：只有 [1,4] 一处（末尾不足 3 字），不会误报。
  assert.deepEqual(highlightRanges("abcabc", "bca"), [[1, 4]]);
});

test("相邻命中（刚好接上）也合并", () => {
  assert.deepEqual(highlightRanges("abab", "ab"), [[0, 4]]);
});

test("needle 首尾空白被裁掉", () => {
  assert.deepEqual(highlightRanges("恋与制作人", "  制作  "), [[2, 4]]);
});

test("全串命中返回整段", () => {
  assert.deepEqual(highlightRanges("恋", "恋"), [[0, 1]]);
});

test("splitHighlight：无命中返回单段普通文本", () => {
  assert.deepEqual(splitHighlight("恋与制作人", "zzz"), [{ text: "恋与制作人", matched: false }]);
  assert.deepEqual(splitHighlight("恋与制作人", ""), [{ text: "恋与制作人", matched: false }]);
});

test("splitHighlight：命中段与普通段交替", () => {
  assert.deepEqual(splitHighlight("恋与制作人", "制作"), [
    { text: "恋与", matched: false },
    { text: "制作", matched: true },
    { text: "人", matched: false },
  ]);
});

test("splitHighlight：开头命中不产生空段", () => {
  assert.deepEqual(splitHighlight("恋爱", "恋"), [
    { text: "恋", matched: true },
    { text: "爱", matched: false },
  ]);
});

test("splitHighlight：结尾命中不产生空段", () => {
  assert.deepEqual(splitHighlight("恋爱", "爱"), [
    { text: "恋", matched: false },
    { text: "爱", matched: true },
  ]);
});

test("splitHighlight：拼接回去等于原文（不丢字符）", () => {
  const text = "AliceSoft 恋与制作人 -pure-";
  for (const needle of ["a", "soft", "恋", "制作", "-", "zzz", ""]) {
    assert.equal(splitHighlight(text, needle).map((segment) => segment.text).join(""), text);
  }
});
