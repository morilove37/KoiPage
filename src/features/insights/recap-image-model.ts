/**
 * 年度回顾分享图的纯逻辑层。
 *
 * 出图（canvas 绘制）在 `recap-image.ts`，那里只能跑在浏览器里、没法用
 * `node --test` 覆盖。所以凡是「算」的部分 —— 月份柱高、文案、排版常量 ——
 * 都放在这个文件里，绘制函数只负责把算好的数字画到画布上。这样柱高比例和
 * 中文措辞都能被测试直接盯住，改文案时不会悄悄画歪。
 */

import type { Recap } from "./api";

/** 分享图尺寸：1080×1440 是竖版社交图最常见的 3:4，微信/微博缩略图都不裁。 */
export const RECAP_IMAGE_WIDTH = 1080;
export const RECAP_IMAGE_HEIGHT = 1440;

/** 月份柱状图区域的尺寸与留白，绘制与测试共用同一份常量。 */
export const RECAP_CHART = {
  width: 904,
  height: 240,
  /** 柱顶到数字标签的间距。 */
  labelGap: 10,
  /** 有数据但极小的月份也要画出来，否则「玩过」和「没玩过」看着一样。 */
  minBarHeight: 6,
  /** 柱子之间的缝隙占单柱宽度的比例。 */
  gapRatio: 0.34,
} as const;

/**
 * 纵向排版常量。
 *
 * 抽出来是因为「数字卡片画到哪、图表标题从哪开始」这两个数分在两个文件里，
 * 改一次字号就会撞车：卡片是 3 行 × (116 + 20) 从 480 起，底边落在 868；
 * 图表标题原来画在 854，30px 字号的顶端约 824，直接压在第三行卡片上。
 */
export const RECAP_LAYOUT = {
  /** 数字网格第一行的顶边。 */
  statsTop: 480,
  statsCellHeight: 116,
  statsGapY: 20,
  statsRows: 3,
  /** 柱状图基线的位置（柱子从这里往上长）。 */
  chartTop: 960,
  /** 图表标题基线相对基线往上多少。 */
  chartTitleGap: 40,
} as const;

/** 数字网格的底边。图表标题必须画在它下面，否则会叠在卡片上。 */
export function statsBottom(): number {
  return (
    RECAP_LAYOUT.statsTop +
    RECAP_LAYOUT.statsRows * (RECAP_LAYOUT.statsCellHeight + RECAP_LAYOUT.statsGapY) -
    RECAP_LAYOUT.statsGapY
  );
}

/** 图表标题的基线。 */
export function chartTitleBaseline(): number {
  return RECAP_LAYOUT.chartTop - RECAP_LAYOUT.chartTitleGap;
}

/** 图表标题的字号，测试要用它换算标题顶端，避免只比基线。 */
export const RECAP_TITLE_FONT_SIZE = 30;

/** 月份轴标签基线相对柱状图基线的下移量（字号 20，这里取文字底部）。 */
export const RECAP_AXIS_LABEL_OFFSET = 34;

/** 页脚基线之上留给文字的高度：页脚画在 `HEIGHT - 72`，字号 24。 */
export const RECAP_FOOTER_RESERVED = 72 + 24;

const MONTH_LABELS = [
  "1月",
  "2月",
  "3月",
  "4月",
  "5月",
  "6月",
  "7月",
  "8月",
  "9月",
  "10月",
  "11月",
  "12月",
] as const;

export interface MonthBar {
  /** 1 = 一月。 */
  month: number;
  /** 轴标签，如 `3月`。 */
  label: string;
  seconds: number;
  /** 像素高度，已经夹在 `[0, maxHeight]` 内。 */
  height: number;
}

/**
 * 把 12 个月的秒数折算成柱高。
 *
 * 高度按「占全年最长月份的比例」缩放，而不是占全年总量：某个月一枝独秀时，
 * 按总量算会把其余 11 个月压成看不见的一条线。峰值月自己占满 `maxHeight`。
 */
export function monthBars(months: readonly number[], maxHeight: number): MonthBar[] {
  const ceiling = Math.max(0, maxHeight);
  const values: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    const raw = months[index];
    values.push(Number.isFinite(raw) ? Math.max(0, raw) : 0);
  }
  const peak = Math.max(...values, 0);
  return values.map((seconds, index) => {
    let height = 0;
    if (peak > 0 && seconds > 0) {
      height = Math.max(RECAP_CHART.minBarHeight, (seconds / peak) * ceiling);
    }
    return {
      month: index + 1,
      label: MONTH_LABELS[index],
      seconds,
      height: Math.min(ceiling, Math.round(height)),
    };
  });
}

