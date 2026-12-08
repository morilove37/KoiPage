import { Link, useNavigate } from "react-router-dom";
import type { HTMLAttributes, KeyboardEvent, MouseEvent } from 'react';

import { useGameInstallation } from "@/features/installation/store";
import { Badge } from "@/components/ui/badge";
import { CoverImage } from "@/components/ui/cover-image";
import { CoverCensorButton } from "@/features/covers/CoverControls";
import { useGameCover } from "@/features/covers/store";
import { effectiveCoverCrop } from "@/features/covers/model";
import { cn } from "@/lib/utils";
import { formatRating } from "@/lib/rating";
import { openGameWithTransition } from "@/lib/game-opening";
import { GAME_STATUS_LABELS, isFavorite } from "@/types/game";
import type { Game, GameStatus, Tag } from "@/types/game";
import { isContextMenuKey } from './context-menu';
import { isHighlightedChip, orderTagChips } from './tag-chips';
import { Highlighted } from '@/features/search/Highlighted';

const STATUS_DOTS: Record<GameStatus, string> = {
  unplayed: "bg-slate-200",
  wishlist: "bg-pink-300",
  playing: "bg-sky-300",
  completed: "bg-emerald-300",
  on_hold: "bg-amber-300",
  dropped: "bg-rose-300",
};

export interface GameCardProps {
  game: Game;
  tags: Tag[];
  onToggleFavorite: (game: Game) => void;
  /** When true, a selection checkbox is shown and the link is disabled. */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelected?: (gameId: number) => void;
  /** Roving keyboard focus: exactly one card in the grid is tabbable. */
  focused?: boolean;
  onFocusEntry?: () => void;
  dragInteraction?:HTMLAttributes<HTMLElement>;
  onOpenContextMenu?: (game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  /**
   * Filter the library by this tag. Chips are already rendered, so making them
   * clickable turns "I see 纯爱 on this card" into a one-click filter instead of
   * a trip to the toolbar dropdown.
   */
  onTagClick?: (tagId: number) => void;
  /**
   * Tags a search matched. They are painted in the theme colour and move ahead
   * of the card's other chips, so a 3-chip slice never hides what was searched.
   */
  highlightTagIds?: readonly number[];
  /** 正在被拖动：整张卡片降透明度，让"我抓的是它"一眼可见。 */
  dragging?: boolean;
  /** 拖动正经过这里：画一条插入提示线。 */
  dropTarget?: boolean;
  /** 当前搜索词。非空时标题里命中的字符会被标出来，用户一眼能看到为什么这作被搜到。 */
  searchNeedle?: string;
}

/** Grid tile: cover, title, status/rating, tag chips, favourite toggle. */
export function GameCard({
  game,
  tags,
  onToggleFavorite,
  selectable = false,
  selected = false,
  onToggleSelected,
  focused = false,
  onFocusEntry,
  dragInteraction,
  onOpenContextMenu,
  onTagClick,
  highlightTagIds,
  dragging = false,
  dropTarget = false,
  searchNeedle = "",
}: GameCardProps) {
  const favorite = isFavorite(game);
  const { archived } = useGameInstallation(game.id);
  const { preferences: coverPreferences } = useGameCover(game.id);
  const navigate = useNavigate();
  /** Three visible chips; matched tags take the slots first. */
  const chipLayout = orderTagChips(tags, highlightTagIds, 3);

  /**
   * In select mode the card must not navigate. `Link` would swallow the click
   * before the checkbox could be reached, so the whole tile becomes a button
   * that toggles selection instead.
   */
  const select = () => onToggleSelected?.(game.id);

  return (
    <div
      data-game-entry={game.id}
      {...dragInteraction}
      data-game-context-trigger={onOpenContextMenu ? '' : undefined}
      tabIndex={focused ? 0 : -1}
      onFocus={onFocusEntry}
      onContextMenu={event => onOpenContextMenu?.(game, event)}
      onKeyDown={event => { if (isContextMenuKey(event)) onOpenContextMenu?.(game, event); }}
      className={cn(
        "lift group relative flex flex-col overflow-hidden rounded-lg border bg-card outline-none focus-visible:ring-2 focus-visible:ring-primary/70",
        selected
          ? "border-primary ring-2 ring-primary/60"
          : "border-border hover:border-primary/60",
        // While dragging, the source tile dims and the tile under the cursor
        // gets a left accent bar: at 180px wide a border alone is too subtle.
        dragging && "opacity-40",
        dropTarget && "border-primary shadow-[inset_3px_0_0_0_hsl(var(--primary))]",
      )}
    >
      {selectable ? (
        <button
          type="button"
          onClick={select}
          role="checkbox"
          aria-checked={selected}
          aria-label={`选择「${game.title}」`}
          className="absolute left-1.5 top-1.5 z-20 flex h-5 w-5 items-center justify-center rounded border border-white/70 bg-black/60 text-[11px] font-bold text-white shadow backdrop-blur"
        >
          {selected ? "✓" : ""}
        </button>
      ) : null}

      <Link
        to={selectable ? "#" : `/library/${game.id}`}
        onClick={(event) => {
          if (!selectable) {
            openGameWithTransition(event, game.id, () => navigate(`/library/${game.id}`));
            return;
          }
          // Intercept navigation entirely while selecting.
          event.preventDefault();
          select();
        }}
        className="flex flex-1 flex-col"
      >
        <div className="relative aspect-[3/4] w-full overflow-hidden bg-muted">
          <div data-game-cover className="absolute inset-0 overflow-hidden">
          <CoverImage
            gameId={game.id}
            path={game.coverPath}
            thumbnail
            crop={effectiveCoverCrop(game.coverPath, coverPreferences)}
            alt={game.title}
            className="h-full w-full object-cover motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:scale-[1.025]"
          />
          </div>

          <div className={cn("pointer-events-none absolute top-1.5 flex max-w-[calc(100%-4rem)] flex-col items-start gap-1", selectable ? "left-8" : "left-1.5")}>
            <Badge variant="cover" className="gap-1.5 px-2 py-1 leading-none">
              <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOTS[game.status])} />
              {GAME_STATUS_LABELS[game.status]}
            </Badge>
            {archived ? <Badge variant="cover" className="max-w-full px-2 py-1 leading-none"><span className="truncate">已卸载 / 已归档</span></Badge> : null}
          </div>

