/**
 * Pure helpers for the streak / heatmap views.
 *
 * Kept free of imports so they can be unit-tested with `node --test` directly.
 */

export interface CalendarDayLike {
  date: string;
  seconds: number;
  sessions: number;
}

/**
 * Progress toward today's goal as a 0–1 fraction.
 *
 * `null` when no goal is set, so callers hide the bar instead of drawing an
 * empty one that reads as "0 % done".
 */
export function goalProgress(todaySeconds: number, goalMinutes: number): number | null {
  if (goalMinutes <= 0) return null;
  return Math.min(1, Math.max(0, todaySeconds / (goalMinutes * 60)));
}

/**
 * Bucket a day's play time into the five shading levels the heatmap uses.
 *
 * Thresholds are in minutes: the difference between 5 and 20 minutes matters
 * for a daily habit, the difference between 4 and 6 hours does not.
 */
export function heatLevel(seconds: number): 0 | 1 | 2 | 3 | 4 {
  if (!(seconds > 0)) return 0;
  const minutes = seconds / 60;
  if (minutes < 15) return 1;
  if (minutes < 45) return 2;
  if (minutes < 120) return 3;
  return 4;
}

/**
 * Group a chronological list into weeks of seven, Sunday first.
 *
 * Missing leading days become `null` so the first column is always Sunday;
 * the tail is padded the same way, which keeps every row rectangular.
 */
export function weeks<T extends CalendarDayLike>(days: readonly T[]): (T | null)[][] {
  const out: (T | null)[][] = [];
  let week: (T | null)[] = [];
  if (days.length) {
    const first = new Date(`${days[0].date}T00:00:00`);
    const offset = Number.isNaN(first.getTime()) ? 0 : first.getDay();
    for (let index = 0; index < offset; index += 1) week.push(null);
  }
  for (const day of days) {
    week.push(day);
    if (week.length === 7) {
      out.push(week);
      week = [];
    }
  }
  if (week.length) {
    while (week.length < 7) week.push(null);
    out.push(week);
  }
  return out;
}

/**
 * A human sentence for the current run, e.g. 「连续 12 天」 or 「今天还没开始」.
 */
export function streakSummary(current: number, todaySeconds: number): string {
  if (current <= 0) return todaySeconds > 0 ? "今天开始了" : "今天还没开始";
  if (current === 1) return "连续 1 天";
  return `连续 ${current} 天`;
}

