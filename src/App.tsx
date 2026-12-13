import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useToast } from "@/components/Toast";
import { GithubProfileLink } from "@/components/ui/github-profile-link";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import type { GeometryIconName } from "@/components/ui/geometry-icon";
import { cn } from "@/lib/utils";
import { initBackdrop } from "@/lib/backdrop";
import { appearanceApplied } from "@/lib/startup-appearance";
import { loadLocalizationPreference } from "@/lib/localization";
import { loadLocale, useTranslate } from "@/lib/i18n";
import { BRAND } from "@/lib/brand";
import { isReturningFromGameDetail, returnFromGameDetailLink } from "@/lib/game-detail-transition";
import { CloseBehaviorDialog } from "@/features/window/CloseBehaviorDialog";
import type { SyncReport } from "@/features/bangumi-sync/api";
import type { RefreshState } from "@/features/metadata/metadata-refresh-state";
import { useAppStore } from "@/store/app";
import { loadAllLibraryGames, useLibraryDataStore } from "@/features/library/data-store";
import { useGameProcessSync } from "@/features/launch/useGameProcess";
import { useGameLauncher } from "@/features/launch/useGameLauncher";
import { errorMessage } from "@/features/io/io";
import { setTheme } from "@/lib/theme";
import { queuedGameIds, refreshQueuedGameIds } from "@/features/backlog/queue-store";
import { syncRun } from "@/features/bangumi-sync/api";
import { lunaLaunch, magpieLaunch } from "@/features/tools/io";
import type { PaletteItem } from "@/features/search/palette-model";
import { allowsGameContextEvent } from '@/features/library/context-menu';
import { home, library, gameDetail, player, tools, tags, settings, friends, friendProfile, insights, pageForPath } from '@/routes/pages';

/**
 * Application shell: sidebar navigation + routed page area.
 *
 * Page components are owned by the feature teams and are loaded lazily so a
 * missing page does not take down the whole shell during development.
 *
 * Route map (keep in sync with the sidebar links below):
 *   /home             首页
 *   /library          游戏库
 *   /library/:id      游戏详情
 *   /player           播放器
 *   /tools            实用工具
 *   /tags             标签管理
 *   /settings         设置
 */

const { Page: HomePage } = home;
const { Page: LibraryPage } = library;
const { Page: GameDetailPage } = gameDetail;
const { Page: PlayerPage } = player;
const { Page: InsightsPage } = insights;
const { Page: ToolsPage } = tools;
const { Page: TagsPage } = tags;
const { Page: SettingsPage } = settings;
const { Page: FriendsPage } = friends;
const { Page: FriendProfilePage } = friendProfile;

/**
 * Resident shell components (dialogs + background runtimes) are code-split too.
 *
 * None of them can paint anything before the user acts, yet importing them
 * eagerly dragged their whole dependency graph — the AI agent, the birthday and
 * announcement dialogs with every release note, the friends and Bangumi
 * runtimes — into the entry chunk that blocks the first paint. Each lazy()
 * starts fetching as soon as the shell renders, so they are ready long before
 * they are needed, just off the critical path.
 */
const UpdateDialog = lazy(() =>
  import("@/features/updates/UpdateDialog").then((module) => ({ default: module.UpdateDialog })),
);
const AnnouncementDialog = lazy(() =>
  import("@/features/announcements/AnnouncementDialog").then((module) => ({ default: module.AnnouncementDialog })),
);
const BirthdayCelebrationDialog = lazy(() =>
  import("@/features/birthdays/BirthdayCelebrationDialog").then((module) => ({ default: module.BirthdayCelebrationDialog })),
);
const BangumiSyncRuntime = lazy(() =>
  import("@/features/bangumi-sync/BangumiSyncRuntime").then((module) => ({ default: module.BangumiSyncRuntime })),
);
const FriendsRuntime = lazy(() =>
  import("@/features/friends/FriendsRuntime").then((module) => ({ default: module.FriendsRuntime })),
);
const SoundtrackPlayer = lazy(() => import("@/features/media/SoundtrackPlayer"));
const AiAssistant = lazy(() =>
  import("@/features/ai/AiAssistant").then((module) => ({ default: module.AiAssistant })),
);
/**
 * Ctrl+K 命令面板。同样 lazy：它只在用户按键后才可能画出东西，而 `palette-model`
 * 会连带把拼音索引表拉进依赖图，没必要压在首屏的关键路径上。
 */
