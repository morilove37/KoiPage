import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';

import { useInstallationStore } from '@/features/installation/store';
import { backlogAdd } from '@/features/backlog/api';
import { applyQueuedGameIdsWrite, refreshQueuedGameIds, useQueuedGameIds } from '@/features/backlog/queue-store';
import { gameUpdate, ready } from '@/lib/db';
import { openGameDetail } from '@/lib/game-detail-transition';
import { invoke } from '@/lib/logging';
import { useAppStore } from '@/store/app';
import { useFriendsStore } from '@/features/friends/store';
import { loadCoverPreferences, useCoverStore } from '@/features/covers/store';
import { GAME_STATUS_I18N_KEYS } from '@/features/i18n/status-label';
import { useTranslate } from '@/lib/i18n';
import type { Game, GameStatus } from '@/types/game';

import { gameContextActions, isContextMenuCurrent, contextMenuTargets } from './context-menu';
import type { GameContextAction, GameContextActionId, GameContextState } from './context-menu';
import { canOpenLibraryContextMenu, focusLibraryModal, LIBRARY_MODAL_SELECTOR } from './modal-boundary';
import type { LibraryModalState } from './modal-boundary';
import type { LibraryBatchPatch } from './api';
import type { LibraryContextMenuSnapshot } from './LibraryDialogs';

const EMPTY_GAMES: Game[] = [];
const EMPTY_ACTIONS: GameContextAction[] = [];
const EMPTY_ARCHIVED: Record<number, boolean> = {};
const EMPTY_PROCESSES: ReturnType<typeof useAppStore.getState>['gameProcesses'] = {};
const EMPTY_LAUNCHING: ReturnType<typeof useAppStore.getState>['launching'] = {};
const EMPTY_COVERS: ReturnType<typeof useCoverStore.getState>['preferences'] = {};
const EMPTY_QUEUED: ReadonlySet<number> = new Set();

function buildContextScope(renderScope: string, viewMode: string, selectMode: boolean, selectedIds: ReadonlySet<number>): string {
  return JSON.stringify([renderScope, viewMode, selectMode, [...selectedIds]]);
}

export interface LibraryContextMenuOptions {
  visibleGames: Game[];
  /** Identity of the current view; a stale menu is retired when it changes. */
  renderScope: string;
  viewMode: string;
  selectMode: boolean;
  selectedIds: ReadonlySet<number>;
  loading: boolean;
  folderOverview: boolean;
  libraryModals: LibraryModalState;
  /** True while any dialog (including the help sheet) covers the page. */
  pendingLibraryModal: boolean;
  batchBusy: boolean;
  deleting: boolean;
  navigate: (to: string) => void;
  toggleFavorite: (game: Game) => Promise<void>;
  applyBatch: (patch: LibraryBatchPatch, requestedIds?: readonly number[]) => Promise<void>;
  launch: (game: Game) => Promise<void>;
  /** B4：显式打开启动弹窗（临时切换预设 / 开关），对应菜单项 launchOptions。 */
  openOptions: (game: Game) => void;
  /** D4：整理类动作 —— 打开快速标签编辑 / 加入文件夹 / 删除确认弹窗。 */
  onEditTags: (games: Game[]) => void;
  onAddToFolder: (games: Game[]) => void;
  onRemoveFromFolder: (games: Game[]) => void;
  onRequestDelete: (games: Game[]) => void;
  onShareToFriend?: (game: Game) => void;
  /** 至少有一个能直接装游戏的文件夹。 */
  hasFolders: boolean;
  /** 当前视图位于某个文件夹 / 状态 / 社团之内，可以「移出当前文件夹」。 */
  inFolder: boolean;
  openMetadataEditor: (game: Game) => void;
  setImportNotice: (message: string | null) => void;
  setError: (message: string | null) => void;
  /** Fires when the launch dialog opens, so focus lands inside it. */
  launchDialogGame: Game | null;
  metadataEditGame: Game | null;
}

