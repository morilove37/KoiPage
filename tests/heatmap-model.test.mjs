import assert from "node:assert/strict";
import test from "node:test";

import {
  dayTooltip,
  monthMarks,
  tooltipPlacement,
} from "../src/features/insights/heatmap-model.ts";

const day = (date, seconds = 0, sessions = 0) => ({ date, seconds, sessions });

test("a padding cell has no tooltip", () => {
  assert.equal(dayTooltip(null), null);
});

test("a played day shows the date, the duration and the session count", () => {
  const tip = dayTooltip(day("2026-12-07", 80 * 60, 3));
  assert.equal(tip?.title, "2026年12月7日");
  assert.equal(tip?.detail, "游玩 1 小时 20 分钟 · 3 次记录");
  assert.equal(tip?.empty, false);
});

test("minutes-only and exact-hour durations match formatPlayTime", () => {
  assert.equal(dayTooltip(day("2026-01-05", 25 * 60, 1))?.detail, "游玩 25 分钟 · 1 次记录");
  assert.equal(dayTooltip(day("2026-01-05", 2 * 3600, 2))?.detail, "游玩 2 小时 · 2 次记录");
  assert.equal(dayTooltip(day("2026-01-05", 45, 1))?.detail, "游玩 0 分钟 · 1 次记录");
});

test("zero seconds reads as no play and is marked empty", () => {
  const tip = dayTooltip(day("2026-12-08", 0, 0));
  assert.equal(tip?.detail, "没有游玩");
  assert.equal(tip?.empty, true);
  assert.equal(tip?.title, "2026年12月8日");
  // Negative time from a bad import must not leak into the label either.
  assert.equal(dayTooltip(day("2026-12-08", -30, 0))?.empty, true);
});

test("a single session says 1 次记录, and zero sessions drops the count", () => {
  assert.equal(dayTooltip(day("2026-03-01", 600, 1))?.detail, "游玩 10 分钟 · 1 次记录");
  assert.equal(dayTooltip(day("2026-03-01", 600, 0))?.detail, "游玩 10 分钟");
});

test("unparseable dates fall back to the raw string", () => {
  assert.equal(dayTooltip(day("not-a-date", 60, 1))?.title, "not-a-date");
  assert.equal(dayTooltip(day("2026-13-01", 60, 1))?.title, "2026-13-01");
});

test("month marks fire once per month at the first day present", () => {
  const days = [
    day("2026-11-28"),
    day("2026-11-29"),
    day("2026-11-30"),
    day("2026-12-01"),
    day("2026-12-02"),
    day("2027-01-01"),
  ];
  assert.deepEqual(monthMarks(days), [
    { index: 0, label: "11月" },
    { index: 3, label: "12月" },
    { index: 5, label: "1月" },
  ]);
});

test("month marks skip junk entries and stay stable across a year boundary", () => {
  const days = [day("oops"), day("2026-12-31"), day("2027-01-01"), day("2027-01-02")];
  assert.deepEqual(monthMarks(days), [
    { index: 1, label: "12月" },
    { index: 2, label: "1月" },
  ]);
  assert.deepEqual(monthMarks([]), []);
});

const cell = (left, top, width = 12, height = 12) => ({ left, top, width, height });
const tip = { width: 160, height: 44 };
const container = { width: 400, height: 300 };

test("a cell in the middle places the card centred above it", () => {
  const placed = tooltipPlacement(cell(200, 100), tip, container);
  assert.deepEqual(placed, { left: 200 + 6 - 80, top: 100 - 44 - 8 });
});

test("the left edge is clamped to 4 instead of going negative", () => {
  const placed = tooltipPlacement(cell(0, 100), tip, container);
  assert.equal(placed.left, 4);
  assert.ok(placed.left >= 0);
});

test("the right edge never pushes the card past the container", () => {
  const placed = tooltipPlacement(cell(388, 100), tip, container);
  assert.equal(placed.left, container.width - tip.width - 4);
  assert.ok(placed.left + tip.width <= container.width);
});

test("a card that does not fit above flips below the cell", () => {
  const placed = tooltipPlacement(cell(200, 2), tip, container);
  assert.equal(placed.top, 2 + 12 + 8);
  assert.ok(placed.top >= 0);
});

test("a container narrower than the card keeps the card at the left margin", () => {
  const narrow = { width: 100, height: 200 };
  const placed = tooltipPlacement(cell(40, 120), tip, narrow);
  assert.equal(placed.left, 4);
});
