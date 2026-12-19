import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { useInstallationStore } from '@/features/installation/store';
import { useToast } from '@/components/Toast';
import { gamesDelete } from '@/lib/db';
import { useTranslate } from '@/lib/i18n';
import { useStatusLabel } from '@/features/i18n/status-label';
import { useGameLauncher } from '@/features/launch/useGameLauncher';
import { usePersonFilter } from './usePersonFilter';
import { useAppStore } from '@/store/app';
import { GAME_STATUSES, formatPlayTime } from '@/types/game';
import type { Game, Tag } from '@/types/game';
import { transitionLibraryFolder } from '@/lib/game-detail-transition';

import { gamesBatchUpdate, libraryOrderReset, libraryOrderSet } from './api';
import type { LibraryBatchPatch } from './api';
import { normalizeFilters, visibleSelection } from './preferences';
import type { LibraryFilters } from './preferences';
import { libraryRenderCount, libraryRenderCountForFocus, LIBRARY_RENDER_BATCH } from './render-window';
import { useInfiniteReveal } from './use-infinite-reveal';
import { folderStatistics } from './folder-operations';
import { useFolderDrag } from './useFolderDrag';
import { useManualOrder } from './useManualOrder';
import { assignFolder, folderPath, groupBySociety, societyIdentity, getFolderMode } from './folders';
import {
  loadAllLibraryGames,
  loadMoreLibraryGames,
  refreshLibraryData,
  toggleLibraryFavorite,
  useLibraryDataStore,
} from './data-store';
import { pinyinReadyVersion, subscribePinyinReady } from '@/lib/pinyin-search';
import { filterLibraryGames, libraryRenderScope, needsFullLibraryGames } from './library-filter';
import { sortLibraryGames } from './library-sort';
import { highlightedTagIds, toggleTagId } from './tag-filter';
import type { TagMatchMode } from './tag-filter';
import { batchUndoPatches, canUndoBatch, createBatchUndoSnapshot } from './batch-undo';
import type { BatchUndoSnapshot } from './batch-undo';
import type { LibraryFilterBarHandle } from './LibraryFilterBar';
import { useFolderCommands } from './useFolderCommands';
import { useImportQueue } from './useImportQueue';
import { useLibraryContextMenu } from './useLibraryContextMenu';
import { useLibraryKeyboard } from './useLibraryKeyboard';
import { useLibraryReload } from './useLibraryReload';
import { useLibraryResultMotion } from './useLibraryResultMotion';
import { useLibrarySelection } from './useLibrarySelection';
import { useLibraryTags } from './useLibraryTags';
import { useBacklogDrop } from '@/features/backlog/useBacklogDrop';
import { useLibrarySearchHistory } from './useLibrarySearchHistory';
import { useLibraryImport } from "./useLibraryImport";

const libraryScrollPositions = new Map<string, { top: number; left: number }>();
const rememberedRenderCounts = new Map<string, number>();
const EMPTY_TAGS: Tag[] = [];

