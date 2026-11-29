/**
 * Tag search rules, kept free of React, the database and the DOM so they can be
 * tested on their own.
 *
 * A row shows the localized name while the database keeps the original one, so
 * both spellings are searched: typing 「纯爱」 or 「純愛」 finds the same tag even
 * when translation is on or off.
 *
 * WHY THE DEFAULT IS "ALL KEYWORDS"
 * The box narrows a list, so several keywords are an intersection: 「文字冒险
 * 恋爱」 keeps only tags that satisfy both. A union would answer a different
 * question ("tags about either one") and, on a 916-tag list, drowns the two hits
 * the user was looking for. Where an intersection of short tag names cannot
 * exist, the page offers the game-level filter instead — games may carry both
 * tags even though no single tag name holds both words.
 */

/** How several space-separated keywords combine. */
export type TagSearchMode = "any" | "all";

export const TAG_SEARCH_MODES: readonly TagSearchMode[] = ["any", "all"];

/** Width-, case- and whitespace-insensitive form used for comparisons. */
export function normalizeTagQuery(query: string): string {
  return query.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The individual keywords of a query; empty for a blank one. */
export function tagQueryKeywords(query: string): string[] {
  const normalized = normalizeTagQuery(query);
  return normalized === "" ? [] : normalized.split(" ");
}

/**
 * Whether a tag satisfies the keywords.
 *
 * `label` is the name the row currently displays, `name` the stored original.
 * Equality is not required — a partial name is enough, since remembering an
 * exact tag name is not something to ask of the user.
 *
 * `any` keeps the tag when one keyword hits (union), `all` only when every
 * keyword hits (intersection). Either way a keyword may hit the label or the
 * stored name, so 「纯爱 純愛」 still finds the one tag that has both spellings.
 */
export function tagMatchesKeywords(
  label: string,
  name: string,
  keywords: readonly string[],
  mode: TagSearchMode = "all",
): boolean {
  if (keywords.length === 0) return true;
  const haystacks = [...new Set([label, name])].map((value) =>
    value.normalize("NFKC").toLowerCase(),
  );
  const hits = keywords.map((keyword) =>
    haystacks.some((haystack) => haystack.includes(keyword)),
  );
  return mode === "all" ? hits.every(Boolean) : hits.some(Boolean);
}

/**
 * The tags a query leaves visible, in their original order. Filtering must not
 * reorder the list: the rows are what the user already learned to find.
 */
export function filterTagsByQuery<T extends { name: string }>(
  tags: readonly T[],
  query: string,
  label: (name: string) => string,
  mode: TagSearchMode = "all",
): T[] {
  const keywords = tagQueryKeywords(query);
  if (keywords.length === 0) return tags.slice();
  return tags.filter((tag) => tagMatchesKeywords(label(tag.name), tag.name, keywords, mode));
}

/** Page header line: the total, plus the match count while a query is active. */
export function tagSearchSummary(total: number, matched: number, query: string): string {
  return tagQueryKeywords(query).length === 0
    ? `共 ${total} 个标签`
    : `共 ${total} 个标签 · 匹配 ${matched} 个`;
}

/** Persisted like the other page-local toggles; unreadable storage means "all". */
export const TAG_SEARCH_MODE_KEY = "galgame.tags.search.mode.v1";

export function normalizeTagSearchMode(value: unknown): TagSearchMode {
  return value === "any" ? "any" : "all";
}

export function readTagSearchMode(): TagSearchMode {
  try {
    return normalizeTagSearchMode(localStorage.getItem(TAG_SEARCH_MODE_KEY));
  } catch {
    return "all";
  }
}

export function writeTagSearchMode(mode: TagSearchMode): void {
  try {
    localStorage.setItem(TAG_SEARCH_MODE_KEY, normalizeTagSearchMode(mode));
  } catch {
    /* Storage may be disabled or full; the in-memory toggle still works. */
  }
}
