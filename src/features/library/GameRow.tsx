import { useTranslate } from "@/lib/i18n";
import { useStatusLabel } from "@/features/i18n/status-label";
import { formatLocalDate } from "../../lib/date-format.ts";
import { memo, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { HTMLAttributes, KeyboardEvent, MouseEvent, MouseEvent as ReactMouseEvent } from 'react';

import { useGameInstallation } from "@/features/installation/store";
import { Badge } from "@/components/ui/badge";
import { CoverImage } from "@/components/ui/cover-image";
import { CoverCensorButton } from "@/features/covers/CoverControls";
import { cn } from "@/lib/utils";
import { formatRating } from "@/lib/rating";
import { openGameDetail, openGameDetailFromLink } from "@/lib/game-detail-transition";
import { formatPlayTime, isFavorite } from "@/types/game";
import type { Game, GameStatus, Tag } from "@/types/game";
import { isContextMenuKey } from './context-menu';
import type { ListColumn, ListColumnKey, ListDensity } from './library-columns';
import { listColumns } from './library-columns';
import { isHighlightedChip, orderTagChips } from './tag-chips';
import { Highlighted } from '@/features/search/Highlighted';

const STATUS_DOTS: Record<GameStatus, string> = {
  unplayed: "bg-slate-400",
  wishlist: "bg-pink-400",
  playing: "bg-sky-400",
  completed: "bg-emerald-400",
  on_hold: "bg-amber-400",
  dropped: "bg-rose-400",
};

export interface GameRowProps {
  game: Game;
  tags: Tag[];
  onToggleFavorite: (game: Game) => void;
  /**
   * 当前列表密度，决定这一行渲染哪些列。
   *
   * 表头由 `LibraryResults` 用同一份 `listColumns()` 生成，所以这里不能再写死
   * 宽度——加列、改档位时只改 `library-columns.ts` 一处。
   */
  density?: ListDensity;
  /** Memoized column definitions shared from `LibraryResults`. */
  columns?: readonly ListColumn[];
  /** When true, a selection checkbox replaces the row's navigation. */
  selectable?: boolean;
  selected?: boolean;
  /** `shiftKey` 为 true 时从上次锚点连选到当前行（D4）。 */
  onToggleSelected?: (gameId: number, shiftKey?: boolean) => void;
  /** Roving keyboard focus: exactly one row in the list is tabbable. */
  focused?: boolean;
  onFocusEntry?: (gameId: number) => void;
  /** @deprecated D2 起拖动监听由结果区容器统一委托；保留以兼容外部调用。 */
  dragInteraction?: HTMLAttributes<HTMLElement>;
  /** 文件夹/待玩拖放是否可用（只控制 cursor 提示，不产生回调）。 */
  dragEnabled?: boolean;
  onOpenContextMenu?: (game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  /** Filter the library by this tag; same contract as `GameCard.onTagClick`. */
  onTagClick?: (tagId: number) => void;
  /** Tags a search matched: theme-coloured and moved ahead of the other chips. */
  highlightTagIds?: readonly number[];
  /** 当前搜索词。非空时标题里命中的字符会被标出来。 */
  searchNeedle?: string;
  /** 双击行时直接启动游戏；未传时保持单击直接进入详情。 */
  onLaunchGame?: (game: Game) => void;
}

/** Formats an ISO8601 timestamp for the "last played" column. */
function formatLastPlayed(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatLocalDate(date, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/** 缺失值统一显示成这个破折号，评分 / 开发商 / 日期三处一致。 */
const MISSING = "—";

/** 取某一列的宽度类，找不到就退回空串（表头与行都走这里，不会各写一份）。 */
function columnClass(columns: readonly ListColumn[], key: ListColumnKey): string {
  return columns.find((column) => column.key === key)?.className ?? '';
}

/**
 * One row of the list view.
 *
 * 列由 `listColumns()` 决定，三档密度的差别都在「次要信息行」里：宽栏把开发商、
 * 评分、时长、最近游玩摊成独立列；中等与窄栏把它们收进标题下方，行末操作则
 * 交给已有的右键菜单（`onOpenContextMenu`），不另造一套动作定义。
 */
export const GameRow = memo(function GameRow({
  game,
  tags,
  onToggleFavorite,
  density = 'wide',
  columns: passedColumns,
  selectable = false,
  selected = false,
  onToggleSelected,
  focused = false,
  onFocusEntry,
  dragInteraction,
  dragEnabled = false,
  onOpenContextMenu,
  onTagClick,
  highlightTagIds,
  searchNeedle = "",
  onLaunchGame,
}: GameRowProps) {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  const favorite = isFavorite(game);
  const [starPop, setStarPop] = useState(false);
  const starPopTimer = useRef<number | null>(null);
  const clickTimer = useRef<number | null>(null);
  const cancelPendingClick = () => {
    if (clickTimer.current !== null) {
      window.clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
  };
  useEffect(() => () => {
    if (starPopTimer.current !== null) window.clearTimeout(starPopTimer.current);
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current);
  }, []);
  const { archived } = useGameInstallation(game.id);
  const navigate = useNavigate();
  const select = (shiftKey = false) => onToggleSelected?.(game.id, shiftKey);
  const columns = passedColumns ?? listColumns(density, { selectMode: selectable, t });
  const canDrag = dragEnabled || Boolean(dragInteraction);
  const stacked = density !== 'wide';
  /**
   * 这一档密度里有没有某一列。
   *
   * 表头和行都由 `listColumns()` 决定列，行里不能再自己判断「中等要不要显示评分」：
   * 之前中等档把评分/时长折进次要信息，可表头仍然给它们留了列，结果表头与行的
   * 单元格错位。现在行只渲染存在的列，次要信息行只补没被折叠的字段。
   */
  const hasColumn = (key: ListColumnKey) => columns.some((column) => column.key === key);

  /**
   * 整行可点，和网格卡片一致。
   *
   * 原来只有标题是 `<Link>`，行里大片空白点了没反应，用户会当成「详情打不开」。
   * 行内的按钮（收藏、打码、标签筛选、更多操作）和标题链接会先消费掉自己的点击；
   * 拖动结束时 `dragInteraction.onClickCapture` 已经 preventDefault + stopPropagation，
   * 所以拖完松手也不会误进详情。
   */
  const scheduleOpenDetail = () => {
    cancelPendingClick();
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      openGameDetail(game.id, navigate);
    }, 210);
  };
  const openFromRow = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (selectable || event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as Element).closest("a,button,input,select,textarea")) return;
    if (!onLaunchGame) {
      openGameDetail(game.id, navigate);
      return;
    }
    if (event.detail >= 2) {
      cancelPendingClick();
      return;
    }
    scheduleOpenDetail();
  };
  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (selectable || !onLaunchGame || event.defaultPrevented) return;
    if ((event.target as Element).closest("button,input,select,textarea")) return;
    event.preventDefault();
    cancelPendingClick();
    onLaunchGame(game);
  };

  const titleBlock = (
    <div className={cn("min-w-0 overflow-hidden", columnClass(columns, 'title'))}>
      <div className="flex min-w-0 items-center gap-2">
        <Link
          to={selectable ? "#" : `/library/${game.id}`}
          onClick={(event) => {
            if (!selectable) {
              if (!onLaunchGame) {
                openGameDetailFromLink(event, game.id, navigate);
                return;
              }
              if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                if (event.detail === 0) {
                  cancelPendingClick();
                  openGameDetail(game.id, navigate);
                  return;
                }
                if (event.detail >= 2) {
                  cancelPendingClick();
                  return;
                }
                scheduleOpenDetail();
              }
              return;
            }
            // Selecting must never navigate away mid-selection.
            event.preventDefault();
            select();
          }}
          className={cn(
            "font-medium hover:text-primary hover:underline",
            stacked ? "line-clamp-2 break-words" : "line-clamp-1",
          )}
          title={game.title}
        >
          <Highlighted text={game.title} needle={searchNeedle} />
        </Link>
        {archived ? <Badge variant="secondary" className="shrink-0">{t("detailHeader.uninstalled")}</Badge> : null}
      </div>
      {stacked ? (
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {/* 只补「这一档没有独立列」的字段，否则同一份数据会在表头下出现两次。 */}
          {!hasColumn('developer') ? (
            <span className="max-w-40 truncate" title={game.developer ?? undefined}>
              {game.developer?.trim() || MISSING}
            </span>
          ) : null}
          {!hasColumn('rating') ? (
            <>
              {!hasColumn('developer') ? <span aria-hidden="true">·</span> : null}
              <span className="tabular-nums">{t("relations.rating")} {formatRating(game.rating)}</span>
            </>
          ) : null}
          {!hasColumn('playTime') ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatPlayTime(game.playTimeSeconds)}</span>
            </>
          ) : null}
          {!hasColumn('lastPlayed') ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums" title={t("detailSummary.lastPlayed")}>{formatLastPlayed(game.lastPlayedAt)}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {tags.length > 0 ? (
        <div className="mt-0.5 flex flex-nowrap gap-1 overflow-hidden" title={tags.map(tag => tag.name).join('、')}>
          {orderTagChips(tags, highlightTagIds, stacked ? 2 : 4).visible.map((tag) => {
            const highlighted = isHighlightedChip(tag, highlightTagIds);
            const chip = (
              <Badge
                color={highlighted ? null : tag.color}
                variant={highlighted ? "default" : "outline"}
                className="max-w-36 shrink-0 truncate whitespace-nowrap"
              >
                {tag.name}
              </Badge>
            );
            if (!onTagClick) return <span key={tag.id}>{chip}</span>;
            return (
              <button
                key={tag.id}
                type="button"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onTagClick(tag.id);
                }}
                title={t("gameCard.filterByTag", { count: tag.name })}
                className="shrink-0 cursor-pointer rounded-full transition-[filter] duration-120 hover:brightness-110"
              >
                {chip}
              </button>
            );
          })}
        </div>
      ) : game.originalTitle ? (
        <p className="line-clamp-1 text-xs text-muted-foreground">
          {game.originalTitle}
        </p>
      ) : null}
    </div>
  );

  return (
    <div
      data-game-entry={game.id}
      data-list-density={density}
      {...dragInteraction}
      data-game-context-trigger={onOpenContextMenu ? '' : undefined}
      tabIndex={focused ? 0 : -1}
      onFocus={() => onFocusEntry?.(game.id)}
      onPointerDown={event => {
        if (event.button !== 0) cancelPendingClick();
        dragInteraction?.onPointerDown?.(event);
      }}
      onContextMenu={event => { cancelPendingClick(); onOpenContextMenu?.(game, event); }}
      onKeyDown={event => { if (isContextMenuKey(event)) onOpenContextMenu?.(game, event); }}
      onClick={openFromRow}
      onDoubleClick={handleDoubleClick}
      className={cn(
        "flex items-start gap-3 border-b border-border px-3 py-2 text-sm outline-none transition-colors last:border-b-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/70",
        stacked ? "items-center" : "items-center",
        selected ? "bg-primary/10" : "hover:bg-accent/50",
      canDrag && !selectable && "cursor-grab active:cursor-grabbing",
      )}
    >
      {selectable ? (
        <button
          type="button"
          onClick={(event) => select(event.shiftKey)}
          role="checkbox"
          aria-checked={selected}
          aria-label={t("gameCard.select", { count: game.title })}
          className={cn(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold",
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-background",
          )}
        >
          {selected ? "✓" : ""}
        </button>
      ) : null}

      <div data-game-cover className={cn("h-10 w-8 shrink-0 overflow-hidden rounded bg-muted", columnClass(columns, 'cover'))}>
        <CoverImage
          gameId={game.id}
          path={game.coverPath}
          thumbnail
          alt=""
          fallbackText=""
          className="h-full w-full object-cover"
        />
      </div>

      {titleBlock}

      {/*
        单元格顺序与 `listColumns()` 完全一致：表头按列定义渲染，行也按列定义渲染，
        中等档少了哪列两边就一起少，不会再出现表头有「评分」而行里没有的情况。
      */}
      {hasColumn('developer') ? (
        <span className={cn("truncate text-xs text-muted-foreground", columnClass(columns, 'developer'))} title={game.developer ?? undefined}>
          {game.developer?.trim() || MISSING}
        </span>
      ) : null}

      {hasColumn('status') ? (
        <span className={columnClass(columns, 'status')}>
          <Badge variant="status" className="gap-1.5">
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOTS[game.status])} />
            {statusLabel(game.status)}
          </Badge>
        </span>
      ) : null}

      {hasColumn('rating') ? (
        <span className={cn("inline-flex items-center gap-1 tabular-nums text-xs", columnClass(columns, 'rating'))}>
          {game.rating !== null ? <span aria-hidden="true" className="text-amber-400">★</span> : null}
          {formatRating(game.rating)}
        </span>
      ) : null}

      {hasColumn('playTime') ? (
        <span className={cn("tabular-nums text-xs text-muted-foreground", columnClass(columns, 'playTime'))}>
          {formatPlayTime(game.playTimeSeconds)}
        </span>
      ) : null}

      {hasColumn('lastPlayed') ? (
        <span className={cn("tabular-nums text-xs text-muted-foreground", columnClass(columns, 'lastPlayed'))}>
          {formatLastPlayed(game.lastPlayedAt)}
        </span>
      ) : null}

      {hasColumn('censor') && !selectable ? (
        <CoverCensorButton gameId={game.id} title={game.title} className={cn("text-center", columnClass(columns, 'censor'))} />
      ) : null}

      <button
        type="button"
        title={favorite ? t("gameCard.removeFromFavorites") : t("gameCard.addToFavorites")}
        aria-label={favorite ? t("gameCard.removeFromFavorites2", { count: game.title }) : t("gameCard.addToFavorites2", { count: game.title })}
        aria-pressed={favorite}
        onClick={() => {
          if (starPopTimer.current !== null) window.clearTimeout(starPopTimer.current);
          setStarPop(true);
          starPopTimer.current = window.setTimeout(() => {
            starPopTimer.current = null;
            setStarPop(false);
          }, 420);
          onToggleFavorite(game);
        }}
        className={cn(
          "game-card-star rounded px-1 text-center text-sm transition-[color,background-color,transform] duration-200 hover:bg-accent",
          starPop && "game-card-star-pop",
          columnClass(columns, 'favorite'),
          favorite ? "text-amber-500" : "text-muted-foreground hover:text-amber-500",
        )}
      >
        {favorite ? "★" : "☆"}
      </button>

      {/*
        低频操作不占常驻宽度：按钮只是把点击转交给已有的右键菜单，
        动作表（启动 / 详情 / 路径 / 待玩 / 收藏 / 状态 / 资料 / 备份）仍然
        由 `gameContextActions()` 唯一维护。
      */}
      {stacked && !selectable && onOpenContextMenu ? (
        <button
          type="button"
          title={t("detailHeader.moreActions")}
          aria-label={t("gameRow.moreActionsFor", { count: game.title })}
          aria-haspopup="menu"
          data-game-context-trigger
          onClick={(event) => onOpenContextMenu(game, event)}
          className={cn(
            "rounded text-center text-base leading-none text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
            columnClass(columns, 'actions'),
          )}
        >
          <span aria-hidden="true">···</span>
        </button>
      ) : null}
    </div>
  );
});

export default GameRow;