export function useLibraryPageState(folderPage: boolean) {
  const navigate = useNavigate();
  const location = useLocation();
  const [folderParams, setFolderParams] = useSearchParams();
  const folderView = folderPage ? folderParams.toString() : undefined;
  const scrollKey = folderView === undefined ? 'library' : `folders:${folderView}`;
  const folderTab = folderParams.get('tab') === 'custom' ? 'custom' : folderParams.get('tab') === 'status' ? 'status' : 'society';
  const activeFolder = folderTab === 'custom' ? folderParams.get('folder') ?? '' : '';
  const activeSociety = folderParams.get('society');
  const statusParam = folderParams.get('status');
  const activeStatus = statusParam && (statusParam === 'waiting' || GAME_STATUSES.some(status => status === statusParam)) ? statusParam : null;
  const customFolderView = folderPage && folderTab === 'custom' && Boolean(activeFolder);
  const insideFolder = customFolderView || (folderTab === 'status' ? activeStatus !== null : activeSociety !== null);
  const { viewMode, sortKey, sortDirection, filters, presets } = useAppStore((s) => s.library);
  const diskSizes = useAppStore((s) => s.diskSizes);
  const setDiskSizes = useAppStore((s) => s.setDiskSizes);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setSort = useAppStore((s) => s.setSort);

  useEffect(() => {
    if (sortKey !== 'diskSize' || Object.keys(diskSizes).length > 0) return;
    let alive = true;
    void import('@/lib/logging').then(({ invoke }) =>
      invoke<Array<[number, number]>>('game_disk_usage_cached'),
    ).then((rows) => {
      if (!alive || !rows.length) return;
      const next: Record<number, number> = {};
      for (const [id, bytes] of rows) next[id] = bytes;
      setDiskSizes(next);
    }).catch(() => {});
    return () => { alive = false; };
  }, [sortKey, diskSizes, setDiskSizes]);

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
  // 分页状态：库里超过 500 部时 `games` 只装已经翻到的页，滚动到底再续；
  // 一旦开启搜索、筛选、多选、非默认排序或文件夹页，自动补齐全部页。
  const loaded = useLibraryDataStore(state => state.loaded);
  const paging = useLibraryDataStore(state => state.paging);
  const hasMorePages = useLibraryDataStore(state => state.nextCursor !== null);
  const loadingMore = useLibraryDataStore(state => state.loadingMore);
  const loadingAll = useLibraryDataStore(state => state.loadingAll);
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
  const rootRef = useRef<HTMLDivElement>(null);
  const { animateResults, holdResultMotion, stopResultMotion } = useLibraryResultMotion(rootRef, scrollKey);
  const setFilter = <K extends keyof LibraryFilters>(key: K, value: LibraryFilters[K] | ((current: LibraryFilters[K]) => LibraryFilters[K])) => {
    const current = useAppStore.getState().library.filters;
    const next = { ...current, [key]: typeof value === 'function' ? value(current[key]) : value };
    if (key === 'search') {
      stopResultMotion();
      setLibraryFilters(next);
    } else {
      animateResults(() => setLibraryFilters(next));
    }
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
    const activeTagIds = typeof value === 'function' ? value(current.activeTagIds) : value;
    animateResults(() => setLibraryFilters({ ...current, activeTagIds }));
  }, [animateResults, setLibraryFilters]);
  const setTagMode = (value: TagMatchMode) => setFilter('tagMode', value);
  /** Chip click and dropdown edits funnel through the same toggle. */
  const toggleTagFilter = useCallback((tagId: number) => {
    setActiveTagIds((current) => toggleTagId(current, tagId));
  }, [setActiveTagIds]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchStatus, setBatchStatus] = useState('');
  const [batchTag, setBatchTag] = useState('');
  const [metadataEditGame, setMetadataEditGame] = useState<Game | null>(null);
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
  const restoredScroll = useRef<string>();
  const rememberScroll = useCallback((main: HTMLElement) => {
    libraryScrollPositions.delete(scrollKey);
    libraryScrollPositions.set(scrollKey, { top: main.scrollTop, left: main.scrollLeft });
    if (libraryScrollPositions.size > 120) libraryScrollPositions.delete(libraryScrollPositions.keys().next().value!);
  }, [scrollKey]);
  useLayoutEffect(() => {
    if (loading || restoredScroll.current === scrollKey) return;
    const { top, left } = libraryScrollPositions.get(scrollKey) ?? { top: 0, left: 0 };
    // The incoming page snapshot should start at the saved position.
    rootRef.current?.closest('main')?.scrollTo({ top, left, behavior: 'instant' });
    restoredScroll.current = scrollKey;
  }, [loading, scrollKey]);
  useLayoutEffect(() => {
    const main = rootRef.current?.closest('main');
    if (!main) return;
    const remember = () => { if (restoredScroll.current === scrollKey) rememberScroll(main); };
    main.addEventListener('scroll', remember, { passive: true });
    return () => main.removeEventListener('scroll', remember);
  }, [rememberScroll, scrollKey]);

  const changeFolderView = (params: Record<string, string>, returning: boolean, prepare?: () => void) => {
    const next = new URLSearchParams(params);
    const view = next.toString();
    if (view === folderView) {
      prepare?.();
      return;
    }
    const main = rootRef.current?.closest('main');
    if (main) rememberScroll(main);
    stopResultMotion();
    transitionLibraryFolder(view, returning, () => {
      prepare?.();
      setFolderParams(next);
    });
  };
  const { scanOpen, setScanOpen, pendingScanPaths, setPendingScanPaths } = useLibraryImport(folderPage, location, navigate);
  const toast = useToast();
  const personFilter = usePersonFilter(filters.person, toast);
  const personGameIds = personFilter.ids;
  // A new call restarts the toast even when the message is identical.
  const setImportNotice = useCallback((message: string | null) => { if (message) toast(message); }, [toast]);
  const { target: backlogTarget, ...backlogDrop } = useBacklogDrop(setImportNotice);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareToFriendGameId, setShareToFriendGameId] = useState<number | null>(null);
  /** The `?` shortcut and the header button both open this cheat sheet. */
  const [keyboardHelp, setKeyboardHelp] = useState(false);
  /**
   * 工具栏的键盘入口。
   *
   * `/` 与 `Shift+F` 要从全局快捷键里把焦点送进搜索框、开关筛选面板，而面板的
   * 开合状态归 `LibraryFilterBar` 自己管，所以通过 ref 调它的方法，不在这里
   * 复制一份面板状态。
   */
  const filterBarRef = useRef<LibraryFilterBarHandle>(null);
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

  // D3：输入法/键盘每敲一个字都立刻回显到输入框，但过滤、后端搜索与排序
  // 走延迟值——大库下不会每按一键就同步重排全部行；React 会在输入间隙补上
  // 最新一次。建议词与历史仍用即时的 `search`，否则下拉会慢半拍。
  const deferredSearch = useDeferredValue(search);
  const pinyinReady = useSyncExternalStore(subscribePinyinReady, pinyinReadyVersion, () => 0);
  const t = useTranslate();
  const statusLabelOf = useStatusLabel();

  const { tagsByGame, tagById, tagFilterOptions, searchHits, t: translateTag } = useLibraryTags({
    tags,
    links,
    search: deferredSearch,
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
  const searchTools = useLibrarySearchHistory({
    search, societyFolders, tagById, animateResults, setLibraryFilters,
  });
  const statusFolders = useMemo(() => [
    ...GAME_STATUSES.map(value => ({ value, name: statusLabelOf(value), count: games.filter(game => game.status === value).length })),
    { value: 'waiting', name: t('library.waitingStatus'), count: games.filter(game => game.status === 'unplayed' || game.status === 'wishlist').length },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [games, t]);
  const childFolders = useMemo(() => folders.filter(folder => folder.parentId === activeFolder), [folders, activeFolder]);
  const existingGameIds = useMemo(() => new Set(games.map(game => game.id)), [games]);
  const currentFolderGameCount = folders.find(folder => folder.id === activeFolder)?.gameIds.filter(id => existingGameIds.has(id)).length ?? 0;
  const folderStats = useMemo(() => folderStatistics(folders, existingGameIds), [folders, existingGameIds]);
  const folderDrag = useFolderDrag({
    folders,
    available: existingGameIds,
    busy: !foldersLoaded || folderCommands.folderBusy || loading || batchBusy,
    scopeKey: folderPage ? folderParams.toString() : 'library',
    backlogDrop: backlogTarget,
    onGameDragStart: stopResultMotion,
    commit: folderCommands.commitFolderOperation,
    onError: setError,
    // D2：卡片只带 data-game-entry，拖动哪些游戏由容器按多选状态解析。
    resolveGameIds: (gameId: number) => draggedGameIds(gameId),
  });

  const visibleGames = useMemo(() => {
    void pinyinReady;
    return sortLibraryGames(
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
        search: deferredSearch,
        searchHits,
        tagsByGame,
        tagById,
        statuses,
        favoriteOnly,
        personGameIds,
        developerIdentities,
        activeTagIds,
        tagMode,
      }),
      { sortKey, sortDirection, societiesByIdentity, diskSizes },
    );
  }, [
    games,
    folderPage,
    folderTab,
    activeFolder,
    activeSociety,
    activeStatus,
    folders,
    installation,
    archived,
    deferredSearch,
    searchHits,
    tagsByGame,
    tagById,
    statuses,
    favoriteOnly,
    developerIdentities,
    personGameIds,
    activeTagIds,
    tagMode,
    sortKey,
    sortDirection,
    societiesByIdentity,
    diskSizes,
    pinyinReady,
  ]);

  const renderScope = libraryRenderScope({
    person: filters.person,
    folderPage,
    folderParams: folderParams.toString(),
    search: deferredSearch,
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

  const selection = useLibrarySelection({
    visibleGames,
    reload,
    setError,
    missingNotice: (count, missing) => t('library.deletedSomeMissing', { count, missing }),
  });
  const {
    selectMode, setSelectMode, selectedIds, confirmBulkDelete, setConfirmBulkDelete, deleting,
    toggleSelected, selectAllVisible, invertSelection, clearSelection, exitSelectMode,
    selectedGames, selectedVisibleIds, allVisibleSelected, bulkDelete,
  } = selection;
  const hasFilters =
    Boolean(filters.person) ||
    installation !== 'all' ||
    search.trim() !== '' ||
    statuses.length > 0 ||
    favoriteOnly ||
    developerNames.length > 0 ||
    activeTagIds.length > 0;
  const needsFullLibrary = needsFullLibraryGames({
    hasFilters,
    folderPage,
    selectMode,
    pickerOpen: Boolean(pickerFolderId),
    sortKey,
    sortDirection,
  });
  useEffect(() => {
    if (!loaded || !hasMorePages || !needsFullLibrary || loadError) return;
    void loadAllLibraryGames();
  }, [loaded, hasMorePages, needsFullLibrary, loadError]);
  const pendingSelectAll = useRef(false);
  const handleSelectAll = useCallback(() => {
    if (hasMorePages) {
      pendingSelectAll.current = true;
      void loadAllLibraryGames();
      return;
    }
    selectAllVisible();
  }, [hasMorePages, selectAllVisible]);
  useEffect(() => {
    if (!selectMode || loadError) {
      pendingSelectAll.current = false;
      return;
    }
    if (pendingSelectAll.current && !hasMorePages && !loadingAll) {
      pendingSelectAll.current = false;
      selectAllVisible();
    }
  }, [selectMode, loadError, hasMorePages, loadingAll, selectAllVisible]);
  useEffect(() => {
    pendingSelectAll.current = false;
  }, [renderScope]);
  const draggedGameIds = (gameId: number) => selectMode && selectedIds.has(gameId) ? selectedVisibleIds : [gameId];

  const manualOrder = useManualOrder({
    sortKey,
    scopeKey: JSON.stringify([renderScope, viewMode, selectMode]),
    visible: visibleGames,
    commit: async (ids) => {
      await libraryOrderSet(ids);
      // Keep the drop preview until the persisted positions reach the library.
      await refreshLibraryData();
      if (useLibraryDataStore.getState().refreshing) await refreshLibraryData();
    },
    onError: setError,
    onManualAdopted: () => setSort('manual'),
    onDragStart: stopResultMotion,
    reorder: !selectMode,
    draggedGameIds,
    backlogDrop: backlogTarget,
  });

  // D4：批量修改的撤销快照。只保留最近一次；下一次批量修改或点撤销后清空。
  const [batchUndo, setBatchUndo] = useState<BatchUndoSnapshot | null>(null);
  const batchUndoRevision = useRef(0);
  const applyBatch = async (
    patch: LibraryBatchPatch,
    requestedIds?: readonly number[],
    notice?: (count: number) => string,
  ) => {
    const ids = requestedIds ? visibleSelection(new Set(requestedIds), visibleGames) : selectedVisibleIds;
    if (!ids.length || batchBusy || batchPending.current) return;
    batchPending.current = true;
    setBatchBusy(true);
    setError(null);
    const snapshot = canUndoBatch(patch)
      ? createBatchUndoSnapshot(++batchUndoRevision.current, patch, ids, visibleGames, tagsByGame)
      : null;
    try {
      const count = await gamesBatchUpdate(ids, patch);
      selection.setSelectedIds(new Set());
      setBatchUndo(snapshot && count > 0 ? { ...snapshot, count } : null);
      await reload();
      setImportNotice(notice ? notice(count) : t('library.batchUpdated', { count }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { batchPending.current = false; setBatchBusy(false); }
  };
  const batchPending = useRef(false);

  /** 撤销最近一次批量修改：按快照逐游戏写回原值。失败时保留快照以便重试。 */
  const undoBatch = async () => {
    if (!batchUndo || batchBusy || batchPending.current) return;
    batchPending.current = true;
    setBatchBusy(true);
    setError(null);
    try {
      let restored = 0;
      for (const group of batchUndoPatches(batchUndo)) {
        restored += await gamesBatchUpdate(group.ids, group.patch);
      }
      setBatchUndo(null);
      await reload();
      setImportNotice(t('library.batchUndone', { count: restored }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { batchPending.current = false; setBatchBusy(false); }
  };

  // D4：右键菜单 / 批量栏的整理弹窗（加入文件夹、快速编辑标签、删除确认）。
  const [organizeDialog, setOrganizeDialog] = useState<{ kind: 'folder' | 'tags' | 'delete'; games: Game[] } | null>(null);
  const [organizeDeleting, setOrganizeDeleting] = useState(false);
  const openOrganizeFolder = useCallback((targets: Game[]) => { if (targets.length) setOrganizeDialog({ kind: 'folder', games: targets }); }, []);
  const openOrganizeTags = useCallback((targets: Game[]) => { if (targets.length) setOrganizeDialog({ kind: 'tags', games: targets }); }, []);
  const openOrganizeDelete = useCallback((targets: Game[]) => { if (targets.length) setOrganizeDialog({ kind: 'delete', games: targets }); }, []);
  const closeOrganizeDialog = useCallback(() => { setOrganizeDialog((current) => (organizeDeleting ? current : null)); }, [organizeDeleting]);
  const confirmOrganizeFolder = useCallback(async (folderId: string) => {
    if (!organizeDialog || organizeDialog.kind !== 'folder') return;
    const target = folders.find((folder) => folder.id === folderId);
    if (!target) return;
    const ids = organizeDialog.games.map((game) => game.id);
    if (await folderCommands.saveFolders(assignFolder(folders, folderId, ids, true))) {
      setOrganizeDialog(null);
      setImportNotice(ids.length === 1
        ? t('library.folderAddDone', { title: organizeDialog.games[0].title, folder: target.name })
        : t('library.folderAddManyDone', { count: ids.length, folder: target.name }));
    }
  }, [organizeDialog, folders, folderCommands, setImportNotice, t]);
  const confirmOrganizeDelete = useCallback(async () => {
    if (!organizeDialog || organizeDialog.kind !== 'delete' || organizeDeleting) return;
    const ids = organizeDialog.games.map((game) => game.id);
    setOrganizeDeleting(true);
    setError(null);
    try {
      const result = await gamesDelete(ids);
      setOrganizeDialog(null);
      selection.setSelectedIds(new Set());
      await reload();
      setImportNotice(result.missing.length > 0
        ? t('library.deletedSomeMissing', { count: result.deleted, missing: result.missing.length })
        : t('library.deletedGames', { count: result.deleted }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setOrganizeDeleting(false); }
  }, [organizeDialog, organizeDeleting, reload, setImportNotice, setError, t, selection]);

  // D3：卡片上高亮的标签 = 当前筛选中的标签 + 名字命中搜索词（含拼音）的标签。
  const highlightTagIds = useMemo(() => {
    void pinyinReady;
    return highlightedTagIds([...tagById.values()], activeTagIds, deferredSearch);
  }, [tagById, activeTagIds, deferredSearch, pinyinReady]);

  const resetFilters = () => animateResults(() => setLibraryFilters(normalizeFilters({})));

  const selectCustomFolder = (id: string) => {
    const returning = folderPath(folders, activeFolder).slice(0, -1).some(folder => folder.id === id);
    changeFolderView({ tab: 'custom', folder: id }, returning, exitSelectMode);
  };

  const toggleFavorite = useCallback(async (game: Game) => {
    try {
      await toggleLibraryFavorite(game);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [setError]);
  const handleToggleFavorite = useCallback((target: Game) => {
    void toggleFavorite(target);
  }, [toggleFavorite]);

  const resolvedTagsByGame = useMemo(() => {
    const map = new Map<number, Tag[]>();
    for (const [gameId, ids] of tagsByGame) {
      const resolved = ids
        .map((tagId) => tagById.get(tagId))
        .filter((tag): tag is Tag => tag !== undefined);
      if (resolved.length > 0) map.set(gameId, resolved);
    }
    return map;
  }, [tagsByGame, tagById]);
  const tagsForGame = useCallback(
    (gameId: number) => resolvedTagsByGame.get(gameId) ?? EMPTY_TAGS,
    [resolvedTagsByGame],
  );

  const resetManualOrder = async () => {
    try {
      await libraryOrderReset();
      animateResults(() => setSort('title'));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const hasFolders = foldersLoaded && folders.some((folder) => {
    const mode = getFolderMode(folders, folder.id);
    return mode !== 'folders' && mode !== 'mixed';
  });
  const libraryModals = {
    launch: Boolean(launcher.dialogGame),
    metadata: Boolean(metadataEditGame),
    scan: scanOpen,
    share: shareOpen,
    shareToFriend: shareToFriendGameId !== null,
    folderPicker: Boolean(pickerFolderId),
    folderMove: Boolean(movingFolderId),
    metadataImport: Boolean(importQueue.metadataGame),
    batchImport: Boolean(importQueue.batchDrafts),
    deleteConfirmation: confirmBulkDelete,
    organize: Boolean(organizeDialog),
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
    openOptions: launcher.openOptions,
    openMetadataEditor: setMetadataEditGame,
    onEditTags: openOrganizeTags,
    onAddToFolder: openOrganizeFolder,
    onRemoveFromFolder: openOrganizeFolder,
    onRequestDelete: openOrganizeDelete,
    onShareToFriend: (game) => setShareToFriendGameId(game.id),
    hasFolders,
    inFolder: insideFolder,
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
    selectAllVisible: handleSelectAll,
    exitSelectMode,
    clearFocus: () => setFocusedId(null),
    setFocusedId,
    applyBatch,
    revealThrough,
    openKeyboardHelp: () => setKeyboardHelp(true),
    focusSearch: () => filterBarRef.current?.focusSearch(),
    toggleFilters: () => filterBarRef.current?.togglePanel(),
  });

  useEffect(() => {
    if (focusIndex < 0 && focusedId !== null) setFocusedId(null);
  }, [focusIndex, focusedId]);
  /**
   * The card that is tabbable. With no roving focus yet, the first entry keeps
   * Tab entry into the grid working; `onFocusEntry` then adopts that index.
   */
  const focusedGameId = focusIndex >= 0 ? focusedId ?? undefined : renderedGames[0]?.id;

  const pageTitle = !folderPage ? t('nav.library')
    : customFolderView ? folders.find(folder => folder.id === activeFolder)?.name ?? (loading ? t('gameDetail.loading') : t('library.folderNotFound'))
    : folderTab === 'status' ? statusFolders.find(folder => folder.value === activeStatus)?.name ?? t('folder.playStatus')
    : activeSocietyIdentity !== null ? societiesByIdentity.get(activeSocietyIdentity)?.name ?? (activeSociety || t('folderGamePicker.unknownStudio')) : t('folder.byStudio');
  const playTime = stats && stats.playTimeSeconds > 0 ? ` · ${t('library.totalPlayTime', { time: formatPlayTime(stats.playTimeSeconds) })}` : '';
  const folderTotal = folderStats.get(activeFolder)?.gameCount ?? 0;
  const pageSubtitle = customFolderView
    ? (loading ? t('gameDetail.loading') : customMode === null ? t('library.noSubfoldersSummary') : customMode === 'folders' ? t('library.folderFoldersSummary', { count: childFolders.length, total: folderTotal }) : customMode === 'games' ? t('library.folderGamesSummary', { count: currentFolderGameCount }) : t('library.folderMixedSummary', { count: childFolders.length, total: folderTotal }))
    : folderPage && folderOverview
      ? (loading ? t('gameDetail.loading') : folderTab === 'status' ? t('library.overviewStatusSummary', { count: games.length }) : t('library.overviewSocietySummary', { count: societyFolders.length, total: games.length }))
      : loading
        ? t('gameDetail.loading')
        : !hasFilters && hasMorePages
          ? t('library.totalGamesCountLoaded', { count: stats?.total ?? pagedTotal ?? games.length, loaded: games.length }) + playTime
          : t('library.totalGamesCountShown', { count: stats?.total ?? games.length, shown: visibleGames.length }) + playTime;

  return {
    folderPage, folderView, scrollKey, folderTab, activeFolder, activeStatus, customFolderView,
    insideFolder, viewMode, sortKey, sortDirection, presets, setViewMode, setSort, games, tags,
    stats, folders, foldersLoaded, loading, refreshing, loadError, paging, hasMorePages,
    loadingMore, loadingAll, pagedTotal, error, setError, customMode, folderOverview,
    pickerFolderId, setPickerFolderId, movingFolderId, setMovingFolderId, folderTarget,
    setFolderTarget, setLibraryFilters, saveLibraryPreset, deleteLibraryPreset, search, deferredSearch,
    favoriteOnly, activeTagIds, installation, tagMode, statuses, rootRef, animateResults,
    holdResultMotion, stopResultMotion, setFilter, setSearch, setFavoriteOnly, setStatuses,
    personFilter, setDevelopers, setActiveTagIds, setTagMode, toggleTagFilter, batchBusy, batchStatus,
    setBatchStatus, batchTag, setBatchTag, metadataEditGame, setMetadataEditGame, gridRef,
    changeFolderView, scanOpen, setScanOpen, pendingScanPaths, setPendingScanPaths,
    setImportNotice, backlogDrop, shareOpen, setShareOpen, shareToFriendGameId, setShareToFriendGameId, keyboardHelp, setKeyboardHelp,
    filterBarRef, setFocusedId, folderCommands, reload, launcher, tagById, tagFilterOptions, t: translateTag,
    importQueue, societyFolders, developerNames, ...searchTools, statusFolders, childFolders,
    existingGameIds, folderStats, folderDrag, visibleGames, renderCount, renderedGames, revealMore,
    revealSentinel, selectMode, setSelectMode, selectedIds, confirmBulkDelete,
    setConfirmBulkDelete, deleting, toggleSelected, invertSelection, clearSelection,
    exitSelectMode, selectedGames, selectedVisibleIds, allVisibleSelected, bulkDelete, hasFilters,
    needsFullLibrary, handleSelectAll, manualOrder, applyBatch, resetFilters, selectCustomFolder,
    handleToggleFavorite, tagsForGame, resetManualOrder, contextMenu, focusedGameId, pageTitle,
    pageSubtitle, highlightTagIds, batchUndo, undoBatch, draggedGameIds,
    organizeDialog, organizeDeleting, closeOrganizeDialog, confirmOrganizeFolder,
    confirmOrganizeDelete, setOrganizeDialog, tagsByGame,
  } as const;
}

