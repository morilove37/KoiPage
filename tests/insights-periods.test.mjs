import assert from "node:assert/strict";
import test from "node:test";

import {
  isQuiet,
  periodCompare,
  periodLabel,
  periodNames,
  periodTotals,
  periodWindows,
  shiftDay,
  shiftYear,
  startOfWeek,
  windowLength,
} from "../src/features/insights/insights-model.ts";

const day = (date, seconds = 0, sessions = seconds > 0 ? 1 : 0) => ({ date, seconds, sessions });

test("periodCompare 报告增长的方向、差值和百分比", () => {
  const result = periodCompare(1230, 1000);
  assert.deepEqual(result, { delta: 230, percent: 23, direction: "up" });
});

test("periodCompare 报告下降时 percent 仍然是非负的绝对值", () => {
  const result = periodCompare(920, 1000);
  assert.deepEqual(result, { delta: -80, percent: 8, direction: "down" });
});

test("periodCompare 在上期为 0 时返回 null 而不是 Infinity", () => {
  const result = periodCompare(600, 0);
  assert.equal(result.percent, null);
  assert.equal(result.direction, "up");
  assert.equal(result.delta, 600);
  assert.equal(Number.isFinite(result.percent ?? 0), true);
});

test("periodCompare 两边都是 0 时算持平且没有百分比", () => {
  assert.deepEqual(periodCompare(0, 0), { delta: 0, percent: null, direction: "flat" });
});

test("periodCompare 相同数值返回 0% 的持平", () => {
  assert.deepEqual(periodCompare(500, 500), { delta: 0, percent: 0, direction: "flat" });
});

test("periodCompare 把非有限输入当成 0", () => {
  assert.deepEqual(periodCompare(Number.NaN, 100), { delta: -100, percent: 100, direction: "down" });
  // 上期是 Infinity 时被归一成 0，于是没有分母 —— 与「上周没记录」同义。
  assert.deepEqual(periodCompare(100, Number.POSITIVE_INFINITY), {
    delta: 100,
    percent: null,
    direction: "up",
  });
});

test("periodLabel 生成周环比文案", () => {
  assert.equal(periodLabel("up", 23), "比上周多 23%");
  assert.equal(periodLabel("down", 8), "比上周少 8%");
  assert.equal(periodLabel("flat", 0), "与上周持平");
  assert.equal(periodLabel("up", null), "上周没有游玩记录");
});

test("periodLabel 生成月环比文案", () => {
  assert.equal(periodLabel("down", 8, "month"), "比上月少 8%");
  assert.equal(periodLabel("up", 40, "month"), "比上月多 40%");
  assert.equal(periodLabel("flat", 0, "month"), "与上月持平");
  assert.equal(periodLabel("down", null, "month"), "上月没有游玩记录");
});

test("periodLabel 生成年同比文案", () => {
  assert.equal(periodLabel("up", 12, "year"), "比去年同期多 12%");
  assert.equal(periodLabel("flat", 0, "year"), "与去年同期持平");
  assert.equal(periodLabel("up", null, "year"), "去年同期没有游玩记录");
});

test("periodLabel 把四舍五入到 0% 的变化说成持平", () => {
  // 1 秒对 5000 秒是 0.02%，说「多 0%」读起来像坏了。
  assert.equal(periodLabel("up", 0), "与上周持平");
  assert.equal(periodLabel("down", 0, "month"), "与上月持平");
});

test("periodLabel 忽略负的百分比输入", () => {
  assert.equal(periodLabel("up", -23), "与上周持平");
});

test("periodNames 给出本期与上期的名称", () => {
  assert.deepEqual(periodNames("week"), { current: "本周", previous: "上周" });
  assert.deepEqual(periodNames("month"), { current: "本月", previous: "上月" });
  assert.deepEqual(periodNames("year"), { current: "今年", previous: "去年同期" });
});

test("startOfWeek 从周中回到周一", () => {
  // 2026-12-07 是周一，2026-12-13 是周日。
  assert.equal(startOfWeek("2026-12-07"), "2026-12-07");
  assert.equal(startOfWeek("2026-12-10"), "2026-12-07");
  assert.equal(startOfWeek("2026-12-13"), "2026-12-07");
});

