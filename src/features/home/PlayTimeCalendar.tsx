import { formatLocalDate } from "../../lib/date-format.ts";
import { useTranslate, currentTranslate } from "@/lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { CoverImage } from "@/components/ui/cover-image";
import { Dialog } from "@/components/ui/dialog";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { playSessionsForPeriod } from "@/lib/db";
import { cn } from "@/lib/utils";
import { startVisibilityInterval } from "@/lib/visibility-interval";
import type { Game, PlaySession } from "@/types/game";
import { calendarDateKey, calendarMonth, monthWindow } from "./play-time-calendar";

function duration(value: number, compact = false): string {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 3600), minutes = Math.floor(total % 3600 / 60);
  if (!total) return compact ? "—" : currentTranslate("playTimeCalendar.item0Minutes");
  if (!hours && !minutes) return currentTranslate("playHistory.seconds", { count: total });
  return compact ? `${hours ? currentTranslate("playTimeCalendar.h", { count: hours }) : ""}${minutes ? currentTranslate("playTimeCalendar.m", { count: minutes }) : ""}`
    : [hours ? currentTranslate("playHistory.hours", { count: hours }) : "", minutes ? currentTranslate("playHistory.minutes", { count: minutes }) : "", !hours && total % 60 ? currentTranslate("playHistory.seconds", { count: total % 60 }) : ""].filter(Boolean).join(" ");
}

