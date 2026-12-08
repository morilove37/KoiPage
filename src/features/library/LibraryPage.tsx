import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { useInstallationStore } from '@/features/installation/store';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/Toast';
import { gamesStats, gameUpdate } from '@/lib/db';
import { useGameLauncher } from '@/features/launch/useGameLauncher';
import { useAppStore } from '@/store/app';
import { GAME_STATUSES, GAME_STATUS_LABELS, formatPlayTime, isFavorite } from '@/types/game';
import type { Game, Tag } from '@/types/game';
import { takePendingScanRoots } from '@/features/scan/pendingScan';

import { gamesBatchUpdate, libraryOrderReset, libraryOrderSet } from './api';
import type { LibraryBatchPatch } from './api';
import { normalizeFilters, visibleSelection } from './preferences';
import type { LibraryFilters } from './preferences';
import { libraryRenderCount, libraryRenderCountForFocus, LIBRARY_RENDER_BATCH } from './render-window';
import { useInfiniteReveal } from './use-infinite-reveal';
import { folderStatistics, replaceFolderGames, resetEmptyFolder, canResetFolder, moveFolder } from './folder-operations';
import { useFolderDrag } from './useFolderDrag';
import { useManualOrder } from './useManualOrder';
import { assignFolder, groupBySociety, societyIdentity, getFolderMode, selectFolderMode } from './folders';
import { loadMoreLibraryGames, setLibraryGames, setLibraryStats, useLibraryDataStore } from './data-store';
import { filterLibraryGames, libraryRenderScope } from './library-filter';
import { sortLibraryGames } from './library-sort';
import { toggleTagId } from './tag-filter';
import type { TagMatchMode } from './tag-filter';
import { LibraryHeader } from './LibraryHeader';
import { LibraryFilterBar } from './LibraryFilterBar';
import { LibrarySelectionBar } from './LibrarySelectionBar';
import { LibraryResults } from './LibraryResults';
import { LibraryFolderSection } from './LibraryFolderSection';
import { LibraryEmptyState } from './LibraryEmptyState';
import { LibraryDialogs } from './LibraryDialogs';
import { useFolderCommands } from './useFolderCommands';
import { useImportQueue } from './useImportQueue';
import { useLibraryContextMenu } from './useLibraryContextMenu';
import { useLibraryKeyboard } from './useLibraryKeyboard';
import { useLibraryReload } from './useLibraryReload';
import { useLibrarySelection } from './useLibrarySelection';
import { useLibraryTags } from './useLibraryTags';
import { BacklogPanel } from '@/features/backlog/BacklogPanel';
import { buildSuggestions } from '@/features/search/suggestions';
import { clearHistory, forgetHistory, loadHistory, recordHistory } from '@/features/search/history';

let libraryScrollTop = 0;
let folderScrollTop = 0;
const rememberedRenderCounts = new Map<string, number>();

