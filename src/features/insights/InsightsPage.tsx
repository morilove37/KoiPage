import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Field, Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";
import { HeatmapCalendar } from "./HeatmapCalendar";
import { PeriodPanel } from "./PeriodPanel";
import { SocietyGallery } from "./SocietyGallery";
import {
  libraryCalendar,
  libraryGroups,
  libraryRecap,
  libraryStreak,
  playGoalSet,
  type CalendarDay,
  type GroupSummary,
  type Recap,
  type Streak,
} from "./api";
import { goalProgress, minutesLabel, streakSummary } from "./insights-model";
import { downloadBlob, recapFileName, renderRecapImage } from "./recap-image";

/**
 * 日历窗口：热力图只画最近 119 天（17 周，一屏放得下），但环比要跟去年比，
 * 所以一次取 731 天（两年 + 1 天，够覆盖「今年 1 月 1 日」和「去年同期」）。
 * 两个用途共用同一次 IPC，比热力图取 119 天、环比再单独取 731 天少一次往返。
 */
const CALENDAR_DAYS = 731;
const HEATMAP_DAYS = 119;

interface Overview {
  streak: Streak;
  days: CalendarDay[];
  groups: GroupSummary[];
}

// Navigation remounts the page. Keep the last results for its first render.
let cachedOverview: Overview | null = null;
const cachedRecaps = new Map<number, Recap>();
let goalRevision = 0;

function duration(seconds: number): string {
  return formatPlayTime(Math.max(0, Math.round(seconds)));
}