export interface LibraryContextMenu {
  contextMenu: LibraryContextMenuSnapshot | null;
  contextMenuCurrent: boolean;
  contextGames: Game[];
  contextActions: ReturnType<typeof gameContextActions>;
  openContextMenu: (game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  closeContextMenu: (restoreFocus?: boolean) => void;
  runContextAction: (id: GameContextActionId) => Promise<void>;
}

/**
 * Right-click menu state: what it addresses, when it stops being valid, and
 * how its actions are executed.
 *
 * A menu is a snapshot. `isContextMenuCurrent` re-checks that snapshot against
 * the live view before every action, because the grid can change under an open
 * menu (a refresh, another window's edit) and acting on the old target set would
 * hit rows the user no longer sees.
 */
export function useLibraryContextMenu({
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
  launch,
  openOptions,
  onEditTags,
  onAddToFolder,
  onRemoveFromFolder,
  onRequestDelete,
  onShareToFriend,
  hasFolders,
  inFolder,
  openMetadataEditor,
  setImportNotice,
  setError,
  launchDialogGame,
  metadataEditGame,
}: LibraryContextMenuOptions): LibraryContextMenu {
  const [contextMenu, setContextMenu] = useState<LibraryContextMenuSnapshot | null>(null);
  const contextSequence = useRef(0);
  const contextTrigger = useRef<HTMLElement | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  const contextPending = useRef(false);
  const t = useTranslate();

  const menuOpen = contextMenu !== null;
  const archived = useInstallationStore((state) => (menuOpen ? state.archived : EMPTY_ARCHIVED));
  const installationLoaded = useInstallationStore((state) => (menuOpen ? state.loaded : false));
  const processes = useAppStore((state) => (menuOpen ? state.gameProcesses : EMPTY_PROCESSES));
  const launchingGames = useAppStore((state) => (menuOpen ? state.launching : EMPTY_LAUNCHING));
  const friendsStatus = useFriendsStore((state) => (menuOpen ? state.status : null));
  const coverPreferences = useCoverStore((state) => (menuOpen ? state.preferences : EMPTY_COVERS));
  const coverLoaded = useCoverStore((state) => (menuOpen ? state.loaded : true));
  const friendsSignedIn = Boolean(friendsStatus?.account && friendsStatus.config.enabled);

  const contextScope = useMemo(
    () => (menuOpen ? buildContextScope(renderScope, viewMode, selectMode, selectedIds) : ''),
    [menuOpen, renderScope, viewMode, selectMode, selectedIds],
  );
  const contextMenuCurrent = Boolean(contextMenu && !pendingLibraryModal && isContextMenuCurrent(contextMenu, contextScope, visibleGames));

  const latestRef = useRef({
    loading,
    folderOverview,
    libraryModals,
    selectMode,
    selectedIds,
    visibleGames,
    renderScope,
    viewMode,
  });
  latestRef.current = {
    loading,
    folderOverview,
    libraryModals,
    selectMode,
    selectedIds,
    visibleGames,
    renderScope,
    viewMode,
  };

  const closeContextMenu = useCallback((restoreFocus = true) => {
    const trigger = contextTrigger.current;
    if (restoreFocus && trigger?.isConnected && !document.querySelector(LIBRARY_MODAL_SELECTOR)) {
      trigger.focus({ preventScroll: true });
      // A blank outside click can blur it again during the browser's default
      // pointer handling. Restore afterward only if no new control took focus.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && trigger.isConnected && !document.querySelector(LIBRARY_MODAL_SELECTOR)) {
          trigger.focus({ preventScroll: true });
        }
      });
    }
    setContextMenu(null);
  }, []);

  useEffect(() => {
    if (contextMenu && (!contextMenuCurrent || loading || folderOverview)) closeContextMenu(!pendingLibraryModal);
  }, [contextMenu, contextMenuCurrent, loading, folderOverview, pendingLibraryModal, closeContextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    // App-wide dialogs may open independently of this page. Retire an existing
    // menu as soon as their portals mount, before it can sit above a modal.
    const observer = new MutationObserver(() => {
      if (document.querySelector(LIBRARY_MODAL_SELECTOR)) closeContextMenu(false);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'aria-modal'] });
    return () => observer.disconnect();
  }, [contextMenu, closeContextMenu]);

  useLayoutEffect(() => {
    if (launchDialogGame || metadataEditGame) focusLibraryModal(document);
    // Keyed on the two dialog identities, not on the whole objects: the caller
    // rebuilds `launchDialogGame`/`metadataEditGame` from the row on every render,
    // so listing them would refocus the modal on each keystroke inside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchDialogGame?.id, metadataEditGame?.id]);

  const openContextMenu = useCallback((game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const latest = latestRef.current;
    if (latest.loading || latest.folderOverview || !canOpenLibraryContextMenu(latest.libraryModals, document)) return;
    const targets = contextMenuTargets(game.id, latest.selectMode ? latest.selectedIds : new Set<number>(), latest.visibleGames);
    if (!targets.length) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const pointer = 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0);
    const focused = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('a,button,[tabindex]') : null;
    contextTrigger.current = focused ?? event.currentTarget;
    setContextMenu({
      key: ++contextSequence.current,
      gameIds: targets.map((target) => target.id),
      scope: buildContextScope(latest.renderScope, latest.viewMode, latest.selectMode, latest.selectedIds),
      point: pointer ? { x: event.clientX, y: event.clientY } : { x: rect.left + 16, y: rect.top + Math.min(32, rect.height) },
    });
  }, []);

  const contextIds = useMemo(() => (contextMenu ? new Set(contextMenu.gameIds) : null), [contextMenu]);
  const contextGames = useMemo(
    () => (contextIds ? visibleGames.filter((game) => contextIds.has(game.id)) : EMPTY_GAMES),
    [contextIds, visibleGames],
  );
  const contextGame = contextGames[0];
  const liveQueuedIds = useQueuedGameIds();
  const queuedIds = menuOpen ? liveQueuedIds : EMPTY_QUEUED;

  // 每次打开菜单都刷一次队列快照：队列可能在别的窗口或待玩面板里刚被改过，
  // 而这份快照只由「加入待玩」的写入回包更新，不刷新就会给出过期的「已在队列中」。
  useEffect(() => {
    if (contextMenu) void refreshQueuedGameIds();
    if (contextMenu && friendsSignedIn && !coverLoaded) void loadCoverPreferences().catch(() => {});
  }, [contextMenu, friendsSignedIn, coverLoaded]);

  const contextState: GameContextState | null = menuOpen ? {
    loaded: installationLoaded,
    archived: Boolean(contextGame && archived[contextGame.id]),
    process: contextGame ? processes[contextGame.id]?.status ?? (launchingGames[contextGame.id] ? 'starting' : 'idle') : 'idle',
    backupBlocked: Object.values(processes).some((process) => process.status !== 'idle') || Object.values(launchingGames).some(Boolean),
    busy: contextBusy || batchBusy || deleting || loading,
    queuedIds,
    hasFolders,
    inFolder,
    friendsSignedIn,
    customCoverPath: contextGame ? coverPreferences[contextGame.id]?.customPath ?? null : null,
    hiddenFromFriends: Boolean(contextGame && friendsStatus?.config.hiddenGameIds.includes(contextGame.id)),
  } : null;
  const contextActions = contextState && contextGames.length > 0
    ? gameContextActions(contextGames, contextState)
    : EMPTY_ACTIONS;

  const runContextAction = async (id: GameContextActionId) => {
    if (contextPending.current || !contextGame || !contextMenuCurrent || !canOpenLibraryContextMenu(libraryModals, document)) return;
    // Re-read shared stores at activation so a process started from another entry
    // cannot be launched again or backed up through an already open menu.
    const latestProcess = useAppStore.getState().gameProcesses[contextGame.id]?.status;
    const latestFriends = useFriendsStore.getState().status;
    const latestCovers = useCoverStore.getState().preferences;
    const latestState: GameContextState = {
      busy: contextBusy || batchBusy || deleting || loading,
      hasFolders,
      inFolder,
      loaded: useInstallationStore.getState().loaded,
      archived: Boolean(useInstallationStore.getState().archived[contextGame.id]),
      backupBlocked:
        Object.values(useAppStore.getState().gameProcesses).some((process) => process.status !== 'idle') ||
        Object.values(useAppStore.getState().launching).some(Boolean),
      process: latestProcess ?? (useAppStore.getState().launching[contextGame.id] ? 'starting' : 'idle'),
      queuedIds: liveQueuedIds,
      friendsSignedIn: Boolean(latestFriends?.account && latestFriends.config.enabled),
      customCoverPath: latestCovers[contextGame.id]?.customPath ?? null,
      hiddenFromFriends: Boolean(latestFriends?.config.hiddenGameIds.includes(contextGame.id)),
    };
    const action = gameContextActions(contextGames, latestState).find((entry) => entry.id === id);
    if (!action || action.disabled) return;
    contextPending.current = true;
    setContextBusy(true);
    setError(null);
    try {
      if (id.startsWith('favorite:')) {
        if (contextGames.length === 1) await toggleFavorite(contextGame);
        else await applyBatch({ favorite: id === 'favorite:on' }, contextGames.map((game) => game.id));
      } else if (id.startsWith('status:')) {
        const status = id.slice(7) as GameStatus;
        if (contextGames.length > 1) await applyBatch({ status }, contextGames.map((game) => game.id));
        else if (contextGame.status !== status) {
          await gameUpdate(contextGame.id, { status });
          setImportNotice(t('library.statusUpdated', { status: t(GAME_STATUS_I18N_KEYS[status]) }));
        }
      } else if (id === 'launch') await launch(contextGame);
      else if (id === 'launchOptions') openOptions(contextGame);
      else if (id === 'tags:edit') { closeContextMenu(false); onEditTags(contextGames); }
      else if (id === 'folder:add') { closeContextMenu(false); onAddToFolder(contextGames); }
      else if (id === 'folder:remove') { closeContextMenu(false); onRemoveFromFolder(contextGames); }
      else if (id === 'delete') { closeContextMenu(false); onRequestDelete(contextGames); }
      else if (id === 'backlog:add') {
        // 逐个加而不是并发：后端每次写都在一个事务里重排 position，并发请求
        // 的插入顺序不定，队列末尾的先后会跟用户选中的顺序对不上。
        let queue: Awaited<ReturnType<typeof backlogAdd>> = [];
        for (const game of contextGames) queue = await backlogAdd(game.id);
        applyQueuedGameIdsWrite(queue);
        setImportNotice(contextGames.length === 1
          ? t('library.addedToBacklogSingle', { title: contextGame.title })
          : t('library.addedToBacklogMany', { count: contextGames.length }));
      } else if (id === 'detail') openGameDetail(contextGame.id, navigate);
      else if (id === 'files') navigate(`/library/${contextGame.id}?tab=files`);
      else if (id === 'metadata') openMetadataEditor(contextGame);
      else if (id === 'share-to-friend') { closeContextMenu(false); onShareToFriend?.(contextGame); }
      else if (id === 'backup') {
        if (action.destination === 'saves') navigate(`/library/${contextGame.id}?tab=saves`);
        else {
          await ready;
          await invoke('save_backup_create', { gameId: contextGame.id });
          setImportNotice(t('library.backupCreated', { title: contextGame.title }));
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      contextPending.current = false;
      setContextBusy(false);
    }
  };

  return { contextMenu, contextMenuCurrent, contextGames, contextActions, openContextMenu, closeContextMenu, runContextAction };
}
