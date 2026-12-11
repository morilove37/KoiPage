import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { openGameDetail } from '@/lib/game-detail-transition';

import { acceptsLibraryShortcut, isTypingTarget, libraryKeyIntent, libraryNavigationIndex } from './keyboard';
import type { Game, GameStatus } from '@/types/game';
import type { LibraryBatchPatch } from './api';

export interface LibraryKeyboardOptions {
  visibleGames: Game[];
  focusIndex: number;
  selectMode: boolean;
  /** True while a dialog is open, loading, or the page shows an overview. */
  blocked: boolean;
  selectedVisibleIds: number[];
  renderScope: string;
  renderCount: number;
  renderedGames: Game[];
  rootRef: RefObject<HTMLDivElement>;
  columnsOf: () => number;
  navigate: (to: string) => void;
  toggleFavorite: (game: Game) => Promise<void>;
  launch: (game: Game) => Promise<void>;
  toggleSelected: (gameId: number) => void;
  enterSelectMode: () => void;
  selectAllVisible: () => void;
  exitSelectMode: () => void;
  clearFocus: () => void;
  setFocusedId: (gameId: number) => void;
  applyBatch: (patch: LibraryBatchPatch, requestedIds?: readonly number[]) => Promise<void>;
  revealThrough: (index: number) => void;
  openKeyboardHelp: () => void;
  /** `/` 聚焦搜索框。没有工具栏（概览页）时不传，按键就什么都不做。 */
  focusSearch?: () => void;
  /** `Shift+F` 开关筛选面板。 */
  toggleFilters?: () => void;
}

/**
 * Keyboard navigation over the filtered library.
 *
 * Arrow keys move a roving focus, revealing the target batch as needed. Enter
 * opens the detail page, F toggles the favourite, L launches, X toggles
 * multi-select and 1-6 set a status. The handler reads everything through a ref
 * so it can be registered once: `applyBatch`/`toggleFavorite` change identity on
 * every render, and re-subscribing would drop keys typed mid-render.
 */
