import assert from "node:assert/strict";
import test from "node:test";
import { activeLine, lrcStamp, parseLrc } from "../src/features/media/lyrics.ts";

test("parses plain timestamped lines in order", () => {
  const lines = parseLrc("[00:01.00]first\n[00:05.50]second\n");
  assert.deepEqual(lines, [
    { at: 1, text: "first" },
    { at: 5.5, text: "second" },
  ]);
});

test("sorts lines that arrive out of order", () => {
  const lines = parseLrc("[00:30.00]late\n[00:02.00]early\n");
  assert.deepEqual(lines.map((line) => line.text), ["early", "late"]);
});

test("one line with several stamps becomes several lines", () => {
  const lines = parseLrc("[00:10.00][01:00.00]chorus");
  assert.deepEqual(lines, [
    { at: 10, text: "chorus" },
    { at: 60, text: "chorus" },
  ]);
});

test("metadata tags are not mistaken for timestamps", () => {
  const lines = parseLrc("[ti:Opening]\n[ar:Someone]\n[00:03.00]words\n");
  assert.deepEqual(lines, [{ at: 3, text: "words" }]);
});

test("a trailing stamp inside the words is left alone", () => {
  const lines = parseLrc("[00:03.00]see you at [00:09.00]\n");
  assert.deepEqual(lines, [{ at: 3, text: "see you at [00:09.00]" }]);
});

test("fractions are scaled, not read as integers", () => {
  assert.equal(parseLrc("[00:01.5]x")[0].at, 1.5);
  assert.equal(parseLrc("[00:01.50]x")[0].at, 1.5);
  assert.equal(parseLrc("[00:01.500]x")[0].at, 1.5);
  assert.equal(parseLrc("[00:01.05]x")[0].at, 1.05);
});

test("hours past 99 minutes still parse", () => {
  assert.equal(parseLrc("[125:00.00]x")[0].at, 7500);
});

test("untimed lines are dropped instead of pinned to zero", () => {
  assert.deepEqual(parseLrc("just words\n[00:02.00]timed\n"), [{ at: 2, text: "timed" }]);
});

test("active line follows the clock and reports -1 before the first line", () => {
  const lines = parseLrc("[00:05.00]a\n[00:10.00]b\n[00:20.00]c\n");
  assert.equal(activeLine(lines, 0), -1);
  assert.equal(activeLine(lines, 4.99), -1);
  assert.equal(activeLine(lines, 5), 0);
  assert.equal(activeLine(lines, 12), 1);
  assert.equal(activeLine(lines, 999), 2);
  assert.equal(activeLine([], 5), -1);
});

test("stamp formatting round-trips through the parser", () => {
  const lines = parseLrc(lrcStamp(83.25) + "hello");
  assert.deepEqual(lines, [{ at: 83.25, text: "hello" }]);
});
