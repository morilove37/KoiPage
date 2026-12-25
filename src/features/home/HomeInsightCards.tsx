import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { CoverImage } from "@/components/ui/cover-image";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { routeProgressSummary, summaryFor } from "@/features/detail/route-api";
import { playSessionsForPeriod } from "@/lib/db";
import { zhCollator } from "@/lib/collator";
import { formatDateTime } from "@/lib/date-format";
import { useTranslate } from "@/lib/i18n";
import { useLocalizedTags } from "@/lib/localization";
import { useCountUp } from "@/lib/use-count-up";
import type { Game, PlaySession, Tag } from "@/types/game";
import { buildPlayTimeSummary, formatPlayDuration, homeSessionsWindow } from "./play-time";

const DAY = 86_400_000;
const IDLE_DAYS = 30;
const GOAL_KEY = "koipage.home.weekly-goal-hours.v1";
const GOAL_MIN = 1;
const GOAL_MAX = 60;
const GOAL_DEFAULT = 5;

const SECTION = "overflow-hidden rounded-lg border border-border bg-card text-card-foreground";
const HEADING = "flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold";

function timestamp(value: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function dayKey(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Sessions of the last ~two months: enough for the week, the month and a streak. */
export function useHomeSessions(refreshKey: string): { sessions: PlaySession[]; now: Date; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ sessions: PlaySession[]; now: Date; loading: boolean; error: string | null }>(() => ({
    sessions: [],
    now: new Date(),
    loading: true,
    error: null,
  }));
  useEffect(() => {
    let cancelled = false;
    const { start, end } = homeSessionsWindow(new Date());
    setState(previous => ({ ...previous, loading: true, error: null }));
    void playSessionsForPeriod(start, end)
      .then(sessions => { if (!cancelled) setState({ sessions, now: new Date(), loading: false, error: null }); })
      .catch(cause => {
        console.warn("[home] insight sessions:", cause);
        if (!cancelled) setState(previous => ({ ...previous, loading: false, error: cause instanceof Error ? cause.message : String(cause) }));
      });
    return () => { cancelled = true; };
  }, [refreshKey]);
  return state;
}

function readGoal(): number {
  try {
    const value = Number(localStorage.getItem(GOAL_KEY));
    return Number.isFinite(value) && value >= GOAL_MIN && value <= GOAL_MAX ? Math.round(value) : GOAL_DEFAULT;
  } catch {
    return GOAL_DEFAULT;
  }
}

function streakOf(sessions: readonly PlaySession[], now: Date): number {
  const days = new Set<string>();
  for (const session of sessions) {
    const start = timestamp(session.startedAt);
    const end = timestamp(session.endedAt) || start;
    if (!start || session.durationSeconds <= 0) continue;
    for (let cursor = start; cursor < end + DAY; cursor += DAY) {
      days.add(dayKey(Math.min(cursor, end)));
      if (cursor >= end) break;
    }
  }
  let cursor = +now;
  // Not having played yet today must not break a streak that ran up to yesterday.
  if (!days.has(dayKey(cursor))) cursor -= DAY;
  let count = 0;
  while (days.has(dayKey(cursor))) { count += 1; cursor -= DAY; }
  return count;
}

export function WeeklyGoalCard({ sessions, now }: { sessions: readonly PlaySession[]; now: Date }) {
  const t = useTranslate();
  const [goalHours, setGoalHours] = useState(readGoal);
  const week = useMemo(() => buildPlayTimeSummary(sessions, now).week, [sessions, now]);
  const streak = useMemo(() => streakOf(sessions, now), [sessions, now]);
  const goalSeconds = goalHours * 3600;
  const shownSeconds = useCountUp(week.totalSeconds);
  const ratio = Math.min(1, week.totalSeconds / goalSeconds);
  const reached = week.totalSeconds >= goalSeconds;
  const change = (delta: number) => {
    const next = Math.max(GOAL_MIN, Math.min(GOAL_MAX, goalHours + delta));
    setGoalHours(next);
    try { localStorage.setItem(GOAL_KEY, String(next)); } catch { /* the goal still works for this session */ }
  };
  return (
    <section aria-labelledby="home-goal-heading" data-home-goal className={SECTION}>
      <h2 id="home-goal-heading" className={HEADING}>
        <GeometryIcon name="chart" />{t("home.goalTitle")}
        <span className="ml-auto flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <button type="button" className="home-goal-step" aria-label={t("home.goalDecrease")} disabled={goalHours <= GOAL_MIN} onClick={() => change(-1)}>−</button>
          <span className="min-w-12 text-center tabular-nums">{t("home.goalHours", { count: goalHours })}</span>
          <button type="button" className="home-goal-step" aria-label={t("home.goalIncrease")} disabled={goalHours >= GOAL_MAX} onClick={() => change(1)}>+</button>
        </span>
      </h2>
      <div className="px-4 py-4">
        <div className="flex items-baseline justify-between gap-3">
          <strong className="text-2xl font-bold tabular-nums tracking-tight">{formatPlayDuration(shownSeconds)}</strong>
          <span className="text-xs text-muted-foreground">
            {reached ? t("home.goalReached") : t("home.goalLeft", { count: formatPlayDuration(goalSeconds - week.totalSeconds) })}
          </span>
        </div>
        <div className="home-goal-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} aria-label={t("home.goalTitle")}>
          <div className="home-goal-fill" data-reached={reached} style={{ width: `${ratio * 100}%` }} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5" data-home-streak={streak}>
            <GeometryIcon name="clock" className="size-3.5" />
            {streak > 0 ? t("home.streakDays", { count: streak }) : t("home.streakNone")}
          </span>
          <span className="tabular-nums">{t("home.activeDays", { count: week.activeDays })}</span>
        </div>
      </div>
    </section>
  );
}

export function ResumeCard({ games }: { games: readonly Game[] }) {
  const t = useTranslate();
  const tRef = useRef(t);
  tRef.current = t;
  const game = useMemo(() => games.reduce<Game | null>(
    (best, item) => timestamp(item.lastPlayedAt) > timestamp(best?.lastPlayedAt ?? null) ? item : best, null,
  ), [games]);
  const [routes, setRoutes] = useState<string | null>(null);
  const gameId = game?.id ?? null;
  useEffect(() => {
    setRoutes(null);
    if (gameId === null) return;
    let cancelled = false;
    void routeProgressSummary().then(rows => {
      const summary = summaryFor(rows, gameId);
      if (!cancelled && summary && summary.routes > 0) setRoutes(tRef.current("routeApi.endings", { count: summary.achieved, v1: summary.routes }));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [gameId]);
  if (!game || !timestamp(game.lastPlayedAt)) return null;
  const last = formatDateTime(new Date(game.lastPlayedAt!), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <section aria-labelledby="home-resume-heading" data-home-resume className={SECTION}>
      <h2 id="home-resume-heading" className={HEADING}><GeometryIcon name="play" />{t("home.resumeTitle")}</h2>
      <Link to={`/library/${game.id}`} title={game.title} className="home-resume-link flex min-w-0 items-center gap-3 px-4 py-3">
        <span className="home-mini-cover home-resume-cover">
          <CoverImage gameId={game.id} path={game.coverPath} thumbnail alt="" fallbackText="" className="h-full w-full object-cover" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{game.title}</span>
          <span className="mt-1 block truncate text-xs text-muted-foreground">{t("home.resumeLast", { count: last })}</span>
          <span className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
            <span className="home-chip">{t("home.resumeTotal", { count: formatPlayDuration(game.playTimeSeconds) })}</span>
            {routes ? <span className="home-chip">{routes}</span> : null}
          </span>
        </span>
        <GeometryIcon name="arrow-left" className="size-4 shrink-0 rotate-180 text-muted-foreground" />
      </Link>
    </section>
  );
}

export function ReviveCard({ games }: { games: readonly Game[] }) {
  const t = useTranslate();
  const idle = useMemo(() => {
    const now = Date.now();
    return games
      .filter(game => game.status === "playing" || game.status === "on_hold")
      .map(game => ({ game, days: Math.floor((now - (timestamp(game.lastPlayedAt) || timestamp(game.createdAt))) / DAY) }))
      .filter(item => item.days >= IDLE_DAYS)
      .sort((a, b) => b.days - a.days || a.game.id - b.game.id);
  }, [games]);
  const shown = idle.slice(0, 3);
  return (
    <section aria-labelledby="home-revive-heading" data-home-revive className={SECTION}>
      <h2 id="home-revive-heading" className={HEADING}>
        <GeometryIcon name="history" />{t("home.reviveTitle")}
        {idle.length > 3 ? <span className="ml-auto text-xs font-medium text-muted-foreground">{t("home.countGames", { count: idle.length })}</span> : null}
      </h2>
      {shown.length ? (
        <ul className="home-list">
          {shown.map(({ game, days }) => (
            <li key={game.id} className="flex min-w-0 items-center gap-3">
              <Link to={`/library/${game.id}`} aria-label={game.title} className="home-mini-cover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <CoverImage gameId={game.id} path={game.coverPath} thumbnail alt="" fallbackText="" className="h-full w-full object-cover" />
              </Link>
              <Link to={`/library/${game.id}`} title={game.title} className="block min-w-0 flex-1 truncate rounded text-sm font-medium hover:text-[var(--ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{game.title}</Link>
              <span className="home-idle shrink-0 text-xs tabular-nums" data-severe={days >= 90}>{t("home.reviveAgo", { count: days })}</span>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-5 text-xs text-muted-foreground">{t("home.reviveEmpty")}</p>}
    </section>
  );
}

export function MonthSnapshotCard({ games, tags, links, sessions, now }: {
  games: readonly Game[];
  tags: readonly Tag[];
  links: ReadonlyArray<readonly [number, number]>;
  sessions: readonly PlaySession[];
  now: Date;
}) {
  const t = useTranslate();
  const { t: tagLabel } = useLocalizedTags(tags.length > 0);
  const data = useMemo(() => {
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const added = games.filter(game => timestamp(game.createdAt) >= monthStart).length;
    const developers = new Map<string, { seconds: number; count: number }>();
    for (const game of games) {
      const name = game.developer?.trim();
      if (!name) continue;
      const entry = developers.get(name) ?? { seconds: 0, count: 0 };
      entry.seconds += game.playTimeSeconds;
      entry.count += 1;
      developers.set(name, entry);
    }
    const developer = [...developers].sort((a, b) => b[1].seconds - a[1].seconds || b[1].count - a[1].count || zhCollator.compare(a[0], b[0]))[0] ?? null;
    const played = new Set(games.filter(game => game.playTimeSeconds > 0).map(game => game.id));
    const tagCounts = new Map<number, number>();
    for (const [gameId, tagId] of links) if (played.has(gameId)) tagCounts.set(tagId, (tagCounts.get(tagId) ?? 0) + 1);
    const topTagId = [...tagCounts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
    const tag = tags.find(item => item.id === topTagId) ?? null;
    return { added, developer, tag, seconds: buildPlayTimeSummary(sessions, now).month.totalSeconds };
  }, [games, tags, links, sessions, now]);
  const rows: Array<{ label: string; value: string; hint?: string }> = [
    { label: t("home.snapshotAdded"), value: t("home.countGames", { count: data.added }) },
    { label: t("home.snapshotPlayTime"), value: formatPlayDuration(data.seconds) },
  ];
  if (data.developer) rows.push({ label: t("home.snapshotDeveloper"), value: data.developer[0], hint: t("home.countGames", { count: data.developer[1].count }) });
  if (data.tag) rows.push({ label: t("home.snapshotTag"), value: tagLabel(data.tag.name) });
  return (
    <section aria-labelledby="home-snapshot-heading" data-home-snapshot className={SECTION}>
      <h2 id="home-snapshot-heading" className={HEADING}><GeometryIcon name="library" />{t("home.snapshotTitle")}</h2>
      <dl className="home-snapshot">
        {rows.map(row => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd title={row.value}><span className="truncate">{row.value}</span>{row.hint ? <small>{row.hint}</small> : null}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
