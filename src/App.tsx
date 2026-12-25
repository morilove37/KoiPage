import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useToast } from "@/components/Toast";
import { GithubProfileLink } from "@/components/ui/github-profile-link";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import type { GeometryIconName } from "@/components/ui/geometry-icon";
import { Tooltip } from "@/components/ui/tooltip";
import { useRouteScrollRestoration } from "@/lib/use-route-scroll";
import { OPEN_SHORTCUTS_EVENT } from "@/features/search/shortcuts-event";
import { cn } from "@/lib/utils";
import { installGlassMotionPause } from "@/lib/glass-appearance";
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
import { OPEN_PATHS_EVENT } from "@/features/launch/open-paths";
import type { OpenPathsDetail } from "@/features/launch/open-paths";
import { errorMessage } from "@/features/io/io";
import { setTheme } from "@/lib/theme";
import { queuedGameIds, refreshQueuedGameIds } from "@/features/backlog/queue-store";
import { syncRun } from "@/features/bangumi-sync/api";
import { lunaLaunch, magpieLaunch } from "@/features/tools/io";
import type { PaletteItem } from "@/features/search/palette-model";
import { allowsGameContextEvent, allowsNativeFocusOnRightClick } from '@/lib/context-menu-guard';
import { readSidebarCollapsed, writeSidebarCollapsed, LOCKED_NAV_PATHS } from '@/lib/sidebar-preference';
import { useSoundtrack } from '@/features/media/soundtrack-store';
import { attentionBadgeText, useFriendsAttention, visibleAttentionTotal } from '@/features/friends/attention';
import { useFriendsStore } from '@/features/friends/store';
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
 * Alt+K 命令面板。同样 lazy：它只在用户按键后才可能画出东西，而 `palette-model`
 * 会连带把拼音索引表拉进依赖图，没必要压在首屏的关键路径上。
 */
