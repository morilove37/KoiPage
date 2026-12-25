import { ToastNotice } from "@/components/Toast";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Field, Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ensureLibraryData, useLibraryDataStore } from "@/features/library/data-store";
import { useTranslate } from "@/lib/i18n";
import { useCountUp } from "@/lib/use-count-up";
import { cn } from "@/lib/utils";
import { formatPlayTime } from "@/types/game";
import { DayGamesPanel } from "./DayGamesPanel";
import { HeatmapCalendar } from "./HeatmapCalendar";
import { INSIGHTS_SECTIONS, InsightsSectionNav } from "./InsightsSectionNav";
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
import {
  DEFAULT_HEATMAP_RANGE,
  goalProgress,
  heatmapWindow,
  minutesLabel,
  streakSummary,
  type HeatmapRangeKey,
} from "./insights-model";
import { downloadBlob, recapFileName, renderRecapImage } from "./recap-image";
import "./insights.css";

/**
 * 日历窗口：一次取 731 天（两年 + 1 天，够覆盖「今年 1 月 1 日」和「去年同期」）。
 * 热力图的「近 17 周 / 近半年 / 近一年」都从这一份数据里切片（`heatmapWindow`），
 * 环比与年度对比也共用同一次 IPC，切换周期不会多发请求。
 */
const CALENDAR_DAYS = 731;

/* ------------------------------------------------------------------ *
 * 模块级缓存
 *
 * 导航会重挂载本页。三块数据各自缓存：某一块失败时，另外两块仍然能立刻
 * 用上次的结果首屏渲染，而不是一起退回骨架屏。
 * ------------------------------------------------------------------ */
let cachedStreak: Streak | null = null;
let cachedCalendar: CalendarDay[] | null = null;
let cachedGroups: GroupSummary[] | null = null;
const cachedRecaps = new Map<number, Recap>();
/** 每次保存目标 +1，用来识别「在途读取拿回来的是旧目标」。 */
let goalRevision = 0;

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function duration(seconds: number): string {
  return formatPlayTime(Math.max(0, Math.round(seconds)));
}

/* ------------------------------------------------------------------ *
 * 单块状态机
 *
 * 四个状态各自独立，互不牵连：
 *   cold       —— 冷加载（无缓存 + 在途），画骨架屏；
 *   refreshing —— 有缓存 + 在途，保留内容，只加 aria-busy 和「更新中…」；
 *   成功/空态  —— data 在手，空态由调用方按数据内容判断；
 *   error      —— role="alert" + 原地重试；若已有旧数据则继续显示旧数据。
 *
 * `retry` 只重取这一块（重挂载同一个 key 的 effect），不会碰其他块。
 * ------------------------------------------------------------------ */
interface BlockState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** 冷加载：还没有成功结果，也没有失败结果。 */
  cold: boolean;
  /** 有旧数据时正在后台刷新。 */
  refreshing: boolean;
  retry: () => void;
  /** 不发请求地改写当前值（保存目标后立刻反映到界面与缓存）。 */
  patch: (updater: (value: T | null) => T | null) => void;
}

interface BlockOptions<T> {
  /** 请求身份；变了就重取，并从缓存里取这一身份的首屏值。 */
  key: string;
  initial: () => T | null;
  load: () => Promise<T>;
  store: (value: T) => void;
}

function useBlock<T>({ key, initial, load, store }: BlockOptions<T>): BlockState<T> {
  // 回调每次渲染都是新闭包，用 ref 让 effect 只依赖 key / attempt。
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const loadRef = useRef(load);
  loadRef.current = load;
  const storeRef = useRef(store);
  storeRef.current = store;

  const [state, setState] = useState(() => ({
    key,
    data: initial(),
    error: null as string | null,
    loading: true,
  }));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setState((current) => (current.key === key
      ? { ...current, loading: true, error: null }
      : { key, data: initialRef.current(), error: null, loading: true }));
    loadRef.current().then(
      (value) => {
        if (!active) return;
        storeRef.current(value);
        setState({ key, data: value, error: null, loading: false });
      },
      (cause: unknown) => {
        if (!active) return;
        setState((current) => ({ ...current, error: message(cause), loading: false }));
      },
    );
    return () => { active = false; };
  }, [attempt, key]);

  // key 刚变、effect 还没跑的那一帧：直接按「这个 key 的缓存 + 冷加载」渲染，
  // 避免闪一下上一年的回顾。
  const resolved = state.key === key
    ? state
    : { key, data: initialRef.current(), error: null as string | null, loading: true };
  const dataRef = useRef<T | null>(resolved.data);
  dataRef.current = resolved.data;

  const patch = useCallback((updater: (value: T | null) => T | null) => {
    const next = updater(dataRef.current);
    if (next === null) return;
    storeRef.current(next);
    setState((current) => ({ ...current, data: next }));
  }, []);

  return {
    data: resolved.data,
    error: resolved.error,
    loading: resolved.loading,
    cold: resolved.loading && resolved.data === null,
    refreshing: resolved.loading && resolved.data !== null,
    retry: () => setAttempt((value) => value + 1),
    patch,
  };
}

