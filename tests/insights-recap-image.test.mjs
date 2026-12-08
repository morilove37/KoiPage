import assert from "node:assert/strict";
import test from "node:test";

import {
  RECAP_AXIS_LABEL_OFFSET,
  RECAP_CHART,
  RECAP_FOOTER_RESERVED,
  RECAP_IMAGE_HEIGHT,
  RECAP_IMAGE_WIDTH,
  RECAP_LAYOUT,
  RECAP_TITLE_FONT_SIZE,
  barStride,
  barWidth,
  busiestMonth,
  chartTitleBaseline,
  hoursText,
  longestSessionText,
  monthBars,
  normalizeRecap,
  recapFooter,
  recapStats,
  recapTitle,
  recapVerdict,
  statsBottom,
  topGameText,
} from "../src/features/insights/recap-image-model.ts";

const EMPTY_MONTHS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const recap = (patch = {}) => ({
  year: 2026,
  sessions: 120,
  seconds: 360_000,
  gamesPlayed: 14,
  gamesCompleted: 5,
  gamesAdded: 9,
  activeDays: 88,
  longestSessionSeconds: 7_200,
  longestSessionGame: "白色相簿2",
  topGame: "樱之诗",
  topGameSeconds: 90_000,
  busiestMonth: 3,
  months: [0, 0, 3600, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  ...patch,
});

test("分享图尺寸是 1080×1440", () => {
  assert.equal(RECAP_IMAGE_WIDTH, 1080);
  assert.equal(RECAP_IMAGE_HEIGHT, 1440);
});

test("排版常量之间不互相重叠", () => {
  const statsBottomY = statsBottom();
  const titleTop = chartTitleBaseline() - RECAP_TITLE_FONT_SIZE;
  assert.ok(
    titleTop > statsBottomY,
    `图表标题顶端 ${titleTop} 必须落在数字网格底边 ${statsBottomY} 之下`,
  );
  const chartBottom = RECAP_LAYOUT.chartTop + RECAP_CHART.height;
  const axisLabelBottom = chartBottom + RECAP_AXIS_LABEL_OFFSET;
  assert.ok(
    axisLabelBottom < RECAP_IMAGE_HEIGHT - RECAP_FOOTER_RESERVED,
    "月份轴标签不能压到页脚",
  );
  assert.ok(chartBottom < RECAP_IMAGE_HEIGHT, "柱子不能画到画布外");
});

test("monthBars 把峰值月画到满高，其余按月占比缩放", () => {
  const bars = monthBars([0, 0, 3600, 1800, 0, 0, 0, 0, 0, 0, 0, 0], 240);
  assert.equal(bars.length, 12);
  assert.equal(bars[2].height, 240);
  assert.equal(bars[3].height, 120);
  assert.equal(bars[0].height, 0);
  assert.equal(bars[2].label, "3月");
  assert.equal(bars[11].label, "12月");
});

test("monthBars 给极小但有数据的月份留最小可见高度", () => {
  const bars = monthBars([3600, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 240);
  assert.equal(bars[0].height, 240);
  assert.equal(bars[1].height, RECAP_CHART.minBarHeight);
  assert.equal(bars[2].height, 0);
});

test("monthBars 对空月份、负数与缺失项都不产生柱高", () => {
  const bars = monthBars([], 240);
  assert.equal(bars.every((bar) => bar.height === 0), true);
  const dirty = monthBars([-500, Number.NaN, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 240);
  assert.equal(dirty[0].height, 0);
  assert.equal(dirty[1].height, 0);
});

test("monthBars 不会超出最大高度", () => {
  const bars = monthBars(EMPTY_MONTHS.map(() => 9999), 100);
  assert.equal(bars.every((bar) => bar.height === 100), true);
});

test("busiestMonth 找出一枝独秀的月份，全年空记录返回 null", () => {
  assert.equal(busiestMonth([0, 0, 0, 500, 0, 0, 0, 0, 0, 0, 0, 0]), 4);
  assert.equal(busiestMonth([100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 400]), 12);
  assert.equal(busiestMonth(EMPTY_MONTHS), null);
  assert.equal(busiestMonth([]), null);
});

test("busiestMonth 在并列时取更早的月份", () => {
  assert.equal(busiestMonth([0, 800, 0, 800, 0, 0, 0, 0, 0, 0, 0, 0]), 2);
});

test("barStride 与 barWidth 把柱宽控制在 stride 内", () => {
  assert.equal(barStride(12, 1200), 100);
  // 100 × (1 - 0.34) 有浮点误差，比较到小数点后 6 位即可。
  assert.ok(Math.abs(barWidth(12, 1200) - 66) < 1e-6);
  assert.equal(barStride(0, 1200), 1200);
  assert.ok(barWidth(0, 1200) > 0);
});

test("hoursText 与界面口径一致", () => {
  assert.equal(hoursText(0), "不足 1 分钟");
  assert.equal(hoursText(59), "不足 1 分钟");
  assert.equal(hoursText(600), "10 分钟");
  assert.equal(hoursText(3600), "1 小时");
  assert.equal(hoursText(5400), "1 小时 30 分钟");
  assert.equal(hoursText(360_000), "100 小时");
  assert.equal(hoursText(-100), "不足 1 分钟");
  assert.equal(hoursText(Number.NaN), "不足 1 分钟");
});

test("recapTitle 生成中文年份标题", () => {
  assert.equal(recapTitle({ year: 2026 }), "2026 年度回顾");
  assert.equal(recapTitle({ year: 2025 }), "2025 年度回顾");
});

test("recapStats 固定六项且顺序稳定", () => {
  const stats = recapStats(recap());
  assert.deepEqual(
    stats.map((item) => item.label),
    ["游玩时长", "游玩天数", "游玩次数", "通关作品", "最长单次", "接触作品"],
  );
  assert.equal(stats[0].value, "100 小时");
  assert.equal(stats[1].value, "88 天");
  assert.equal(stats[4].value, "2 小时");
});

test("recapStats 对负数与 NaN 收敛到 0", () => {
  const stats = recapStats(recap({ seconds: Number.NaN, activeDays: -3, sessions: -1 }));
  assert.equal(stats[0].value, "不足 1 分钟");
  assert.equal(stats[1].value, "0 天");
  assert.equal(stats[2].value, "0 次");
});

test("longestSessionText 与 topGameText 在没有作品名时给兜底文案", () => {
  assert.equal(longestSessionText(recap()), "最长单次 2 小时 · 白色相簿2");
  assert.equal(longestSessionText(recap({ longestSessionGame: null })), "最长单次 2 小时");
  assert.equal(longestSessionText(recap({ longestSessionGame: "   " })), "最长单次 2 小时");
  assert.equal(topGameText(recap()), "最常玩 · 樱之诗 · 25 小时");
  assert.equal(topGameText(recap({ topGame: null })), "今年还没有特别集中的作品");
});

test("recapVerdict 按年度总量分档", () => {
  assert.equal(recapVerdict(recap({ seconds: 0 })), "这一年还没有开始记录游玩");
  assert.equal(recapVerdict(recap({ seconds: 3600 })), "刚刚起步的一年");
  assert.equal(recapVerdict(recap({ seconds: 20 * 3600 })), "稳步推进的一年");
  assert.equal(recapVerdict(recap({ seconds: 100 * 3600 })), "投入不少的一年");
  assert.equal(recapVerdict(recap({ seconds: 200 * 3600 })), "相当充实的一年");
  assert.equal(recapVerdict(recap({ seconds: 500 * 3600 })), "几乎住在故事里的一年");
});

test("recapFooter 带产品名", () => {
  assert.match(recapFooter(), /Galgame Manager/);
});

test("normalizeRecap 把月份数组补齐成 12 项并清掉脏值", () => {
  const normalized = normalizeRecap(recap({ months: [3600, -10, Number.NaN], seconds: -5 }));
  assert.equal(normalized.months.length, 12);
  assert.deepEqual(normalized.months.slice(0, 4), [3600, 0, 0, 0]);
  assert.equal(normalized.seconds, 0);
});

test("normalizeRecap 保留作品名与最长单次字段", () => {
  const normalized = normalizeRecap(recap());
  assert.equal(normalized.topGame, "樱之诗");
  assert.equal(normalized.longestSessionGame, "白色相簿2");
  assert.equal(normalized.busiestMonth, 3);
  assert.equal(normalized.gamesCompleted, 5);
});
