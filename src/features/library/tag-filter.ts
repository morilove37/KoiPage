/**
 * Tag filtering rules, kept out of `LibraryPage`.
 *
 * WHY A MODULE
 * The library used to hard-code AND for every selected tag: pick 纯爱 then 校园
 * and the grid collapsed to the handful of games carrying both, which reads as
 * "the filter broke" rather than "narrowing". Discovery ("show me anything
 * tagged either way") is the common intent, so the mode is now explicit and
 * stored with the other filters. Both rules live here because the same
 * predicate also runs for preset application and, later, for the AI tools.
 */

export type TagMatchMode = "any" | "all";

import { matchesPinyinSearch, needsSearchIndex } from '../../lib/pinyin-search.ts';

export const TAG_MATCH_MODES: readonly TagMatchMode[] = ["any", "all"];

/**
 * Whether a game passes the tag filter.
 *
 * Empty selection means "no tag filter" (every game passes) — matching how an
 * empty status/developer array reads as 全部. Duplicated ids in the selection
 * cannot happen through `toggleTagId`, and `every`/`some` are immune to them
 * anyway, so the ids are used as given.
 */
export function matchesTags(
  gameTagIds: ReadonlyArray<number>,
  activeTagIds: ReadonlyArray<number>,
  mode: TagMatchMode = "any",
): boolean {
  if (activeTagIds.length === 0) return true;
  const owned = new Set(gameTagIds);
  return mode === "all"
    ? activeTagIds.every((tagId) => owned.has(tagId))
    : activeTagIds.some((tagId) => owned.has(tagId));
}

/**
 * Add or remove one tag, preserving click order.
 *
 * Order matters because the active-tag chips render in selection order: an
 * append keeps the newly clicked tag at the right edge where the eye expects
 * it, and removing leaves the rest untouched.
 */
export function toggleTagId(activeTagIds: ReadonlyArray<number>, tagId: number): number[] {
  if (!Number.isSafeInteger(tagId) || tagId <= 0) return [...activeTagIds];
  return activeTagIds.includes(tagId)
    ? activeTagIds.filter((id) => id !== tagId)
    : [...activeTagIds, tagId];
}

/**
 * D3：卡片上要强调的标签 chip —— 当前筛选中的标签，加上名字命中搜索词的标签。
 *
 * 搜索「纯爱」或拼音「chunai」时，命中游戏的标签行里对应的 chip 会被点亮，
 * 用户一眼能看出是哪个标签把这部游戏带进了结果。`tags` 传入本地化后的名字
 * （`tagById.values()`），中文/英文标签都按当前语言匹配。
 */
export function highlightedTagIds(
  tags: ReadonlyArray<{ id: number; name: string }>,
  activeTagIds: ReadonlyArray<number>,
  needle: string,
): number[] {
  const ids = new Set<number>(activeTagIds);
  const lowered = needle.trim().toLowerCase();
  if (lowered) {
    const indexed = needsSearchIndex(lowered);
    for (const tag of tags) {
      const name = tag.name.toLowerCase();
      if (name.includes(lowered) || (indexed && matchesPinyinSearch(tag.name, lowered))) ids.add(tag.id);
    }
  }
  return [...ids];
}