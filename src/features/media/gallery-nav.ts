/**
 * Pure helpers for the screenshot gallery lightbox (prev/next navigation and
 * dirty-caption detection), kept out of the component so they can be tested.
 */
export interface GalleryMetaLike {
  caption: string;
  spoiler: boolean;
}

/** Whether the lightbox caption/spoiler drafts differ from the saved row. */
export function isGalleryMetaDirty(shot: GalleryMetaLike | null | undefined, caption: string, spoiler: boolean): boolean {
  if (!shot) return false;
  return shot.caption !== caption || shot.spoiler !== spoiler;
}

/**
 * Index of the neighbouring screenshot, wrapping around at both ends.
 * Returns `null` when there is nothing to switch to (fewer than two shots) or
 * the current id is not in the list.
 */
export function stepGalleryIndex(ids: readonly number[], currentId: number | null | undefined, direction: -1 | 1): number | null {
  if (ids.length < 2 || currentId === null || currentId === undefined) return null;
  const at = ids.indexOf(currentId);
  if (at < 0) return null;
  return ids[(at + direction + ids.length) % ids.length];
}

/** Which direction an arrow key means, or `null` for any other key. */
export function galleryArrowDirection(key: string): -1 | 1 | null {
  if (key === "ArrowLeft") return -1;
  if (key === "ArrowRight") return 1;
  return null;
}
