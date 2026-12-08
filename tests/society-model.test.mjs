import assert from "node:assert/strict";
import test from "node:test";

import {
  completionRate,
  initials,
  releaseSpan,
  sortGroups,
} from "../src/features/insights/society-model.ts";

const group = (name, games, seconds, completed = 0) => ({
  name,
  games,
  completed,
  favorite: 0,
  seconds,
  averageRating: null,
  firstRelease: null,
  lastRelease: null,
  coverPath: null,
});

test("initials use the first two letters of a single latin word", () => {
  assert.equal(initials("Key"), "KE");
  assert.equal(initials("Yuzusoft"), "YU");
  assert.equal(initials("k"), "K");
});

test("initials use the first letters of the first two latin words", () => {
  assert.equal(initials("Neko Nyan"), "NN");
  assert.equal(initials("Saga Planets"), "SP");
  assert.equal(initials("  Front  Wing  "), "FW");
});

test("initials keep the first two characters of a japanese or chinese name", () => {
  assert.equal(initials("ゆずソフト"), "ゆず");
  assert.equal(initials("柚子社"), "柚子");
  assert.equal(initials("ぱれっと"), "ぱれ");
});

test("initials collapse an empty name to a placeholder", () => {
  assert.equal(initials(""), "?");
  assert.equal(initials("   "), "?");
});

test("initials never slice a surrogate pair in half", () => {
  assert.equal(initials("🎮🎨社"), "🎮🎨");
  assert.equal(initials("𠮷野家"), "𠮷野");
  assert.equal(Array.from(initials("𠮷野家")).length, 2);
});

test("initials stop at two characters however long the name is", () => {
  assert.equal(initials("ゆずソフトオフィシャル"), "ゆず");
  assert.equal(initials("Visual Arts"), "VA");
});

test("completion rate is zero without any game", () => {
  assert.equal(completionRate({ games: 0, completed: 0 }), 0);
  assert.equal(completionRate({ games: 0, completed: 4 }), 0);
  assert.equal(completionRate({ games: -3, completed: 1 }), 0);
});

test("completion rate clamps both ends", () => {
  assert.equal(completionRate({ games: 10, completed: 5 }), 0.5);
  assert.equal(completionRate({ games: 4, completed: 4 }), 1);
  assert.equal(completionRate({ games: 4, completed: 9 }), 1);
  assert.equal(completionRate({ games: 4, completed: -2 }), 0);
});

test("release span collapses a single year", () => {
  assert.equal(releaseSpan("2019-04-26", "2019-11-29"), "2019");
  assert.equal(releaseSpan("2019", "2019"), "2019");
  assert.equal(releaseSpan("2019", "2019-11-29"), "2019");
});

test("release span joins different years with an en dash", () => {
  assert.equal(releaseSpan("2012-01-01", "2021-12-31"), "2012\u20132021");
  assert.equal(releaseSpan("2012", "2021"), "2012\u20132021");
});

test("release span falls back to whichever end exists", () => {
  assert.equal(releaseSpan("2016-07-29", null), "2016");
  assert.equal(releaseSpan(null, "2020"), "2020");
  assert.equal(releaseSpan(null, null), null);
  assert.equal(releaseSpan("", ""), null);
});

test("release span rejects values without a four digit year", () => {
  assert.equal(releaseSpan("unknown", "2020"), null);
  assert.equal(releaseSpan("2016", "TBA"), null);
  assert.equal(releaseSpan("99", null), null);
});

test("sorting by games is descending with a duration tiebreak", () => {
  const rows = sortGroups([
    group("Alpha", 3, 100),
    group("Beta", 5, 100),
    group("Gamma", 3, 900),
    group("Delta", 3, 100),
  ], "games");
  assert.deepEqual(rows.map((row) => row.name), ["Beta", "Gamma", "Alpha", "Delta"]);
});

test("sorting by hours is descending", () => {
  const rows = sortGroups([
    group("Alpha", 3, 100),
    group("Beta", 5, 500),
    group("Gamma", 1, 900),
  ], "hours");
  assert.deepEqual(rows.map((row) => row.name), ["Gamma", "Beta", "Alpha"]);
});

test("sorting by hours breaks equal totals by name", () => {
  const rows = sortGroups([
    group("Beta", 5, 100),
    group("Alpha", 3, 100),
  ], "hours");
  assert.deepEqual(rows.map((row) => row.name), ["Alpha", "Beta"]);
});

test("sorting by name uses the zh collation", () => {
  const rows = sortGroups([
    group("ゆずソフト", 1, 1),
    group("Key", 2, 2),
    group("あかべぇそふとつぅ", 3, 3),
  ], "name");
  assert.deepEqual(rows.map((row) => row.name), ["Key", "あかべぇそふとつぅ", "ゆずソフト"]);
});

test("sorting never mutates the input array", () => {
  const frozen = Object.freeze([
    Object.freeze(group("Alpha", 3, 100)),
    Object.freeze(group("Beta", 5, 100)),
    Object.freeze(group("Gamma", 3, 900)),
  ]);
  const before = frozen.map((row) => row.name);
  for (const key of ["games", "hours", "name"]) {
    const rows = sortGroups(frozen, key);
    assert.notEqual(rows, frozen);
    assert.deepEqual(frozen.map((row) => row.name), before);
  }
  assert.deepEqual(frozen.map((row) => row.name), ["Alpha", "Beta", "Gamma"]);
});

test("sorting an empty list returns an empty list", () => {
  assert.deepEqual(sortGroups([], "games"), []);
  assert.deepEqual(sortGroups([], "hours"), []);
  assert.deepEqual(sortGroups([], "name"), []);
});