function Panel({ title, icon, action, busy, children }: {
  title: string;
  icon: "chart" | "calendar" | "history" | "library" | "clock";
  action?: React.ReactNode;
  busy?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section aria-busy={busy || undefined} className={cn(
      "rounded-lg border border-border bg-card p-5 text-card-foreground",
      "[.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]",
      "[.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150",
      "[.glass_&]:shadow-[inset_0_1px_0_0_hsl(var(--glass-highlight)),0_12px_36px_-14px_var(--glass-shadow)]",
    )}>
      <header className="mb-4 flex items-start justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <GeometryIcon name={icon} className="text-primary" />
          {title}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** Today's ring, drawn with a conic gradient so it needs no canvas. */
function GoalRing({ progress, seconds, goal }: { progress: number; seconds: number; goal: number }) {
  const degrees = Math.round(progress * 360);
  return (
    <div
      role="img"
      aria-label={`今日 ${duration(seconds)}，目标 ${goal} 分钟`}
      className="grid size-24 shrink-0 place-items-center rounded-full"
      style={{
        background: `conic-gradient(hsl(var(--primary)) ${degrees}deg, hsl(var(--muted)) ${degrees}deg)`,
      }}
    >
      <div className="grid size-[76px] place-items-center rounded-full bg-card text-center">
        <div>
          <p className="text-sm font-semibold tabular-nums">{Math.round(progress * 100)}%</p>
          <p className="text-[10px] text-muted-foreground">今日</p>
        </div>
      </div>
    </div>
  );
}

function RecapBody({ recap }: { recap: Recap }) {
  const peak = Math.max(1, ...recap.months);
  const facts: { label: string; value: string }[] = [
    { label: "游玩时长", value: duration(recap.seconds) },
    { label: "游玩次数", value: `${recap.sessions} 次` },
    { label: "玩过的作品", value: `${recap.gamesPlayed} 部` },
    { label: "新增收藏", value: `${recap.gamesAdded} 部` },
    { label: "有游玩的天数", value: `${recap.activeDays} 天` },
    { label: "最长一次", value: duration(recap.longestSessionSeconds) },
  ];
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {facts.map((fact) => (
          <div key={fact.label} className="rounded-md border border-border/60 px-3 py-2">
            <dt className="text-[11px] text-muted-foreground">{fact.label}</dt>
            <dd className="mt-0.5 text-sm font-semibold tabular-nums">{fact.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex h-24 items-end gap-1" aria-hidden="true">
        {recap.months.map((seconds, index) => (
          <div key={index} className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <div
              className={cn("w-full rounded-t-sm", recap.busiestMonth === index + 1 ? "bg-primary" : "bg-primary/35")}
              style={{ height: `${Math.max(2, (seconds / peak) * 80)}px` }}
            />
            <span className="text-[9px] text-muted-foreground">{index + 1}</span>
          </div>
        ))}
      </div>
      {recap.topGame ? (
        <p className="text-xs text-muted-foreground">
          玩得最多：<span className="text-foreground">{recap.topGame}</span>（{duration(recap.topGameSeconds)}）
          {recap.longestSessionGame ? ` · 最长一次是 ${recap.longestSessionGame}` : ""}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">这一年还没有游玩记录。</p>
      )}
    </div>
  );
}

export default function InsightsPage() {
  const navigate = useNavigate();
  const [overview, setOverview] = useState(() => cachedOverview);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [recap, setRecap] = useState(() => cachedRecaps.get(year));
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [recapError, setRecapError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let active = true;
    const requestedGoalRevision = goalRevision;
    Promise.all([libraryStreak(), libraryCalendar(CALENDAR_DAYS), libraryGroups()])
      .then(([nextStreak, nextDays, nextGroups]) => {
        if (!active) return;
        // A read already in flight can still have the goal from before a save.
        const streak = requestedGoalRevision !== goalRevision && cachedOverview
          ? { ...nextStreak, goalMinutes: cachedOverview.streak.goalMinutes }
          : nextStreak;
        cachedOverview = { streak, days: nextDays, groups: nextGroups };
        setOverview(cachedOverview);
      })
      .catch((cause) => { if (active) setOverviewError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    libraryRecap(year)
      .then((value) => {
        if (!active) return;
        cachedRecaps.set(year, value);
        setRecap(value);
      })
      .catch((cause) => { if (active) setRecapError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [year]);

  const changeYear = (nextYear: number) => {
    setYear(nextYear);
    setRecap(cachedRecaps.get(nextYear));
    setRecapError(null);
  };

  const streak = overview?.streak;
  const days = overview?.days;
  const goalValue = goalDraft ?? (streak?.goalMinutes ? String(streak.goalMinutes) : "");
  const progress = streak ? goalProgress(streak.todaySeconds, streak.goalMinutes) : null;
  const loadingOverview = !overview && overviewError === null;
  const loadingRecap = !recap && recapError === null;
  const pageError = error ?? overviewError ?? recapError;

  /** 热力图只画最近 119 天，环比用完整两年窗口。 */
  const heatDays = useMemo(() => days?.slice(-HEATMAP_DAYS) ?? [], [days]);

  const exportImage = async () => {
    if (!recap || exporting) return;
    setExporting(true);
    try {
      const blob = await renderRecapImage(recap);
      downloadBlob(blob, recapFileName(recap));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setExporting(false);
    }
  };

  const saveGoal = async () => {
    const trimmed = goalValue.trim();
    const minutes = trimmed === "" ? 0 : Number(trimmed);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
      setError("每日目标需在 0 到 1440 分钟之间，留空表示不设目标。");
      return;
    }
    try {
      await playGoalSet(minutes);
      goalRevision += 1;
      if (cachedOverview) {
        cachedOverview = { ...cachedOverview, streak: { ...cachedOverview.streak, goalMinutes: minutes } };
        setOverview(cachedOverview);
      }
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">游玩回顾</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            连续天数、日历热力图、年度总结和厂商档案都来自本机记录，不需要联网。
          </p>
        </div>
      </header>

      {pageError ? (
        <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {pageError}
        </p>
      ) : null}

      {streak ? (
        <Panel title="连续游玩" icon="clock">
          <div className="flex flex-wrap items-center gap-6">
            <div>
              <p className="text-3xl font-semibold tabular-nums">{streak.current}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{streakSummary(streak.current, streak.todaySeconds)}</p>
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-3">
              <div>
                <p className="text-muted-foreground">最长连续</p>
                <p className="font-medium tabular-nums">{streak.best} 天</p>
              </div>
              <div>
                <p className="text-muted-foreground">累计有玩的日子</p>
                <p className="font-medium tabular-nums">{streak.activeDays} 天</p>
              </div>
              <div>
                <p className="text-muted-foreground">今天已玩</p>
                <p className="font-medium tabular-nums">{duration(streak.todaySeconds)}</p>
              </div>
              {streak.since ? (
                <div>
                  <p className="text-muted-foreground">本轮开始于</p>
                  <p className="font-medium">{streak.since}</p>
                </div>
              ) : null}
            </div>
            {progress !== null ? (
              <div className="ml-auto flex items-center gap-3">
                <GoalRing progress={progress} seconds={streak.todaySeconds} goal={streak.goalMinutes} />
              </div>
            ) : null}
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-4">
            <Field label="每日目标（分钟，留空关闭）" className="w-48">
              <Input
                type="number"
                min={0}
                max={1440}
                value={goalValue}
                placeholder="例如 60"
                onChange={(event) => setGoalDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") void saveGoal(); }}
              />
            </Field>
            <Button size="sm" variant="outline" onClick={() => void saveGoal()}>保存目标</Button>
            {streak.goalMinutes > 0 ? (
              <p className="text-xs text-muted-foreground">
                目标 {minutesLabel(streak.goalMinutes)} 小时 · 还差 {duration(Math.max(0, streak.goalMinutes * 60 - streak.todaySeconds))}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">设一个每日目标，首页和这里都会显示完成度。</p>
            )}
          </div>
        </Panel>
      ) : loadingOverview ? (
        <Panel title="连续游玩" icon="clock" busy><Skeleton variant="shimmer" className="h-28" /></Panel>
      ) : null}

      <Panel title="环比" icon="history" busy={loadingOverview}>
        {loadingOverview ? <Skeleton variant="shimmer" className="h-24" /> : <PeriodPanel days={days ?? []} />}
      </Panel>

      <Panel title="游玩日历" icon="calendar" busy={loadingOverview}>
        {loadingOverview ? <Skeleton variant="shimmer" className="h-32" /> : <HeatmapCalendar days={heatDays} />}
      </Panel>

      <Panel
        title="年度回顾"
        icon="chart"
        busy={loadingRecap}
        action={
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              loading={exporting}
              disabled={!recap || exporting}
              onClick={() => void exportImage()}
            >
              导出图片
            </Button>
            <Button size="sm" variant="ghost" onClick={() => changeYear(year - 1)}>←</Button>
            <span className="w-16 text-center text-sm font-medium tabular-nums">{year}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={year >= new Date().getFullYear()}
              onClick={() => changeYear(year + 1)}
            >
              →
            </Button>
          </div>
        }
      >
        {recap ? <RecapBody recap={recap} /> : loadingRecap ? <Skeleton variant="shimmer" className="h-40" /> : null}
      </Panel>

      <Panel title="厂商档案" icon="library" busy={loadingOverview}>
        {/*
          点卡片直接进「文件夹」页的厂商视图（`/folders?society=`），而不是再
          做一个只读的厂商详情页：库页那边的厂商分组已经能筛、能排序、能直接
          改状态和启动游戏，重造一个详情页只会多一份要同步的展示逻辑。
        */}
        {loadingOverview ? <Skeleton variant="shimmer" className="h-32" /> : (
          <SocietyGallery
            groups={overview?.groups ?? []}
            onOpen={(name) => navigate(`/folders?society=${encodeURIComponent(name)}`)}
          />
        )}
      </Panel>
    </div>
  );
}
