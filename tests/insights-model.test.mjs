import assert from "node:assert/strict";
import test from "node:test";

import {
  goalProgress,
  heatLevel,
  minutesLabel,
  streakSummary,
  weeks,
} from "../src/features/insights/insights-model.ts";

const day = (date, seconds = 0) => ({ date, seconds, sessions: seconds > 0 ? 1 : 0 });

test("goal progress is null without a goal", () => {
  assert.equal(goalProgress(600, 0), null);
  assert.equal(goalProgress(600, -5), null);
});

test("goal progress clamps at one", () => {
  assert.equal(goalProgress(1800, 30), 1);
  assert.equal(goalProgress(900, 30), 0.5);
  assert.equal(goalProgress(-10, 30), 0);
});

test("heat levels step at the documented minute marks", () => {
  assert.equal(heatLevel(0), 0);
  assert.equal(heatLevel(-1), 0);
  assert.equal(heatLevel(60), 1);
  assert.equal(heatLevel(15 * 60 - 1), 1);
  assert.equal(heatLevel(15 * 60), 2);
  assert.equal(heatLevel(45 * 60), 3);
  assert.equal(heatLevel(120 * 60), 4);
});

test("weeks pad the head so the first column is Sunday", () => {
  // 2026-12-06 is a Sunday, so this week needs no padding.
  const rows = weeks([day("2026-12-06"), day("2026-12-07")]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].length, 7);
  assert.equal(rows[0][0]?.date, "2026-12-06");
  assert.equal(rows[0][1]?.date, "2026-12-07");
  assert.equal(rows[0][2], null);
});

test("weeks pad the head of a mid-week start", () => {
  // 2026-12-09 is a Wednesday, index 3.
  const rows = weeks([day("2026-12-09")]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], null);
  assert.equal(rows[0][2], null);
  assert.equal(rows[0][3]?.date, "2026-12-09");
});

test("weeks split a long run across rows", () => {
  const days = Array.from({ length: 15 }, (_, index) => day(`2026-12-${String(index + 6).padStart(2, "0")}`));
  const rows = weeks(days);
  assert.equal(rows.length, 3);
  assert.equal(rows.every((row) => row.length === 7), true);
  assert.equal(rows[2].filter(Boolean).length, 1);
});

test("empty input has no weeks", () => {
  assert.deepEqual(weeks([]), []);
});

test("streak summary stays readable at the edges", () => {
  assert.equal(streakSummary(0, 0), "今天还没开始");
  assert.equal(streakSummary(0, 120), "今天开始了");
  assert.equal(streakSummary(1, 120), "连续 1 天");
  assert.equal(streakSummary(12, 120), "连续 12 天");
});

test("minute labels pad the remainder", () => {
  assert.equal(minutesLabel(0), "0:00");
  assert.equal(minutesLabel(90), "1:30");
  assert.equal(minutesLabel(5), "0:05");
});
