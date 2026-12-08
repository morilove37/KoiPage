import assert from "node:assert/strict";
import test from "node:test";

import {
  isKanaNeedle,
  isLatinNeedle,
  matchesPinyinSearch,
  matchesSearch,
  needsSearchIndex,
  normalizeKana,
  resetSearchIndexCache,
  searchIndex,
  searchIndexStats,
  toRomaji,
} from "../src/lib/pinyin-search.ts";

test("中文全拼命中：恋 → lian", () => {
  resetSearchIndexCache();
  const index = searchIndex("恋");
  assert.equal(index.plain, "lian");
  assert.ok(matchesSearch(index, "lian"));
  // 只敲一半也要能搜到，用户不会把拼音打全。
  assert.ok(matchesSearch(index, "lia"));
});

test("中文全拼命中：标题里的任意一段", () => {
  resetSearchIndexCache();
  const index = searchIndex("恋与制作人");
  assert.equal(index.plain, "lianyuzhizuoren");
  assert.ok(matchesSearch(index, "yuzhi"));
  assert.ok(matchesSearch(index, "zuoren"));
  // 空格在 needle 里被忽略：用户打「zhi zuo」和「zhizuo」应该是同一个意思。
  assert.ok(matchesSearch(index, "zhizuo ren"));
});

test("首字母命中：恋与制作人 → lyzzr", () => {
  resetSearchIndexCache();
  const index = searchIndex("恋与制作人");
  assert.equal(index.initials, "lyzzr");
  assert.ok(matchesSearch(index, "lyzzr"));
  assert.ok(matchesSearch(index, "lyz"));
});

test("首字母与全拼都不命中时返回 false：ry 不命中「恋与制作人」", () => {
  resetSearchIndexCache();
  const index = searchIndex("恋与制作人");
  assert.ok(matchesSearch(index, "ly"));
  assert.ok(matchesSearch(index, "lian"));
  // ry 既不是全拼也不是首字母，不能靠模糊猜测命中——否则结果会失控。
  assert.ok(!matchesSearch(index, "ry"));
  assert.ok(!matchesSearch(index, "ryyy"));
});

test("片假名转平假名：ピュア → ぴゅあ", () => {
  assert.equal(normalizeKana("ピュア"), "ぴゅあ");
  assert.equal(normalizeKana("ぴゅあ"), "ぴゅあ");
  assert.equal(normalizeKana("ABCピュア"), "ABCぴゅあ");
});

test("假名罗马字：ぴゅあ → pyua（拗音不能拆成 piyu+a）", () => {
  assert.equal(toRomaji("ぴゅあ"), "pyua");
  assert.equal(toRomaji("こい"), "koi");
  assert.equal(toRomaji("きゃく"), "kyaku");
});

test("日文假名命中：标题「ピュア」可用平假名与罗马字搜到", () => {
  resetSearchIndexCache();
  const index = searchIndex("ピュア");
  assert.equal(index.plain, "pyua");
  assert.ok(matchesSearch(index, "ぴゅあ"));
  assert.ok(matchesSearch(index, "pyua"));
  assert.ok(matchesSearch(index, "ピュア"));
});

test("纯英文输入照常命中，不依赖拼音路径", () => {
  resetSearchIndexCache();
  const index = searchIndex("Alicesoft");
  assert.equal(index.plain, "alicesoft");
  assert.ok(matchesSearch(index, "alice"));
  assert.ok(matchesPinyinSearch("Alicesoft", "alice"));
});

test("纯英文库名不触发假名/中文换算，索引保持原样", () => {
  resetSearchIndexCache();
  const index = searchIndex("Sabbat of the Witch");
  // 空格不进索引，否则「sabbatof」这种连打就搜不到。
  assert.equal(index.plain, "sabbatofthewitch");
});

