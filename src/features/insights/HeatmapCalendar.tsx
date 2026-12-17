import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useTranslate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";

import type { CalendarDay } from "./api";
import { monthMarks, tooltipPlacement } from "./heatmap-model";
import { heatLevel, HEATMAP_RANGES, shiftDay, weeks } from "./insights-model";
import type { HeatmapRangeKey } from "./insights-model";

/**
 * Same five steps as the calendar in `InsightsPage`; copied rather than shared
 * because the page keeps its own copy private.
 */
const HEAT_CLASS = [
  "bg-muted",
  "bg-primary/20",
  "bg-primary/40",
  "bg-primary/65",
  "bg-primary",
] as const;

/** Sunday-first, but only Monday / Wednesday / Friday carry a label. */
const WEEKDAY_KEYS = ["", "insights.heatmap.weekdayMon", "", "insights.heatmap.weekdayWed", "", "insights.heatmap.weekdayFri", ""] as const;

/** One cell is 12px (`size-3`) plus a 4px gap (`gap-1`). */
const COLUMN_STRIDE = 16;
const MONTH_WIDTH = 28;

interface HoverState {
  day: CalendarDay;
  /** Cell box relative to the tooltip container, in CSS pixels. */
  cell: { left: number; top: number; width: number; height: number };
}

function dateParts(date: string): { year: string; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  return { year: match[1], month: Number(match[2]), day: Number(match[3]) };
}

export interface HeatmapCalendarProps {
  days: readonly CalendarDay[];
  /** Selected window length (17 weeks / half year / year). */
  range: HeatmapRangeKey;
  onRangeChange: (range: HeatmapRangeKey) => void;
  /** Date whose drill-down is open, if any. */
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}

/**
 * The play-calendar heatmap with a real hover card, a period switcher and
 * day drill-down.
 *
 * The native `title` attribute is gone: it waits about a second, cannot show a
 * second line, and renders in the OS style. Instead the card is a positioned
 * element inside this component, measured once per hover so long labels do not
 * spill out of the panel. Cells with recorded play time are buttons (roving
 * tabindex + arrow keys) that open the day's game breakdown below the grid.
 */