const CommandPalette = lazy(() =>
  import("@/features/search/CommandPalette").then((module) => ({ default: module.CommandPalette })),
);
const LaunchDialog = lazy(() => import("@/features/launch/LaunchDialog"));

interface NavItem {
  to: string;
  /** Dictionary key, resolved at render time so the labels follow the locale. */
  labelKey: string;
  icon: GeometryIconName;
  /** Match nested routes (e.g. /library/12) as active too. */
  prefix?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/home", labelKey: "nav.home", icon: "home" },
  { to: "/library", labelKey: "nav.library", icon: "library", prefix: true },
  { to: "/folders", labelKey: "nav.folders", icon: "folder" },
  { to: "/tools", labelKey: "nav.tools", icon: "tools" },
  { to: "/tags", labelKey: "nav.tags", icon: "tags" },
  { to: "/friends", labelKey: "nav.friends", icon: "friends", prefix: true },
  { to: "/player", labelKey: "nav.player", icon: "music" },
  { to: "/insights", labelKey: "nav.insights", icon: "chart" },
  { to: "/settings", labelKey: "nav.settings", icon: "settings" },
];

/** Nested friend routes (including `/friends/me`) highlight the 好友 tab. */
function isNavActive(item: NavItem, pathname: string): boolean {
  return item.prefix ? pathname.startsWith(item.to) : pathname === item.to;
}

function PageFallback() {
  const t = useTranslate();
  // Fast chunk loads should not flash a placeholder: stay blank for 150ms,
  // then fade in a spinner. `data-route-loading` is kept for the page-slide logic.
  return (
    <div data-route-loading className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground opacity-0 animate-fade-in [animation-delay:150ms]">
      <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />{t("common.loading")} </div>
  );
}

function PageReady({ pathname, onReady }: { pathname: string; onReady: () => void }) {
  useEffect(() => {
    if (pageForPath(pathname)) onReady();
  }, [pathname, onReady]);
  return null;
}

