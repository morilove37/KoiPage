import type { Tag } from "@/types/game";

/**
 * The game-level answer to a multi-keyword tag search.
 *
 * The tag list narrows names, so 「文字冒险 纯爱」 keeps only tags whose *name*
 * holds both words — usually none, while plenty of games carry both tags. These
 * helpers turn the keywords into games instead: each keyword resolves to the set
 * of tags it names, and a game qualifies when it carries at least one tag from
 * every set.
 */
export interface TagKeywordGroup {
  keyword: string;
  tags: Tag[];
}

/** `[gameId, tagId]`, the shape the library store keeps for `game_tags`. */
export type GameTagLink = readonly [number, number];

/** One group per keyword, in query order; a group is empty when nothing matches. */
export function groupTagsByKeyword(
  tags: readonly Tag[],
  keywords: readonly string[],
  matches: (tag: Tag, keyword: string) => boolean,
): TagKeywordGroup[] {
  return keywords.map((keyword) => ({
    keyword,
    tags: tags.filter((tag) => matches(tag, keyword)),
  }));
}

/** Every tag any keyword named, for highlighting chips on the result cards. */
export function matchedTagIds(groups: readonly TagKeywordGroup[]): number[] {
  const ids = new Set<number>();
  for (const group of groups) for (const tag of group.tags) ids.add(tag.id);
  return [...ids];
}

/**
 * Games carrying at least one tag from each group, in the order they came in.
 *
 * A group without tags means the keyword named nothing, so no game can satisfy
 * every group and the result is empty — the page reports that instead of
 * pretending the remaining keywords are the whole query.
 */
export function filterGamesByGroups<G extends { id: number }>(
  games: readonly G[],
  links: readonly GameTagLink[],
  groups: readonly TagKeywordGroup[],
): G[] {
  if (groups.length === 0) return games.slice();
  const sets = groups.map((group) => new Set(group.tags.map((tag) => tag.id)));
  if (sets.some((set) => set.size === 0)) return [];
  const byGame = new Map<number, Set<number>>();
  for (const [gameId, tagId] of links) {
    const bucket = byGame.get(gameId);
    if (bucket) bucket.add(tagId);
    else byGame.set(gameId, new Set([tagId]));
  }
  return games.filter((game) => {
    const carried = byGame.get(game.id);
    if (!carried) return false;
    return sets.every((set) => {
      for (const tagId of set) if (carried.has(tagId)) return true;
      return false;
    });
  });
}