          {game.rating !== null ? (
            <Badge variant="cover" className="absolute right-1.5 top-1.5 px-2 py-1 font-semibold tabular-nums leading-none">
              {formatRating(game.rating)}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-1 flex-col gap-1.5 p-2.5">
          <p
            className="line-clamp-2 text-sm font-medium leading-snug"
            title={game.title}
          >
            <Highlighted text={game.title} needle={searchNeedle} />
          </p>
          {game.originalTitle ? (
            <p className="line-clamp-1 text-xs text-muted-foreground" title={game.originalTitle}>
              <Highlighted text={game.originalTitle} needle={searchNeedle} />
            </p>
          ) : null}
          <p className="mt-auto line-clamp-1 text-xs text-muted-foreground">
            {game.developer ?? "未知开发商"}
            {game.releaseDate ? ` · ${game.releaseDate}` : ""}
          </p>

          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {chipLayout.visible.map((tag) => {
                const highlighted = isHighlightedChip(tag, highlightTagIds);
                const chip = (
                  <Badge
                    color={highlighted ? null : tag.color}
                    variant={highlighted ? "default" : "outline"}
                  >
                    {tag.name}
                  </Badge>
                );
                if (!onTagClick) return <span key={tag.id}>{chip}</span>;
                return (
                  <button
                    key={tag.id}
                    type="button"
                    // The chip lives inside the card's Link: claim the event so
                    // filtering does not also open the detail page.
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onTagClick(tag.id);
                    }}
                    title={`按标签筛选：${tag.name}`}
                    className="cursor-pointer rounded-full transition-[filter] duration-120 hover:brightness-110"
                  >
                    {chip}
                  </button>
                );
              })}
              {chipLayout.hidden > 0 ? (
                <span className="text-xs text-muted-foreground">+{chipLayout.hidden}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </Link>

      {!selectable ? <CoverCensorButton gameId={game.id} title={game.title} className="absolute right-2 top-10 z-20 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100" /> : null}

      <button
        type="button"
        title={favorite ? "取消收藏" : "加入收藏"}
        aria-pressed={favorite}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggleFavorite(game);
        }}
        className={cn(
          "absolute bottom-2.5 right-2.5 rounded-md px-1.5 py-0.5 text-sm transition-colors",
          favorite
            ? "text-amber-500 hover:bg-accent"
            : "text-muted-foreground opacity-0 hover:bg-accent hover:text-amber-500 group-hover:opacity-100",
        )}
      >
        {favorite ? "★" : "☆"}
      </button>
    </div>
  );
}

export default GameCard;
