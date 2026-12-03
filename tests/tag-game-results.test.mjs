import assert from "node:assert/strict";
import test from "node:test";

import {
  filterGamesByGroups,
  groupTagsByKeyword,
  matchedTagIds,
} from "../src/features/tags/tag-game-results.ts";

const tag = (id, name) => ({ id, name, color: null });
const tags = [
  tag(1, "文字冒险"),
  tag(2, "纯爱"),
  tag(3, "恋爱"),
  tag(4, "NTR"),
  tag(5, "全年龄"),
];
const games = [
  { id: 10, title: "B" },
  { id: 11, title: "A" },
  { id: 12, title: "C" },
];
/** game 10: 文字冒险+纯爱 · game 11: 文字冒险+恋爱 · game 12: 纯爱+全年龄 */
const links = [
  [10, 1],
  [10, 2],
  [11, 1],
  [11, 3],
  [12, 2],
  [12, 5],
];

const contains = (item, keyword) => item.name.includes(keyword);

test("groups keep query order and collect the tags each keyword names", () => {
  const groups = groupTagsByKeyword(tags, ["纯爱", "文"], contains);
  assert.deepEqual(groups.map((group) => group.keyword), ["纯爱", "文"]);
  assert.deepEqual(groups[0].tags.map((item) => item.id), [2]);
  assert.deepEqual(groups[1].tags.map((item) => item.id), [1]);
});

test("a keyword that names no tag yields an empty group", () => {
  const groups = groupTagsByKeyword(tags, ["不存在的词"], contains);
  assert.deepEqual(groups[0].tags, []);
  assert.deepEqual(filterGamesByGroups(games, links, groups), []);
});

test("games need one tag from every group, never one tag overall", () => {
  const groups = groupTagsByKeyword(tags, ["文字冒险", "纯爱"], contains);
  assert.deepEqual(
    filterGamesByGroups(games, links, groups).map((game) => game.id),
    [10],
  );
});

test("the same group reached through two tags still matches once", () => {
  // 「纯爱」alone names tag 2; game 12 has it but not 文字冒险.
  const groups = groupTagsByKeyword(tags, ["纯爱"], contains);
  assert.deepEqual(
    filterGamesByGroups(games, links, groups).map((game) => game.id),
    [10, 12],
  );
});

test("input order is preserved so the page can decide the sort", () => {
  const groups = groupTagsByKeyword(tags, ["文字冒险", "恋爱"], contains);
  assert.deepEqual(
    filterGamesByGroups(games, links, groups).map((game) => game.title),
    ["A"],
  );
});

test("empty query returns every game untouched", () => {
  const result = filterGamesByGroups(games, links, []);
  assert.deepEqual(result.map((game) => game.id), [10, 11, 12]);
  assert.notEqual(result, games);
});

test("games without any tag link never match", () => {
  const groups = groupTagsByKeyword(tags, ["纯爱"], contains);
  assert.deepEqual(
    filterGamesByGroups([{ id: 99 }], links, groups),
    [],
  );
});

test("matchedTagIds is the union across groups, for chip highlighting", () => {
  const groups = groupTagsByKeyword(tags, ["文字冒险", "恋爱"], contains);
  assert.deepEqual(matchedTagIds(groups).sort((a, b) => a - b), [1, 3]);
  assert.deepEqual(matchedTagIds([]), []);
});