import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";

import { writeTagSearchMode } from "@/features/tags/tag-search";
import type { useTagsPageState } from "./useTagsPageState";
import { TagResults } from "./TagEntry";

type Props = Pick<ReturnType<typeof useTagsPageState>,
  "matchedGames" | "t" | "search" | "keywordGroups" | "setSearchMode" | "canFilterGames"
  | "filterGamesByKeywords" | "setSearch" | "keywords" | "searchMode" | "viewMode"
  | "gameTags" | "highlightTagIds" | "toggleFavorite"
>;

export function TagGameResults({
  matchedGames, t, search, keywordGroups, setSearchMode, canFilterGames, filterGamesByKeywords,
  setSearch, keywords, searchMode, viewMode, gameTags, highlightTagIds, toggleFavorite,
}: Props) {
  const anyMode = searchMode === "any";
  return (
    matchedGames.length === 0 ? (
      <EmptyState
        title={t(anyMode ? "tags.gameModeTitleAny" : "tags.gameModeTitle", { query: search.trim() })}
        description={
          anyMode
            ? t("tags.gameModeHintAny")
            : keywordGroups.some((group) => group.tags.length === 0)
              ? t("tags.gameModeKeywordHint")
              : t("tags.gameModeHint")
        }
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {anyMode ? null : (
              <Button
                size="sm"
                onClick={() => {
                  setSearchMode("any");
                  writeTagSearchMode("any");
                }}
              >
                {t("tags.switchToAny")}
              </Button>
            )}
            {!anyMode && canFilterGames ? (
              <Button size="sm" variant="outline" onClick={filterGamesByKeywords}>
                {t("tags.filterInLibrary")}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setSearch("")}>{t("tags.clearSearch")}</Button>
          </div>
        }
      />
    ) : (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          {t(anyMode ? "tags.gameModeResultsAny" : "tags.gameModeResults", { count: matchedGames.length })}
        </p>
        <TagResults key={JSON.stringify([keywords, searchMode])} games={matchedGames} grid={viewMode === "grid"}
          gameTags={gameTags} highlightTagIds={highlightTagIds} toggleFavorite={toggleFavorite} />
      </div>
    )
  );
}