test("startOfWeek 跨年时回到上一年的周一", () => {
  // 2027-01-01 是周五，本周从 2026-12-28 开始。
  assert.equal(startOfWeek("2027-01-01"), "2026-12-28");
});

test("periodWindows 的周窗口：本周一到今天，上期是紧挨着本周一之前的同样天数", () => {
  const windows = periodWindows("2026-12-10", "week");
  assert.deepEqual(windows, {
    current: { from: "2026-12-07", to: "2026-12-10" },
    previous: { from: "2026-12-03", to: "2026-12-06" },
  });
  assert.equal(windowLength(windows.current), 4);
  assert.equal(windowLength(windows.previous), 4);
  // 周一：本期只有今天一天，上期就是昨天一天。
  assert.deepEqual(periodWindows("2026-12-07", "week"), {
    current: { from: "2026-12-07", to: "2026-12-07" },
    previous: { from: "2026-12-06", to: "2026-12-06" },
  });
  // 周日：本期整周七天，上期是上一个整周。
  assert.deepEqual(periodWindows("2026-12-13", "week"), {
    current: { from: "2026-12-07", to: "2026-12-13" },
    previous: { from: "2026-11-30", to: "2026-12-06" },
  });
});

test("periodWindows 的周窗口跨年、跨月都保持等长", () => {
  // 2027-01-01 是周五：本期 2026-12-28..2027-01-01（5 天）。
  const windows = periodWindows("2027-01-01", "week");
  assert.deepEqual(windows, {
    current: { from: "2026-12-28", to: "2027-01-01" },
    previous: { from: "2026-12-23", to: "2026-12-27" },
  });
  assert.equal(windowLength(windows.previous), windowLength(windows.current));
});

test("periodWindows 的月窗口：本月至今天，上期截至上月末且天数相同", () => {
  assert.deepEqual(periodWindows("2026-03-15", "month"), {
    current: { from: "2026-03-01", to: "2026-03-15" },
    previous: { from: "2026-02-14", to: "2026-02-28" },
  });
  assert.deepEqual(periodWindows("2026-01-05", "month"), {
    current: { from: "2026-01-01", to: "2026-01-05" },
    previous: { from: "2025-12-27", to: "2025-12-31" },
  });
  // 三月底：本期 31 天，上期同样是 31 天，往前跨过整月 29 天的二月落到 1 月 30 日。
  assert.deepEqual(periodWindows("2024-03-31", "month"), {
    current: { from: "2024-03-01", to: "2024-03-31" },
    previous: { from: "2024-01-30", to: "2024-02-29" },
  });
  // 闰年 2 月只有 29 天：满 29 天的三月，上期正好是完整二月 1 日..29 日。
  assert.deepEqual(periodWindows("2024-03-29", "month"), {
    current: { from: "2024-03-01", to: "2024-03-29" },
    previous: { from: "2024-02-01", to: "2024-02-29" },
  });
  assert.deepEqual(periodWindows("2024-03-10", "month")?.previous, {
    from: "2024-02-20",
    to: "2024-02-29",
  });
});

test("periodWindows 的年窗口按日历对齐去年同期，且闰年多出的一天也补进上期", () => {
  const plain = periodWindows("2026-12-10", "year");
  assert.deepEqual(plain, {
    current: { from: "2026-01-01", to: "2026-12-10" },
    previous: { from: "2025-01-01", to: "2025-12-10" },
  });
  assert.equal(windowLength(plain.previous), windowLength(plain.current));
  // 2024 是闰年，到 3 月 10 日今年已过 70 天；去年同期终点仍是 2023-03-10，
  // 起点往前推 69 天，落在 2022-12-31，两段都是 70 天。
  const leap = periodWindows("2024-03-10", "year");
  assert.deepEqual(leap, {
    current: { from: "2024-01-01", to: "2024-03-10" },
    previous: { from: "2022-12-31", to: "2023-03-10" },
  });
  assert.equal(windowLength(leap.current), 70);
  assert.equal(windowLength(leap.previous), 70);
  // 2 月 29 日当天：本期 60 天（1 月 1 日..2 月 29 日），去年同一天收成
  // 2 月 28 日，作为上期终点，起点往前推 59 天落在 2022-12-31，仍是 60 天。
  assert.deepEqual(periodWindows("2024-02-29", "year")?.previous, {
    from: "2022-12-31",
    to: "2023-02-28",
  });
  assert.equal(windowLength(periodWindows("2024-02-29", "year").previous), 60);
});

