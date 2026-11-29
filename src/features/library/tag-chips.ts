import type { Tag } from "@/types/game";

/**
 * Which chips a card or row shows, and how many are folded into "+N".
 *
 * The tags a search matched have to be readable before the ones the card merely
 * happens to carry: a card that only shows 3 of 9 chips must not hide the very
 * tag the user searched for. Highlighted chips therefore come first and fill the
 * visible slots before any ordinary chip gets one.
 */
export interface TagChipLayout {
  visible: Tag[];
  /** Chips folded into the "+N" counter. */
  hidden: number;
}

export function orderTagChips(
  tags: readonly Tag[],
  highlightIds: readonly number[] | undefined,
  limit: number,
): TagChipLayout {
  const slots = Math.max(0, limit);
  if (!highlightIds?.length) {
    return { visible: tags.slice(0, slots), hidden: Math.max(0, tags.length - slots) };
  }
  const highlighted = new Set(highlightIds);
  const first = tags.filter((tag) => highlighted.has(tag.id));
  const rest = tags.filter((tag) => !highlighted.has(tag.id));
  const visible =
    first.length >= slots ? first.slice(0, slots) : [...first, ...rest.slice(0, slots - first.length)];
  return { visible, hidden: Math.max(0, tags.length - visible.length) };
}

/** Highlighted chips paint with the theme colour instead of the stored one. */
export function isHighlightedChip(tag: Tag, highlightIds: readonly number[] | undefined): boolean {
  return highlightIds?.includes(tag.id) ?? false;
}