/** `H:MM` for a goal readout, e.g. `1:30`. */
export function minutesLabel(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ *
 * 周/月/年环比
 *
 * 全部在前端算，不新增 IPC：`library_calendar(731)` 已经把两年内每天的
 * 秒数和次数一次取回，再让 Rust 多开一个 `library_periods` 只会重复同一份
 * 数据、多一次进程往返，而且窗口定义（周一还是周日算一周、去年同期算到哪
 * 一天）改起来还得前后端同时发版。放在这里，纯函数可以被 node --test 直接
 * 覆盖。
 * ------------------------------------------------------------------ */

/** 环比的时间粒度。 */
export type PeriodScope = "week" | "month" | "year";

/** 环比方向；`flat` 包含「两边都是 0」。 */
export type PeriodDirection = "up" | "down" | "flat";

export interface PeriodCompare {
  /** `current - previous`，带符号，方便调用方自己画箭头或条形。 */
  delta: number;
  /**
   * 变化幅度的绝对值百分比（四舍五入）。
   *
   * 符号由 `direction` 表达，所以这里永远非负：文案「比上周多 23%」里再出现
   * 一个负号会读成「少了 -23%」。`previous === 0` 时没有分母，返回 `null`
   * 而不是 `Infinity` —— 让调用方明确走「上周没有游玩记录」这条分支。
   */
  percent: number | null;
  direction: PeriodDirection;
}

/** 对比两个区间的秒数（或次数），得到可直接展示的环比。 */
export function periodCompare(current: number, previous: number): PeriodCompare {
  const now = Number.isFinite(current) ? current : 0;
  const before = Number.isFinite(previous) ? previous : 0;
  const delta = now - before;
  if (delta === 0) {
    return { delta: 0, percent: before === 0 ? null : 0, direction: "flat" };
  }
  const direction: PeriodDirection = delta > 0 ? "up" : "down";
  if (before === 0) return { delta, percent: null, direction };
  return { delta, percent: Math.round((Math.abs(delta) / before) * 100), direction };
}

/** 每个粒度的「上一期」怎么说。 */
const SCOPE_NOUN: Record<PeriodScope, { current: string; previous: string }> = {
  week: { current: "本周", previous: "上周" },
  month: { current: "本月", previous: "上月" },
  year: { current: "今年", previous: "去年同期" },
};

/**
 * 一句中文环比文案，例如「比上周多 23%」「与上月持平」「上周没有游玩记录」。
 *
 * `scope` 带默认值，所以只关心「比上一周」的调用方可以两参数调用；周/月/年
 * 三个区块共用同一个函数，措辞才不会各写一套。
 */
export function periodLabel(
  direction: PeriodDirection,
  percent: number | null,
  scope: PeriodScope = "week",
): string {
  const noun = SCOPE_NOUN[scope] ?? SCOPE_NOUN.week;
  if (percent === null) return `${noun.previous}没有游玩记录`;
  const rounded = Math.max(0, Math.round(percent));
  // 增幅小到 0%（比如 1 秒对 1000 秒）时按持平说，避免出现「多 0%」。
  if (direction === "flat" || rounded === 0) return `与${noun.previous}持平`;
  return `比${noun.previous}${direction === "up" ? "多" : "少"} ${rounded}%`;
}

/** 当前粒度下的「本期」「上期」名称，用于区块小标题。 */
export function periodNames(scope: PeriodScope): { current: string; previous: string } {
  return SCOPE_NOUN[scope] ?? SCOPE_NOUN.week;
}

/** 一个闭区间日期窗口，两端都是 `YYYY-MM-DD`。 */
export interface PeriodWindow {
  from: string;
  to: string;
}

export interface PeriodWindows {
  current: PeriodWindow;
  previous: PeriodWindow;
}

export interface PeriodTotals {
  seconds: number;
  sessions: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 把 `YYYY-MM-DD` 拆成数字；格式不对或日期不存在返回 `null`。 */
function dateParts(date: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // 光看范围拦不住 `2026-02-30`：`Date.UTC` 会把它进位到 3 月 2 日，于是
  // 「二月三十日」这种脏数据被当成三月的一天算进环比，还会让柱状图多出一根
  // 本来不存在的柱子。回读一遍日期数字，对不上就是不存在的那一天。
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { year, month, day };
}

/**
 * 日期一律走 UTC 毫秒做加减。
 *
 * 这些字符串本来就是「本地日历上的某一天」，用本地 `Date` 加减会在夏令时切换
 * 的那一天多出或少掉一小时，从而把日期算错一天；UTC 没有这个问题，而格式化
 * 时也只读 `getUTC*`，所以结果与运行环境的时区无关。
 */
function dayMs(date: string): number | null {
  const parts = dateParts(date);
  return parts ? Date.UTC(parts.year, parts.month - 1, parts.day) : null;
}

function fromMs(ms: number): string {
  const value = new Date(ms);
  return `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
}

const DAY_MS = 86_400_000;

/** 日期加减整日，跨月跨年由 UTC 毫秒自动进位。 */
export function shiftDay(date: string, delta: number): string | null {
  const ms = dayMs(date);
  return ms === null ? null : fromMs(ms + delta * DAY_MS);
}

/** 加减整年；2 月 29 日落到平年时收成 2 月 28 日。 */
export function shiftYear(date: string, years: number): string | null {
  const parts = dateParts(date);
  if (!parts) return null;
  const year = parts.year + years;
  // 目标年该月的最后一天：Date.UTC(year, month, 0) 是「下个月的第 0 天」。
  const lastDay = new Date(Date.UTC(year, parts.month, 0)).getUTCDate();
  return `${year}-${pad2(parts.month)}-${pad2(Math.min(parts.day, lastDay))}`;
}

/** 本周一（中文习惯：一周从周一开始）。 */
export function startOfWeek(date: string): string | null {
  const ms = dayMs(date);
  if (ms === null) return null;
  const weekday = new Date(ms).getUTCDay(); // 0 = 周日
  return fromMs(ms - ((weekday + 6) % 7) * DAY_MS);
}

export function startOfMonth(date: string): string | null {
  const parts = dateParts(date);
  return parts ? `${parts.year}-${pad2(parts.month)}-01` : null;
}

export function startOfYear(date: string): string | null {
  const parts = dateParts(date);
  return parts ? `${parts.year}-01-01` : null;
}

/**
 * 本期与上期的日期窗口。
 *
 * - 周：本周一 → 今天，上周一 → 上周日。
 * - 月：本月 1 日 → 今天，上月 1 日 → 上月最后一天。
 * - 年：今年 1 月 1 日 → 今天，去年同期（同月同日，2 月 29 日按 28 日收）。
 *
 * 「去年同期」按日历对齐而不是按「往前推 365 天」，这样跨闰年时 3 月 1 日
 * 对应的仍然是去年的 3 月 1 日，不会整体漂一天。
 */
export function periodWindows(today: string, scope: PeriodScope): PeriodWindows | null {
  const parts = dateParts(today);
  if (!parts) return null;
  if (scope === "week") {
    const from = startOfWeek(today);
    const previousFrom = from ? shiftDay(from, -7) : null;
    const previousTo = from ? shiftDay(from, -1) : null;
    if (!from || !previousFrom || !previousTo) return null;
    return { current: { from, to: today }, previous: { from: previousFrom, to: previousTo } };
  }
  if (scope === "month") {
    const from = startOfMonth(today);
    const previousTo = from ? shiftDay(from, -1) : null;
    if (!from || !previousTo) return null;
    const previousFrom = fromMs(Date.UTC(parts.year, parts.month - 2, 1));
    return { current: { from, to: today }, previous: { from: previousFrom, to: previousTo } };
  }
  const from = startOfYear(today);
  const previousFrom = from ? shiftYear(from, -1) : null;
  const previousTo = shiftYear(today, -1);
  if (!from || !previousFrom || !previousTo) return null;
  return { current: { from, to: today }, previous: { from: previousFrom, to: previousTo } };
}

/**
 * 汇总一个窗口内的秒数与次数。
 *
 * 入参是 `library_calendar` 的逐日数据，超出窗口的日期直接跳过 —— 窗口外没有
 * 记录就等于 0，不需要先补齐。
 */
export function periodTotals(
  days: readonly CalendarDayLike[],
  window: PeriodWindow,
): PeriodTotals {
  let seconds = 0;
  let sessions = 0;
  for (const day of days) {
    if (day.date < window.from || day.date > window.to) continue;
    seconds += Math.max(0, day.seconds);
    sessions += Math.max(0, day.sessions);
  }
  return { seconds, sessions };
}

/** 一天都没玩过的窗口。 */
export function isQuiet(totals: PeriodTotals): boolean {
  return totals.seconds <= 0 && totals.sessions <= 0;
}
