import { useMemo } from "react";
import { Link } from "react-router-dom";

import { useTranslate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";

import type { CalendarDay } from "./api";
import {
  isQuiet,
  periodCompare,
  periodTotals,
  periodWindows,
  type PeriodCompare,
  type PeriodScope,
} from "./insights-model";

const SCOPES: readonly PeriodScope[] = ["week", "month", "year"];

function duration(seconds: number): string {
  return formatPlayTime(Math.max(0, Math.round(seconds)));
}

function Arrow({ direction }: { direction: PeriodCompare["direction"] }) {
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

/** "MM-DD" slice for the compact window caption; the year is shown when the
 * window crosses into another calendar year. */
function shortDate(date: string, withYear: boolean): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  return withYear ? `${match[1]}-${match[2]}-${match[3]}` : `${match[2]}-${match[3]}`;
}

function windowCaption(from: string, to: string): string {
  if (from === to) return shortDate(from, true);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${shortDate(from, !sameYear)}–${shortDate(to, !sameYear)}`;
}

/**
 * 周 / 月 / 年三个环比，以及对齐到去年同期的同长度窗口。
 *
 * 数据全部来自 `library_calendar(731)` 已经在手的逐日记录，所以这里不发起任何
 * 请求 —— 切年份、切目标都不会让这块重新加载。`today` 取日历最后一天，而不是
 * 浏览器的 `new Date()`：日历的日期由后端按本机时区算出，前端再自己算一次
 * 「今天」在跨零点或时区不一致时会和热力图对不上。
 *
 * 三期都是「等长对比」：本期从周期起点到今天，上期是紧挨着的同样天数。
 * 周看上周同天数，月看上月同日（不足一个月时从月末往前数），年看去年同一天
 * 起往前同样的天数。窗口两端直接显示在每个卡片下面，方便核对口径。
 */
export function PeriodPanel({ days }: { days: readonly CalendarDay[] }) {
  const t = useTranslate();
  const today = days.length > 0 ? days[days.length - 1].date : null;

  const rows = useMemo(() => {
    if (!today) return [];
    return SCOPES.flatMap((scope) => {
      const windows = periodWindows(today, scope);
      if (!windows) return [];
      const current = periodTotals(days, windows.current);
      const previous = periodTotals(days, windows.previous);
      const compare = periodCompare(current.seconds, previous.seconds);
      return [{ scope, windows, current, previous, compare, quiet: isQuiet(current) }];
    });
  }, [days, today]);

  if (!today) {
    return <p className="text-xs text-muted-foreground">{t("insights.period.empty")}</p>;
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {rows.map((row) => {
          const names = {
            current: t(`insights.period.scope.${row.scope}.current`),
            previous: t(`insights.period.scope.${row.scope}.previous`),
          };
          const label = row.compare.percent === null
            ? (row.compare.direction === "up"
              ? t("insights.period.label.none", { previous: names.previous })
              : t("insights.period.label.flat", { previous: names.previous }))
            : row.compare.direction === "flat"
              ? t("insights.period.label.flat", { previous: names.previous })
              : row.compare.direction === "up"
                ? t("insights.period.label.more", { previous: names.previous, percent: row.compare.percent })
                : t("insights.period.label.less", { previous: names.previous, percent: row.compare.percent });
          return (
            <div key={row.scope} className="stat-tile rounded-md border border-border/60 px-3 py-2.5">
              <p className="text-[11px] text-muted-foreground">
                {t("insights.period.compareTitle", { current: names.current, previous: names.previous })}
              </p>
              <p className="mt-1 flex items-baseline gap-1.5 text-sm font-semibold tabular-nums">
                <Arrow direction={row.compare.direction} />
                <span>{row.quiet ? t("insights.period.noRecord") : duration(row.current.seconds)}</span>
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">{label}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t("insights.period.previousLine", {
                  previous: names.previous,
                  time: duration(row.previous.seconds),
                  sessions: row.previous.sessions,
                })}
              </p>
              <p className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-muted-foreground/90 tabular-nums">
                <span title={`${row.windows.current.from} → ${row.windows.current.to}`}>
                  {t("insights.period.windowCurrent", {
                    range: windowCaption(row.windows.current.from, row.windows.current.to),
                  })}
                </span>
                <span title={`${row.windows.previous.from} → ${row.windows.previous.to}`}>
                  {t("insights.period.windowPrevious", {
                    range: windowCaption(row.windows.previous.from, row.windows.previous.to),
                  })}
                </span>
              </p>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <p>{t("insights.period.equalHint")}</p>
        <Link
          to="/insights#insights-calendar"
          className="shrink-0 text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("insights.period.viewCalendar")}
        </Link>
      </div>
    </div>
  );
}

export default PeriodPanel;
