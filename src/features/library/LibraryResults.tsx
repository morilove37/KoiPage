import { useTranslate } from "@/lib/i18n";
import type { HTMLAttributes, KeyboardEvent, MouseEvent, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';

import { GameCard } from './GameCard';
import { GameRow } from './GameRow';
import { listColumns, listDensity } from './library-columns';
import type { ListDensity } from './library-columns';
import type { ViewMode } from './preferences';
import { computeWindow, estimateGridRowHeight, type WindowRange } from './virtual-window';
import type { Game, Tag } from '@/types/game';

import './library-drag.css';

export interface LibraryResultsProps {
  viewMode: ViewMode;
  gridRef: RefObject<HTMLDivElement>;
  games: Game[];
  /** gameId -> resolved tags, built once per render by the page. */
  tagsForGame: (gameId: number) => Tag[];
  selectMode: boolean;
  selectedIds: ReadonlySet<number>;
  focusedGameId: number | undefined;
  onToggleFavorite: (game: Game) => void;
  onToggleSelected: (gameId: number) => void;
  onFocusEntry: (gameId: number) => void;
  onOpenContextMenu: (game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  onTagClick: (tagId: number) => void;
  sortAreaProps?: HTMLAttributes<HTMLDivElement>;
  /** Game drag attributes for the folder page. */
  dragInteraction: (gameId: number) => HTMLAttributes<HTMLElement> | undefined;
  /** Remaining rows behind the reveal window; `null` hides the footer. */
  remaining: { rendered: number; total: number } | null;
  /**
   * 数据侧还有没翻到的页（`games_list_page` 游标）。
   *
   * 和 `remaining` 是两件事：`remaining` 是「已经在内存里但还没放行渲染」，
   * 这里是「还在数据库里没取回来」。库大到 500 部以上才会出现后者。
   */
  pages?: { loaded: number; total: number } | null;
  loadingMore?: boolean;
  revealSentinel: RefObject<HTMLDivElement>;
  onRevealMore: () => void;
  /** 非空时标题里的命中字符高亮；由页面传入当前搜索词。 */
  searchNeedle?: string;
}

/**
 * 低于这个条目数就不做虚拟化。
 *
 * 虚拟化本身要付出代价：每帧算区间、用 padding 占位、卡片高度只能估算，
 * 于是滚动条长度会和真实内容有轻微出入。几十张卡片一次性挂载完全撑得住，
 * 用不着为它们引入这份抖动。库超过这个规模才值得换 DOM 数量。
 */
const VIRTUALIZE_MIN_ITEMS = 40;

/** 视口外多渲染几行，快速滚动时不至于看到空白。 */
const VIRTUAL_OVERSCAN_ROWS = 2;

/** 卡片之间的行间距，与 grid 的 `gap-4` 保持一致，估算行高时要用。 */
const GRID_GAP_PX = 16;

/** 画廊式卡片底部信息区（含 p-2.5 内边距与边框）的估算高度。 */
const GRID_TEXT_BLOCK_HEIGHT = 100;

/**
 * 从网格往上找真正在滚动的祖先。
 *
 * 库页自身不是滚动容器：`App` 的 `<main>` 才是（`overflow-y-auto`）。
 * 写死某个选择器会在布局调整时失效，所以按「谁真的能滚」来判定。
 *
 * 判不出来时退回 `main`/`body` 而不是 null：筛选后只剩几十条时 `scrollHeight`
 * 可能刚好不大于 `clientHeight`，那一瞬间返回 null 会让调用方退到 `window`，
 * 而 `window` 在这里根本不滚（滚动发生在 `<main>` 里），`scrollTop` 恒为 0，
 * 区间就从第一行算起，卡片整片错位。
 */
function findScrollParent(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  let fallback: HTMLElement | null = null;
  while (node) {
    const style = window.getComputedStyle(node);
    const scrollable = /(auto|scroll|overlay)/.test(style.overflowY);
    if (scrollable) {
      if (node.scrollHeight > node.clientHeight) return node;
      fallback ??= node;
    }
    node = node.parentElement;
  }
  return fallback;
}

/**
 * 数出网格当前的列数。
 *
 * `grid-template-columns` 在 `auto-fill` 下会被浏览器解析成实际的像素轨道列表，
 * 所以数轨道个数就是列数。量不出来时退回 1（列表式排布，最保守）。
 */
function countGridColumns(element: HTMLElement): number {
  const template = window.getComputedStyle(element).gridTemplateColumns;
  if (!template || template === 'none') return 1;
  const tracks = template.split(' ').filter((track) => track.trim().length > 0);
  return Math.max(1, tracks.length);
}

/**
 * 网格虚拟化：只挂载可见区间的卡片，用上下 padding 撑住滚动条。
 *
 * 为什么不直接改数据量：数据分批已经由 `use-infinite-reveal` +
 * `render-window.ts` 负责（一次挂载 120 条），它解决的是「首屏不要等全库」；
 * 这里解决的是「滚动时 DOM 不要堆到几千个」。两者叠加，互不替代。
 */
function useVirtualGrid(
  gridRef: RefObject<HTMLDivElement>,
  total: number,
  enabled: boolean,
): WindowRange {
  const [range, setRange] = useState<WindowRange>(() => ({
    start: 0,
    end: total,
    topPadding: 0,
    bottomPadding: 0,
  }));
  // 测量函数与缓存布局放进 ref，滚动帧内只读几何位置、不触碰 getComputedStyle。
  const measureRef = useRef<() => void>(() => {});
  const layoutRef = useRef<{ container: HTMLElement | null; columns: number; width: number }>({
    container: null,
    columns: 1,
    width: 0,
  });

  const syncLayout = useCallback(() => {
    const grid = gridRef.current;
    if (!grid) return;
    layoutRef.current = {
      container: findScrollParent(grid),
      columns: countGridColumns(grid),
      width: grid.clientWidth,
    };
  }, [gridRef]);

  const measure = useCallback(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const { container, columns, width } = layoutRef.current;
    const scrollTop = container ? container.scrollTop : window.scrollY;
    const viewportHeight = container ? container.clientHeight : window.innerHeight;
    // 网格在文档中的偏移：先换算成同一个坐标系，再减出「相对网格顶部的滚动量」。
    const gridOffset =
      grid.getBoundingClientRect().top -
      (container ? container.getBoundingClientRect().top : 0) +
      scrollTop;
    const itemHeight = estimateGridRowHeight({
      containerWidth: width || grid.clientWidth,
      columns,
      gap: GRID_GAP_PX,
      textBlockHeight: GRID_TEXT_BLOCK_HEIGHT,
    });
    const next = computeWindow({
      scrollTop: scrollTop - gridOffset,
      viewportHeight,
      itemHeight,
      columns,
      total,
      overscan: VIRTUAL_OVERSCAN_ROWS,
      // 行高里含 gap，最后一行下面没有 gap；不告诉它的话底部会多出一截空白。
      rowGap: GRID_GAP_PX,
    });
    setRange((prev) =>
      prev.start === next.start &&
      prev.end === next.end &&
      prev.topPadding === next.topPadding &&
      prev.bottomPadding === next.bottomPadding
        ? prev
        : next,
    );
  }, [gridRef, total]);

  measureRef.current = measure;

  useEffect(() => {
    if (!enabled) {
      // 关掉虚拟化时恢复「全部渲染」，否则会留下上一轮的 padding。
      setRange({ start: 0, end: total, topPadding: 0, bottomPadding: 0 });
      return;
    }
    const grid = gridRef.current;
    if (!grid) return;

    syncLayout();
    const container = layoutRef.current.container;
    const target: HTMLElement | Window = container ?? window;

    // 滚动事件可能每帧触发多次，用 rAF 合并：一帧最多重算一次区间。
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measureRef.current();
      });
    };
    const onResize = () => {
      syncLayout();
      onScroll();
    };

    measureRef.current();
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });

    // 列数随容器宽度变化，宽度一变行高和每行条目数都变，必须重算。
    // 只观察宽度：padding 只改高度，观察高度会在 setRange 后自激。
    let lastWidth = grid.clientWidth;
    const observer = new ResizeObserver(() => {
      if (grid.clientWidth === lastWidth) return;
      lastWidth = grid.clientWidth;
      syncLayout();
      measureRef.current();
    });
    observer.observe(grid);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      observer.disconnect();
    };
  }, [enabled, gridRef, syncLayout, total]);

  return range;
}