export default function LibraryPage({ folderPage = false }: { folderPage?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [folderParams, setFolderParams] = useSearchParams();
  const folderTab = folderParams.get('tab') === 'custom' ? 'custom' : folderParams.get('tab') === 'status' ? 'status' : 'society';
  const activeFolder = folderTab === 'custom' ? folderParams.get('folder') ?? '' : '';
  const activeSociety = folderParams.get('society');
  const statusParam = folderParams.get('status');
  const activeStatus = statusParam && (statusParam === 'waiting' || GAME_STATUSES.some(status => status === statusParam)) ? statusParam : null;
  const customFolderView = folderPage && folderTab === 'custom' && Boolean(activeFolder);
  const setActiveFolder = (id: string) => setFolderParams({ tab: 'custom', folder: id });
  const { viewMode, sortKey, sortDirection, filters, presets } = useAppStore((s) => s.library);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSort = useAppStore((s) => s.setSort);

  // The rows are shared with 首页 and 游戏文件夹 through this store, so coming
  // back to 游戏库 paints the cached grid immediately instead of reloading it
  // from the Rust commands behind a "载入中…" shell.
  const games = useLibraryDataStore(state => state.games);
  const tags = useLibraryDataStore(state => state.tags);
  const links = useLibraryDataStore(state => state.links);
  const stats = useLibraryDataStore(state => state.stats);
  const folders = useLibraryDataStore(state => state.folders);
  const foldersLoaded = useLibraryDataStore(state => state.foldersLoaded);
  const loading = useLibraryDataStore(state => state.loading);
  const refreshing = useLibraryDataStore(state => state.refreshing);
  const loadError = useLibraryDataStore(state => state.error);
  // 分页状态：库里超过 500 部时 `games` 只装已经翻到的页，滚动到底再续。
  const paging = useLibraryDataStore(state => state.paging);
  const hasMorePages = useLibraryDataStore(state => state.nextCursor !== null);
  const loadingMore = useLibraryDataStore(state => state.loadingMore);
  const pagedTotal = useLibraryDataStore(state => state.pagedTotal);
  /**
   * Failures of an action on this page (delete, batch edit, folder save) are
   * local: they must not be confused with "the library failed to load", which
   * the store reports and which survives navigation.
   */
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const setError = setActionError;
  const customMode = customFolderView ? getFolderMode(folders, activeFolder) : null;
  const folderOverview = folderPage && ((folderTab === 'society' && activeSociety === null) || (folderTab === 'status' && activeStatus === null) || (customFolderView && customMode !== 'games' && customMode !== 'mixed'));
  const [pickerFolderId, setPickerFolderId] = useState<string | null>(null);
  const [movingFolderId, setMovingFolderId] = useState<string | null>(null);
  useEffect(() => {
    setPickerFolderId(null);
    setMovingFolderId(null);
  }, [activeFolder, folderTab]);
  const [folderTarget, setFolderTarget] = useState('');

  const setLibraryFilters = useAppStore(s => s.setLibraryFilters);
  const saveLibraryPreset = useAppStore(s => s.saveLibraryPreset);
  const deleteLibraryPreset = useAppStore(s => s.deleteLibraryPreset);
  const { search, status, favoriteOnly, activeTagIds, developer, installation, tagMode } = filters;
  /** Multi-select filters read as sets; `status` / `developer` are arrays. */
  const statuses = status;
  const archived = useInstallationStore(state => state.archived);
  const setFilter = <K extends keyof LibraryFilters>(key: K, value: LibraryFilters[K] | ((current: LibraryFilters[K]) => LibraryFilters[K])) => {
    const current = useAppStore.getState().library.filters;
    setLibraryFilters({ ...current, [key]: typeof value === 'function' ? value(current[key]) : value });
  };
  const setSearch = (value: string) => setFilter('search', value);
  const setFavoriteOnly = (value: boolean | ((current: boolean) => boolean)) => setFilter('favoriteOnly', value);
  const setStatuses = (value: string[]) => setFilter('status', value);
  const setDevelopers = (value: string[]) => setFilter('developer', value);
  /**
   * `?developer=` arrives from the 厂商档案 list. Applying it once on mount
   * (and dropping the parameter) keeps the URL clean, so a later reload shows
   * the user's own filters instead of re-imposing a link's scope.
   */
  const developerParam = folderParams.get('developer');
  useEffect(() => {
    if (!developerParam) return;
    const current = useAppStore.getState().library.filters;
    setLibraryFilters({ ...current, developer: [developerParam] });
    setFolderParams((params) => {
      const next = new URLSearchParams(params);
      next.delete('developer');
      return next;
    }, { replace: true });
    // Runs once per incoming parameter value; re-reading the store keeps it out
    // of the dependency list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [developerParam]);
  const setActiveTagIds = useCallback((value: number[] | ((current: number[]) => number[])) => {
    const current = useAppStore.getState().library.filters;
    setLibraryFilters({ ...current, activeTagIds: typeof value === 'function' ? value(current.activeTagIds) : value });
  }, [setLibraryFilters]);
  const setTagMode = (value: TagMatchMode) => setFilter('tagMode', value);
  /** Chip click and dropdown edits funnel through the same toggle. */
  const toggleTagFilter = useCallback((tagId: number) => {
    setActiveTagIds((current) => toggleTagId(current, tagId));
  }, [setActiveTagIds]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchStatus, setBatchStatus] = useState('');
  const [batchTag, setBatchTag] = useState('');
  const [metadataEditGame, setMetadataEditGame] = useState<Game | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /**
   * Grid container, read on demand to translate ArrowUp/ArrowDown into "one
   * visual row" instead of "one item". Reading `grid-template-columns` at key
   * time keeps it correct across window resizes without a ResizeObserver.
   */
  const gridRef = useRef<HTMLDivElement>(null);
  const gridColumns = () => {
    const grid = gridRef.current;
    if (!grid || typeof window === 'undefined') return 1;
    const tracks = window.getComputedStyle(grid).gridTemplateColumns;
    const count = tracks.split(' ').filter(Boolean).length;
    return count > 0 ? count : 1;
  };
  const restoredScroll = useRef(false);
  useEffect(() => {
    const main = rootRef.current?.closest('main');
    if (!main) return;
    const remember = () => { if (folderPage) folderScrollTop = main.scrollTop; else libraryScrollTop = main.scrollTop; };
    main.addEventListener('scroll', remember);
    return () => { main.removeEventListener('scroll', remember); };
  }, [folderPage]);
  useEffect(() => {
    if (loading || restoredScroll.current) return;
    const saved = folderPage ? folderScrollTop : libraryScrollTop;
    const frame = requestAnimationFrame(() => {
      const main = rootRef.current?.closest('main');
      if (main) main.scrollTop = saved;
      restoredScroll.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, folderPage]);
  const [scanOpen, setScanOpen] = useState(false);
  // Both extracted folders and files dropped on Home reuse the import review.
  const [pendingScanPaths, setPendingScanPaths] = useState<string[] | null>(null);
  useEffect(() => {
    const roots = takePendingScanRoots();
    if (roots !== null) {
      setPendingScanPaths(roots);
      setScanOpen(true);
    }
  }, []);
  useEffect(() => {
    const paths: unknown = location.state?.scanPaths;
    if (folderPage || !Array.isArray(paths)) return;
    setPendingScanPaths(paths.filter((path): path is string => typeof path === 'string' && Boolean(path.trim())));
    setScanOpen(true);
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true });
  }, [folderPage, location, navigate]);
  const toast = useToast();
  // A new call restarts the toast even when the message is identical.
  const setImportNotice = useCallback((message: string | null) => { if (message) toast(message); }, [toast]);
  const [shareOpen, setShareOpen] = useState(false);
  /** The `?` shortcut and the header button both open this cheat sheet. */
  const [keyboardHelp, setKeyboardHelp] = useState(false);
  // Keep keyboard actions on the same game when a refresh reorders the rows.
  const [focusedId, setFocusedId] = useState<number | null>(null);

  const folderCommands = useFolderCommands({ folders, foldersLoaded, setError, setImportNotice });
  const reload = useLibraryReload({
    folderPage,
    setError,
    revision: folderCommands.revision,
    saving: folderCommands.saving,
  });
  const launcher = useGameLauncher(() => { void reload(); });

  const { tagsByGame, tagById, tagFilterOptions, searchHits, t } = useLibraryTags({
    tags,
    links,
    search,
    loading,
    folderOverview,
    setActiveTagIds,
  });

  const importQueue = useImportQueue({ reload, setImportNotice });

  const societyFolders = useMemo(() => groupBySociety(games), [games]);
  const societiesByIdentity = useMemo(() => new Map(
    societyFolders.map(folder => [societyIdentity(folder.value), folder]),
  ), [societyFolders]);
  const activeSocietyIdentity = activeSociety === null ? null : societyIdentity(activeSociety);
  const developerNames = useMemo(() => [...new Set(developer.map(
    name => societiesByIdentity.get(societyIdentity(name))?.value ?? name,
  ))], [developer, societiesByIdentity]);
  const developerIdentities = useMemo(() => new Set(developerNames.map(societyIdentity)), [developerNames]);
  /**
   * 搜索历史与联想。
   *
   * 历史存在设置表里（跟着配置一起导出/迁移），所以它是异步读的：首帧先用空
   * 数组，读完再补上，下拉最多晚一帧出现，不影响搜索本身。联想完全是纯函数
   * 现算——开发商和标签本来就在手上，没必要为它再存一份索引。
   */
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    void loadHistory().then((list) => { if (alive) setSearchHistory(list); });
    return () => { alive = false; };
  }, []);
  /**
   * 联想的开发商来源必须是**整个库**的厂商，不能是 `developerNames`——那个变量
   * 装的是「当前筛选选中的开发商」（`filters.developer`），没选筛选时是空数组，
   * 于是打字永远只有标签和历史的建议，厂商一条也出不来。这里直接用
   * `societyFolders`，它才是 `groupBySociety(games)` 的全量分组。
   */
  const searchSuggestions = useMemo(() => buildSuggestions(
    {
      developers: societyFolders.map(folder => folder.name),
      tagNames: [...tagById.values()].map(tag => tag.name),
    },
    search,
  ), [societyFolders, search, tagById]);
  const pickSuggestion = useCallback((value: string) => {
    // 直接读 store 而不是复用 `setSearch`：后者是每次渲染新建的闭包，列进
    // 依赖会让这个回调跟着每次渲染失效，下拉的键盘处理也就跟着重建。
    const current = useAppStore.getState().library.filters;
    setLibraryFilters({ ...current, search: value });
    void recordHistory(value).then(setSearchHistory);
  }, [setLibraryFilters]);
  const submitSearch = useCallback((value: string) => {
    if (!value.trim()) return;
    void recordHistory(value).then(setSearchHistory);
  }, []);
  const forgetSearchHistory = useCallback((value: string) => {
    void forgetHistory(value).then(setSearchHistory);
  }, []);
  const clearSearchHistory = useCallback(() => {
    void clearHistory().then(setSearchHistory);
  }, []);
  const statusFolders = useMemo(() => [
    ...GAME_STATUSES.map(value => ({ value, name: GAME_STATUS_LABELS[value], count: games.filter(game => game.status === value).length })),
    { value: 'waiting', name: '待开始', count: games.filter(game => game.status === 'unplayed' || game.status === 'wishlist').length },
  ], [games]);
  const childFolders = useMemo(() => folders.filter(folder => folder.parentId === activeFolder), [folders, activeFolder]);
  const existingGameIds = useMemo(() => new Set(games.map(game => game.id)), [games]);
  const currentFolderGameCount = folders.find(folder => folder.id === activeFolder)?.gameIds.filter(id => existingGameIds.has(id)).length ?? 0;
  const folderStats = useMemo(() => folderStatistics(folders, existingGameIds), [folders, existingGameIds]);
  const folderDrag = useFolderDrag({
    folders,
    available: existingGameIds,
    busy: !foldersLoaded || folderCommands.folderBusy || loading || batchBusy,
    scopeKey: folderPage ? folderParams.toString() : 'library',
    commit: folderCommands.commitFolderOperation,
    onError: setError,
  });

  const visibleGames = useMemo(() => sortLibraryGames(
    filterLibraryGames({
      games,
      folderPage,
      folderTab,
      activeFolder,
      activeSociety,
      activeStatus,
      folders,
      installation,
      archived,
      search,
      searchHits,
      tagsByGame,
      tagById,
      statuses,
      favoriteOnly,
      developerIdentities,
      activeTagIds,
      tagMode,
    }),
    { sortKey, sortDirection, societiesByIdentity },
  ), [
    games,
    folderPage,
    folderTab,
    activeFolder,
    activeSociety,
    activeStatus,
    folders,
    installation,
    archived,
    search,
    searchHits,
    tagsByGame,
    tagById,
    statuses,
    favoriteOnly,
    developerIdentities,
    activeTagIds,
    tagMode,
    sortKey,
    sortDirection,
    societiesByIdentity,
  ]);

  const renderScope = libraryRenderScope({
    folderPage,
    folderParams: folderParams.toString(),
    search,
    statuses,
    favoriteOnly,
    developerNames,
    activeTagIds,
    tagMode,
    installation,
    sortKey,
    sortDirection,
  });
  const [renderState, setRenderState] = useState(() => ({ scope: renderScope, count: rememberedRenderCounts.get(renderScope) ?? LIBRARY_RENDER_BATCH }));
  const renderCount = libraryRenderCount(visibleGames.length, renderState.scope === renderScope ? renderState.count : rememberedRenderCounts.get(renderScope));
  const renderedGames = useMemo(() => visibleGames.slice(0, renderCount), [visibleGames, renderCount]);

  /**
   * Drag-to-reorder, only while the grid is sorted by hand.
   *
   * `visibleGames` (not `renderedGames`) is submitted: a drop on the last
   * rendered card still means "move to that position in the full list", and
   * trimming the batch window first would silently renumber the tail.
   */
  const manualOrder = useManualOrder({
    sortKey,
    visible: visibleGames,
    commit: (ids) => libraryOrderSet(ids),
    onError: (message) => setError(message),
  });

  const focusIndex = useMemo(
    () => focusedId === null ? -1 : renderedGames.findIndex(game => game.id === focusedId),
    [focusedId, renderedGames],
  );
  const revealThrough = (index: number) => {
    const count = libraryRenderCountForFocus(visibleGames.length, renderCount, index);
    rememberedRenderCounts.set(renderScope, count);
    if (rememberedRenderCounts.size > 30) rememberedRenderCounts.delete(rememberedRenderCounts.keys().next().value!);
    setRenderState({ scope: renderScope, count });
  };

  // Scrolling to the end of a batch loads the next one; the button below stays
  // for keyboard users and for engines without `IntersectionObserver`.
  //
  // 两种「还有更多」叠在一起：先放行已加载但未渲染的那批（`renderCount`），
  // 放行完了才去数据库翻下一页（`nextCursor`）。顺序反了会让每一页都先撑满
  // 一次渲染窗口，滚动条会跳。
  const canRevealMore = !loading && !folderOverview && (renderCount < visibleGames.length || hasMorePages);
  const revealMore = () => {
    if (renderCount < visibleGames.length) revealThrough(renderCount);
    else if (hasMorePages) void loadMoreLibraryGames();
  };
  const revealSentinel = useRef<HTMLDivElement | null>(null);
  useInfiniteReveal(revealSentinel, canRevealMore, revealMore);

  const selection = useLibrarySelection({ visibleGames, reload, setError });
  const {
    selectMode, setSelectMode, selectedIds, confirmBulkDelete, setConfirmBulkDelete, deleting,
    toggleSelected, selectAllVisible, invertSelection, clearSelection, exitSelectMode,
    selectedGames, selectedVisibleIds, allVisibleSelected, bulkDelete,
  } = selection;

  const applyBatch = async (patch: LibraryBatchPatch, requestedIds?: readonly number[]) => {
    const ids = requestedIds ? visibleSelection(new Set(requestedIds), visibleGames) : selectedVisibleIds;
    if (!ids.length || batchBusy || batchPending.current) return;
    batchPending.current = true;
    setBatchBusy(true);
    setError(null);
    try {
      const count = await gamesBatchUpdate(ids, patch);
      selection.setSelectedIds(new Set());
      await reload();
      setImportNotice(`已更新 ${count} 部游戏。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { batchPending.current = false; setBatchBusy(false); }
  };
  const batchPending = useRef(false);

  const resetFilters = () => {
    setFilter('installation', 'all');
    setSearch('');
    setStatuses([]);
    setFavoriteOnly(false);
    setDevelopers([]);
    setActiveTagIds([]);
    setTagMode('any');
  };

  const toggleFavorite = async (game: Game) => {
    const next = isFavorite(game) ? 0 : 1;
    // Optimistic: the grid should react instantly on a favourite click.
    setLibraryGames((current) => current.map((item) => (item.id === game.id ? { ...item, favorite: next } : item)));
    try {
      await gameUpdate(game.id, { favorite: next });
      setLibraryStats(await gamesStats());
    } catch (cause) {
      setLibraryGames((current) => current.map((item) => (item.id === game.id ? { ...item, favorite: game.favorite } : item)));
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const resetManualOrder = async () => {
    try {
      await libraryOrderReset();
      setSort('title');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const libraryModals = {
    launch: Boolean(launcher.dialogGame),
    metadata: Boolean(metadataEditGame),
    scan: scanOpen,
    share: shareOpen,
    folderPicker: Boolean(pickerFolderId),
    folderMove: Boolean(movingFolderId),
    metadataImport: Boolean(importQueue.metadataGame),
    batchImport: Boolean(importQueue.batchDrafts),
    deleteConfirmation: confirmBulkDelete,
  };
  // The help sheet counts as an open modal so shortcuts cannot fire behind it.
  const pendingLibraryModal = Object.values(libraryModals).some(Boolean) || keyboardHelp;

  const contextMenu = useLibraryContextMenu({
    visibleGames,
    renderScope,
    viewMode,
    selectMode,
    selectedIds,
    loading,
    folderOverview,
    libraryModals,
    pendingLibraryModal,
    batchBusy,
    deleting,
    navigate,
    toggleFavorite,
    applyBatch,
    launch: launcher.launch,
    openMetadataEditor: setMetadataEditGame,
    setImportNotice,
    setError,
    launchDialogGame: launcher.dialogGame,
    metadataEditGame,
  });

  useLibraryKeyboard({
    visibleGames,
    focusIndex,
    selectMode,
    blocked: loading || folderOverview || pendingLibraryModal,
    selectedVisibleIds,
    renderScope,
    renderCount,
    renderedGames,
    rootRef,
    columnsOf: gridColumns,
    navigate,
    toggleFavorite,
    launch: launcher.launch,
    toggleSelected,
    enterSelectMode: () => setSelectMode(true),
    selectAllVisible,
    exitSelectMode,
    clearFocus: () => setFocusedId(null),
    setFocusedId,
    applyBatch,
    revealThrough,
    openKeyboardHelp: () => setKeyboardHelp(true),
  });

  useEffect(() => {
    if (focusIndex < 0 && focusedId !== null) setFocusedId(null);
  }, [focusIndex, focusedId]);
  /**
   * The card that is tabbable. With no roving focus yet, the first entry keeps
   * Tab entry into the grid working; `onFocusEntry` then adopts that index.
   */
  const focusedGameId = focusIndex >= 0 ? focusedId ?? undefined : renderedGames[0]?.id;

  const hasFilters =
    installation !== 'all' ||
    search.trim() !== '' ||
    statuses.length > 0 ||
    favoriteOnly ||
    developerNames.length > 0 ||
    activeTagIds.length > 0;
  const pageTitle = !folderPage ? '游戏库'
    : customFolderView ? folders.find(folder => folder.id === activeFolder)?.name ?? (loading ? '载入中…' : '文件夹不存在')
    : folderTab === 'status' ? statusFolders.find(folder => folder.value === activeStatus)?.name ?? '游玩状态'
    : activeSocietyIdentity !== null ? societiesByIdentity.get(activeSocietyIdentity)?.name ?? (activeSociety || '未知社团') : '按社团分类';
  const pageSubtitle = customFolderView
    ? (loading ? '载入中…' : customMode === null ? '请选择创建子文件夹或直接添加游戏' : customMode === 'folders' ? `${childFolders.length} 个子文件夹 · 共 ${folderStats.get(activeFolder)?.gameCount ?? 0} 部游戏（含下级，已去重）` : customMode === 'games' ? `本文件夹 ${currentFolderGameCount} 部游戏` : `${childFolders.length} 个子文件夹 · 共 ${folderStats.get(activeFolder)?.gameCount ?? 0} 部游戏`)
    : folderPage && folderOverview
      ? (loading ? '载入中…' : folderTab === 'status' ? `按游玩状态自动分类 · ${games.length} 部游戏` : `按社团自动分类 · ${societyFolders.length} 个社团 · ${games.length} 部游戏`)
      : loading
        ? '载入中…'
        : `共 ${stats?.total ?? games.length} 部 · 显示 ${visibleGames.length} 部` + (stats && stats.playTimeSeconds > 0 ? ` · 累计 ${formatPlayTime(stats.playTimeSeconds)}` : '');

  const dragInteraction = (gameId: number) => folderPage
    ? folderDrag.gameProps(selectedIds.has(gameId) ? selectedVisibleIds : [gameId])
    // Manual order only competes with the folder drag when the user is not
    // dragging into a folder, so they never fight over the same `draggable`.
    : viewMode === 'grid' ? manualOrder.props(gameId) : undefined;

  return (
    <div ref={rootRef} className="flex flex-col gap-3 px-4 py-3" data-library-state={loading ? 'loading' : error ? 'error' : 'ready'}>
      <LibraryHeader
        folderPage={folderPage}
        folderOverview={folderOverview}
        customFolderView={customFolderView}
        customMode={customMode}
        title={pageTitle}
        subtitle={pageSubtitle}
        loading={loading}
        refreshing={refreshing}
        folderBusy={folderCommands.folderBusy}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        selectMode={selectMode}
        visibleCount={visibleGames.length}
        onAddGame={() => setScanOpen(true)}
        onShare={() => setShareOpen(true)}
        onEnterSelectMode={() => setSelectMode(true)}
        onExitSelectMode={exitSelectMode}
        onKeyboardHelp={() => setKeyboardHelp(true)}
        onReload={() => void reload()}
      />

      {folderPage ? (
        <LibraryFolderSection
          folderTab={folderTab}
          folderOverview={folderOverview}
          customFolderView={customFolderView}
          folders={folders}
          activeFolder={activeFolder}
          foldersLoaded={foldersLoaded}
          folderBusy={folderCommands.folderBusy}
          loading={loading}
          batchBusy={batchBusy}
          childFolders={childFolders}
          folderStats={folderStats}
          societyFolders={societyFolders}
          statusFolders={statusFolders}
          canReset={canResetFolder(folders, activeFolder, existingGameIds)}
          gameCount={games.length}
          dropProps={folderDrag.targetProps}
          onResetFolder={async () => {
            const next = resetEmptyFolder(folders, activeFolder, existingGameIds);
            if (await folderCommands.saveFolders(next)) {
              setImportNotice('已重置为空文件夹，可重新选择类型。');
              return true;
            }
            return false;
          }}
          onMoveFolder={() => setMovingFolderId(activeFolder)}
          onClassify={() => {
            void (async () => {
              try {
                if (getFolderMode(folders, activeFolder) === 'games' || getFolderMode(folders, activeFolder) === 'mixed' || await folderCommands.saveFolders(selectFolderMode(folders, activeFolder, 'games'))) {
                  setLibraryFilters(normalizeFilters({}));
                  setPickerFolderId(activeFolder);
                }
              } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
            })();
          }}
          onStatusTab={() => { exitSelectMode(); setFolderParams({ tab: 'status' }); }}
          onSocietyTab={() => { exitSelectMode(); setFolderParams({}); }}
          onSelectFolder={id => { exitSelectMode(); setActiveFolder(id); }}
          onSaveFolders={folderCommands.saveFolders}
          onOpenFolder={id => { exitSelectMode(); setActiveFolder(id); }}
          onOpenStatusFolder={value => { setLibraryFilters(normalizeFilters({})); setFolderParams({ tab: 'status', status: value }); }}
          onOpenSociety={value => setFolderParams({ society: value })}
        />
      ) : null}
      {folderDrag.hint ? <p role="status" className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">{folderDrag.hint}</p> : null}
      {folderCommands.folderUndo ? <div role="status" className="flex items-center gap-3 rounded-md border border-border bg-accent px-3 py-2 text-sm">
        <span className="flex-1">{folderCommands.folderUndo.message}</span>
        <Button size="sm" variant="outline" disabled={folderCommands.folderBusy || loading} onClick={() => void folderCommands.undoFolderOperation()}>撤销</Button>
      </div> : null}

      {/*
        Selection bar. Only rendered in select mode, directly under the header so
        it is impossible to miss what is about to be deleted.
      */}
      {selectMode && !folderOverview ? (
        <LibrarySelectionBar
          folderPage={folderPage}
          folders={folders}
          activeFolder={activeFolder}
          foldersLoaded={foldersLoaded}
          folderBusy={folderCommands.folderBusy}
          loading={loading}
          tags={tags}
          tagName={t}
          selectedCount={selectedIds.size}
          selectedGameCount={selectedGames.length}
          visibleCount={visibleGames.length}
          allVisibleSelected={allVisibleSelected}
          batchBusy={batchBusy}
          batchStatus={batchStatus}
          batchTag={batchTag}
          folderTarget={folderTarget}
          onBatchStatusChange={setBatchStatus}
          onBatchTagChange={setBatchTag}
          onFolderTargetChange={setFolderTarget}
          onApplyStatus={status => void applyBatch({ status })}
          onApplyFavorite={favorite => void applyBatch({ favorite })}
          onAddTag={tagId => void applyBatch({ addTagIds: [tagId] })}
          onRemoveTag={tagId => void applyBatch({ removeTagIds: [tagId] })}
          onAddToFolder={folderId => { void (async () => {
            const ids = selectedVisibleIds;
            if (await folderCommands.saveFolders(assignFolder(folders, folderId, ids, true))) setImportNotice(`已将 ${ids.length} 部游戏加入文件夹。`);
          })(); }}
          onRemoveFromActiveFolder={() => { void (async () => {
            const ids = selectedVisibleIds;
            if (await folderCommands.saveFolders(assignFolder(folders, activeFolder, ids, false))) setImportNotice(`已将 ${ids.length} 部游戏移出当前文件夹。`);
          })(); }}
          onSelectAll={selectAllVisible}
          onInvertSelection={invertSelection}
          onClearSelection={clearSelection}
          onRequestDelete={() => setConfirmBulkDelete(true)}
        />
      ) : null}

      {/* Stats strip ----------------------------------------------------- */}
      {!folderOverview && stats && stats.total > 0 ? (
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">收藏 {stats.favorite}</Badge>
          {stats.byStatus
            .filter(([, count]) => count > 0)
            .map(([key, count]) => (
              <Badge key={key} variant="outline">
                {GAME_STATUS_LABELS[key]} {count}
              </Badge>
            ))}
        </div>
      ) : null}

      {/*
        待玩队列折叠在库页顶部：它回答的是「下一步玩什么」，所以放在选游戏
        的地方，而不是游玩回顾页（那边统计的是已经发生的事）。默认收起，
        队列为空时也不占版面——`<details>` 由浏览器原生管理展开状态，不需要
        额外的 state 和键盘处理。
      */}
      {!folderOverview ? (
        <details className="rounded-lg border border-border bg-card">
          <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium">待玩队列</summary>
          <div className="border-t border-border p-3">
            <BacklogPanel />
          </div>
        </details>
      ) : null}

      {/* Filters --------------------------------------------------------- */}
      {!folderOverview ? (
        <LibraryFilterBar
          folderPage={folderPage}
          lockedStatus={folderPage && folderTab === 'status' && activeStatus ? activeStatus : null}
          search={search}
          installation={installation}
          statuses={statuses}
          developerNames={developerNames}
          developerOptions={societyFolders.filter(folder => folder.value).map(folder => ({ value: folder.value, label: folder.name }))}
          activeTagIds={activeTagIds}
          tagMode={tagMode}
          tagOptions={tagFilterOptions}
          tagName={tagId => tagById.get(tagId)?.name ?? `#${tagId}`}
          sortKey={sortKey}
          sortDirection={sortDirection}
          favoriteOnly={favoriteOnly}
          hasFilters={hasFilters}
          manualSaving={manualOrder.saving}
          presets={presets}
          onSearchChange={setSearch}
          onInstallationChange={value => setFilter('installation', value)}
          onStatusesChange={setStatuses}
          onDevelopersChange={setDevelopers}
          onActiveTagIdsChange={setActiveTagIds}
          onTagModeChange={setTagMode}
          onToggleTag={toggleTagFilter}
          onSortChange={(next, direction) => setSort(next, direction)}
          onResetManualOrder={() => void resetManualOrder()}
          onFavoriteOnlyChange={setFavoriteOnly}
          onResetFilters={resetFilters}
          onSavePreset={saveLibraryPreset}
          onDeletePreset={deleteLibraryPreset}
          onApplyPreset={setLibraryFilters}
          history={searchHistory}
          suggestions={searchSuggestions}
          onPickSuggestion={pickSuggestion}
          onSubmitSearch={submitSearch}
          onForgetHistory={forgetSearchHistory}
          onClearHistory={clearSearchHistory}
        />
      ) : null}

      {error ? (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          操作失败：{error}
        </div>
      ) : null}
      {launcher.error ? <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{launcher.error}</p> : null}

      {/* Results --------------------------------------------------------- */}
      {folderOverview ? null : !loading && games.length === 0 ? (
        <LibraryEmptyState
          libraryEmpty
          folderPage={folderPage}
          customFolderView={customFolderView}
          unfiltered={!hasFilters}
          foldersReady={foldersLoaded}
          onAddGame={() => setScanOpen(true)}
          onPickFolderGames={() => setPickerFolderId(activeFolder)}
          onResetFilters={resetFilters}
        />
      ) : !loading && visibleGames.length === 0 ? (
        <LibraryEmptyState
          libraryEmpty={false}
          folderPage={folderPage}
          customFolderView={customFolderView}
          unfiltered={!hasFilters}
          foldersReady={foldersLoaded && !folderCommands.folderBusy}
          onAddGame={() => setScanOpen(true)}
          onPickFolderGames={() => setPickerFolderId(activeFolder)}
          onResetFilters={resetFilters}
        />
      ) : (
        <LibraryResults
          viewMode={viewMode}
          gridRef={gridRef}
          games={renderedGames}
          tagsForGame={gameId => (tagsByGame.get(gameId) ?? [])
            .map(tagId => tagById.get(tagId))
            .filter((tag): tag is Tag => tag !== undefined)}
          selectMode={selectMode}
          selectedIds={selectedIds}
          focusedGameId={focusedGameId}
          onToggleFavorite={target => void toggleFavorite(target)}
          onToggleSelected={toggleSelected}
          onFocusEntry={setFocusedId}
          onOpenContextMenu={contextMenu.openContextMenu}
          onTagClick={toggleTagFilter}
          draggingId={manualOrder.draggingId}
          dropTargetId={manualOrder.overId}
          dragInteraction={dragInteraction}
          remaining={!loading && renderCount < visibleGames.length ? { rendered: renderCount, total: visibleGames.length } : null}
          /* 分页的总数是全库行数，筛选激活时它与屏幕上剩多少部毫无关系，
             报「已读取 200 / 共 78 部」比不报还糟，所以只在不筛选时给。 */
          pages={paging && hasMorePages && !hasFilters ? { loaded: games.length, total: pagedTotal ?? games.length } : null}
          loadingMore={loadingMore}
          revealSentinel={revealSentinel}
          onRevealMore={revealMore}
          searchNeedle={search}
        />
      )}

      <LibraryDialogs
        contextMenu={contextMenu.contextMenu}
        contextMenuCurrent={contextMenu.contextMenuCurrent}
        contextGames={contextMenu.contextGames}
        contextActions={contextMenu.contextActions}
        onCloseContextMenu={contextMenu.closeContextMenu}
        onContextAction={id => { void contextMenu.runContextAction(id); }}
        launchGame={launcher.dialogGame}
        onCloseLaunch={launcher.closeDialog}
        onLaunched={() => { void reload(); }}
        metadataEditGame={metadataEditGame}
        onCloseMetadataEdit={() => setMetadataEditGame(null)}
        onMetadataApplied={() => { void reload(); }}
        scanOpen={scanOpen}
        pendingScanPaths={pendingScanPaths}
        onCloseScan={() => { setScanOpen(false); setPendingScanPaths(null); }}
        onScanConfirmed={importQueue.handleConfirmed}
        pickerFolder={pickerFolderId ? folders.find(folder => folder.id === pickerFolderId) ?? null : null}
        games={games}
        folderBusy={folderCommands.folderBusy}
        onClosePicker={() => setPickerFolderId(null)}
        onSavePicker={async ids => {
          if (!pickerFolderId) return false;
          const result = replaceFolderGames(folders, pickerFolderId, ids, existingGameIds);
          const saved = await folderCommands.saveFolders(result.folders);
          if (saved) {
            setLibraryFilters(normalizeFilters({}));
            setImportNotice(`已保存归类：新增 ${result.added} 部，移出 ${result.removed} 部。`);
          }
          return saved;
        }}
        movingFolderId={movingFolderId}
        folders={folders}
        moveBusy={folderCommands.folderBusy || loading}
        onCloseMove={() => setMovingFolderId(null)}
        onMoveFolder={async (parentId, beforeId) => {
          if (!movingFolderId) return false;
          return folderCommands.commitFolderOperation(moveFolder(folders, movingFolderId, parentId, beforeId), '已移动文件夹。');
        }}
        shareOpen={shareOpen}
        onCloseShare={() => setShareOpen(false)}
        metadataGame={importQueue.metadataGame}
        customImportPaths={importQueue.customImportPaths}
        importProgressLabel={importQueue.progressLabel}
        onFinishMetadataStep={importQueue.finishMetadataStep}
        onMetadataCreated={importQueue.handleCreated}
        onCancelMetadataBatch={importQueue.cancelBatch}
        batchDrafts={importQueue.batchDrafts}
        onBatchFinished={importQueue.handleBatchFinished}
        onCloseBatch={importQueue.closeBatch}
        onBatchManual={importQueue.handleBatchManual}
        keyboardHelp={keyboardHelp}
        onCloseKeyboardHelp={() => setKeyboardHelp(false)}
        confirmBulkDelete={confirmBulkDelete}
        selectedCount={selectedIds.size}
        selectedGames={selectedGames}
        deleting={deleting}
        onConfirmDelete={() => void bulkDelete()}
        onCancelDelete={() => setConfirmBulkDelete(false)}
      />
    </div>
  );
}
