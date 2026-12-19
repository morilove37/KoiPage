import { formatLocalDate } from "../../lib/date-format.ts";
import { useTranslate, useLocaleStore } from "@/lib/i18n";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { CoverImage } from "@/components/ui/cover-image";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Tabs } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { startVisibilityInterval } from "@/lib/visibility-interval";
import type { Game, PlaySession } from "@/types/game";
import { buildPlayTimeSummary, formatPlayDuration as duration, movePlayTimePeriod, playTimePeriodWindow, playTimeWindow } from "./play-time";
import type { PlayTimePeriod } from "./play-time";
import { usePeriodSessions } from "./use-period-sessions";
import "./play-time-chart.css";

const PlayTimeCalendar = lazy(() => import("./PlayTimeCalendar").then(module => ({ default: module.PlayTimeCalendar })));
const MonthlyReview = lazy(() => import("./MonthlyReview").then(module => ({ default: module.MonthlyReview })));



function chartMaximum(value: number): number {
  return [60, 300, 900, 1800, 3600].find(step => step >= value) ?? Math.ceil(value / 3600) * 3600;
}

function useChartSessions(bounds: ReturnType<typeof playTimeWindow>, refreshKey: string, attempt: number, setNow: (date: Date) => void, enabled = true) {
  const { start, end } = bounds;
  const { sessions, error, loading } = usePeriodSessions(bounds, refreshKey, attempt, setNow, enabled);
  const previous = useRef<{ start: string; end: string; sessions: PlaySession[] } | null>(null);
  useLayoutEffect(() => {
    if (enabled && !loading && error === null) previous.current = { start, end, sessions };
  }, [enabled, start, end, sessions, loading, error]);

  // Keep the same buckets mounted while refreshing their range so focus and bar heights survive.
  const cached = previous.current;
  if (enabled && loading && cached?.start === start && cached.end === end) {
    return { sessions: cached.sessions, error, loading: false };
  }
  return { sessions, error, loading };
}

export interface PlayTimeOverviewData {
  sessions: PlaySession[];
  now: Date;
  loading: boolean;
  error: string | null;
}