const CommandPalette = lazy(() =>
  import("@/features/search/CommandPalette").then((module) => ({ default: module.CommandPalette })),
);
const GlobalShortcutsDialog = lazy(() =>
  import("@/features/search/GlobalShortcutsDialog").then((module) => ({ default: module.GlobalShortcutsDialog })),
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

function AiAssistantTrigger({ collapsed }: { collapsed: boolean }) {
  const [mounted, setMounted] = useState(false);
  if (mounted) {
    return (
      <Suspense fallback={<div aria-hidden="true" className="mx-2 mb-2 h-10 shrink-0" />}>
        <AiAssistant collapsed={collapsed} defaultOpen />
      </Suspense>
    );
  }
  return (
    <Tooltip content={collapsed ? "AI 助手" : null} side="right">
      <button
        type="button"
        aria-label="打开 AI 助手"
        aria-expanded={false}
        onClick={() => setMounted(true)}
        className={`mx-2 mb-2 flex h-10 shrink-0 items-center rounded-md border border-primary/25 bg-primary/5 text-sm text-primary hover:bg-primary/10 ${collapsed ? 'justify-center px-0' : 'gap-2.5 px-3'}`}
      >
        <GeometryIcon name="assistant" />
        {!collapsed && <span>AI 助手</span>}
      </button>
    </Tooltip>
  );
}

export default function App({ onPageReady }: { onPageReady: () => void }) {
  useGameProcessSync();
  const t = useTranslate();
  const toast = useToast();
  const launcher = useGameLauncher();
  const soloMode = useAppStore((state) => state.soloMode);
  const hiddenNavPaths = useAppStore((state) => state.hiddenNavPaths);
  const safeMode = useAppStore((state) => state.safeMode);
  const toggleSafeMode = useAppStore((state) => state.toggleSafeMode);
  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => (!soloMode || item.to !== "/friends") && (LOCKED_NAV_PATHS.has(item.to) || !hiddenNavPaths.includes(item.to))),
    [soloMode, hiddenNavPaths],
  );
  // Unread mail + friend interactions reported by the resident friends runtime.
  const friendsAccountId = useFriendsStore((state) => state.status?.account?.id ?? null);
  const friendsUnread = useFriendsAttention((state) => (soloMode ? 0 : visibleAttentionTotal(state, friendsAccountId)));
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // 命令面板的库数据订阅、行映射与分页补齐已下移到 CommandPalette 内层：
  // 只在面板真正打开时挂载并计算，闭态下 App 不再因为库数据变化而重渲染。
  const openPaletteGame = useCallback((id: number) => navigate(`/library/${id}`), [navigate]);
  const navigateTo = useCallback((path: string) => navigate(path), [navigate]);
  const launchGameRef = useRef(launcher.launch);
  launchGameRef.current = launcher.launch;
  // B4：应用级启动弹窗（全局快捷键 / 命令面板）里点「前往路径与启动」时，
  // 弹窗无法直接切换详情页的标签，通过该事件请求跳转到路径与启动分区。
  const closeLaunchDialog = launcher.closeDialog;
  useEffect(() => {
    const onOpenPaths = (event: Event) => {
      const gameId = (event as CustomEvent<OpenPathsDetail>).detail?.gameId;
      if (typeof gameId !== "number") return;
      closeLaunchDialog();
      navigate(`/library/${gameId}?tab=files`);
    };
    window.addEventListener(OPEN_PATHS_EVENT, onOpenPaths);
    return () => window.removeEventListener(OPEN_PATHS_EVENT, onOpenPaths);
  }, [navigate, closeLaunchDialog]);
  const launchPaletteGame = useCallback((id: number) => {
    const target = useLibraryDataStore.getState().games.find((game) => game.id === id);
    if (!target) {
      toast(t("app.gameNotFoundTryAgainLater"));
      return;
    }
    void launchGameRef.current(target);
  }, [toast, t]);
  /**
   * 面板开合由 App 持有。
   *
   * 面板是 `lazy()` 的，chunk 没下载完之前组件根本不存在，它自己的 Alt+K
   * 监听器也就不存在——用户第一次按 Alt+K 会毫无反应，看起来像快捷键坏了。
   * 把监听放在常驻的 App 里、开合状态也放这里，第一次按下就能立刻把 `open`
   * 置真：chunk 到位后组件挂载即渲染，中间不会漏掉这次按键。
   */
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);
  if (paletteOpen && !paletteMounted) setPaletteMounted(true);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsMounted, setShortcutsMounted] = useState(false);
  if (shortcutsOpen && !shortcutsMounted) setShortcutsMounted(true);
  const hasSoundtrack = useSoundtrack((state) => state.index >= 0 && state.tracks.length > 0);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);
  useEffect(() => {
    const onOpenShortcuts = () => setShortcutsOpen(true);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    return () => window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!event.ctrlKey && !event.shiftKey && (event.altKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(current => !current);
        return;
      }
      if (!event.ctrlKey && !event.altKey && !event.metaKey && event.key === "?") {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        setShortcutsOpen(true);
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
          // 库还是分页状态时先拉全：直接读缓存只会永远抽到前几十部。
          const before = useLibraryDataStore.getState();
          if (before.nextCursor !== null && !before.error) {
            await loadAllLibraryGames();
          }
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
      id: "action:credits-sync",
      label: t("app.syncAllPeopleData"),
      hint: t("app.metadataAndPeople"),
      keywords: "renwu shengyou zhuchuang credits people sync",
      kind: "action",
      run: () => {
        void invoke("credits_sync_sweep", { force: true })
          .then(() => toast(t("libraryHeader.syncPeopleStarted")))
          .catch((cause) => toast(errorMessage(cause)));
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
      hint: t("app.appearance"),
      shortcut: "F11",
      keywords: "quanping fullscreen",
      kind: "action",
      run: () => void toggleFullscreenRef.current(),
    },
    {
      id: "action:toggle-safe-mode",
      label: t("safeMode.paletteToggle"),
      hint: t("app.appearance"),
      shortcut: "Alt+M",
      keywords: "anquan dama sfw nsfw blur safe mode",
      kind: "action",
      run: () => {
        useAppStore.getState().toggleSafeMode();
        const enabled = useAppStore.getState().safeMode.enabled;
        toast(enabled ? t("safeMode.enabledToast") : t("safeMode.disabledToast"));
      },
    },
    {
      id: "action:toggle-sidebar",
      label: t("app.toggleSidebar"),
      hint: t("app.appearance"),
      shortcut: "Alt+B",
      keywords: "cebianlan zhedie sidebar collapse expand",
      kind: "action",
      run: () => toggleSidebarRef.current(),
    },
    {
      id: "action:shortcuts-help",
      label: t("app.showKeyboardShortcuts"),
      shortcut: "?",
      keywords: "kuaijiejian bangzhu help shortcuts cheatsheet",
      kind: "action",
      run: () => setShortcutsOpen(true),
    },
  ], [navigate, toast, t]);

  const pageShortcuts = useMemo(
    () => Object.fromEntries(visibleNavItems.map((item, idx) => [item.to, `Alt+${idx + 1}`])),
    [visibleNavItems],
  );

  const palette = useMemo(
    () => paletteMounted ? (
      <ErrorBoundary label={t("app.commandPalette")}>
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={closePalette}
            actions={paletteActions}
            pageShortcuts={pageShortcuts}
            onOpenGame={openPaletteGame}
            onLaunchGame={launchPaletteGame}
            onNavigate={navigateTo}
          />
        </Suspense>
      </ErrorBoundary>
    ) : null,
    [closePalette, launchPaletteGame, navigateTo, openPaletteGame, pageShortcuts, paletteActions, paletteMounted, paletteOpen, t],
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
  // Alt+1..9 jump straight to the visible sidebar pages (matches the numbers shown as hints).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = Number(event.key) - 1;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!Number.isInteger(index) || index < 0 || index >= visibleNavItems.length) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      navigate(visibleNavItems[index].to);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [navigate, visibleNavItems]);
  const activeNavIndex = visibleNavItems.findIndex(item => isNavActive(item, pathname));
  const previousNavIndex = visibleNavItems.findIndex(item => isNavActive(item, pageMotion.from));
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
      const target = event.target instanceof Element ? event.target : null;
      // A1：仅 `contextmenu` 事件对文本输入框、可编辑区域和文本选区放行，
      // 让 WebView2 的原生剪切/复制/粘贴菜单正常出现；右键点在文本输入控件上时
      // 同步放行 pointerdown/mousedown，让未聚焦输入框能先落光标再弹菜单；
      // 遮罩与普通背景仍保持隔离，避免右键遮罩把弹窗关掉。
      if (event.type === "contextmenu" && allowsGameContextEvent(target, event.type)) return;
      if ((event.type === "pointerdown" || event.type === "mousedown") && allowsNativeFocusOnRightClick(target)) return;
      event.preventDefault();
      // Context-menu observers also dismiss an open menu on an outside right-click.
      // Only game entries and their custom menu receive right-button pointer events.
      if (!allowsGameContextEvent(target, event.type)) event.stopImmediatePropagation();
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

  // F3：标签页隐藏 / 窗口失焦时暂停液态玻璃环境动效，回到前台恢复。
  useEffect(() => installGlassMotionPause(), []);

  // Alt+M toggles Safe Mode (global cover/screenshot blur).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || !event.altKey || event.metaKey) return;
      if (event.key.toLowerCase() !== "m") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      useAppStore.getState().toggleSafeMode();
      const enabled = useAppStore.getState().safeMode.enabled;
      toast(enabled ? t("safeMode.enabledToast") : t("safeMode.disabledToast"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toast, t]);

  // Sync Safe Mode dataset flags and optional disguised window title.
  useEffect(() => {
    document.documentElement.dataset.safeMode = safeMode.enabled ? safeMode.scope : "off";
    const disguised = safeMode.enabled && safeMode.disguiseTitle;
    const title = disguised ? t("safeMode.disguisedTitle") : null;
    document.title = title ?? BRAND.title;
    if (isTauri()) {
      void invoke("app_set_window_title", { title }).catch(() => {});
    }
  }, [safeMode.enabled, safeMode.scope, safeMode.disguiseTitle, t]);

  // Tray safe mode toggle & boss key soundtrack pause.
  useEffect(() => {
    let alive = true;
    const cleanups: Array<() => void> = [];
    void listen("toggle-safe-mode", () => {
      if (!alive) return;
      useAppStore.getState().toggleSafeMode();
      const enabled = useAppStore.getState().safeMode.enabled;
      toast(enabled ? t("safeMode.enabledToast") : t("safeMode.disabledToast"));
    }).then((stop) => { if (alive) cleanups.push(stop); else stop(); }).catch(() => {});
    void listen<boolean>("boss-key-changed", ({ payload }) => {
      if (!alive) return;
      if (payload) useSoundtrack.getState().pause();
    }).then((stop) => { if (alive) cleanups.push(stop); else stop(); }).catch(() => {});
    return () => {
      alive = false;
      cleanups.forEach((stop) => stop());
    };
  }, [toast, t]);

  // A5：侧边栏折叠（localStorage 持久化）。首帧同步读取，避免展开→收起的闪动。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed());
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsed(next);
      return next;
    });
  }, []);
  const toggleSidebarRef = useRef(toggleSidebar);
  toggleSidebarRef.current = toggleSidebar;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || !event.altKey || event.metaKey) return;
      if (event.key.toLowerCase() !== 'b') return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

  // A5：移除 `<main key={pathname}>` 后，路由切换不再自动重播入场动画。
  // 在 layout effect 里（绘制前）摘掉再挂回 animate-page 并强制一次 reflow，
  // 让 CSS 动画重新开始，而不是重建 main 子树导致闪烁/丢滚动位置。
  const mainRef = useRef<HTMLElement | null>(null);
  useRouteScrollRestoration(mainRef);
  const animateMain = !isGameDetail && !pageMotion.detailReturn && activeNavIndex >= 0;
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    if (!animateMain) {
      el.classList.remove("animate-page");
      return;
    }
    // 详情返回经由 View Transition 接管转场，不重播普通入场动画。
    if (pageMotion.detailReturn) return;
    el.classList.remove("animate-page");
    void el.offsetWidth;
    el.classList.add("animate-page");
    if (pageSlide) el.dataset.pageSlide = pageSlide;
    else delete el.dataset.pageSlide;
  }, [pathname, animateMain, pageMotion.detailReturn, pageSlide]);

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      <aside
        className={cn(
          "app-sidebar flex shrink-0 flex-col border-r border-border bg-card transition-[width] duration-200 ease-smooth motion-reduce:transition-none",
          sidebarCollapsed ? "w-16" : "w-52",
        )}
        data-collapsed={sidebarCollapsed ? "true" : "false"}
      >
        <div className={cn("flex h-14 shrink-0 items-center gap-2.5", sidebarCollapsed ? "justify-center px-0" : "px-4")} aria-label={BRAND.title}>
          <img src={BRAND.icon} alt="" aria-hidden="true" className="h-9 w-9 shrink-0" width={36} height={36} />
          <div className={cn("min-w-0", sidebarCollapsed && "sr-only")}>
            <p className="text-lg font-semibold leading-6 tracking-[0.12em]">{BRAND.name}</p>
            <p className="text-[9px] font-medium leading-3 tracking-[0.12em] text-muted-foreground">KOIPAGE · GALGAME</p>
          </div>
        </div>

        <nav
          className="app-sidebar-nav relative flex flex-1 flex-col gap-1 p-2"
          aria-label={t("nav.aria")}
          data-nav-hidden={activeNavIndex < 0 ? "true" : undefined}
          style={{ "--nav-index": Math.max(0, activeNavIndex), "--nav-row-h": "2.5rem" } as React.CSSProperties}
        >
          {activeNavIndex >= 0 ? (
            <span aria-hidden="true" className="sidebar-slider pointer-events-none absolute left-2 right-2 top-2 h-9" />
          ) : null}
          {visibleNavItems.map((item, navIndex) => {
            const unread = item.to === "/friends" ? friendsUnread : 0;
            return (
            <NavLink
              key={item.to}
              to={item.to}
              aria-label={sidebarCollapsed ? t(item.labelKey) : unread > 0 ? t("nav.friendsUnread", { count: unread }) : undefined}
              aria-keyshortcuts={sidebarCollapsed ? `Alt+${navIndex + 1}` : undefined}
              onClick={isGameDetail && (item.to === "/library" || item.to === "/folders")
                ? event => returnFromGameDetailLink(event, () => navigate(item.to))
                : undefined}
              className={cn(
                "group relative z-10 flex h-9 shrink-0 items-center gap-2.5 rounded-md text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                sidebarCollapsed ? "justify-center px-0 hover:z-30 focus-visible:z-30" : "px-3",
                isNavActive(item, pathname)
                  ? "text-primary-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
              )}
            >
              <GeometryIcon name={item.icon} />
              {sidebarCollapsed ? (
                <>
                  {unread > 0 ? <i aria-hidden="true" className="sidebar-collapsed-dot absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" /> : null}
                  <em role="tooltip" className="sidebar-tooltip pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1.5 text-xs not-italic text-popover-foreground shadow-lg group-hover:flex group-focus-visible:flex">
                    {t(item.labelKey)}
                    <kbd className="nav-hint !opacity-100">Alt+{navIndex + 1}</kbd>
                  </em>
                </>
              ) : (
                <>
                  <span className="flex-1">{t(item.labelKey)}</span>
                  {unread > 0 ? <b className="nav-unread" aria-hidden="true">{attentionBadgeText(unread)}</b> : null}
                  <kbd aria-hidden="true" className="nav-hint">Alt+{navIndex + 1}</kbd>
                </>
              )}
            </NavLink>
            );
          })}
        </nav>

        <Tooltip content={sidebarCollapsed ? t("app.searchGamesAndCommands") : null} shortcut="Alt K" side="right">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label={t("app.searchGamesAndCommands")}
            className={cn(
              "mb-2 flex h-9 shrink-0 items-center gap-2 rounded-md border border-border bg-background/40 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              sidebarCollapsed ? "mx-2 justify-center px-0" : "mx-2 px-3",
            )}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <span className={cn("flex-1 text-left", sidebarCollapsed && "sr-only")}>{t("app.searchGamesAndCommands")}</span>
            {!sidebarCollapsed ? <kbd className="nav-hint !opacity-100">Alt K</kbd> : null}
          </button>
        </Tooltip>

        {/* Reserves the button's exact footprint (h-10 + mb-2) so the sidebar
            footer does not jump while the AI chunk loads. The boundary keeps a
            failed chunk from taking the shell down with it. */}
        <ErrorBoundary label={t("app.aiAssistant")}>
          <AiAssistantTrigger collapsed={sidebarCollapsed} />
        </ErrorBoundary>
        <div className={cn("flex min-w-0 items-center gap-2 border-t border-border py-3 text-xs text-muted-foreground", sidebarCollapsed ? "flex-col px-2" : "flex-wrap gap-y-1.5 px-3")}>
          <Tooltip content={sidebarCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")} shortcut="Alt+B" side="top">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-expanded={!sidebarCollapsed}
              aria-label={sidebarCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
              className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
                {sidebarCollapsed ? <path d="m13 10 2 2-2 2" /> : <path d="m15 10-2 2 2 2" />}
              </svg>
            </button>
          </Tooltip>
          <Tooltip content={fullscreen ? t("app.exitFullScreen") : t("app.fullScreen")} shortcut={fullscreen ? "Esc / F11" : "F11"} side="top">
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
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
          </Tooltip>
          <Tooltip content={t("safeMode.sidebarTooltip")} shortcut="Alt+M" side="top">
            <button
              type="button"
              onClick={() => {
                toggleSafeMode();
                const next = useAppStore.getState().safeMode.enabled;
                toast(next ? t("safeMode.enabledToast") : t("safeMode.disabledToast"));
              }}
              aria-label={t("safeMode.sidebarLabel")}
              aria-pressed={safeMode.enabled}
              className={cn(
                "shrink-0 rounded p-0.5 transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                safeMode.enabled ? "bg-primary/15 text-primary" : "text-muted-foreground",
              )}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                {safeMode.enabled ? (
                  <>
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <path d="m1 1 22 22" />
                  </>
                ) : (
                  <>
                    <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </>
                )}
              </svg>
            </button>
          </Tooltip>
          <Tooltip content={t("shortcuts.title")} shortcut="?" side="top">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label={t("shortcuts.title")}
              className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M9.5 9a2.5 2.5 0 0 1 4.9.7c0 1.6-2.4 2-2.4 3.5" />
                <path d="M12 16.5h.01" />
              </svg>
            </button>
          </Tooltip>
          <span className={cn("shrink-0", sidebarCollapsed && "sr-only")}>v{BRAND.version}</span>
          <span aria-hidden="true" className={sidebarCollapsed ? "hidden" : undefined}>·</span>
          <GithubProfileLink className={cn("truncate text-muted-foreground transition-colors hover:text-primary", sidebarCollapsed && "hidden")} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      <main
        ref={mainRef}
        data-page-slide={pageSlide}
        className={cn("app-page min-h-0 flex-1 overflow-y-auto", !isGameDetail && !pageMotion.detailReturn && "animate-page")}
      >
        {/*
          A render error anywhere in a route is caught here and rendered in
          place. Without this, one broken component unmounts the whole tree and
          the window goes blank — the failure mode behind "点进去白茫茫一片".
        */}
        <ErrorBoundary label={t("ui.errorPage")} resetKey={pathname}>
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
              <Route path="/friends" element={soloMode ? <Navigate to="/home" replace /> : <FriendsPage />} />
              <Route path="/friends/me" element={soloMode ? <Navigate to="/home" replace /> : <FriendProfilePage />} />
              <Route path="/friends/:id" element={soloMode ? <Navigate to="/home" replace /> : <FriendProfilePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/home" replace />} />
            </Routes>
            <PageReady pathname={pathname} onReady={onPageReady} />
          </Suspense>
        </ErrorBoundary>
      </main>
        {hasSoundtrack ? (
          <ErrorBoundary label={t("app.soundtrackPlayer")}>
            <Suspense fallback={null}><SoundtrackPlayer /></Suspense>
          </ErrorBoundary>
        ) : null}
      </div>
      {/* A chunk that fails to load rejects the lazy() promise; without a
          boundary here that would unmount the whole shell and leave a blank
          window — the same failure the routed boundary above guards against. */}
      <ErrorBoundary label={t("app.appComponents")}>
        <Suspense fallback={null}>
          <BangumiSyncRuntime />
          {!soloMode ? <FriendsRuntime /> : null}
          <UpdateDialog />
          <AnnouncementDialog />
          <BirthdayCelebrationDialog />
        </Suspense>
      </ErrorBoundary>
      {palette}
      {shortcutsMounted ? (
        <ErrorBoundary label={t("shortcuts.title")}>
          <Suspense fallback={null}>
            <GlobalShortcutsDialog open={shortcutsOpen} onClose={closeShortcuts} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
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
