import type { CSSProperties } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";

import type { CalendarDay } from "./api";
import { dayTooltip, monthMarks, tooltipPlacement } from "./heatmap-model";
import { heatLevel, weeks } from "./insights-model";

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
const WEEKDAY_LABELS = ["", "一", "", "三", "", "五", ""] as const;

/** One cell is 12px (`size-3`) plus a 4px gap (`gap-1`). */
const COLUMN_STRIDE = 16;

interface HoverState {
  day: CalendarDay;
  /** Cell box relative to the tooltip container, in CSS pixels. */
  cell: { left: number; top: number; width: number; height: number };
}

/**
 * The play-calendar heatmap with a real hover card.
 *
 * The native `title` attribute is gone: it waits about a second, cannot show a
 * second line, and renders in the OS style. Instead the card is a positioned
 * element inside this component, measured once per hover so long labels do not
 * spill out of the panel.
 */
export function HeatmapCalendar({ days }: { days: readonly CalendarDay[] }) {
  const columns = useMemo(() => weeks(days), [days]);
  const marks = useMemo(() => monthMarks(days), [days]);
  const busiest = useMemo(() => Math.max(0, ...days.map((day) => day.seconds)), [days]);

  /** Column index per date, so month labels line up with the right column. */
  const columnByDate = useMemo(() => {
    const map = new Map<string, number>();
    columns.forEach((week, index) => {
      week.forEach((day) => { if (day) map.set(day.date, index); });
    });
    return map;
  }, [columns]);

  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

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

  if (!days.length) {
    return <p className="text-xs text-muted-foreground">还没有游玩记录。</p>;
  }

  const hovered = hover ? dayTooltip(hover.day) : null;
  const gridWidth = Math.max(0, columns.length * COLUMN_STRIDE - 4);

  return (
    <div ref={containerRef} className="relative">
      {busiest === 0 ? (
        <p className="mb-3 text-xs text-muted-foreground">最近 {days.length} 天还没有游玩记录。</p>
      ) : null}
      <div className="flex gap-1">
        <div className="flex shrink-0 flex-col gap-1" aria-hidden="true">
          {/* Spacer for the month-label row, so the labels sit beside their rows. */}
          <div className="h-3.5" />
          {WEEKDAY_LABELS.map((label, index) => (
            <div
              key={index}
              className="flex size-3 items-center justify-center text-[9px] leading-none text-muted-foreground"
            >
              {label}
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
                {marks.map((mark) => {
                  const column = columnByDate.get(days[mark.index]?.date ?? "");
                  if (column === undefined) return null;
                  return (
                    <span
                      key={`${mark.index}-${mark.label}`}
                      className="absolute top-0 text-[10px] leading-none text-muted-foreground"
                      style={{ left: column * COLUMN_STRIDE }}
                    >
                      {mark.label}
                    </span>
                  );
                })}
              </div>

              <div className="flex gap-1">
                {columns.map((week, columnIndex) => (
                  <div key={columnIndex} className="heat-col flex flex-col gap-1" style={{ "--col": Math.min(columnIndex, 60) } as CSSProperties}>
                    {week.map((day, rowIndex) => {
                      const info = day ? dayTooltip(day) : null;
                      const active = Boolean(day && hover && hover.day.date === day.date);
                      return (
                        <div
                          key={day?.date ?? `blank-${columnIndex}-${rowIndex}`}
                          aria-label={info ? `${info.title}，${info.detail}` : undefined}
                          onPointerEnter={(event) => { if (day) show(day, event.currentTarget); }}
                          onPointerLeave={clear}
                          // No `tabIndex`: 119 focusable squares would make Tab
                          // useless. The handlers stay so a future keyboard
                          // entry point works without touching the grid.
                          onFocus={(event) => { if (day) show(day, event.currentTarget); }}
                          onBlur={clear}
                          className={cn(
                            "heat-cell size-3 rounded-[3px]",
                            day ? HEAT_CLASS[heatLevel(day.seconds)] : "bg-transparent",
                            active && "ring-1 ring-primary/70 ring-offset-1 ring-offset-card",
                          )}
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
        <span>最近 {days.length} 天</span>
        <span className="flex items-center gap-1">
          少
          {HEAT_CLASS.map((className, level) => (
            <span key={level} className={cn("size-2.5 rounded-[2px]", className)} />
          ))}
          多{busiest > 0 ? `（单日最长 ${formatPlayTime(busiest)}）` : ""}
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