function Panel({ id, title, icon, action, busy, refreshing, children }: {
  id: string;
  title: string;
  icon: "chart" | "calendar" | "history" | "library" | "clock";
  action?: React.ReactNode;
  busy?: boolean;
  refreshing?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section id={id} aria-busy={busy || undefined} className={cn(
      "rounded-lg border border-border bg-card p-5 text-card-foreground",
      "[.glass_&]:rounded-xl [.glass_&]:bg-[hsl(var(--glass))]",
      "[.glass_&]:backdrop-blur-glass [.glass_&]:backdrop-saturate-150",
      "[.glass_&]:shadow-[inset_0_1px_0_0_hsl(var(--glass-highlight)),0_12px_36px_-14px_var(--glass-shadow)]",
    )}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <GeometryIcon name={icon} className="text-primary" />
          {title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {refreshing ? (
            <span className="motion-safe:animate-pulse text-[11px] text-muted-foreground">更新中…</span>
          ) : null}
          {action}
        </div>
      </header>
      {children}
    </section>
  );
}

/**
 * 区块读取失败：原地提示 + 只重取这一块。
 *
 * `stale` 表示下面还留着上一次成功的数据，文案要说明这一点，否则用户会以为
 * 看到的是刚读回来的结果。
 */
function BlockError({ label, message: text, onRetry, stale }: {
  label: string;
  message: string;
  onRetry: () => void;
  stale?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
    >
      <p className="min-w-0 flex-1">{label}读取失败：{text}</p>
      {stale ? <p className="w-full text-[11px] opacity-80">下面是上次读取的结果，重试成功后会替换。</p> : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onRetry}
        className="border-destructive/40 text-destructive hover:border-destructive/60 hover:text-destructive"
      >
        重试
      </Button>
    </div>
  );
}

/** Today's ring, drawn with a conic gradient so it needs no canvas. */
function GoalRing({ progress, seconds, goal }: { progress: number; seconds: number; goal: number }) {
  const shownPercent = useCountUp(Math.round(progress * 100));
  const shownDegrees = useCountUp(Math.round(progress * 360));
  return (
    <div
      role="img"
      aria-label={`今日 ${duration(seconds)}，目标 ${goal} 分钟`}
      className="grid size-24 shrink-0 place-items-center rounded-full shadow-[0_0_24px_-8px_hsl(var(--primary)/0.45)]"
      style={{
        background: `conic-gradient(hsl(var(--primary)) ${shownDegrees}deg, hsl(var(--muted)) ${shownDegrees}deg)`,
      }}
    >
      <div className="grid size-[76px] place-items-center rounded-full bg-card text-center ring-1 ring-border/40">
        <div>
          <p className="text-sm font-semibold tabular-nums">{shownPercent}%</p>
          <p className="text-[10px] text-muted-foreground">今日</p>
        </div>
      </div>
    </div>
  );
}

/** 首屏三块主要指标。数值都是 `streak` 里现成的，不再单独取数。 */
function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="stat-tile min-w-0 rounded-md border border-border/60 px-3 py-2.5">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate text-lg font-semibold tabular-nums">{value}</p>
      <p className="mt-0.5 text-[11px] text-muted-foreground">{detail}</p>
    </div>
  );
}

