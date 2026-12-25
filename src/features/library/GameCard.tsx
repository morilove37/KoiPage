import { useTranslate } from "@/lib/i18n";
import { useStatusLabel } from "@/features/i18n/status-label";
import { memo, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { HTMLAttributes, KeyboardEvent, MouseEvent } from "react";

import { useGameInstallation } from "@/features/installation/store";
import { Badge } from "@/components/ui/badge";
import { CoverImage } from "@/components/ui/cover-image";
import { CoverCensorButton } from "@/features/covers/CoverControls";
import { useGameCover } from "@/features/covers/store";
import { effectiveCoverCrop } from "@/features/covers/model";
import { cn } from "@/lib/utils";
import { formatRating } from "@/lib/rating";
import { openGameDetail, openGameDetailFromLink } from "@/lib/game-detail-transition";
import { isFavorite } from "@/types/game";
import type { Game, GameStatus, Tag } from "@/types/game";
import { isContextMenuKey } from "./context-menu";
import { isHighlightedChip, orderTagChips } from "./tag-chips";
import { Highlighted } from "@/features/search/Highlighted";

const STATUS_DOTS: Record<GameStatus, string> = {
  unplayed: "bg-slate-300",
  wishlist: "bg-pink-400",
  playing: "bg-sky-400",
  completed: "bg-emerald-400",
  on_hold: "bg-amber-400",
  dropped: "bg-rose-400",
};

/** Delicate bottom accent hairline of the cover: status at a glance without muddying the artwork. */
const STATUS_BARS: Record<GameStatus, string> = {
  unplayed: "bg-slate-400/60",
  wishlist: "bg-pink-400/90",
  playing: "bg-sky-400/90",
  completed: "bg-emerald-400/90",
  on_hold: "bg-amber-400/90",
  dropped: "bg-rose-400/90",
};

export interface GameCardProps {
  game: Game;
  tags: Tag[];
  onToggleFavorite: (game: Game) => void;
  /** When true, a selection checkbox is shown and the link is disabled. */
  selectable?: boolean;
  selected?: boolean;
  /** `shiftKey` 为 true 时从上次锚点连选到当前卡片（D4）。 */
  onToggleSelected?: (gameId: number, shiftKey?: boolean) => void;
  /** Roving keyboard focus: exactly one card in the grid is tabbable. */
  focused?: boolean;
  onFocusEntry?: (gameId: number) => void;
  /** @deprecated D2 起拖动监听由结果区容器统一委托；保留以兼容外部调用。 */
  dragInteraction?: HTMLAttributes<HTMLElement>;
  /** 文件夹/待玩拖放是否可用（只控制 cursor 提示，不产生回调）。 */
  dragEnabled?: boolean;
  onOpenContextMenu?: (game: Game, event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => void;
  /**
   * Filter the library by this tag. Chips are already rendered, so making them
   * clickable turns "I see 纯爱 on this card" into a one-click filter instead of
   * a trip to the toolbar dropdown.
   */
  onTagClick?: (tagId: number) => void;
  /**
   * Tags a search matched. They are painted in the theme colour and move ahead
   * of the card's other chips, so a small slice never hides what was searched.
   */
  highlightTagIds?: readonly number[];
  /** 当前搜索词。非空时标题里命中的字符会被标出来，用户一眼能看到为什么这作被搜到。 */
  searchNeedle?: string;
  /** 双击卡片时直接启动游戏；未传时保持单击直接进入详情。 */
  onLaunchGame?: (game: Game) => void;
}

/** Gallery grid tile: unobstructed 3:4 artwork frame + clean editorial metadata footer. */
export const GameCard = memo(function GameCard({
  game,
  tags,
  onToggleFavorite,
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
}: GameCardProps) {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  const favorite = isFavorite(game);
  // Plays the star pop only right after the user toggles it, not on every mount.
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
  const { preferences: coverPreferences } = useGameCover(game.id);
  const navigate = useNavigate();
  /** Up to two visible chips on the clean single-row footer; matched tags take slots first. */
  const chipLayout = orderTagChips(tags, highlightTagIds, 2);

  /**
   * In select mode the card must not navigate. `Link` would swallow the click
   * before the checkbox could be reached, so the whole tile becomes a button
   * that toggles selection instead.
   */
  const select = (shiftKey = false) => onToggleSelected?.(game.id, shiftKey);
  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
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
        cancelPendingClick();
        clickTimer.current = window.setTimeout(() => {
          clickTimer.current = null;
          openGameDetail(game.id, navigate);
        }, 210);
      }
      return;
    }
    event.preventDefault();
    select(event.shiftKey);
  };
  const handleDoubleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (selectable || !onLaunchGame || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    cancelPendingClick();
    onLaunchGame(game);
  };

  return (
    <div
      data-game-entry={game.id}
      {...dragInteraction}
      data-game-context-trigger={onOpenContextMenu ? "" : undefined}
      tabIndex={focused ? 0 : -1}
      onFocus={() => onFocusEntry?.(game.id)}
      onPointerDown={(event) => {
        if (event.button !== 0) cancelPendingClick();
        dragInteraction?.onPointerDown?.(event);
      }}
      onContextMenu={(event) => {
        cancelPendingClick();
        onOpenContextMenu?.(game, event);
      }}
      onKeyDown={(event) => {
        if (isContextMenuKey(event)) onOpenContextMenu?.(game, event);
      }}
      className={cn(
        "game-card group relative flex h-full flex-col overflow-hidden rounded-xl border outline-none focus-visible:ring-2 focus-visible:ring-primary/70",
        selected
          ? "border-primary ring-2 ring-primary/60"
          : "border-border hover:border-primary/55",
        // 文件夹视图允许把卡片拖入文件夹。
        (dragEnabled || Boolean(dragInteraction)) && !selectable && "cursor-grab active:cursor-grabbing",
      )}
    >
      {/* Clean unobstructed 3:4 artwork frame */}
      <div className="relative aspect-[3/4] w-full shrink-0 overflow-hidden bg-muted/60">
        <div data-game-cover className="absolute inset-0 overflow-hidden">
          <CoverImage
            gameId={game.id}
            path={game.coverPath}
            thumbnail
            crop={effectiveCoverCrop(game.coverPath, coverPreferences)}
            alt={game.title}
            className="h-full w-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-smooth motion-safe:group-hover:scale-[1.03]"
          />
        </div>

        {/* Whole-frame link sits under corner controls (z-10+) but over the artwork. */}
        <Link
          to={selectable ? "#" : `/library/${game.id}`}
          draggable={false}
          aria-label={game.title}
          onClick={handleLinkClick}
          onDoubleClick={handleDoubleClick}
          className="absolute inset-0 z-[1] outline-none"
        />

        <span
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-[2px] opacity-85", STATUS_BARS[game.status])}
        />

        {selectable ? (
          <button
            type="button"
            onClick={(event) => select(event.shiftKey)}
            role="checkbox"
            aria-checked={selected}
            aria-label={t("gameCard.select", { count: game.title })}
            className="absolute left-2 top-2 z-20 flex h-5 w-5 items-center justify-center rounded border border-white/75 bg-zinc-950/75 text-[11px] font-bold text-white shadow"
          >
            {selected ? "✓" : ""}
          </button>
        ) : null}

        <div
          className={cn(
            "pointer-events-none absolute top-2 z-[3] flex max-w-[calc(100%-4.5rem)] flex-col items-start gap-1",
            selectable ? "left-9" : "left-2",
          )}
        >
          <Badge variant="cover" className="gap-1 rounded-md px-1.5 py-[3px] text-[10px] leading-none">
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOTS[game.status])} />
            {statusLabel(game.status)}
          </Badge>
          {archived ? (
            <Badge variant="cover" className="max-w-full rounded-md px-1.5 py-[3px] text-[10px] leading-none">
              <span className="truncate">{t("gameCard.uninstalledArchived")}</span>
            </Badge>
          ) : null}
        </div>

        {game.rating !== null ? (
          <Badge
            variant="cover"
            className="pointer-events-none absolute right-2 top-2 z-[3] gap-0.5 rounded-md px-1.5 py-[3px] text-[10.5px] font-semibold tabular-nums leading-none"
          >
            <span aria-hidden="true" className="text-amber-300">★</span>
            {formatRating(game.rating)}
          </Badge>
        ) : null}

        {/* Soft bottom scrim on hover so the corner controls stay legible on bright covers. */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-1/4 bg-gradient-to-t from-black/35 to-transparent opacity-0 motion-safe:transition-opacity motion-safe:duration-200 group-hover:opacity-100"
        />

        {!selectable ? (
          <CoverCensorButton
            gameId={game.id}
            title={game.title}
            className="absolute bottom-2 right-2 z-20 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover:opacity-100"
          />
        ) : null}
      </div>

      {/* Editorial metadata footer below artwork */}
      <div className="flex flex-1 flex-col gap-1 p-2.5">
        <div className="flex items-start gap-1">
          <Link
            to={selectable ? "#" : `/library/${game.id}`}
            tabIndex={-1}
            draggable={false}
            onClick={handleLinkClick}
            onDoubleClick={handleDoubleClick}
            title={game.title}
            className="line-clamp-2 min-w-0 flex-1 text-[13px] font-semibold leading-[1.35] tracking-[-0.01em] text-foreground transition-colors duration-150 group-hover:text-primary"
          >
            <Highlighted text={game.title} needle={searchNeedle} />
          </Link>

          <button
            type="button"
            title={favorite ? t("gameCard.removeFromFavorites") : t("gameCard.addToFavorites")}
            aria-label={favorite ? t("gameCard.removeFromFavorites2", { count: game.title }) : t("gameCard.addToFavorites2", { count: game.title })}
            aria-pressed={favorite}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (starPopTimer.current !== null) window.clearTimeout(starPopTimer.current);
              setStarPop(true);
              starPopTimer.current = window.setTimeout(() => {
                starPopTimer.current = null;
                setStarPop(false);
              }, 420);
              onToggleFavorite(game);
            }}
            className={cn(
              "game-card-star -mt-0.5 shrink-0 rounded p-0.5 text-sm leading-none transition-[color,opacity,transform] duration-150",
              starPop && "game-card-star-pop",
              favorite
                ? "text-amber-500 hover:bg-accent"
                : "text-muted-foreground opacity-0 hover:bg-accent hover:text-amber-500 focus-visible:opacity-100 group-hover:opacity-100",
            )}
          >
            {favorite ? "★" : "☆"}
          </button>
        </div>

        {searchNeedle.trim().length > 0 && game.originalTitle ? (
          <p className="line-clamp-1 text-[11px] text-muted-foreground" title={game.originalTitle}>
            <Highlighted text={game.originalTitle} needle={searchNeedle} />
          </p>
        ) : null}

        <p className="line-clamp-1 text-[11.5px] text-muted-foreground/85">
          {game.developer ?? t("home.unknownDeveloper")}
          {game.releaseDate ? ` · ${game.releaseDate.slice(0, 4)}` : ""}
        </p>

        {tags.length > 0 ? (
          <div className="flex h-5 flex-nowrap items-center gap-1 overflow-hidden">
            {chipLayout.visible.map((tag) => {
              const highlighted = isHighlightedChip(tag, highlightTagIds);
              const chip = (
                <span
                  className={cn(
                    "inline-flex max-w-28 items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-[10.5px] font-medium leading-none",
                    highlighted
                      ? "bg-primary/15 text-primary"
                      : "bg-muted/70 text-muted-foreground",
                    onTagClick && !highlighted && "hover:bg-muted hover:text-foreground",
                  )}
                >
                  {!highlighted && tag.color ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                  ) : null}
                  <span className="truncate">{tag.name}</span>
                </span>
              );
              if (!onTagClick) return <span key={tag.id} className="min-w-0 shrink">{chip}</span>;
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
                  className="min-w-0 shrink cursor-pointer rounded-md transition-colors duration-150"
                >
                  {chip}
                </button>
              );
            })}
            {chipLayout.hidden > 0 ? (
              <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">+{chipLayout.hidden}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});

export default GameCard;