export function useLibraryKeyboard({
  visibleGames,
  focusIndex,
  selectMode,
  blocked,
  selectedVisibleIds,
  renderScope,
  renderCount,
  renderedGames,
  rootRef,
  columnsOf,
  navigate,
  toggleFavorite,
  launch,
  toggleSelected,
  enterSelectMode,
  selectAllVisible,
  exitSelectMode,
  clearFocus,
  setFocusedId,
  applyBatch,
  revealThrough,
  openKeyboardHelp,
  focusSearch,
  toggleFilters,
}: LibraryKeyboardOptions): void {
  const pendingKeyboardFocus = useRef<{ scope: string; gameId: number } | null>(null);
  /**
   * 把焦点送到某张卡片上，送不到就排队重试。
   *
   * 虚拟化之后「这条数据在」不等于「这张卡片在 DOM 里」：滚动到新的一行要等
   * 滚动事件 → rAF → 重算区间 → 重新渲染，好几帧之后卡片才挂上。原来这里
   * 只在 `index >= renderCount` 时才排队，落在已放行但未挂载的区间就
   * `querySelector` 落空、焦点悄悄消失——按方向键几次之后焦点就没了。所以
   * 改成「找不到就一律排队」，并按帧重试到挂上或超时。
   */
  const retry = useRef({ frame: 0, deadline: 0, gameId: 0 });
  const focusRetry = useRef<() => void>(() => {});
  focusRetry.current = () => {
    const state = retry.current;
    const pending = pendingKeyboardFocus.current;
    if (!pending) return;
    const element = rootRef.current?.querySelector<HTMLElement>(
      `[data-game-entry="${pending.gameId}"]`,
    );
    if (element) {
      pendingKeyboardFocus.current = null;
      state.frame = 0;
      element.focus();
      return;
    }
    if (performance.now() > state.deadline) {
      // 卡片始终没挂上（比如目标被筛掉了）。别把焦点留在 body 上装作成功。
      pendingKeyboardFocus.current = null;
      state.frame = 0;
      return;
    }
    state.frame = window.requestAnimationFrame(() => focusRetry.current());
  };
  const keyboard = useRef({
    games: [] as Game[],
    focus: -1,
    selectMode: false,
    blocked: true,
    open: (_game: Game) => {},
    favorite: (_game: Game) => {},
    launch: (_game: Game) => {},
    toggle: (_id: number) => {},
    selectAll: () => {},
    exit: () => {},
    status: (_game: Game, _status: GameStatus) => {},
    focusAt: (_index: number, _game: Game) => {},
    help: () => {},
    search: () => {},
    filters: () => {},
    columnsOf: (): number => 1,
  });

  keyboard.current = {
    games: visibleGames,
    focus: focusIndex,
    selectMode,
    blocked,
    open: (game) => openGameDetail(game.id, navigate),
    favorite: (game) => void toggleFavorite(game),
    launch: (game) => void launch(game),
    toggle: (id) => {
      if (!selectMode) enterSelectMode();
      toggleSelected(id);
    },
    selectAll: selectAllVisible,
    exit: () => {
      if (selectMode) exitSelectMode();
      else clearFocus();
    },
    status: (game, status) => {
      if (selectMode && selectedVisibleIds.length > 0) void applyBatch({ status });
      else if (game.status !== status) void applyBatch({ status }, [game.id]);
    },
    focusAt: (index, game) => {
      setFocusedId(game.id);
      const mounted = rootRef.current?.querySelector<HTMLElement>(
        `[data-game-entry="${game.id}"]`,
      );
      if (mounted) {
        mounted.focus();
        return;
      }
      if (index >= renderCount) revealThrough(index);
      pendingKeyboardFocus.current = { scope: renderScope, gameId: game.id };
      retry.current.gameId = game.id;
      retry.current.deadline = performance.now() + 500;
      if (!retry.current.frame) {
        retry.current.frame = window.requestAnimationFrame(() => focusRetry.current());
      }
    },
    help: openKeyboardHelp,
    search: () => focusSearch?.(),
    filters: () => toggleFilters?.(),
    columnsOf,
  };

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const state = keyboard.current;
      if (state.blocked) return;
      // Escape already exits full screen at the app level; do not fight it.
      if (event.key === 'Escape' && document.fullscreenElement) return;
      const intent = libraryKeyIntent(event, { selectMode: state.selectMode });
      if (!intent) return;
      /**
       * `/` 与 `Shift+F` 是「去用工具栏」，不是「操作焦点所在的游戏」。
       *
       * 所以它们只拒绝输入框（在搜索框里打 `/` 应该照常输入斜杠），而焦点停在
       * 按钮或链接上也照样生效——用户常常刚从工具栏按完 Tab 就想切到搜索框。
       */
      if (intent.type === 'search' || intent.type === 'filters') {
        if (isTypingTarget(event.target)) return;
        event.preventDefault();
        if (intent.type === 'search') state.search();
        else state.filters();
        return;
      }
      if (!acceptsLibraryShortcut(event.target, intent.type !== 'open')) return;
      if (intent.type === 'selectAll') {
        event.preventDefault();
        state.selectAll();
        return;
      }
      if (intent.type === 'escape') {
        if (!state.selectMode && state.focus < 0) return;
        event.preventDefault();
        state.exit();
        return;
      }
      if (intent.type === 'help') {
        event.preventDefault();
        state.help();
        return;
      }
      const next = libraryNavigationIndex(intent, state.focus, state.games.length, state.columnsOf);
      if (next !== null) {
        const target = state.games[next];
        if (target) {
          event.preventDefault();
          state.focusAt(next, target);
        }
        return;
      }
      const game = state.games[state.focus];
      if (!game) return;
      event.preventDefault();
      if (intent.type === 'open') state.open(game);
      else if (intent.type === 'favorite') state.favorite(game);
      else if (intent.type === 'launch') state.launch(game);
      else if (intent.type === 'toggleSelect') state.toggle(game.id);
      else if (intent.type === 'status') state.status(game, intent.status);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useLayoutEffect(() => {
    const pending = pendingKeyboardFocus.current;
    if (!pending) return;
    if (pending.scope !== renderScope || keyboard.current.blocked) return;
    const element = rootRef.current?.querySelector<HTMLElement>(
      `[data-game-entry="${pending.gameId}"]`,
    );
    if (!element) return;
    pendingKeyboardFocus.current = null;
    if (retry.current.frame) {
      window.cancelAnimationFrame(retry.current.frame);
      retry.current.frame = 0;
    }
    element.focus();
  }, [renderScope, renderedGames, rootRef]);

  // 卸载时把还在跑的补焦帧停掉，否则回调会在已卸载的树里 querySelector。
  useEffect(() => () => {
    if (retry.current.frame) window.cancelAnimationFrame(retry.current.frame);
    retry.current.frame = 0;
  }, []);
}
