import { formatDateTime, formatLocalDate, formatLocalTime } from "../../lib/date-format.ts";
import { useTranslate, currentTranslate } from "@/lib/i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { cn } from "@/lib/utils";
import type { GameDetail, PlaySession } from "@/types/game";
import { formatPlayTime } from "@/types/game";
import SessionEditor from './SessionEditor';

function timestamp(value: string): number {
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : 0;
}

function seconds(session: PlaySession): number {
  return Number.isFinite(session.durationSeconds) ? Math.max(0, Math.floor(session.durationSeconds)) : 0;
}

function duration(value: number): string {
  const total = Math.max(0, Math.floor(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const rest = total % 60;
  return [hours ? currentTranslate("playHistory.hours", { count: hours }) : "", minutes ? currentTranslate("playHistory.minutes", { count: minutes }) : "", rest || !total ? currentTranslate("playHistory.seconds", { count: rest }) : ""].filter(Boolean).join(" ");
}

function dateLabel(value: string, short = false): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return currentTranslate("playHistory.unknownTime");
  return formatLocalDate(date, short ? { month: "numeric", day: "numeric" } : { year: "numeric", month: "long", day: "numeric", weekday: "short" });
}

function dateTime(value: string | null): string {
  if (!value) return currentTranslate("playHistory.noRecords");
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? currentTranslate("playHistory.unknownTime") : formatDateTime(date, { hour12: false });
}

function timeRange(session: PlaySession): string {
  const start = new Date(session.startedAt);
  const end = session.endedAt && new Date(session.endedAt);
  if (!Number.isFinite(start.getTime())) return dateTime(session.startedAt);
  const clock = (date: Date) => formatLocalTime(date, { hour12: false });
  if (!end) return clock(start);
  return clock(start) + " → " + (start.toDateString() === end.toDateString() ? clock(end) : dateTime(session.endedAt));
}

/** Charts describe the fetched sessions; only cumulative time is all-time. */
export default function PlayHistoryPanel({ game, sessions }: { game: GameDetail; sessions: PlaySession[] }) {
  const t = useTranslate();
  const timeline = useRef<HTMLDivElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<PlaySession | null>(null);
  const [range, setRange] = useState<10 | 20>(10);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const ordered = useMemo(() => [...sessions].sort((a, b) => timestamp(b.startedAt) - timestamp(a.startedAt) || b.id - a.id), [sessions]);
  const days = new Map<string, PlaySession[]>();
  for (const session of ordered) {
    const day = dateLabel(session.startedAt);
    const group = days.get(day);
    if (group) group.push(session);
    else days.set(day, [session]);
  }
  const completed = useMemo(() => ordered.filter(session => Boolean(session.endedAt)), [ordered]);
  const index = Math.max(0, completed.findIndex(session => session.id === selectedId));
  const offset = Math.floor(index / range) * range;
  const chartSessions = useMemo(() => completed.slice(offset, offset + range).reverse(), [completed, offset, range]);
  const longest = Math.max(0, ...completed.map(seconds));
  const average = completed.length ? Math.round(completed.reduce((sum, session) => sum + seconds(session), 0) / completed.length) : 0;
  const maximum = Math.max(1, ...chartSessions.map(seconds));
  // Range changes and refreshed data always leave a real, visible selection.
  const selected = chartSessions.find(session => session.id === selectedId) ?? chartSessions[chartSessions.length - 1];
  // Only scroll the nested panes, keeping the game detail page in place.
  useLayoutEffect(() => {
    const list = timeline.current;
    const chart = plot.current;
    const row = list?.querySelector('[data-selected="true"]');
    const bar = chart?.querySelector('[aria-pressed="true"]');
    if (list && row) {
      const bounds = list.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      list.scrollTop += Math.min(0, rect.top - bounds.top - (row.closest("section")?.querySelector("h5")?.offsetHeight ?? 0)) || Math.max(0, rect.bottom - bounds.bottom);
    }
    if (chart && bar) {
      const bounds = chart.getBoundingClientRect();
      const rect = bar.getBoundingClientRect();
      chart.scrollLeft += Math.min(0, rect.left - bounds.left) || Math.max(0, rect.right - bounds.right);
    }
  }, [selected, chartSessions]);
  const unfinished = ordered.length - completed.length;

  return (
    <Card data-play-history>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2"><GeometryIcon name="history" className="text-primary" />{t("playHistory.playHistory")}</CardTitle>
          <SessionEditor gameId={game.id} />
          {editing && <SessionEditor key={editing.id} gameId={game.id} session={editing} onClose={() => setEditing(null)} />}
      </CardHeader>
      <CardContent className="space-y-4 history-content">
        <div className="history-overview grid grid-cols-2 gap-3" aria-label={t("playHistory.playHistoryOverview")}>
          {([
            { icon: "clock", label: t("friends.statsPlayTime"), value: formatPlayTime(game.playTimeSeconds), hint: t("playHistory.totalPlaytime"), key: "total" },
            { icon: "calendar", label: t("playHistory.onThisPage"), value: t("playHistory.sessions", { count: ordered.length }), hint: unfinished ? t("playHistory.unfinishedSessions", { count: unfinished }) : t("playHistory.newestFirst"), key: "count" },
            ...(completed.length ? [
              { icon: "chart", label: t("playHistory.recentAverage"), value: duration(average), hint: null, key: "average" },
              { icon: "history", label: t("playHistory.recentLongest"), value: duration(longest), hint: null, key: "longest" },
            ] as const : []),
          ] as const).map(item => <div key={item.key} data-history-stat={item.key} className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-muted/30 p-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><GeometryIcon name={item.icon} /></span>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">{item.label}</p>
              <p className="mt-0.5 break-words text-sm font-semibold tabular-nums">{item.value}</p>
              {item.hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{item.hint}</p>}
            </div>
          </div>)}
        </div>

        {ordered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center">
            <GeometryIcon name="play" className="size-8 text-primary/60" />
            <p className="text-sm font-medium">{t("playHistory.noPlayHistoryYet")}</p>
            <p className="text-xs text-muted-foreground">{t("playHistory.launchTheGameToStartRecording")}</p>
          </div>
        ) : <div className="history-body grid gap-4">
          <section aria-labelledby="history-timeline-title" className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 id="history-timeline-title" className="flex items-center gap-2 text-sm font-semibold">
                <GeometryIcon name="calendar" className="size-4 text-primary" />{t("home.cardRecent")}
              </h4>
              <span className="text-xs text-muted-foreground">{t("playHistory.newestFirst")}</span>
            </div>
            <div ref={timeline} id="history-timeline" className="mt-3 max-h-80 overflow-y-auto pr-1">
              {Array.from(days, ([day, entries]) => (
                <section key={day}>
                  <h5 className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-card px-2 py-2 text-xs font-semibold">
                    <span>{day}</span>
                    {entries.length > 1 && <span className="font-normal text-muted-foreground">
                      {t("playHistory.sessions", { count: entries.length })}
                    </span>}
                  </h5>
                  <ol>
                    {entries.map(session => (
                      <li key={session.id} data-history-session={session.id} data-selected={selected?.id === session.id}
                        className="flex items-center gap-2 text-xs">
                        <button type="button" disabled={!session.endedAt} aria-pressed={selected?.id === session.id}
                          onClick={() => setSelectedId(session.id)}
                          title={dateTime(session.startedAt)}
                          className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md py-2 text-left focus-visible:ring-2 focus-visible:ring-ring">
                          <span className="flex items-center gap-2 tabular-nums text-muted-foreground">
                            <span aria-hidden="true" className="history-dot" />
                            {timeRange(session)}
                          </span>
                          <span className="text-sm font-semibold tabular-nums text-primary">
                            {session.endedAt ? duration(seconds(session)) : t("playHistory.unfinishedSession")}
                          </span>
                        </button>
                        <Button size="sm" variant="ghost" className="shrink-0 text-muted-foreground"
                          aria-label={t("playHistory.editSessionFor", { count: dateTime(session.startedAt) })}
                          onClick={() => setEditing(session)}>{t("playHistory.edit")}</Button>
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          </section>
          <section aria-labelledby="history-chart-title" className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 id="history-chart-title" className="flex items-center gap-1.5 text-sm font-semibold"><GeometryIcon name="chart" className="size-4 text-primary" />{t("playHistory.sessionDuration")}</h4>
              <div className="flex gap-1" aria-label={t("playHistory.chartRange")}>
                {([10, 20] as const).map(count => <Button key={count} size="sm" variant={!offset && range === count ? "default" : "ghost"} aria-pressed={!offset && range === count} onClick={() => { setRange(count); setSelectedId(null); }}>{t("playHistory.last")} {count} {t("playHistory.sessions2")} </Button>)}
              </div>
            </div>
            {chartSessions.length > 0 ? <>
              <p className="mt-2 text-[11px] text-muted-foreground">{offset ? dateLabel(chartSessions[0].startedAt, true) + " – " + dateLabel(chartSessions[chartSessions.length - 1].startedAt, true) + " · " : t("playHistory.last2")} {chartSessions.length} {t("playHistory.completedSessionsSelectABarFor")}</p>
              <div className="mt-3 flex gap-2">
                <div aria-hidden="true" className="flex h-36 shrink-0 flex-col justify-between whitespace-nowrap text-right text-[11px] tabular-nums text-muted-foreground">
                  <span>{duration(maximum)}</span><span>{duration(Math.floor(maximum / 2))}</span><span>0</span>
                </div>
                <div ref={plot} className="min-w-0 flex-1 overflow-x-auto pb-1">
                  <div className="relative grid gap-1" style={{ gridTemplateColumns: `repeat(${chartSessions.length}, minmax(42px, 1fr))` }} aria-label={t("playHistory.sessionDurationChart")}>
                    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 flex h-36 flex-col justify-between border-b border-border">
                      <span className="border-t border-dashed border-border/70" /><span className="border-t border-dashed border-border/50" /><span />
                    </div>
                    {chartSessions.map(session => <button key={session.id} type="button" data-history-bar={session.id}
                      aria-label={t("playHistory.playedFor", { count: dateTime(session.startedAt), v1: duration(seconds(session)) })} aria-pressed={selected?.id === session.id}
                      title={`${dateTime(session.startedAt)} → ${dateTime(session.endedAt)}\n${duration(seconds(session))}`}
                      onClick={() => setSelectedId(session.id)}
                      className="group relative min-w-0 rounded-sm aria-pressed:bg-primary/10 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                      <span className="flex h-36 items-end justify-center px-0.5">
                        <span className={cn("block w-full max-w-9 rounded-t-sm transition-colors", selected?.id === session.id ? "bg-primary" : "bg-primary/35 group-hover:bg-primary/70")}
                          data-history-bar-fill style={{ height: `${seconds(session) / maximum * 100}%`, minHeight: seconds(session) ? 4 : 0 }} />
                      </span>
                      <span className="mt-1.5 block truncate text-[11px] tabular-nums text-muted-foreground group-aria-pressed:text-primary">{dateLabel(session.startedAt, true)}</span>
                    </button>)}
                  </div>
                </div>
              </div>
              {selected ? <div role="status" aria-live="polite" data-history-selection={selected.id} className="mt-3 flex items-start gap-2 rounded-md bg-primary/10 px-3 py-2 text-xs">
                <GeometryIcon name="clock" className="mt-0.5 size-4 text-primary" />
                <div className="min-w-0"><p className="font-medium text-primary">{duration(seconds(selected))}</p>
                  <p className="mt-1 break-words text-muted-foreground">{dateLabel(selected.startedAt)} {timeRange(selected)}</p>
                </div>
              </div> : null}
            </> : <p className="py-6 text-center text-xs text-muted-foreground">{t("playHistory.theDurationChartWillAppearAfter")}</p>}
          </section>
        </div>}
        <p className="text-xs leading-relaxed text-muted-foreground">{t("playHistory.showingUpTo50RecentSessions")} </p>
        <details data-disclosure className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t("playHistory.howPlaytimeIsRecorded")}</summary>
          <p className="mt-2 leading-relaxed">{t("playHistory.playtimeIsSavedEvery30Seconds")}</p>
        </details>
      </CardContent>
    </Card>
  );
}