export function PlayTimeChart({
  games,
  refreshKey,
  overviewData,
}: {
  games: Game[];
  refreshKey: string;
  overviewData?: PlayTimeOverviewData;
}) {
  const t = useTranslate();
  const PERIODS = [
    { value: "day", label: t("playTimeChart.today") },
    { value: "week", label: t("playTimeChart.thisWeek") },
    { value: "month", label: t("monthlyReview.thisMonth") },
  ] as const;
  const UNITS = { day: t("time.day"), week: t("time.week"), month: t("playTimeChart.month") } as const;
  const [period, setPeriod] = useState<PlayTimePeriod>("week");
  const [now, setNow] = useState(() => new Date());
  const [anchor, setAnchor] = useState<Date | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedStart, setSelectedStart] = useState<number | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [monthlyOpen, setMonthlyOpen] = useState(false);
  const calendarButton = useRef<HTMLButtonElement>(null);
  const overviewWindow = playTimeWindow(now);
  const selectedAnchor = anchor ?? now;
  const selectedWindow = playTimePeriodWindow(selectedAnchor, period);
  const currentWindow = playTimePeriodWindow(now, period);
  const isCurrent = selectedWindow.start === currentWindow.start;
  // The overview runs through today, and every series clips at the current time.
  const needsHistory = selectedWindow.start < overviewWindow.start;
  const usingSharedOverview = Boolean(overviewData && attempt === 0 && !needsHistory);
  const fetchedOverview = useChartSessions(overviewWindow, refreshKey, attempt, setNow, !overviewData || attempt > 0);
  const overview = (overviewData && attempt === 0)
    ? { sessions: overviewData.sessions, loading: overviewData.loading, error: overviewData.error }
    : fetchedOverview;
  const history = useChartSessions(selectedWindow, refreshKey, attempt, setNow, needsHistory);
  const { sessions, loading, error } = needsHistory ? history : overview;
  const effectiveNow = usingSharedOverview && overviewData ? overviewData.now : now;

  useEffect(() => {
    // Nothing on screen changes while the window is hidden; the scheduler
    // catches up with one tick when it returns.
    return startVisibilityInterval(60_000, () => setNow(new Date()), { immediate: false });
  }, []);

  const locale = useLocaleStore(state => state.locale);
  const summary = useMemo(() => buildPlayTimeSummary(overview.sessions, effectiveNow, effectiveNow, locale), [overview.sessions, effectiveNow, locale]);
  const selectedSummary = useMemo(() => isCurrent ? summary : buildPlayTimeSummary(sessions, effectiveNow, selectedAnchor, locale), [isCurrent, summary, sessions, effectiveNow, selectedAnchor, locale]);
  const current = selectedSummary[period];
  const gamesById = useMemo(() => new Map(games.map(game => [game.id, game])), [games]);
  const maximum = chartMaximum(Math.max(0, ...current.buckets.map(bucket => bucket.seconds)));
  const selected = current.buckets.find(bucket => bucket.start === selectedStart)
    ?? current.buckets.find(bucket => bucket.start <= +now && bucket.end > +now)
    ?? current.buckets[current.buckets.length - 1];
  const periodLabel = isCurrent ? PERIODS.find(item => item.value === period)!.label : t("playTimeChart.selected", { count: UNITS[period] });
  const rangeStart = new Date(selectedWindow.start);
  const rangeEnd = new Date(Date.parse(selectedWindow.end) - 1);
  const formatDate = (date: Date) => formatLocalDate(date, { year: "numeric", month: "long", day: "numeric" });
  const rangeLabel = period === "day" ? formatDate(rangeStart) : period === "month"
    ? formatLocalDate(rangeStart, { year: "numeric", month: "long" })
    : `${formatDate(rangeStart)} — ${formatDate(rangeEnd)}`;
  const move = (direction: -1 | 1) => {
    setAnchor(value => {
      const next = movePlayTimePeriod(value ?? now, period, direction, now);
      return +next === Date.parse(currentWindow.start) ? null : next;
    });
    setSelectedStart(null);
  };
  const axisLabel = (seconds: number) => maximum >= 3600 ? t("playTimeChart.h", { count: Number((seconds / 3600).toFixed(1)) }) : maximum >= 300 ? t("playTimeChart.m", { count: Math.round(seconds / 60) }) : t("playHistory.seconds", { count: Math.round(seconds) });

  return <section data-home-play-time data-period={period} aria-labelledby="home-play-time-heading" className="min-w-0 overflow-hidden rounded-lg border border-border bg-card p-4 text-card-foreground">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="home-play-time-heading" className="flex items-center gap-2 text-sm font-semibold"><GeometryIcon name="chart" className="text-primary" />{t("detailSummary.playtime")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setMonthlyOpen(true)}>{t("playTimeChart.monthlyRecap")}</Button>
        <Button ref={calendarButton} size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setCalendarOpen(true)}><GeometryIcon name="calendar" className="size-3.5" />{t("playTimeChart.calendar")}</Button>
        <Tabs label={t("playTimeChart.playtimeRange")} className="w-40 max-w-full" value={period} onValueChange={value => { setPeriod(value as PlayTimePeriod); setSelectedStart(null); }} items={PERIODS.map(item => ({ value: item.value, label: UNITS[item.value] }))} />
      </div>
    </header>
    <dl className="home-periods mt-4 grid grid-cols-3 gap-2" aria-label={t("playTimeChart.dailyWeeklyAndMonthlyTotals")}>
      {PERIODS.map(item => <div key={item.value} className={cn("min-w-0 rounded-lg border px-2.5 py-2 motion-safe:transition-colors motion-safe:duration-160", period === item.value && isCurrent ? "border-primary/30 bg-primary/5" : "border-border bg-muted/20")}>
        <dt className="text-xs text-muted-foreground">
          <button type="button" aria-pressed={period === item.value && isCurrent} onClick={() => { setAnchor(null); setPeriod(item.value); setSelectedStart(null); }}>{item.label}</button>
        </dt>
        <dd data-period-total={item.value} data-total-seconds={!overview.loading && !overview.error ? summary[item.value].totalSeconds : undefined} className="mt-1 break-words text-sm font-semibold tabular-nums">{overview.loading || overview.error ? "—" : duration(summary[item.value].totalSeconds)}</dd>
      </div>)}
    </dl>
    {overview.error ? <p role="alert" className="mt-2 text-xs text-destructive">{t("playTimeChart.couldNotLoadOverview")}{overview.error} <button className="underline" onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</button></p> : null}
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2" aria-label={t("playTimeChart.changeDateRange")}>
      <div className="flex min-w-0 items-center gap-2">
        <Button variant="outline" size="icon" aria-label={t("playTimeChart.previous", { count: UNITS[period] })} onClick={() => move(-1)}>‹</Button>
        <p data-play-time-range aria-live="polite" aria-atomic="true" className="min-w-0 text-xs font-medium tabular-nums">
          <span>{rangeLabel}{isCurrent ? <span className="ml-1.5 text-primary">· {periodLabel}</span> : null}</span>
        </p>
        <Button variant="outline" size="icon" aria-label={t("playTimeChart.next", { count: UNITS[period] })} disabled={isCurrent} onClick={() => move(1)}>›</Button>
      </div>
      <Button size="sm" variant="ghost" disabled={isCurrent} onClick={() => { setAnchor(null); setSelectedStart(null); }}>{t("playTimeChart.backTo")}{PERIODS.find(item => item.value === period)!.label}</Button>
    </div>
    {loading ? <div role="status" className="flex h-56 items-center justify-center text-xs text-muted-foreground">{t("playTimeChart.calculatingPlaytime")}</div>
      : error ? <div className="flex h-56 flex-col items-start justify-center gap-3">
        <p role="alert" className="text-xs text-destructive">{t("playTimeChart.couldNotLoadPlaytime")}{error}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{t("playTimeChart.retryPlaytime")}</Button>
      </div>
      : <div aria-label={t("playTimeChart.playtimeChart", { count: periodLabel })}>
        <p data-selected-period-total data-total-seconds={current.totalSeconds} className="mt-3 text-xs font-semibold tabular-nums">{periodLabel} · {t("playTimeChart.total")} {duration(current.totalSeconds)}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">{period === "day" ? t("playTimeChart.hourly") : period === "week" ? t("playTimeChart.mondayToSundayDaily") : t("playTimeChart.monthDaily", { count: rangeStart.getMonth() + 1 })} · {t("home.countGames", { count: current.gameCount })} · {t("monthlyReview.days", { count: current.activeDays })}</p>
        <div key={period} data-play-time-plot className="mt-4 flex gap-2">
          <div aria-hidden="true" className="flex h-36 w-10 shrink-0 flex-col justify-between text-[10px] tabular-nums text-muted-foreground"><span>{axisLabel(maximum)}</span><span>{axisLabel(maximum / 2)}</span><span>0</span></div>
          <div className="relative min-w-0 flex-1">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 flex h-36 flex-col justify-between border-b border-border"><span className="border-t border-dashed border-border/70" /><span className="border-t border-dashed border-border/50" /><span /></div>
            <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${current.buckets.length}, minmax(0, 1fr))` }}>
              {current.buckets.map((bucket, index) => {
                const active = bucket.start === selected.start;
                const showLabel = period === "week" || index === 0 || index === current.buckets.length - 1 || active || (period === "day" ? index % 4 === 0 : (index + 1) % 5 === 0);
                return <button key={bucket.start} data-play-time-bucket={index} data-seconds={bucket.seconds} type="button"
                  aria-label={t("playHistory.playedFor", { count: bucket.description, v1: duration(bucket.seconds) })} aria-pressed={active}
                  title={`${bucket.description} · ${duration(bucket.seconds)}`} onClick={() => setSelectedStart(bucket.start)}
                  className="group relative min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card">
                  <span className="flex h-36 items-end justify-center px-px">
                    <span data-play-time-fill className={cn("block w-full max-w-10 rounded-t-sm", active ? "bg-primary" : "bg-primary/40 group-hover:bg-primary/75")}
                      style={{ height: `${bucket.seconds / maximum * 100}%`, minHeight: bucket.seconds > 0 ? 3 : 0 }} />
                  </span>
                  <span aria-hidden="true" className={cn("mt-1.5 block rounded-sm text-[9px] tabular-nums motion-safe:transition-colors motion-safe:duration-160", active ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground", !showLabel && "invisible")}>{bucket.label}</span>
                </button>;
              })}
            </div>
          </div>
        </div>
        <p role="status" aria-live="polite" data-play-time-selection className="mt-3 rounded-md bg-primary/5 px-3 py-2 text-xs">
          <span key={selected.start} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-muted-foreground">{selected.description}</span>
            <span className="font-semibold tabular-nums text-primary">{duration(selected.seconds)}</span>
          </span>
        </p>
        {current.totalSeconds === 0 ? <p className="mt-2 text-center text-xs text-muted-foreground">{periodLabel} · {t("playTimeChart.noCompletedSessionsYetPlaytimeUpdates")}</p> : null}
        <section aria-label={t("playTimeChart.gamesPlayed", { count: rangeLabel })} className="mt-4 border-t border-border pt-3">
          <h3 className="text-xs font-semibold">{periodLabel} · {t("playTimeChart.gamesPlayed2")} <span className="font-normal text-muted-foreground">{t("playTimeChart.clickForPlayHistory")}</span></h3>
          {current.games.length ? <ul key={period} className="mt-2 h-56 divide-y divide-border overflow-y-auto [scrollbar-gutter:stable] motion-safe:animate-fade-in">{current.games.map(entry => {
            const game = gamesById.get(entry.gameId);
            const content = <><div className="home-mini-cover home-mini-cover-small"><CoverImage gameId={game?.id} path={game?.coverPath ?? null} thumbnail alt="" fallbackText="" className="h-full w-full object-cover" /></div><span title={game?.title} className="min-w-0 flex-1 truncate text-xs">{game?.title ?? t("monthlyReview.removedGame")}</span><span className="shrink-0 text-xs font-medium tabular-nums">{duration(entry.seconds)}</span></>;
            return <li key={entry.gameId} data-play-time-game={entry.gameId} data-seconds={entry.seconds}>{game ? <Link to={`/library/${game.id}?tab=history`} className="flex items-center gap-2.5 rounded px-1 py-2 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{content}</Link> : <div className="flex items-center gap-2.5 px-1 py-2">{content}</div>}</li>;
          })}</ul> : <p className="mt-2 h-56 text-xs text-muted-foreground motion-safe:animate-fade-in">{t("playTimeChart.noCompletedSessionsInThisPeriod")}</p>}
        </section>
      </div>}
    <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground">{t("playTimeChart.completedSessionsUseLocalTimeAnd")}</p>
    <Suspense fallback={null}>
      {calendarOpen ? <PlayTimeCalendar games={games} refreshKey={refreshKey} onClose={() => { setCalendarOpen(false); calendarButton.current?.focus({ preventScroll: true }); }} /> : null}
      {monthlyOpen ? <MonthlyReview now={now} setNow={setNow} gamesById={gamesById} refreshKey={refreshKey}
        currentMonth={summary.month} currentLoading={overview.loading} currentError={overview.error}
        retryCurrent={() => setAttempt(value => value + 1)} onClose={() => setMonthlyOpen(false)} /> : null}
    </Suspense>
  </section>;
}
