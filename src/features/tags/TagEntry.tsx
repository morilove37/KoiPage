import { memo, useState, type ReactNode } from "react";

import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/lib/i18n";
import type { Game, Tag } from "@/types/game";

import { GameCard } from "@/features/library/GameCard";
import { GameRow } from "@/features/library/GameRow";

type ResultProps = {
  games: Game[];
  grid: boolean;
  gameTags: (id: number) => Tag[];
  toggleFavorite: (game: Game) => void;
  highlightTagIds?: readonly number[];
};

const RESULT_BATCH = 18;

export function TagResults({ games, grid, gameTags, toggleFavorite, highlightTagIds }: ResultProps) {
  const [limit, setLimit] = useState(RESULT_BATCH);
  const t = useTranslate();
  const Item = grid ? GameCard : GameRow;
  return <>
    <div data-tag-game-grid={grid ? "" : undefined} className={grid
      ? "grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-4"
      : "overflow-hidden rounded-lg border border-border bg-card"}>
      {games.slice(0, limit).map(game => (
        <Item key={game.id} game={game} tags={gameTags(game.id)}
          highlightTagIds={highlightTagIds} onToggleFavorite={toggleFavorite} />
      ))}
    </div>
    {games.length > limit && <Button variant="outline" className="self-center" onClick={() => setLimit(value => value + RESULT_BATCH)}>
      {t("player.showMore")} · {limit} / {games.length}
    </Button>}
  </>;
}

type TagEntryProps = Omit<ResultProps, "games"> & {
  tag: Tag;
  label: string;
  hue: number;
  used: number;
  maxUsage: number;
  expanded: boolean;
  selecting: boolean;
  selected: boolean;
  deleting: boolean;
  located: boolean;
  editor: ReactNode;
  toggleExpanded: (id: number) => void;
  toggleSelected: (id: number) => void;
  startEdit: (tag: Tag) => void;
  setAliasTag: (tag: Tag) => void;
  requestDelete: (tag: Tag) => void;
  games?: Game[];
};

export const TagEntry = memo(function TagEntry({
  tag, label, hue, used, maxUsage, expanded, selecting, selected, deleting, located, editor,
  toggleExpanded, toggleSelected, startEdit, setAliasTag, requestDelete, games, grid, gameTags, toggleFavorite,
}: TagEntryProps) {
  const t = useTranslate();
  const editing = Boolean(editor);
  const panelId = `tag-games-${tag.id}`;
  return (
    <div className="border-b border-border last:border-b-0">
      {/*
        The whole row is the toggle. It is a real focusable element with
        `aria-expanded`/`aria-controls`, while its inner buttons stop the
        click from bubbling so 编辑/删除 never also flips the panel. The
        keyboard check ignores events from those buttons and from the
        rename input.
      */}
      <div
        id={`tag-${tag.id}`}
        data-hue={hue}
        role={editing ? undefined : "button"}
        tabIndex={editing ? undefined : 0}
        aria-current={located ? "location" : undefined}
        aria-expanded={editing || selecting ? undefined : expanded}
        aria-pressed={selecting ? selected : undefined}
        aria-controls={expanded ? panelId : undefined}
        title={
          editing
            ? undefined
            : selecting ? t("tags.selectTag", { name: label }) : t(expanded ? "tags.collapseTag" : "tags.expandTag", { name: label })
        }
        onClick={() => {
          if (!editing && !deleting) { if (selecting) toggleSelected(tag.id); else toggleExpanded(tag.id); }
        }}
        onKeyDown={(event) => {
          if (editing || event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!deleting) { if (selecting) toggleSelected(tag.id); else toggleExpanded(tag.id); }
          }
        }}
        className={cn(
          "tag-entry scroll-mt-4 transition-colors",
          editing
            ? ""
            : "cursor-pointer hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          expanded ? "bg-accent/30" : "",
          selecting && selected ? "bg-primary/10 ring-1 ring-inset ring-primary/50" : "",
          located ? "bg-primary/10 ring-2 ring-inset ring-primary" : "",
        )}
      >
        {selecting && <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected} disabled={deleting}
          aria-label={t("tags.selectTagAria", { name: label })} onClick={event => event.stopPropagation()} onChange={() => toggleSelected(tag.id)} />}
        {editor ?? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {!selecting && <span className="tag-games-indicator" aria-hidden="true"><GeometryIcon name="arrow-left" className="size-4 rotate-180" /></span>}
              <span className="tag-name" title={tag.name}>{label}</span>
              {located ? <span className="shrink-0 text-xs text-primary">{t("tags.located")}</span> : null}
            </div>
            <span className="tags-usage">
              <span className="tag-meter" aria-hidden="true"><span style={{ width: `${used / maxUsage * 100}%` }} /></span>
              <span>{used > 0 ? t("tags.usedCount", { count: used }) : t("tags.unused")}</span>
            </span>
            <div className="tags-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={selecting || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  startEdit(tag);
                }}
              >
                {t("common.edit")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                title={t("tags.aliasHint")}
                disabled={selecting || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  setAliasTag(tag);
                }}
              >
                {t("tags.alias")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10"
                disabled={selecting || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  requestDelete(tag);
                }}
              >
                {t("common.delete")}
              </Button>
            </div>
          </>
        )}
      </div>

      {expanded && <div id={panelId} className="tag-games-disclosure flex flex-col gap-2 border-t border-border/60 bg-accent/20 px-3 py-3">
        <p className="text-xs text-muted-foreground">
          {games?.length ? t("tags.taggedGames", { count: games.length }) : t("tags.noGames")}
        </p>
        {games?.length ? <TagResults games={games} grid={grid} gameTags={gameTags} toggleFavorite={toggleFavorite} /> : null}
      </div>}
    </div>
  );
});
