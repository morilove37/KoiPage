import { useMemo } from "react";

import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";

import type { CalendarDay } from "./api";
import {
  isQuiet,
  periodCompare,
  periodLabel,
  periodNames,
  periodTotals,
  periodWindows,
  type PeriodScope,
} from "./insights-model";

const SCOPES: readonly PeriodScope[] = ["week", "month", "year"];

function duration(seconds: number): string {
  return formatPlayTime(Math.max(0, Math.round(seconds)));
}

function Arrow({ direction }: { direction: "up" | "down" | "flat" }) {
  const glyph = direction === "up" ? "↑" : direction === "down" ? "↓" : "→";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "text-sm",
        direction === "up" && "text-emerald-500",
        direction === "down" && "text-amber-500",
        direction === "flat" && "text-muted-foreground",
      )}
    >
      {glyph}
    </span>
  );
}

/**
 * 周 / 月 / 年三个环比。
 *
 * 数据全部来自 `library_calendar(731)` 已经在手的逐日记录，所以这里不发起任何
 * 请求 —— 切年份、切目标都不会让这块重新加载。`today` 取日历最后一天，而不是
 * 浏览器的 `new Date()`：日历的日期由后端按本机时区算出，前端再自己算一次
 * 「今天」在跨零点或时区不一致时会和热力图对不上。
 */
export function PeriodPanel({ days }: { days: readonly CalendarDay[] }) {
  const today = days.length > 0 ? days[days.length - 1].date : null;

  const rows = useMemo(() => {
    if (!today) return [];
    return SCOPES.flatMap((scope) => {
      const windows = periodWindows(today, scope);
      if (!windows) return [];
      const current = periodTotals(days, windows.current);
      const previous = periodTotals(days, windows.previous);
      const compare = periodCompare(current.seconds, previous.seconds);
      return [
        {
          scope,
          names: periodNames(scope),
          current,
          previous,
          compare,
          label: periodLabel(compare.direction, compare.percent, scope),
          quiet: isQuiet(current),
        },
      ];
    });
  }, [days, today]);

  if (!today) {
    return <p className="text-xs text-muted-foreground">还没有游玩记录，先玩一部再回来看。</p>;
  }

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {rows.map((row) => (
        <div key={row.scope} className="stat-tile rounded-md border border-border/60 px-3 py-2.5">
          <p className="text-[11px] text-muted-foreground">
            {row.names.current}对比{row.names.previous}
          </p>
          <p className="mt-1 flex items-baseline gap-1.5 text-sm font-semibold tabular-nums">
            <Arrow direction={row.compare.direction} />
            <span>{row.quiet ? "没有记录" : duration(row.current.seconds)}</span>
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{row.label}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {row.names.previous} {duration(row.previous.seconds)} · {row.current.sessions} 次游玩
          </p>
        </div>
      ))}
    </div>
  );
}

export default PeriodPanel;
