import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { useTranslate } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { playSessionsForPeriod } from "@/lib/db";
import { ensureLibraryData, useLibraryDataStore } from "@/features/library/data-store";
import { formatPlayTime, type PlaySession } from "@/types/game";

import { dayGameBreakdown, daySessionCount } from "./heatmap-model";
import { localDayRange } from "./insights-model";

interface DayState {
  status: "loading" | "ready" | "error";
  sessions: PlaySession[];
  error: string | null;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function splitDate(date: string): { year: string; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  return { year: match[1], month: Number(match[2]), day: Number(match[3]) };
}

/**
 * 点击热力图的某一天后展开的「当天玩了哪些作品」。
 *
 * 数据来自已有的 `play_sessions_list`（按本地日界取与这一天有交集的已结束会话），
 * 不需要新的后端命令。跨过零点的会话按重叠比例分摊到这一天，所以这里显示的
 * 时长加起来会和当天日历格子一致，而不是把整段会话都算在开始那天。
 */
export function DayGamesPanel({ date, onClose }: { date: string | null; onClose: () => void }) {
  const t = useTranslate();
  const games = useLibraryDataStore((state) => state.games);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DayState>({ status: "loading", sessions: [], error: null });

  const range = useMemo(() => (date ? localDayRange(date) : null), [date]);

  useEffect(() => {
    if (!date || !range) {
      setState({ status: "ready", sessions: [], error: null });
      return;
    }
    let active = true;
    setState((current) => ({ ...current, status: "loading", error: null }));
    playSessionsForPeriod(range.start, range.end).then(
      (sessions) => { if (active) setState({ status: "ready", sessions, error: null }); },
      (cause: unknown) => { if (active) setState({ status: "error", sessions: [], error: errorText(cause) }); },
    );
    return () => { active = false; };
  }, [date, range, attempt]);

  // Titles for the rows come from the library store; make sure it is loaded
  // even when the page was opened straight onto the insights route.
  useEffect(() => {
    if (!date) return;
    // Best effort: the rows still render without titles if the library read fails.
    void ensureLibraryData().catch(() => undefined);
  }, [date]);

  if (!date || !range) return null;

  const parts = splitDate(date);
  const heading = parts
    ? t("insights.day.title", { year: parts.year, month: parts.month, day: parts.day })
    : date;
  const breakdown = state.status === "ready" ? dayGameBreakdown(state.sessions, date) : [];
  const sessionCount = state.status === "ready" ? daySessionCount(state.sessions, date) : 0;
  const total = breakdown.reduce((sum, entry) => sum + entry.seconds, 0);
  const peak = Math.max(1, ...breakdown.map((entry) => entry.seconds));
  const byId = new Map(games.map((game) => [game.id, game]));

  return (
    <section
      aria-label={heading}
      className="mt-4 rounded-xl border border-border/70 bg-muted/10 p-3"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{heading}</h3>
          {state.status === "ready" ? (
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {breakdown.length > 0
                ? t("insights.day.summary", { games: breakdown.length, time: formatPlayTime(Math.round(total)), sessions: sessionCount })
                : t("insights.day.empty")}
            </p>
          ) : null}
        </div>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onClose}>
          {t("insights.day.close")}
        </Button>
      </header>

      {state.status === "loading" ? (
        <div className="mt-3 space-y-2" aria-busy="true">
          <Skeleton variant="shimmer" className="h-5" />
          <Skeleton variant="shimmer" className="h-5 w-4/5" />
        </div>
      ) : state.status === "error" ? (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-destructive">
          <p className="min-w-0 flex-1">{t("insights.day.error", { message: state.error ?? "" })}</p>
          <Button type="button" size="sm" variant="outline" className="h-7 border-destructive/40 px-2 text-xs text-destructive" onClick={() => setAttempt((value) => value + 1)}>
            {t("insights.day.retry")}
          </Button>
        </div>
      ) : breakdown.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {breakdown.map((entry) => {
            const game = byId.get(entry.gameId);
            const title = game?.title || t("insights.day.unknownGame", { id: entry.gameId });
            const share = total > 0 ? entry.seconds / total : 0;
            return (
              <li key={entry.gameId} className="rounded-lg border border-border/50 bg-card/60 px-3 py-2">
                <div className="flex items-baseline justify-between gap-3">
                  {game ? (
                    <Link
                      to={`/library/${game.id}`}
                      title={title}
                      className="min-w-0 truncate text-sm font-medium text-foreground hover:text-primary focus-visible:text-primary focus-visible:outline-none focus-visible:underline"
                    >
                      {title}
                    </Link>
                  ) : (
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">{title}</span>
                  )}
                  <span className="shrink-0 text-xs font-semibold tabular-nums">{formatPlayTime(Math.round(entry.seconds))}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div
                    aria-hidden="true"
                    className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-border/70"
                  >
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.max(3, Math.round(((entry.seconds / peak) * 100)))}%` }}
                    />
                  </div>
                  <span className="w-24 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
                    {t("insights.day.share", { percent: Math.round(share * 100), time: formatPlayTime(Math.round(entry.seconds)) })}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">{t("insights.day.emptyDetail")}</p>
      )}
    </section>
  );
}

export default DayGamesPanel;