function RecapBody({ recap }: { recap: Recap }) {
  const t = useTranslate();
  const games = useLibraryDataStore((state) => state.games);

  // Recap only carries titles; resolve them to library ids so the two names can
  // open the game detail page. Titles that no longer exist stay plain text.
  const idByTitle = useMemo(() => {
    const map = new Map<string, number>();
    games.forEach((game) => {
      const title = game.title?.trim();
      if (title && !map.has(title)) map.set(title, game.id);
    });
    return map;
  }, [games]);
  useEffect(() => { void ensureLibraryData().catch(() => undefined); }, []);

  const gameLink = (title: string) => {
    const id = idByTitle.get(title.trim());
    if (id === undefined) return <span className="text-foreground">{title}</span>;
    return (
      <Link
        to={`/library/${id}`}
        title={t("insights.recap.openGame", { title })}
        className="text-foreground underline decoration-border underline-offset-2 transition-colors hover:text-primary hover:decoration-primary focus-visible:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {title}
      </Link>
    );
  };

  const shownSeconds = useCountUp(recap.seconds);
  const shownSessions = useCountUp(recap.sessions);
  const shownPlayed = useCountUp(recap.gamesPlayed);
  const shownCompleted = useCountUp(recap.gamesCompleted);
  const shownAdded = useCountUp(recap.gamesAdded);
  const shownDays = useCountUp(recap.activeDays);
  const shownLongest = useCountUp(recap.longestSessionSeconds);
  const peak = Math.max(1, ...recap.months);
  const facts: { key: string; label: string; value: string; hint?: string }[] = [
    { key: "seconds", label: t("insights.recap.seconds"), value: duration(shownSeconds) },
    { key: "sessions", label: t("insights.recap.sessions"), value: t("insights.recap.sessionsValue", { count: shownSessions }) },
    { key: "played", label: t("insights.recap.gamesPlayed"), value: t("insights.recap.gamesValue", { count: shownPlayed }) },
    { key: "completed", label: t("insights.recap.gamesCompleted"), value: t("insights.recap.gamesValue", { count: shownCompleted }), hint: t("insights.recap.openCompleted") },
    { key: "added", label: t("insights.recap.gamesAdded"), value: t("insights.recap.gamesValue", { count: shownAdded }) },
    { key: "days", label: t("insights.recap.activeDays"), value: t("insights.recap.daysValue", { count: shownDays }) },
    { key: "longest", label: t("insights.recap.longest"), value: duration(shownLongest) },
  ];
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {facts.map((fact) => (
          <div key={fact.key} className="stat-tile rounded-md border border-border/60 px-3 py-2">
            <dt className="text-[11px] text-muted-foreground">{fact.label}</dt>
            <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-sm font-semibold tabular-nums">
              {fact.key === "completed" ? (
                <Link
                  to="/folders?tab=status&status=completed"
                  title={fact.hint}
                  aria-label={`${fact.label} ${fact.value}，${fact.hint}`}
                  className="rounded-sm text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {fact.value}
                </Link>
              ) : fact.value}
              {fact.key === "completed" ? (
                <Link
                  to="/folders?tab=status&status=completed"
                  className="text-[11px] font-normal text-muted-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {fact.hint}
                </Link>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex h-24 items-end gap-1" role="img" aria-label={t("insights.recap.monthChartLabel")}>
        {recap.months.map((seconds, index) => {
          const busiest = recap.busiestMonth === index + 1;
          return (
            <div
              key={index}
              title={t("insights.recap.monthBarTitle", { month: index + 1, time: duration(seconds) })}
              className="flex min-w-0 flex-1 flex-col items-center gap-1"
            >
              <div
                data-busiest={busiest ? "true" : undefined}
                className={cn("recap-bar w-full rounded-t-sm", busiest ? "bg-primary" : "bg-primary/35")}
                style={{ height: `${Math.max(2, (seconds / peak) * 80)}px`, "--bar-i": index } as CSSProperties}
              />
              <span className={cn("text-[9px]", busiest ? "font-semibold text-primary" : "text-muted-foreground")}>{index + 1}</span>
            </div>
          );
        })}
      </div>
      {recap.topGame ? (
        <p className="text-xs text-muted-foreground">
          {t("insights.recap.topGame")}
          {gameLink(recap.topGame)}
          {t("insights.recap.parenDuration", { time: duration(recap.topGameSeconds) })}
          {recap.longestSessionGame ? (
            <>
              {t("insights.recap.separator")}
              {t("insights.recap.longestWas")}
              {gameLink(recap.longestSessionGame)}
            </>
          ) : null}
          {recap.gamesCompleted > 0 ? (
            <>
              {t("insights.recap.separator")}
              <Link
                to="/folders?tab=status&status=completed"
                className="text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("insights.recap.completedSummaryLink", { count: recap.gamesCompleted })}
              </Link>
            </>
          ) : null}
        </p>
      ) : (
        <EmptyState
          compact
          icon="chart"
          title={t("insights.recap.empty")}
          action={
            <Button asChild size="sm" variant="outline">
              <Link to="/library">{t("nav.library")}</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}

export default function InsightsPage() {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [savingGoal, setSavingGoal] = useState(false);
  const [exportError, setExportError] = useState<{ year: number; message: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  // Each data source loads independently. The calendar feeds both date views.
  const streakBlock = useBlock<Streak>({
    key: "streak",
    initial: () => cachedStreak,
    load: async () => {
      const requestedGoalRevision = goalRevision;
      const next = await libraryStreak();
      // A read already in flight can still have the goal from before a save.
      return requestedGoalRevision !== goalRevision && cachedStreak
        ? { ...next, goalMinutes: cachedStreak.goalMinutes }
        : next;
    },
    store: (value) => { cachedStreak = value; },
  });

  const calendarBlock = useBlock<CalendarDay[]>({
    key: "calendar",
    initial: () => cachedCalendar,
    load: () => libraryCalendar(CALENDAR_DAYS),
    store: (value) => { cachedCalendar = value; },
  });

  const groupsBlock = useBlock<GroupSummary[]>({
    key: "groups",
    initial: () => cachedGroups,
    load: () => libraryGroups(),
    store: (value) => { cachedGroups = value; },
  });

  // 年份就是这块的 key：切年 = 换 key = 从缓存取首屏值并重取这一年。
  const recapBlock = useBlock<Recap>({
    key: String(year),
    initial: () => cachedRecaps.get(year) ?? null,
    load: () => libraryRecap(year),
    store: (value) => { cachedRecaps.set(value.year, value); },
  });

  const streak = streakBlock.data;
  const days = calendarBlock.data;
  const groups = groupsBlock.data;
  const recap = recapBlock.data;

  const goalValue = goalDraft ?? (streak?.goalMinutes ? String(streak.goalMinutes) : "");
  const progress = streak ? goalProgress(streak.todaySeconds, streak.goalMinutes) : null;
  const shownTodaySeconds = useCountUp(streak?.todaySeconds ?? 0);
  const shownStreakCurrent = useCountUp(streak?.current ?? 0);
  const shownGoalPercent = useCountUp(progress === null ? 0 : Math.round(progress * 100));
  /** 有数据但一天都没玩过：空态，不是错误。 */
  const streakEmpty = streak ? streak.best === 0 && streak.activeDays === 0 && streak.todaySeconds === 0 : false;

  /** 热力图窗口：全部从已拉取的 731 天日历里切片，切换周期不发请求。 */
  const [heatRange, setHeatRange] = useState<HeatmapRangeKey>(DEFAULT_HEATMAP_RANGE);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const heatDays = useMemo(() => (days ? heatmapWindow(days, heatRange) : []), [days, heatRange]);
  const changeHeatRange = (next: HeatmapRangeKey) => {
    if (next === heatRange) return;
    setHeatRange(next);
    // 换周期后旧日期可能已不在可见窗口里；收起详情，避免显示格子之外的选中日。
    setSelectedDate(null);
  };
  const calendar = (
    <>
      <HeatmapCalendar
        days={heatDays}
        range={heatRange}
        onRangeChange={changeHeatRange}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
      />
      <DayGamesPanel date={selectedDate} onClose={() => setSelectedDate(null)} />
    </>
  );

  const exportImage = async () => {
    if (!recap || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const blob = await renderRecapImage(recap);
      downloadBlob(blob, recapFileName(recap));
    } catch (cause) {
      setExportError({ year: recap.year, message: message(cause) });
    } finally {
      setExporting(false);
    }
  };

  const openGoal = () => {
    setGoalDraft(null);
    setGoalError(null);
    setGoalOpen(true);
  };

  const closeGoal = () => {
    if (savingGoal) return;
    setGoalOpen(false);
    setGoalError(null);
  };

  /** `override` 让「关闭目标」按钮不必先等输入框的状态落地。 */
  const saveGoal = async (override?: string) => {
    const raw = override ?? goalValue;
    const trimmed = raw.trim();
    const minutes = trimmed === "" ? 0 : Number(trimmed);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
      setGoalError("每日目标需在 0 到 1440 分钟之间，留空表示不设目标。");
      return;
    }
    setSavingGoal(true);
    try {
      await playGoalSet(minutes);
      goalRevision += 1;
      // 立刻反映到首屏与缓存；在途的旧读取由 goalRevision 拦住。
      streakBlock.patch((current) => (current ? { ...current, goalMinutes: minutes } : current));
      setGoalDraft(null);
      setGoalError(null);
      setGoalOpen(false);
    } catch (cause) {
      setGoalError(message(cause));
    } finally {
      setSavingGoal(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <header
        data-insights-header
        className={cn(
          "page-header section-page-header flex flex-col gap-2 pb-2",
          // 负外边距让 sticky 背景铺满内容区，滚动时不会有两侧漏出的缝隙。
          "-mx-4 -mt-4 px-4 pt-4 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6",
        )}
      >
        <div>
          <h1 className="text-lg font-semibold">游玩回顾</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            连续天数、日历热力图、年度总结和厂商档案都来自本机记录，不需要联网。
          </p>
        </div>
        <div
          className="insights-nav min-w-0"
          style={{ "--insights-section-count": INSIGHTS_SECTIONS.length } as CSSProperties}
        >
          <InsightsSectionNav />
        </div>
      </header>

      <Panel
        id="insights-streak"
        title="连续游玩"
        icon="clock"
        busy={streakBlock.loading}
        refreshing={streakBlock.refreshing}
        action={<Button type="button" size="sm" variant="outline" onClick={openGoal}>调整目标</Button>}
      >
        {streakBlock.cold ? (
          <Skeleton variant="shimmer" className="h-32" />
        ) : streak ? (
          <div className="space-y-3">
            {streakBlock.error ? (
              <BlockError label="连续记录" message={streakBlock.error} onRetry={streakBlock.retry} stale />
            ) : null}

            <div className="flex flex-wrap items-center gap-4">
              <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-3">
                <Metric
                  label="今日时长"
                  value={duration(shownTodaySeconds)}
                  detail={streak.goalMinutes <= 0
                    ? (streak.todaySeconds > 0 ? "未设目标" : "今天还没开始")
                    : streak.todaySeconds >= streak.goalMinutes * 60
                      ? "已达成今日目标"
                      : `还差 ${duration(streak.goalMinutes * 60 - streak.todaySeconds)}`}
                />
                <Metric
                  label="连续天数"
                  value={`${shownStreakCurrent} 天`}
                  detail={`最长 ${streak.best} 天 · 累计 ${streak.activeDays} 天`}
                />
                <Metric
                  label="目标完成度"
                  value={progress === null ? "未设目标" : `${shownGoalPercent}%`}
                  detail={streak.goalMinutes > 0
                    ? `目标 ${minutesLabel(streak.goalMinutes)}（${streak.goalMinutes} 分钟）`
                    : "点「调整目标」设定"}
                />
              </div>
              {progress !== null ? (
                <GoalRing progress={progress} seconds={streak.todaySeconds} goal={streak.goalMinutes} />
              ) : null}
            </div>

            {streakEmpty ? (
              <EmptyState
                compact
                icon="clock"
                title="还没有游玩记录"
                description="启动任意一部作品后，今日时长与连续天数会自动记录在这里。"
                action={
                  <Button asChild size="sm" variant="outline">
                    <Link to="/library">前往游戏库</Link>
                  </Button>
                }
              />
            ) : streak.since ? (
              <p className="text-xs text-muted-foreground">
                {streakSummary(streak.current, streak.todaySeconds)}，本轮开始于 {streak.since}。
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">{streakSummary(streak.current, streak.todaySeconds)}。</p>
            )}
          </div>
        ) : streakBlock.error ? (
          <BlockError label="连续记录" message={streakBlock.error} onRetry={streakBlock.retry} />
        ) : null}
      </Panel>

      <Panel
        id="insights-period"
        title="环比"
        icon="history"
        busy={calendarBlock.loading}
        refreshing={calendarBlock.refreshing}
      >
        {calendarBlock.cold ? (
          <Skeleton variant="shimmer" className="h-24" />
        ) : calendarBlock.error ? (
          <div className="space-y-3">
            <BlockError label="环比" message={calendarBlock.error} onRetry={calendarBlock.retry} stale={Boolean(days)} />
            {days ? <PeriodPanel days={days} /> : null}
          </div>
        ) : (
          <PeriodPanel days={days ?? []} />
        )}
      </Panel>

      <Panel
        id="insights-calendar"
        title="游玩日历"
        icon="calendar"
        busy={calendarBlock.loading}
        refreshing={calendarBlock.refreshing}
      >
        {calendarBlock.cold ? (
          <Skeleton variant="shimmer" className="h-32" />
        ) : calendarBlock.error ? (
          <div className="space-y-3">
            <BlockError label="游玩日历" message={calendarBlock.error} onRetry={calendarBlock.retry} stale={Boolean(days)} />
            {days ? calendar : null}
          </div>
        ) : (
          calendar
        )}
      </Panel>

      <Panel
        id="insights-recap"
        title="年度回顾"
        icon="chart"
        busy={recapBlock.loading}
        refreshing={recapBlock.refreshing}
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
            <Button size="sm" variant="ghost" aria-label="上一年" onClick={() => setYear(year - 1)}>←</Button>
            <span className="w-16 text-center text-sm font-medium tabular-nums">{year}</span>
            <Button
              size="sm"
              variant="ghost"
              aria-label="下一年"
              disabled={year >= new Date().getFullYear()}
              onClick={() => setYear(year + 1)}
            >
              →
            </Button>
          </div>
        }
      >
        {exportError?.year === year ? (
          <ToastNotice message={`导出失败。${exportError.message}`} />
        ) : null}
        {recapBlock.cold ? (
          <Skeleton variant="shimmer" className="h-40" />
        ) : recapBlock.error ? (
          <div className="space-y-3">
            <BlockError label={`${year} 年度回顾`} message={recapBlock.error} onRetry={recapBlock.retry} stale={Boolean(recap)} />
            {recap ? <RecapBody recap={recap} /> : null}
          </div>
        ) : recap ? (
          <RecapBody recap={recap} />
        ) : null}
      </Panel>

      <Panel
        id="insights-society"
        title="厂商档案"
        icon="library"
        busy={groupsBlock.loading}
        refreshing={groupsBlock.refreshing}
      >
        {groupsBlock.cold ? (
          <Skeleton variant="shimmer" className="h-32" />
        ) : groupsBlock.error ? (
          <div className="space-y-3">
            <BlockError label="厂商档案" message={groupsBlock.error} onRetry={groupsBlock.retry} stale={Boolean(groups)} />
            {groups ? <SocietyGallery groups={groups} /> : null}
          </div>
        ) : (
          <SocietyGallery groups={groups ?? []} />
        )}
      </Panel>

      <Dialog
        open={goalOpen}
        onClose={closeGoal}
        title="调整每日目标"
        description="留空表示关闭目标。设好之后，首页和这里都会显示完成度。"
        className="max-w-sm"
        footer={
          <>
            <Button type="button" size="sm" variant="outline" disabled={savingGoal} onClick={closeGoal}>取消</Button>
            <Button type="button" size="sm" loading={savingGoal} onClick={() => void saveGoal()}>保存目标</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="每日目标（分钟）" hint="0 到 1440 分钟；留空表示不设目标。">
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
          {streak && streak.goalMinutes > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                当前目标 {minutesLabel(streak.goalMinutes)}（{streak.goalMinutes} 分钟）。
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={savingGoal}
                onClick={() => { setGoalDraft(""); void saveGoal(""); }}
              >
                关闭目标
              </Button>
            </div>
          ) : null}
          {goalError ? <p role="alert" className="text-xs text-destructive">{goalError}</p> : null}
        </div>
      </Dialog>
    </div>
  );
}
