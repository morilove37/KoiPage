import { useCallback, useEffect, useMemo, useState } from 'react';

import { gamesSearchNoteIds } from '@/lib/db';
import { zhCollator } from '@/lib/collator';
import { useLocalizedTags } from '@/lib/localization';
import type { Tag } from '@/types/game';

export interface LibraryTags {
  /** gameId -> tagIds, built once per link change instead of per card. */
  tagsByGame: ReadonlyMap<number, number[]>;
  usedTags: Tag[];
  tagById: ReadonlyMap<number, Tag>;
  tagFilterOptions: ReadonlyArray<{ value: string; label: string; hint: string }>;
  /** Backend hit set for note matches on the current keyword; `null` while pending or empty. */
  searchHits: { needle: string; ids: Set<number> } | null;
  /** Localized tag name for display. */
  t: (name: string) => string;
}

export interface LibraryTagsOptions {
  tags: Tag[];
  links: ReadonlyArray<readonly [number, number]>;
  search: string;
  loading: boolean;
  /** Overview grids show no filter UI, so localization is not worth loading. */
  folderOverview: boolean;
  /** Optional revision to re-run note search after explicit reloads/edits. */
  refreshRevision?: number;
  setActiveTagIds: (value: number[] | ((current: number[]) => number[])) => void;
}

/**
 * Tag lookups, filter options and the backend search fallback.
 *
 * Search is two-sided: the local haystack answers instantly, but list rows ship
 * with `notes` blanked out, so a private note can only be matched by SQLite.
 * This asks the backend for the matching note game IDs once typing pauses; a game
 * shows up when either side matches.
 */
export function useLibraryTags({
  tags,
  links,
  search,
  loading,
  folderOverview,
  refreshRevision = 0,
  setActiveTagIds,
}: LibraryTagsOptions): LibraryTags {
  const tagsByGame = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const [gameId, tagId] of links) {
      const list = map.get(gameId);
      if (list) list.push(tagId);
      else map.set(gameId, [tagId]);
    }
    return map;
  }, [links]);

  // The library filter only shows tags that are attached to at least one
  // imported game. Orphan tags remain manageable on the dedicated tags page.
  const usedTags = useMemo(() => {
    const used = new Set(links.map(([, tagId]) => tagId));
    return tags.filter((tag) => used.has(tag.id));
  }, [tags, links]);

  const { t } = useLocalizedTags(!folderOverview && tags.length > 0);

  const tagById = useMemo(() => {
    const map = new Map<number, Tag>();
    for (const tag of tags) map.set(tag.id, { ...tag, name: t(tag.name) });
    return map;
  }, [tags, t]);

  /**
   * Options for the tag filter: the tags the library actually uses, each with
   * the number of games behind it. Sorted by count so the tags worth clicking
   * float to the top instead of a long alphabetical crawl.
   */
  const tagFilterOptions = useMemo(() => {
    const counts = new Map<number, number>();
    for (const ids of tagsByGame.values()) {
      for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return usedTags
      .map((tag) => ({
        id: tag.id,
        name: tagById.get(tag.id)?.name ?? tag.name,
        count: counts.get(tag.id) ?? 0,
      }))
      .sort((a, b) => b.count - a.count || zhCollator.compare(a.name, b.name))
      .map((tag) => ({ value: String(tag.id), label: tag.name, hint: String(tag.count) }));
  }, [usedTags, tagById, tagsByGame]);

  const [searchHits, setSearchHits] = useState<{ needle: string; ids: Set<number> } | null>(null);
  useEffect(() => {
    const needle = search.trim();
    // Invalidate backend hits when the query changes or an explicit refresh arrives.
    setSearchHits(null);
    if (!needle) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void gamesSearchNoteIds(needle)
        .then((ids) => {
          if (cancelled) return;
          // Stamp the query: hits computed for an older keyword must never
          // surface a row the current keyword does not actually match.
          setSearchHits({ needle: needle.toLowerCase(), ids: new Set(ids) });
        })
        .catch((cause) => {
          if (!cancelled) console.warn('[library] search:', cause);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, refreshRevision]);

  const pruneActiveTags = useCallback(() => {
    const ids = new Set(usedTags.map((tag) => tag.id));
    setActiveTagIds((current) => {
      const next = current.filter((id) => ids.has(id));
      return next.length === current.length ? current : next;
    });
  }, [usedTags, setActiveTagIds]);

  useEffect(() => {
    if (loading) return;
    pruneActiveTags();
    // Pruning on load completion and on tag-set changes only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usedTags, loading]);

  return { tagsByGame, usedTags, tagById, tagFilterOptions, searchHits, t };
}