/** 柱状图里最忙的那一个月；全年没记录时返回 `null`。 */
export function busiestMonth(months: readonly number[]): number | null {
  let best = 0;
  let bestIndex = -1;
  for (let index = 0; index < 12; index += 1) {
    const raw = months[index];
    const seconds = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    if (seconds > best) {
      best = seconds;
      bestIndex = index;
    }
  }
  return bestIndex < 0 ? null : bestIndex + 1;
}

/** 单柱宽度（含缝隙），用于确定每根柱子的横坐标。 */
export function barStride(count: number, width: number): number {
  const safeCount = Math.max(1, Math.round(count));
  return width / safeCount;
}

/** 单柱可见宽度：`stride` 去掉缝隙，至少留 1px 免得负宽。 */
export function barWidth(count: number, width: number): number {
  const stride = barStride(count, width);
  return Math.max(1, stride * (1 - RECAP_CHART.gapRatio));
}

/** 把秒数写成「X 小时 Y 分钟」，与界面里的 `formatPlayTime` 保持同一口径。 */
export function hoursText(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0 && minutes === 0) return "不足 1 分钟";
  if (hours === 0) return `${minutes} 分钟`;
  if (minutes === 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分钟`;
}

/** 大标题：`2026 年度回顾`。 */
export function recapTitle(recap: Pick<Recap, "year">): string {
  const year = Number.isFinite(recap.year) ? Math.round(recap.year) : new Date().getFullYear();
  return `${year} 年度回顾`;
}

export interface RecapStat {
  label: string;
  value: string;
}

/**
 * 主数据网格（2×3）里的六项。
 *
 * 顺序固定：先时长后次数、先总量后峰值，这样不同年份导出的图竖着看也一致。
 */
export function recapStats(recap: Recap): RecapStat[] {
  return [
    { label: "游玩时长", value: hoursText(recap.seconds) },
    { label: "游玩天数", value: `${Math.max(0, Math.round(recap.activeDays))} 天` },
    { label: "游玩次数", value: `${Math.max(0, Math.round(recap.sessions))} 次` },
    { label: "通关作品", value: `${Math.max(0, Math.round(recap.gamesCompleted))} 部` },
    { label: "最长单次", value: hoursText(recap.longestSessionSeconds) },
    { label: "接触作品", value: `${Math.max(0, Math.round(recap.gamesPlayed))} 部` },
  ];
}

/** 最长单次发生在哪部作品上；没有记录时给一句中性兜底。 */
export function longestSessionText(recap: Recap): string {
  const game = recap.longestSessionGame?.trim();
  const length = hoursText(recap.longestSessionSeconds);
  if (!game) return `最长单次 ${length}`;
  return `最长单次 ${length} · ${game}`;
}

/** 最常玩的作品；没有记录时不写「undefined」。 */
export function topGameText(recap: Recap): string {
  const game = recap.topGame?.trim();
  if (!game) return "今年还没有特别集中的作品";
  return `最常玩 · ${game} · ${hoursText(recap.topGameSeconds)}`;
}

/**
 * 底部一句话总结，按全年总量分档。
 *
 * 分档阈值按「一年 300 小时」这个重度玩家的粗线来切，文案只描述事实，不做
 * 评价 —— 导出的图是给别人看的，措辞不该替玩家下判断。
 */
export function recapVerdict(recap: Recap): string {
  const hours = Math.max(0, recap.seconds) / 3600;
  if (hours <= 0) return "这一年还没有开始记录游玩";
  if (hours < 10) return "刚刚起步的一年";
  if (hours < 50) return "稳步推进的一年";
  if (hours < 150) return "投入不少的一年";
  if (hours < 300) return "相当充实的一年";
  return "几乎住在故事里的一年";
}

/** 页脚水印文案。 */
export function recapFooter(): string {
  return "Galgame Manager · 游玩回顾";
}

/**
 * 出图前把 Recap 收拾成「画什么都不会炸」的样子。
 *
 * 后端字段理论上都是干净的数字，但导出的图会被玩家直接发出去，缺字段、负数
 * 或月份数组长度不足都会画出空白或溢出画布，所以这里统一兜一遍。
 */
export function normalizeRecap(recap: Recap): Recap {
  const months: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    const raw = recap.months?.[index];
    months.push(Number.isFinite(raw) ? Math.max(0, raw as number) : 0);
  }
  const safeNumber = (value: number) => (Number.isFinite(value) ? Math.max(0, value) : 0);
  return {
    ...recap,
    sessions: safeNumber(recap.sessions),
    seconds: safeNumber(recap.seconds),
    gamesPlayed: safeNumber(recap.gamesPlayed),
    gamesCompleted: safeNumber(recap.gamesCompleted),
    gamesAdded: safeNumber(recap.gamesAdded),
    activeDays: safeNumber(recap.activeDays),
    longestSessionSeconds: safeNumber(recap.longestSessionSeconds),
    topGameSeconds: safeNumber(recap.topGameSeconds),
    busiestMonth: recap.busiestMonth ?? null,
    months,
  };
}
