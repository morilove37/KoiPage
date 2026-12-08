import { Link, useNavigate } from "react-router-dom";
import type { HTMLAttributes, KeyboardEvent, MouseEvent } from 'react';

import { useGameInstallation } from "@/features/installation/store";
import { Badge } from "@/components/ui/badge";
import { CoverImage } from "@/components/ui/cover-image";
import { CoverCensorButton } from "@/features/covers/CoverControls";
import { cn } from "@/lib/utils";
import { formatRating } from "@/lib/rating";
import { openGameWithTransition } from "@/lib/game-opening";
import { GAME_STATUS_LABELS, formatPlayTime, isFavorite } from "@/types/game";
import type { Game, Tag } from "@/types/game";
import { isContextMenuKey } from './context-menu';
import { isHighlightedChip, orderTagChips } from './tag-chips';
import { Highlighted } from '@/features/search/Highlighted';

export interface GameRowProps {
  game: Game;
  tags: Tag[];
  onToggleFavorite: (game: Game) => void;
  /** When true, a selection checkbox replaces the row's navigation. */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelected?: (gameId: number) => void;
  /** Roving keyboard focus: exactly one row in the list is tabbable. */
  focused?: boolean;
  onFocusEntry?: () => void;
  dragInteraction?:HTMLAttributes<HTMLElement>;
  onOpenContextMenu?: (game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  /** Filter the library by this tag; same contract as `GameCard.onTagClick`. */
  onTagClick?: (tagId: number) => void;
  /** Tags a search matched: theme-coloured and moved ahead of the other chips. */
  highlightTagIds?: readonly number[];
  /** 当前搜索词。非空时标题里命中的字符会被标出来。 */
  searchNeedle?: string;
}

/** Formats an ISO8601 timestamp for the "last played" column. */
function formatLastPlayed(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/** One row of the list-view table. Column widths mirror the header in LibraryPage. */
export function GameRow({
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
  searchNeedle = "",
}: GameRowProps) {
  const favorite = isFavorite(game);
  const { archived } = useGameInstallation(game.id);
  const navigate = useNavigate();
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
        "flex items-center gap-3 border-b border-border px-3 py-2 text-sm outline-none transition-colors last:border-b-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/70",
        selected ? "bg-primary/10" : "hover:bg-accent/50",
      )}
    >
      {selectable ? (
        <button
          type="button"
          onClick={select}
          role="checkbox"
          aria-checked={selected}
          aria-label={`选择「${game.title}」`}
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

      <div data-game-cover className="h-10 w-8 shrink-0 overflow-hidden rounded bg-muted">
        <CoverImage
          gameId={game.id}
          path={game.coverPath}
          thumbnail
          alt=""
          fallbackText=""
          className="h-full w-full object-cover"
        />
      </div>

      <div className="min-w-[220px] flex-1 overflow-hidden">
        <Link
          to={selectable ? "#" : `/library/${game.id}`}
          onClick={(event) => {
            if (!selectable) {
              openGameWithTransition(event, game.id, () => navigate(`/library/${game.id}`));
              return;
            }
            // Selecting must never navigate away mid-selection.
            event.preventDefault();
            select();
          }}
          className="line-clamp-1 font-medium hover:text-primary hover:underline"
          title={game.title}
        >
          <Highlighted text={game.title} needle={searchNeedle} />
        </Link>
        {archived ? <Badge variant="secondary" className="mt-1">已卸载 / 已归档</Badge> : null}
        {tags.length > 0 ? (
          <div className="mt-0.5 flex flex-nowrap gap-1 overflow-hidden" title={tags.map(tag => tag.name).join('、')}>
            {orderTagChips(tags, highlightTagIds, 4).visible.map((tag) => {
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
                  title={`按标签筛选：${tag.name}`}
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

      <span className="w-32 shrink-0 truncate text-xs text-muted-foreground" title={game.developer ?? undefined}>
        {game.developer ?? "—"}
      </span>

      <span className="w-24 shrink-0">
        <Badge variant="status">{GAME_STATUS_LABELS[game.status]}</Badge>
      </span>

      <span className="w-14 shrink-0 text-right text-xs">
        {formatRating(game.rating)}
      </span>

      <span className="w-24 shrink-0 text-right text-xs text-muted-foreground">
        {formatPlayTime(game.playTimeSeconds)}
      </span>

      <span className="w-28 shrink-0 text-right text-xs text-muted-foreground">
        {formatLastPlayed(game.lastPlayedAt)}
      </span>

      {!selectable ? <CoverCensorButton gameId={game.id} title={game.title} className="w-20 shrink-0 text-center" /> : null}

      <button
        type="button"
        title={favorite ? "取消收藏" : "加入收藏"}
        aria-pressed={favorite}
        onClick={() => onToggleFavorite(game)}
        className={cn(
          "w-8 shrink-0 rounded px-1 text-center text-sm transition-colors hover:bg-accent",
          favorite ? "text-amber-500" : "text-muted-foreground hover:text-amber-500",
        )}
      >
        {favorite ? "★" : "☆"}
      </button>
    </div>
  );
}

export default GameRow;