export default function App({ onPageReady }: { onPageReady: () => void }) {
  useGameProcessSync();
  const t = useTranslate();
  const toast = useToast();
  const launcher = useGameLauncher();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // 命令面板直接吃 store 里已缓存的游戏行：库页、首页、文件夹页都已经把这份
  // 数据读进来了，这里不需要为面板单独发一次 IPC，也不会在空库时抖一下。
  const paletteGames = useLibraryDataStore((state) => state.games);
  const paletteHasMore = useLibraryDataStore((state) => state.nextCursor !== null);
  const paletteLoadError = useLibraryDataStore((state) => state.error);
  /**
   * 面板只需要 id / 标题 / 开发商三个字段，且不认 `null`：`Game.developer`
   * 允许为空，直接丢进去会让排名的 hint 渲染出 "null"。映射成空串，由
   * `palette-model` 决定不显示 hint。
   */
  const paletteRows = useMemo(
    () => paletteGames.map((game) => ({ id: game.id, title: game.title, developer: game.developer ?? '' })),
    [paletteGames],
  );
  const openPaletteGame = useCallback((id: number) => navigate(`/library/${id}`), [navigate]);
  const navigateTo = useCallback((path: string) => navigate(path), [navigate]);
  const launchGameRef = useRef(launcher.launch);
  launchGameRef.current = launcher.launch;
  const launchPaletteGame = useCallback((id: number) => {
    const target = useLibraryDataStore.getState().games.find((game) => game.id === id);
    if (!target) {
      toast(t("app.gameNotFoundTryAgainLater"));
      return;
    }
    void launchGameRef.current(target);
  }, [toast, t]);
  useEffect(() => {
    if (launcher.error) toast(launcher.error);
  }, [launcher.error, toast]);
  /**
   * 面板开合由 App 持有。
   *
   * 面板是 `lazy()` 的，chunk 没下载完之前组件根本不存在，它自己的 Ctrl+K
   * 监听器也就不存在——用户第一次按 Ctrl+K 会毫无反应，看起来像快捷键坏了。
   * 把监听放在常驻的 App 里、开合状态也放这里，第一次按下就能立刻把 `open`
   * 置真：chunk 到位后组件挂载即渲染，中间不会漏掉这次按键。
   */
  const [paletteOpen, setPaletteOpen] = useState(false);
  useEffect(() => {
    if (!paletteOpen || !paletteHasMore || paletteLoadError) return;
    void loadAllLibraryGames();
  }, [paletteOpen, paletteHasMore, paletteLoadError]);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(current => !current);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
  const [pageMotion, setPageMotion] = useState({ pathname, from: pathname, detailReturn: false });
  if (pageMotion.pathname !== pathname) {
    setPageMotion({ pathname, from: pageMotion.pathname, detailReturn: isReturningFromGameDetail() });
  }
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const [fullscreen, setFullscreen] = useState(false);
  const toggleFullscreen = useCallback(async () => {
    const next = !fullscreen;
    try {
      const applied = await invoke<boolean>("app_set_fullscreen", { fullscreen: next });
      setFullscreen(applied);
    } catch (cause) {
      console.warn("[fullscreen] toggle failed:", cause);
    }
  }, [fullscreen]);
  const toggleFullscreenRef = useRef(toggleFullscreen);
  toggleFullscreenRef.current = toggleFullscreen;

  const paletteActions = useMemo<PaletteItem[]>(() => [
    {
      id: "action:random-game",
      label: t("app.pickARandomGame"),
      hint: t("app.unplayedPlanToPlayOnHold"),
      keywords: "suiji manghe tuijian next game",
      kind: "action",
      run: () => {
        void (async () => {
          const allGames = useLibraryDataStore.getState().games;
          if (allGames.length === 0) {
            toast(t("app.yourLibraryIsEmptyImportA"));
            return;
          }
          await refreshQueuedGameIds().catch(() => {});
          const { pickRandomCandidate } = await import("@/features/home/recommender");
          const picked = pickRandomCandidate(allGames, "default", queuedGameIds());
          if (picked) navigate(`/library/${picked.id}`);
        })();
      },
    },
    {
      id: "action:scan-import",
      label: t("app.scanAndImportGames"),
      hint: t("app.openImportScanner"),
      keywords: "saomiao daoru scan import",
      kind: "action",
      run: () => navigate("/library", { state: { scanPaths: [] } }),
    },
    {
      id: "action:theme-light",
      label: t("app.switchToLightTheme"),
      hint: t("app.appearance"),
      keywords: "zhuti qianse light theme",
      kind: "action",
      run: () => {
        void setTheme("light")
          .then(() => toast(t("app.switchedToLightTheme")))
          .catch((cause) => toast(t("app.couldNotSwitchThemes", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:theme-dark",
      label: t("app.switchToDarkTheme"),
      hint: t("app.appearance"),
      keywords: "zhuti shense dark theme",
      kind: "action",
      run: () => {
        void setTheme("dark")
          .then(() => toast(t("app.switchedToDarkTheme")))
          .catch((cause) => toast(t("app.couldNotSwitchThemes", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:theme-glass",
      label: t("app.switchToLiquidGlass"),
      hint: t("app.appearance"),
      keywords: "zhuti bolisheng glass theme",
      kind: "action",
      run: () => {
        void setTheme("glass")
          .then(() => toast(t("app.switchedToLiquidGlass")))
          .catch((cause) => toast(t("app.couldNotSwitchThemes", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:theme-system",
      label: t("app.useSystemTheme"),
      hint: t("app.appearance"),
      keywords: "zhuti system theme",
      kind: "action",
      run: () => {
        void setTheme("system")
          .then(() => toast(t("app.nowFollowingTheSystemTheme")))
          .catch((cause) => toast(t("app.couldNotSwitchThemes", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:bangumi-sync",
      label: t("app.syncBangumiCollectionNow"),
      hint: "Bangumi",
      keywords: "bgm bangumi tongbu sync",
      kind: "action",
      run: () => {
        void syncRun(true)
          .then((report) => toast(t("app.bangumiSyncCompleteSyncedUploadedDownloaded", { count: report.synced, v1: report.uploaded, v2: report.downloaded })))
          .catch((cause) => toast(t("app.bangumiSyncFailed", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:quick-backup",
      label: t("app.backUpLibraryDatabaseNow"),
      hint: t("app.dataProtection"),
      keywords: "beifen shujuku backup",
      kind: "action",
      run: () => {
        void invoke("auto_backup_run", { force: true })
          .then(() => toast(t("app.databaseBackupComplete")))
          .catch((cause) => toast(t("app.databaseBackupFailed", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:launch-magpie",
      label: t("app.startMagpieWindowScaling"),
      hint: t("nav.tools"),
      keywords: "magpie suofang scale",
      kind: "action",
      run: () => {
        void magpieLaunch()
          .then((started) => toast(started ? t("app.magpieStarted") : t("app.magpieIsAlreadyRunning")))
          .catch((cause) => toast(t("app.couldNotStartMagpie", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:launch-luna",
      label: t("app.startLunaTranslator"),
      hint: t("nav.tools"),
      keywords: "luna fanyi translator",
      kind: "action",
      run: () => {
        void lunaLaunch()
          .then((started) => toast(started ? t("app.lunatranslatorStarted") : t("app.lunatranslatorIsAlreadyRunning")))
          .catch((cause) => toast(t("app.couldNotStartLunaTranslator", { count: errorMessage(cause) })));
      },
    },
    {
      id: "action:toggle-fullscreen",
      label: t("app.toggleFullScreen"),
      hint: "F11",
      keywords: "quanping fullscreen",
      kind: "action",
      run: () => void toggleFullscreenRef.current(),
    },
  ], [navigate, toast, t]);

  const palette = useMemo(
    () => (
      <ErrorBoundary label={t("app.commandPalette")}>
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={closePalette}
            games={paletteRows}
            actions={paletteActions}
            onOpenGame={openPaletteGame}
            onLaunchGame={launchPaletteGame}
            onNavigate={navigateTo}
          />
        </Suspense>
      </ErrorBoundary>
    ),
    [closePalette, launchPaletteGame, navigateTo, openPaletteGame, paletteActions, paletteOpen, paletteRows, t],
  );
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === "F11") {
        event.preventDefault();
        void toggleFullscreen();
      } else if (event.key === "Escape" && fullscreen) {
        // Esc first closes an open dialog / the palette; only then leaves fullscreen.
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [fullscreen, toggleFullscreen]);
  // Alt+1..9 jump straight to the sidebar pages (matches the numbers shown as hints).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = Number(event.key) - 1;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!Number.isInteger(index) || index < 0 || index >= NAV_ITEMS.length) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      navigate(NAV_ITEMS[index].to);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [navigate]);
  const activeNavIndex = NAV_ITEMS.findIndex(item => isNavActive(item, pathname));
  const previousNavIndex = NAV_ITEMS.findIndex(item => isNavActive(item, pageMotion.from));
  const pageSlide = activeNavIndex < 0 || previousNavIndex < 0 || activeNavIndex === previousNavIndex
    ? undefined
    : activeNavIndex > previousNavIndex ? "up" : "down";
  const isGameDetail = /^\/library\/[^/]+$/.test(pathname);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<RefreshState>('metadata-refresh-progress', ({ payload }) => {
      if (alive && payload.updated > 0 && ['completed', 'stopped', 'failed'].includes(payload.phase)
        && !/^\/library\/[^/]+$/.test(pathnameRef.current)) {
        useAppStore.getState().bumpPlayTimeRevision();
      }
    }).then(cleanup => { if (alive) unlisten = cleanup; else cleanup(); }).catch(() => {});
    return () => { alive = false; unlisten?.(); };
  }, []);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<SyncReport>('bangumi-sync-updated', ({ payload }) => {
      // Detail's revision effect reloads its main form. Its independent sync
      // panel refreshes itself, so preserve any unsaved edits there.
      if (alive && (payload.downloaded > 0 || payload.errors > 0) && !/^\/library\/[^/]+$/.test(pathnameRef.current)) {
        useAppStore.getState().bumpPlayTimeRevision();
      }
    }).then(cleanup => {
      if (alive) unlisten = cleanup; else cleanup();
    }).catch(() => {});
    return () => { alive = false; unlisten?.(); };
  }, []);

  useEffect(() => {
    let alive = true;
    const cleanups: Array<() => void> = [];
    void listen<{ gameId: number }>("screenshot-captured", ({ payload }) => {
      if (!alive) return;
      const matched = useLibraryDataStore.getState().games.find((game) => game.id === payload.gameId);
      toast(matched ? t("app.screenshotSavedFor", { count: matched.title }) : t("app.gameScreenshotSaved"));
    }).then((stop) => { if (alive) cleanups.push(stop); else stop(); }).catch(() => {});
    void listen<string>("screenshot-capture-failed", ({ payload }) => {
      if (alive && payload) toast(t("app.screenshotFailed", { count: payload }));
    }).then((stop) => { if (alive) cleanups.push(stop); else stop(); }).catch(() => {});
    return () => {
      alive = false;
      cleanups.forEach((stop) => stop());
    };
  }, [toast, t]);

  useEffect(() => {
    // Bind the library's unbound games to 2DFan in the background, so opening a
    // game's guide tab never pays for the lookup. Delayed a few seconds so the
    // first paint, the library query and the cover cache all get the network and
    // the CPU first; failures are expected (2DFan is often unreachable) and must
    // stay silent, because the guide panel reports them where they matter.
    const timer = window.setTimeout(() => {
      void invoke("twodfan_autobind_sweep").catch((cause) => {
        console.warn("[twodfan] background auto-bind failed:", cause);
      });
    }, 8000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    // Sync bound games' staff, characters, and voice actors in the background
    // so library filtering and detail pages have localized data ready immediately.
    const timer = window.setTimeout(() => {
      void invoke("credits_sync_sweep").catch((cause) => {
        console.warn("[credits] background sync sweep failed:", cause);
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    // Capture before React and portal handlers: right-clicking a dialog scrim
    // must not dismiss it, and the WebView context menu must stay closed.
    const blockRightClick = (event: MouseEvent) => {
      if (event.type !== "contextmenu" && event.button !== 2) return;
      event.preventDefault();
      // Context-menu observers also dismiss an open menu on an outside right-click.
      // Only game entries and their custom menu receive right-button pointer events.
      if (!allowsGameContextEvent(event.target instanceof Element ? event.target : null, event.type)) event.stopImmediatePropagation();
    };
    const events = ["contextmenu", "pointerdown", "pointerup", "mousedown", "mouseup", "auxclick"] as const;
    for (const name of events) window.addEventListener(name, blockRightClick, { capture: true, passive: false });
    return () => {
      for (const name of events) window.removeEventListener(name, blockRightClick, true);
    };
  }, []);

  // Retry the saved wallpaper if applying the startup snapshot failed.
  useEffect(() => {
    void loadLocalizationPreference().catch(cause => console.warn("[localization] settings:", cause));
    void loadLocale().catch(cause => console.warn("[i18n] settings:", cause));
    if (appearanceApplied()) return;
    void initBackdrop();
  }, []);

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      <aside className="app-sidebar flex w-52 shrink-0 flex-col border-r border-border bg-card">
        <div className="flex h-14 shrink-0 items-center gap-2.5 px-4" aria-label={BRAND.title}>
          <img src={BRAND.icon} alt="" aria-hidden="true" className="h-9 w-9 shrink-0" width={36} height={36} />
          <div className="min-w-0">
            <p className="text-lg font-semibold leading-6 tracking-[0.12em]">{BRAND.name}</p>
            <p className="text-[9px] font-medium leading-3 tracking-[0.12em] text-muted-foreground">KOIPAGE · GALGAME</p>
          </div>
        </div>

        <nav className="relative flex flex-1 flex-col gap-1 p-2" aria-label={t("nav.aria")}>
          <span
            aria-hidden="true"
            className="sidebar-slider pointer-events-none absolute left-2 right-2 top-2 h-9"
            style={{ transform: `translateY(${Math.max(0, activeNavIndex) * 40}px)` }}
          />
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={isGameDetail && (item.to === "/library" || item.to === "/folders")
                ? event => returnFromGameDetailLink(event, () => navigate(item.to))
                : undefined}
              className={cn(
                "relative z-10 flex h-9 shrink-0 items-center gap-2.5 rounded-md px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isNavActive(item, pathname)
                  ? "text-primary-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
              )}
            >
              <GeometryIcon name={item.icon} />
              <span className="flex-1">{t(item.labelKey)}</span>
              <kbd aria-hidden="true" className="nav-hint">Alt+{NAV_ITEMS.indexOf(item) + 1}</kbd>
            </NavLink>
          ))}
        </nav>

        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="mx-2 mb-2 flex h-9 shrink-0 items-center gap-2 rounded-md border border-border bg-background/40 px-3 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span className="flex-1 text-left">{t("app.searchGamesAndCommands")}</span>
          <kbd className="nav-hint !opacity-100">Ctrl K</kbd>
        </button>

        {/* Reserves the button's exact footprint (h-10 + mb-2) so the sidebar
            footer does not jump while the AI chunk loads. The boundary keeps a
            failed chunk from taking the shell down with it. */}
        <ErrorBoundary label={t("app.aiAssistant")}>
          <Suspense fallback={<div aria-hidden="true" className="mx-2 mb-2 h-10 shrink-0" />}>
            <AiAssistant />
          </Suspense>
        </ErrorBoundary>
        <div className="flex min-w-0 items-center gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            title={fullscreen ? t("app.exitFullScreenEscF11") : t("app.fullScreenF11")}
            aria-label={fullscreen ? t("app.exitFullScreen") : t("app.fullScreen")}
            aria-pressed={fullscreen}
            className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              {fullscreen
                ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
            </svg>
          </button>
          <span className="shrink-0">v{BRAND.version}</span>
          <span aria-hidden="true">·</span>
          <GithubProfileLink className="truncate text-muted-foreground transition-colors hover:text-primary" />
        </div>
      </aside>

      {/* `key={pathname}` forces a remount per route so the enter animation
          replays on navigation — without it React reuses the DOM node and the
          animation only ever runs once. It also resets the error boundary
          below, so a page that failed once is retried on the next visit. */}
      <div className="flex min-w-0 flex-1 flex-col">
      <main
        key={pathname}
        data-page-slide={pageSlide}
        className={cn("app-page min-h-0 flex-1 overflow-y-auto", !isGameDetail && !pageMotion.detailReturn && "animate-page")}
      >
        {/*
          A render error anywhere in a route is caught here and rendered in
          place. Without this, one broken component unmounts the whole tree and
          the window goes blank — the failure mode behind "点进去白茫茫一片".
        */}
        <ErrorBoundary label={t("ui.errorPage")}>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/" element={<Navigate to="/home" replace />} />
              <Route path="/home" element={<HomePage />} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/folders" element={<LibraryPage folderPage />} />
              <Route path="/library/:id" element={<GameDetailPage />} />
              <Route path="/player" element={<PlayerPage />} />
        <Route path="/insights" element={<InsightsPage />} />
              <Route path="/tools" element={<ToolsPage />} />
              <Route path="/tags" element={<TagsPage />} />
              <Route path="/friends" element={<FriendsPage />} />
              <Route path="/friends/me" element={<FriendProfilePage />} />
              <Route path="/friends/:id" element={<FriendProfilePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/home" replace />} />
            </Routes>
            <PageReady pathname={pathname} onReady={onPageReady} />
          </Suspense>
        </ErrorBoundary>
      </main>
        <ErrorBoundary label={t("app.soundtrackPlayer")}>
          <Suspense fallback={null}><SoundtrackPlayer /></Suspense>
        </ErrorBoundary>
      </div>
      {/* A chunk that fails to load rejects the lazy() promise; without a
          boundary here that would unmount the whole shell and leave a blank
          window — the same failure the routed boundary above guards against. */}
      <ErrorBoundary label={t("app.appComponents")}>
        <Suspense fallback={null}>
          <BangumiSyncRuntime />
          <FriendsRuntime />
          <UpdateDialog />
          <AnnouncementDialog />
          <BirthdayCelebrationDialog />
        </Suspense>
      </ErrorBoundary>
      {palette}
      {launcher.dialogGame ? (
        <ErrorBoundary label={t("home.play")}>
          <Suspense fallback={null}>
            <LaunchDialog open game={launcher.dialogGame} onClose={launcher.closeDialog} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
      {/* Eager on purpose: Rust prevent_close()s the window and emits
          `close-requested`; if this listener were still loading, an early click
          on the close button would be swallowed and the window could not be
          closed. It shares Dialog/Button/db with the entry chunk anyway. */}
      <CloseBehaviorDialog />
    </div>
  );
}