test("periodWindows 的三种粒度、每个日期都给出等长的两段窗口", () => {
  for (const scope of ["week", "month", "year"]) {
    for (let offset = 0; offset < 800; offset += 1) {
      const today = shiftDay("2024-01-01", offset);
      const windows = periodWindows(today, scope);
      assert.ok(windows, `${scope} ${today}`);
      const current = windowLength(windows.current);
      assert.equal(current, windowLength(windows.previous), `${scope} ${today}`);
      assert.equal(windows.current.to, today);
      // 周/月的上期紧挨在本期之前、不重叠；年粒度上期终点是去年同一天。
      if (scope === "year") {
        assert.equal(windows.previous.to, shiftYear(today, -1), `${scope} ${today}`);
        assert.ok(windows.previous.to < windows.current.from, `${scope} ${today}`);
      } else {
        assert.equal(shiftDay(windows.previous.to, 1), windows.current.from, `${scope} ${today}`);
      }
    }
  }
});

test("windowLength 对闭区间与非法窗口给出正确天数", () => {
  assert.equal(windowLength({ from: "2026-12-07", to: "2026-12-07" }), 1);
  assert.equal(windowLength({ from: "2026-12-07", to: "2026-12-13" }), 7);
  assert.equal(windowLength({ from: "2024-02-28", to: "2024-03-01" }), 3);
  assert.equal(windowLength({ from: "2026-12-08", to: "2026-12-07" }), 0);
  assert.equal(windowLength({ from: "bad", to: "2026-12-07" }), 0);
});

test("periodWindows 对非法日期返回 null", () => {
  assert.equal(periodWindows("2026-13-01", "week"), null);
  assert.equal(periodWindows("", "month"), null);
  assert.equal(periodWindows("2026/12/10", "year"), null);
});

test("periodTotals 只累加窗口内的日期", () => {
  const days = [
    day("2026-12-01", 600, 2),
    day("2026-12-07", 1200, 3),
    day("2026-12-08", 300, 1),
    day("2026-12-09", 0, 0),
  ];
  assert.deepEqual(periodTotals(days, { from: "2026-12-07", to: "2026-12-09" }), {
    seconds: 1500,
    sessions: 4,
  });
  assert.deepEqual(periodTotals(days, { from: "2026-11-01", to: "2026-11-30" }), {
    seconds: 0,
    sessions: 0,
  });
});

test("periodTotals 对负数与脏数据不产生负总量", () => {
  const days = [day("2026-12-07", -100, -1), day("2026-12-08", 60, 1)];
  assert.deepEqual(periodTotals(days, { from: "2026-12-07", to: "2026-12-08" }), {
    seconds: 60,
    sessions: 1,
  });
});

test("isQuiet 把零秒零次识别为空窗", () => {
  assert.equal(isQuiet({ seconds: 0, sessions: 0 }), true);
  assert.equal(isQuiet({ seconds: 1, sessions: 0 }), false);
  assert.equal(isQuiet({ seconds: 0, sessions: 1 }), false);
});

test("shiftDay 跨月跨年", () => {
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDay("2024-03-01", -1), "2024-02-29");
  assert.equal(shiftDay("2025-12-31", 1), "2026-01-01");
  assert.equal(shiftDay("nope", 1), null);
});

test("shiftYear 把 2 月 29 日收成 2 月 28 日", () => {
  assert.equal(shiftYear("2024-02-29", -1), "2023-02-28");
  assert.equal(shiftYear("2026-12-10", -1), "2025-12-10");
  assert.equal(shiftYear("2026-01-01", 1), "2027-01-01");
  assert.equal(shiftYear("2026-01-01", 0), "2026-01-01");
  assert.equal(shiftYear("", -1), null);
});
