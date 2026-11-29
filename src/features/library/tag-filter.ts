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