export function HeatmapCalendar({ days, range, onRangeChange, selectedDate, onSelectDate }: HeatmapCalendarProps) {
  const t = useTranslate();
  const columns = useMemo(() => weeks(days), [days]);
  const marks = useMemo(() => monthMarks(days), [days]);
  const busiest = useMemo(() => Math.max(0, ...days.map((day) => day.seconds)), [days]);
  const playable = useMemo(() => {
    const set = new Set<string>();
    days.forEach((day) => { if (day.seconds > 0) set.add(day.date); });
    return set;
  }, [days]);

  /** Column index per date, so month labels line up with the right column. */
  const columnByDate = useMemo(() => {
    const map = new Map<string, number>();
    columns.forEach((week, index) => {
      week.forEach((day) => { if (day) map.set(day.date, index); });
    });
    return map;
  }, [columns]);

  /** Chronological index per date, for arrow-key movement. */
  const indexByDate = useMemo(() => {
    const map = new Map<string, number>();
    days.forEach((day, index) => map.set(day.date, index));
    return map;
  }, [days]);

  const containerRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  // The hovered cell may not exist after switching period or reloading data.
  useEffect(() => { setHover(null); setPosition(null); }, [days]);

  // Measure the rendered card, then place it. Keeping the measurement in a
  // layout effect means the browser paints only the final position; until then
  // the card stays `invisible` instead of flashing at the top-left corner.
  useLayoutEffect(() => {
    if (!hover) {
      setPosition(null);
      return;
    }
    const card = tooltipRef.current;
    const container = containerRef.current;
    if (!card || !container) return;
    const cardRect = card.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    setPosition(tooltipPlacement(
      hover.cell,
      { width: cardRect.width, height: cardRect.height },
      { width: containerRect.width, height: containerRect.height },
    ));
  }, [hover]);

  const clear = () => {
    setHover(null);
    setPosition(null);
  };

  const locate = (target: HTMLElement): HoverState["cell"] | null => {
    const container = containerRef.current;
    if (!container) return null;
    const cell = target.getBoundingClientRect();
    const base = container.getBoundingClientRect();
    return {
      left: cell.left - base.left,
      top: cell.top - base.top,
      width: cell.width,
      height: cell.height,
    };
  };

  const show = (day: CalendarDay, target: HTMLElement) => {
    const cell = locate(target);
    if (cell) setHover({ day, cell });
  };

  const describe = (day: CalendarDay): { title: string; detail: string } => {
    const parts = dateParts(day.date);
    const title = parts
      ? t("insights.heatmap.dateTitle", { year: parts.year, month: parts.month, day: parts.day })
      : day.date;
    if (day.seconds <= 0) return { title, detail: t("insights.heatmap.tooltipEmpty") };
    const played = t("insights.heatmap.tooltipPlayed", { duration: formatPlayTime(day.seconds) });
    const records = day.sessions > 0 ? t("insights.heatmap.tooltipSessions", { sessions: day.sessions }) : "";
    return { title, detail: records ? `${played} · ${records}` : played };
  };

  if (!days.length) {
    return <p className="text-xs text-muted-foreground">{t("insights.heatmap.empty")}</p>;
  }

  const hovered = hover ? describe(hover.day) : null;
  const gridWidth = Math.max(0, columns.length * COLUMN_STRIDE - 4);
  // Roving tab stop: the selected day when it can be drilled into, otherwise
  // the most recent day that has play time.
  let tabStop: string | null = selectedDate && playable.has(selectedDate) ? selectedDate : null;
  if (!tabStop) {
    for (let index = days.length - 1; index >= 0; index -= 1) {
      if (playable.has(days[index].date)) { tabStop = days[index].date; break; }
    }
  }

  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>, date: string) => {
    const delta = event.key === "ArrowLeft" ? -7 : event.key === "ArrowRight" ? 7
      : event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!delta) return;
    event.preventDefault();
    let target = shiftDay(date, delta);
    if (target === null) return;
    // Skip days without play time in the direction of travel.
    for (let step = 0; step < 14; step += 1) {
      const index = indexByDate.get(target);
      if (index === undefined) return;
      if (playable.has(target)) break;
      target = shiftDay(target, delta > 0 ? 1 : -1);
      if (target === null) return;
    }
    if (!playable.has(target) || !indexByDate.has(target)) return;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-heat-date="${target}"]`)?.focus();
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/60 bg-muted/30 p-0.5" role="group" aria-label={t("insights.heatmap.rangeLabel")}>
          {HEATMAP_RANGES.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={range === option.key}
              onClick={() => onRangeChange(option.key)}
              className={cn(
                "h-7 rounded-md px-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                range === option.key ? "bg-primary/10 font-medium text-primary" : "bg-transparent",
              )}
            >
              {t(`insights.heatmap.range.${option.key}`)}
            </button>
          ))}
        </div>
        {busiest > 0 ? <span className="text-[11px] text-muted-foreground">{t("insights.heatmap.drillHint")}</span> : null}
      </div>
      {busiest === 0 ? (
        <p className="mb-3 text-xs text-muted-foreground">{t("insights.heatmap.emptyRange", { days: days.length })}</p>
      ) : null}
      <div className="flex gap-1">
        <div className="flex shrink-0 flex-col gap-1" aria-hidden="true">
          {/* Spacer for the month-label row, so the labels sit beside their rows. */}
          <div className="h-3.5" />
          {WEEKDAY_KEYS.map((label, index) => (
            <div
              key={index}
              className="flex size-3 items-center justify-center text-[9px] leading-none text-muted-foreground"
            >
              {label ? t(label) : ""}
            </div>
          ))}
        </div>

        <div className="min-w-0 flex-1">
          <div
            className="overflow-x-auto pb-1"
            onScroll={clear}
          >
            <div className="flex flex-col gap-1" style={{ width: gridWidth }}>
              <div className="relative h-3.5">
                {marks.map((mark, index) => {
                  const day = days[mark.index];
                  const column = columnByDate.get(day?.date ?? "");
                  if (column === undefined || !day) return null;
                  // A partial first month can share a week with the next month.
                  if (index === 0 && marks.length > 1) {
                    const nextColumn = columnByDate.get(days[marks[1].index].date);
                    if (nextColumn !== undefined && (nextColumn - column) * COLUMN_STRIDE < MONTH_WIDTH) return null;
                  }
                  const parts = dateParts(day.date);
                  const label = parts ? t("insights.heatmap.month", { month: parts.month, year: parts.year }) : mark.label;
                  return (
                    <span
                      key={`${mark.index}-${mark.label}`}
                      title={label}
                      aria-label={label}
                      className="absolute top-0 whitespace-nowrap text-[10px] leading-none text-muted-foreground"
                      style={{ left: Math.min(column * COLUMN_STRIDE, Math.max(0, gridWidth - MONTH_WIDTH)) }}
                    >
                      {parts ? t("insights.heatmap.shortMonth", { month: parts.month }) : mark.label}
                    </span>
                  );
                })}
              </div>

              <div ref={gridRef} className="flex gap-1">
                {columns.map((week, columnIndex) => (
                  <div key={columnIndex} className="heat-col flex flex-col gap-1" style={{ "--col": Math.min(columnIndex, 60) } as CSSProperties}>
                    {week.map((day, rowIndex) => {
                      if (!day) {
                        return <div key={`blank-${columnIndex}-${rowIndex}`} className="heat-cell size-3 rounded-[3px] bg-transparent" />;
                      }
                      const info = describe(day);
                      const active = Boolean(hover && hover.day.date === day.date);
                      const selected = selectedDate === day.date;
                      const className = cn(
                        "heat-cell size-3 rounded-[3px]",
                        HEAT_CLASS[heatLevel(day.seconds)],
                        active && "ring-1 ring-primary/70 ring-offset-1 ring-offset-card",
                        selected && "ring-2 ring-primary ring-offset-1 ring-offset-card",
                      );
                      if (!playable.has(day.date)) {
                        return (
                          <div
                            key={day.date}
                            aria-label={`${info.title}，${info.detail}`}
                            onPointerEnter={(event) => show(day, event.currentTarget)}
                            onPointerLeave={clear}
                            className={className}
                          />
                        );
                      }
                      return (
                        <button
                          key={day.date}
                          type="button"
                          data-heat-date={day.date}
                          aria-label={t("insights.heatmap.cellLabel", { title: info.title, detail: info.detail, hint: t("insights.heatmap.cellHint") })}
                          aria-pressed={selected}
                          tabIndex={tabStop === day.date ? 0 : -1}
                          onClick={() => onSelectDate(selected ? null : day.date)}
                          onKeyDown={(event) => moveFocus(event, day.date)}
                          onPointerEnter={(event) => show(day, event.currentTarget)}
                          onPointerLeave={clear}
                          onFocus={(event) => show(day, event.currentTarget)}
                          onBlur={clear}
                          className={cn(className, "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card")}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span>{t("insights.heatmap.recentDays", { days: days.length })}</span>
        <span className="flex items-center gap-1">
          {t("insights.heatmap.less")}
          {HEAT_CLASS.map((className, level) => (
            <span key={level} className={cn("size-2.5 rounded-[2px]", className)} />
          ))}
          {t("insights.heatmap.more")}{busiest > 0 ? t("insights.heatmap.busiest", { time: formatPlayTime(busiest) }) : ""}
        </span>
      </div>

      {hover && hovered ? (
        <div
          ref={tooltipRef}
          role="tooltip"
          className={cn(
            "pointer-events-none absolute z-20 whitespace-nowrap rounded-md border border-border",
            // The theme has no `--popover` token, so `bg-popover` would emit no
            // CSS at all; the background token is the one surface that stays
            // opaque under the translucent glass theme.
            "bg-[hsl(var(--background))] px-2.5 py-1.5 text-xs text-foreground shadow-lg",
            position ? "visible" : "invisible",
          )}
          style={{ left: position?.left ?? 0, top: position?.top ?? 0 }}
        >
          <p className="font-medium">{hovered.title}</p>
          <p className="text-muted-foreground">{hovered.detail}</p>
        </div>
      ) : null}
    </div>
  );
}