/**
 * 按列表容器的**可用宽度**选档位。
 *
 * 用容器而不是窗口：侧栏能折叠、页面还有内边距，窗口宽度换算不出真正剩下多少。
 * 只观察宽度，避免在设置密度后因高度变化自激。首帧用 `clientWidth` 直接量，
 * 免得挂载瞬间先按窄栏画一次再跳。
 */
function useListDensity(ref: RefObject<HTMLDivElement>, enabled: boolean): ListDensity {
  const [density, setDensity] = useState<ListDensity>('wide');
  useEffect(() => {
    if (!enabled) return;
    const element = ref.current;
    if (!element) return;
    const apply = () => setDensity((current) => {
      const next = listDensity(element.clientWidth);
      return next === current ? current : next;
    });
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, ref]);
  return density;
}

export function LibraryResults({
  viewMode,
  gridRef,
  games,
  tagsForGame,
  selectMode,
  selectedIds,
  focusedGameId,
  onToggleFavorite,
  onToggleSelected,
  onFocusEntry,
  onOpenContextMenu,
  onTagClick,
  sortAreaProps,
  dragInteraction,
  remaining,
  pages = null,
  loadingMore = false,
  revealSentinel,
  onRevealMore,
  searchNeedle = '',
}: LibraryResultsProps) {
  const t = useTranslate();
  const virtualEnabled = viewMode === 'grid' && games.length >= VIRTUALIZE_MIN_ITEMS;
  const range = useVirtualGrid(gridRef, games.length, virtualEnabled);
  // 未启用虚拟化时 range 就是全量区间，两种模式共用同一段渲染代码。
  const visibleGames = games.slice(range.start, range.end);
  const listRef = useRef<HTMLDivElement>(null);
  const density = useListDensity(listRef, viewMode === 'list');
  const columns = listColumns(density, { selectMode });

  /**
   * 恰好一个卡片可 Tab 进入（roving tabindex）。
   *
   * 不能用页面传下来的 `focusedGameId` 直接判定：那个值可能是「这批里的第一个」，
   * 而虚拟化后第一批的第一张早被滚出窗口、根本没挂载——结果是整个网格里没有
   * 一个 `tabIndex=0` 的元素，键盘用户 Tab 不进来。所以这里退一步：目标不在当前
   * 挂载区间内时，把焦点落到区间里的第一张。
   */
  const focusTarget = visibleGames.some((game) => game.id === focusedGameId)
    ? focusedGameId
    : visibleGames[0]?.id;

  /**
   * 键盘把焦点移到窗口外的条目时，先把那一行滚进视野。
   *
   * 虚拟化之后「在数据里」不等于「在 DOM 里」：`useLibraryKeyboard` 按索引
   * 算出的目标卡片可能根本没挂载，`querySelector` 落空、焦点静默消失，
   * 而 `revealThrough` 只放行渲染窗口、不会改滚动位置，救不回来。这里反过来
   * 做——按索引估出那一行的位置把容器滚过去，区间一更新卡片就挂上了，
   * 键盘那边再重试聚焦。
   */
  const handledFocus = useRef<number | null>(null);
  useEffect(() => {
    if (!virtualEnabled || focusedGameId === undefined) return;
    if (handledFocus.current === focusedGameId) return;
    const grid = gridRef.current;
    if (!grid) return;
    if (grid.querySelector(`[data-game-entry="${focusedGameId}"]`)) {
      handledFocus.current = focusedGameId;
      return;
    }
    const index = games.findIndex((game) => game.id === focusedGameId);
    if (index < 0) return;
    const container = findScrollParent(grid);
    if (!container) return;
    const columns = countGridColumns(grid);
    const itemHeight = estimateGridRowHeight({
      containerWidth: grid.clientWidth,
      columns,
      gap: GRID_GAP_PX,
      textBlockHeight: GRID_TEXT_BLOCK_HEIGHT,
    });
    const gridOffset =
      grid.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop;
    const rowTop = gridOffset + Math.floor(index / columns) * itemHeight;
    const rowBottom = rowTop + itemHeight;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    // 行已经在视野里却没挂载，说明区间还没跟上（比如刚放行渲染）；交给
    // 下一次区间更新，别在这里无意义地滚一下。
    if (rowTop >= viewTop && rowBottom <= viewBottom) return;
    handledFocus.current = focusedGameId;
    container.scrollTop = Math.max(0, rowTop - container.clientHeight / 3);
  }, [focusedGameId, games, gridRef, virtualEnabled]);

  return (
    <>
      {viewMode === 'grid' ? (
        <div
          ref={gridRef}
          {...sortAreaProps}
          data-library-grid=""
          data-virtualized={virtualEnabled ? 'true' : undefined}
          data-library-sort-area={sortAreaProps ? 'grid' : undefined}
          className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4"
          // 用 padding 占位而不是插入空 div：网格的行高由 padding 直接撑开，
          // 不会多出参与 `gap` 计算的子元素，列宽也就不受影响。
          // 卡片高度是估算的，滚动条长度会有轻微出入——这比一次性挂载几千个
          // 卡片 DOM（每个都带封面图）划算得多。
          style={{ paddingTop: range.topPadding, paddingBottom: range.bottomPadding }}
        >
          {visibleGames.map((game, index) => (
            <div className="library-sort-slot" data-library-sort-slot={range.start + index} key={game.id}>
              <GameCard
                game={game}
                tags={tagsForGame(game.id)}
                onToggleFavorite={onToggleFavorite}
                selectable={selectMode}
                selected={selectedIds.has(game.id)}
                onToggleSelected={onToggleSelected}
                focused={game.id === focusTarget}
                onFocusEntry={onFocusEntry}
                onOpenContextMenu={onOpenContextMenu}
                onTagClick={onTagClick}
                dragInteraction={dragInteraction(game.id)}
                searchNeedle={searchNeedle}
              />
            </div>
          ))}
        </div>
      ) : (
        <div ref={listRef} className="rounded-lg border border-border bg-card">
          {/*
            表头和数据行共用 `listColumns()` 的列定义：宽度与对齐只写在
            `library-columns.ts` 一处，三档密度各渲染自己的列集，不会再出现
            「表头 24、单元格 20」这种对不齐。
          */}
          <div className="flex items-center gap-3 border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
            {columns.map((column) => (
              <span key={column.key} className={column.className}>{column.label}</span>
            ))}
          </div>
          {/* 列表模式不虚拟化：行高固定、单行 DOM 很轻，几百行的挂载成本远低于
              再套一层纵向虚拟化给「加载更多」按钮位置带来的复杂度。 */}
          <div {...sortAreaProps} data-library-sort-area={sortAreaProps ? 'list' : undefined} className="library-sort-rows">
            {games.map((game, index) => (
              <div className="library-sort-slot" data-library-sort-slot={index} key={game.id}>
                <GameRow
                  game={game}
                  tags={tagsForGame(game.id)}
                  onToggleFavorite={onToggleFavorite}
                  density={density}
                  selectable={selectMode}
                  selected={selectedIds.has(game.id)}
                  onToggleSelected={onToggleSelected}
                  focused={game.id === focusedGameId}
                  onFocusEntry={onFocusEntry}
                  onOpenContextMenu={onOpenContextMenu}
                  onTagClick={onTagClick}
                  dragInteraction={dragInteraction(game.id)}
                  searchNeedle={searchNeedle}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {remaining || pages ? (
        <div ref={revealSentinel} className="flex flex-col items-center gap-2 py-4">
          <Button variant="outline" onClick={onRevealMore} disabled={loadingMore}>
            {loadingMore
              ? t("libraryResults.loading")
              : remaining
                ? t("libraryResults.loadMoreShowingOf", { count: remaining.rendered, v1: remaining.total })
                : t("libraryResults.loadMoreLoadedOf", { count: pages?.loaded ?? 0, v1: pages?.total ?? 0 })}
          </Button>
          <p className="text-xs text-muted-foreground">
            {remaining
              ? t("libraryResults.searchFiltersAndSelectAllCover", { count: remaining.total })
              : t("libraryResults.searchFiltersAndSelectAllCover2")}
          </p>
        </div>
      ) : null}
    </>
  );
}