export function PlayTimeCalendar({ games, refreshKey, onClose }: { games: Game[]; refreshKey: string; onClose: () => void }) {
  const t = useTranslate();
  const [now, setNow] = useState(() => new Date());
  const currentMonth = calendarDateKey(now).slice(0, 7);
  const [monthKey, setMonthKey] = useState(currentMonth);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [result, setResult] = useState<{ month: string; sessions: PlaySession[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ month: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [year, month] = monthKey.split("-").map(Number);
  const chosenMonth = new Date(year, month - 1, 1);
  const bounds = monthWindow(chosenMonth);
  const gamesById = useMemo(() => new Map(games.map(game => [game.id, game])), [games]);

  useEffect(() => {
    // Nothing on screen changes while the window is hidden; the scheduler
    // catches up with one tick when it returns.
    return startVisibilityInterval(60_000, () => setNow(new Date()), { immediate: false });
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void playSessionsForPeriod(bounds.start, bounds.end).then(sessions => {
      if (!cancelled) { setResult({ month: monthKey, sessions }); setNow(new Date()); }
    }).catch(cause => {
      if (!cancelled) setError({ month: monthKey, message: cause instanceof Error ? cause.message : String(cause) });
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [bounds.start, bounds.end, monthKey, refreshKey, attempt]);

  const calendar = useMemo(() => calendarMonth(result?.month === monthKey ? result.sessions : [], new Date(year, month - 1, 1), now), [result, monthKey, year, month, now]);
  const ready = !loading && result?.month === monthKey && error?.month !== monthKey;
  const selected = calendar.days.find(day => day.key === selectedKey)
    ?? calendar.days.find(day => day.key === calendarDateKey(now))
    ?? [...calendar.days].reverse().find(day => day.seconds > 0)
    ?? calendar.days[0];
  const maximum = Math.max(1, ...calendar.days.map(day => day.seconds));
  const chooseMonth = (next: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(next) || next < "1900-01" || next > currentMonth) return;
    setMonthKey(next); setSelectedKey(null);
  };
  const moveMonth = (direction: number) => chooseMonth(calendarDateKey(new Date(year, month - 1 + direction, 1)).slice(0, 7));
  const cellCount = Math.ceil((calendar.leadingDays + calendar.days.length) / 7) * 7;
  const cells = Array.from({ length: cellCount }, (_, index) => calendar.days[index - calendar.leadingDays]);

  return createPortal(<Dialog open onClose={onClose} className="max-w-4xl"
    title={<span className="flex items-center gap-2 text-base"><GeometryIcon name="calendar" className="text-primary" />{t("playTimeCalendar.playtimeCalendar")}</span>}
    description={t("playTimeCalendar.browsePastMonthsAndSelectA")}
    footer={<Button onClick={onClose}>{t("playTimeCalendar.closeCalendar")}</Button>}
  >
    <div data-play-time-calendar data-month={monthKey} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" aria-label={t("playTimeCalendar.previousMonth")} disabled={monthKey === "1900-01"} onClick={() => moveMonth(-1)}>‹</Button>
          <input type="month" aria-label={t("playTimeCalendar.chooseMonth")} min="1900-01" max={currentMonth} value={monthKey} onChange={event => chooseMonth(event.target.value)} className="h-9 min-w-0 rounded-md border border-border bg-background px-2 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [.glass_&]:bg-[hsl(var(--glass-soft))]" />
          <Button variant="outline" size="icon" aria-label={t("playTimeCalendar.nextMonth")} disabled={monthKey >= currentMonth} onClick={() => moveMonth(1)}>›</Button>
        </div>
        <Button size="sm" variant="ghost" disabled={monthKey === currentMonth} onClick={() => chooseMonth(currentMonth)}>{t("playTimeCalendar.backToThisMonth")}</Button>
      </div>
      <dl className="grid grid-cols-3 gap-2" aria-label={t("playTimeCalendar.monthlyOverview")}>
        {[
          { label: t("playTimeCalendar.monthlyTotal"), value: duration(calendar.totalSeconds), key: "total" },
          { label: t("monthlyReview.daysPlayed"), value: t("monthlyReview.days", { count: calendar.activeDays }), key: "days" },
          { label: t("monthlyReview.gamesPlayed"), value: t("tags.usedCount", { count: calendar.gameCount }), key: "games" },
        ].map(item => <div key={item.key} className="stat-tile min-w-0 rounded-lg border border-border bg-primary/5 px-3 py-2"><dt className="text-[11px] text-muted-foreground">{item.label}</dt><dd data-calendar-stat={item.key} className="mt-1 break-words text-sm font-semibold tabular-nums">{ready ? item.value : "—"}</dd></div>)}
      </dl>
      {error?.month === monthKey ? <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
        <p role="alert" className="text-sm text-destructive">{t("playTimeCalendar.couldNotLoadCalendar")}{error.message}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{t("playTimeCalendar.retryCalendar")}</Button>
      </div> : !ready ? <p role="status" className="flex min-h-64 items-center justify-center text-sm text-muted-foreground">{t("playTimeCalendar.loadingHistoryFor")} {formatLocalDate(new Date(year, month - 1, 1), { year: "numeric", month: "long" })} {t("playTimeCalendar.label")}</p> : <div key={monthKey} className="grid items-start gap-4 animate-fade-in sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
        <div role="group" aria-label={t("playTimeCalendar.dailyPlaytimeFor", { count: year, v1: month })}
          onKeyDown={event => {
            const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-calendar-day]');
            if (!button) return;
            const day = Number(button.dataset.calendarDay);
            const delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
            if (!delta) return;
            const next = event.currentTarget.querySelector<HTMLButtonElement>(`button[data-calendar-day="${day + delta}"]`);
            if (!next || next.disabled) return;
            event.preventDefault(); next.focus({ preventScroll: true }); setSelectedKey(calendar.days[day + delta - 1].key);
          }}>
          <div className="mb-2 grid grid-cols-7 gap-1 text-center text-[11px] text-muted-foreground">{[t("playTimeCalendar.mon"), t("playTimeCalendar.tue"), t("playTimeCalendar.wed"), t("playTimeCalendar.thu"), t("playTimeCalendar.fri"), t("playTimeCalendar.sat"), t("playTimeCalendar.sun")].map(day => <span key={day}>{day}</span>)}</div>
          <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
            {cells.map((day, index) => {
              if (!day) return <span key={`empty-${index}`} aria-hidden className="min-h-12" />;
              const active = day.key === selected.key;
              const intensity = day.seconds / maximum;
              return <button key={day.key} type="button" data-calendar-day={day.date} data-seconds={day.seconds} disabled={day.future}
                aria-pressed={active} aria-label={`${day.key}，${day.future ? t("playTimeCalendar.upcoming") : t("playTimeCalendar.playedFor", { count: duration(day.seconds) })}`} aria-current={day.key === calendarDateKey(now) ? "date" : undefined}
                title={`${day.key} · ${day.future ? t("playTimeCalendar.upcoming") : duration(day.seconds)}`} onClick={() => setSelectedKey(day.key)}
                className={cn("flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card disabled:cursor-default disabled:opacity-35",
                  active ? "border-primary bg-primary text-primary-foreground" : "border-border hover:border-primary/60",
                  !active && (day.seconds === 0 ? "bg-muted/20" : intensity > 0.75 ? "bg-primary/40" : intensity > 0.5 ? "bg-primary/30" : intensity > 0.25 ? "bg-primary/20" : "bg-primary/10"),
                  !active && day.key === calendarDateKey(now) && "border-primary/70")}
              ><span className="font-medium">{day.date}</span><span className={cn("max-w-full truncate px-0.5 text-[9px] sm:text-[10px]", !active && "text-muted-foreground")}>{day.future ? "" : duration(day.seconds, true)}</span></button>;
            })}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground"><span>{t("playTimeCalendar.darkerColorsIndicateLongerPlaytime")}</span><span className="flex items-center gap-1" aria-hidden>{t("playTimeCalendar.less")}{["bg-muted/20", "bg-primary/10", "bg-primary/20", "bg-primary/30", "bg-primary/40"].map(color => <span key={color} className={cn("size-2.5 rounded-sm border border-border", color)} />)}{t("playTimeCalendar.more")}</span></div>
        </div>
        <section aria-live="polite" data-calendar-selection={selected.key} className="max-h-80 min-w-0 overflow-y-auto rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{formatLocalDate(new Date(selected.start), { year: "numeric", month: "long", day: "numeric", weekday: "short" })}</h3><span className="text-sm font-semibold tabular-nums text-primary">{duration(selected.seconds)}</span></div>
          {selected.games.length ? <ul className="mt-2 divide-y divide-border">{selected.games.map(entry => {
            const game = gamesById.get(entry.gameId);
            const content = <><div className="h-10 w-7 shrink-0 overflow-hidden rounded bg-muted"><CoverImage gameId={game?.id} path={game?.coverPath ?? null} thumbnail alt="" fallbackText="" className="h-full w-full object-cover" /></div><span title={game?.title} className="min-w-0 flex-1 truncate text-xs">{game?.title ?? t("monthlyReview.removedGame")}</span><span className="shrink-0 text-xs font-medium tabular-nums">{duration(entry.seconds)}</span></>;
            return <li key={entry.gameId} data-calendar-game={entry.gameId}>{game ? <Link to={`/library/${game.id}?tab=history`} onClick={onClose} className="flex items-center gap-2.5 rounded px-1 py-2 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{content}</Link> : <div className="flex items-center gap-2.5 px-1 py-2">{content}</div>}</li>;
          })}</ul> : <p className="mt-2 text-xs text-muted-foreground">{t("playTimeCalendar.noCompletedSessionsOnThisDay")}</p>}
        </section>
      </div>}
      <p className="text-[10px] leading-relaxed text-muted-foreground">{t("playTimeCalendar.completedSessionsUseLocalDatesSessions")}</p>
    </div>
  </Dialog>, document.body);
}