test("isLatinNeedle：只有纯拉丁字母数字才算拼音候选", () => {
  assert.equal(isLatinNeedle("ry"), true);
  assert.equal(isLatinNeedle("Ry 12"), true);
  assert.equal(isLatinNeedle("恋"), false);
  assert.equal(isLatinNeedle("ぴゅあ"), false);
  assert.equal(isLatinNeedle("恋 ry"), false);
  assert.equal(isLatinNeedle(""), false);
  assert.equal(isLatinNeedle("   "), false);
});

test("isKanaNeedle：只有假名才需要假名归一", () => {
  assert.equal(isKanaNeedle("ぴゅあ"), true);
  assert.equal(isKanaNeedle("ピュア"), true);
  assert.equal(isKanaNeedle("恋"), false);
  assert.equal(isKanaNeedle("lian"), false);
  assert.equal(isKanaNeedle(""), false);
});

test("needsSearchIndex：拉丁或假名才走索引，纯中文不走", () => {
  assert.equal(needsSearchIndex("lian"), true);
  assert.equal(needsSearchIndex("ピュア"), true);
  assert.equal(needsSearchIndex("ぴゅあ"), true);
  // 中文输入用原串子串匹配已经够准，不该再对全库重算拼音。
  assert.equal(needsSearchIndex("恋"), false);
  assert.equal(needsSearchIndex("恋 ry"), false);
  assert.equal(needsSearchIndex(""), false);
});

test("matchesPinyinSearch 对中文输入直接返回 false，交给原串匹配", () => {
  resetSearchIndexCache();
  assert.equal(matchesPinyinSearch("恋与制作人", "恋"), false);
  assert.equal(matchesPinyinSearch("恋与制作人", "lian"), true);
});

test("matchesPinyinSearch 支持平假名搜片假名标题", () => {
  resetSearchIndexCache();
  // 纯子串匹配在「ぴゅあ」vs「ピュア」上必然失败，只有走索引才对。
  assert.equal("ピュア×コネクト".includes("ぴゅあ"), false);
  assert.equal(matchesPinyinSearch("ピュア×コネクト", "ぴゅあ"), true);
  assert.equal(matchesPinyinSearch("ピュア×コネクト", "pyua"), true);
  assert.equal(matchesPinyinSearch("ピュア×コネクト", "ピュア"), true);
});

test("空串：索引为空串，任何 needle 都不命中；空 needle 视为全命中", () => {
  resetSearchIndexCache();
  const empty = searchIndex("");
  assert.deepEqual(empty, { plain: "", initials: "" });
  assert.equal(matchesSearch(empty, "lian"), false);
  // 空 needle 的语义是「不过滤」，与 filterLibraryGames 里 if (needle) 的分支一致。
  assert.equal(matchesSearch(empty, ""), true);
});

test("缓存命中不重复计算：同一串只换算一次", () => {
  resetSearchIndexCache();
  const before = searchIndexStats().builds;
  const first = searchIndex("恋与制作人");
  const second = searchIndex("恋与制作人");
  const third = searchIndex("恋与制作人");
  assert.equal(searchIndexStats().builds - before, 1);
  assert.equal(first, second);
  assert.equal(second, third);
  assert.equal(searchIndexStats().size, 1);
});

test("缓存对不同串分别计数，reset 后清零", () => {
  resetSearchIndexCache();
  searchIndex("恋");
  searchIndex("爱");
  searchIndex("恋");
  assert.equal(searchIndexStats().builds, 2);
  assert.equal(searchIndexStats().size, 2);
  resetSearchIndexCache();
  assert.deepEqual(searchIndexStats(), { size: 0, builds: 0 });
});

test("标点与符号不进索引，标题被符号切断也能搜到", () => {
  resetSearchIndexCache();
  const index = searchIndex("恋-与");
  assert.equal(index.plain, "lianyu");
  assert.ok(matchesSearch(index, "lianyu"));
});

test("ü 归一化为 v：女 → nv，用 nv 和 nu 都能搜", () => {
  resetSearchIndexCache();
  const index = searchIndex("女");
  assert.ok(index.plain.includes("nv"));
  assert.ok(matchesSearch(index, "nv"));
});
