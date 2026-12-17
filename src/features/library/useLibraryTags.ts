import { useCallback, useEffect, useMemo, useState } from 'react';

import { gamesList } from '@/lib/db';
import { useLocalizedTags } from '@/lib/localization';
import type { Game, Tag } from '@/types/game';

export interface LibraryTags {
  /** gameId -> tagIds, built once per link change instead of per card. */
  tagsByGame: ReadonlyMap<number, number[]>;
  usedTags: Tag[];
  tagById: ReadonlyMap<number, Tag>;
  tagFilterOptions: ReadonlyArray<{ value: string; label: string; hint: string }>;
  /** Backend hit set and full rows for the current keyword; `null` while pending or empty. */
  searchHits: { needle: string; ids: Set<number>; rows: Game[] } | null;
  /** Localized tag name for display. */
  t: (name: string) => string;
}

export interface LibraryTagsOptions {
  games: readonly Game[];
  tags: Tag[];
  links: ReadonlyArray<readonly [number, number]>;
  search: string;
  loading: boolean;
  /** Overview grids show no filter UI, so localization is not worth loading. */
  folderOverview: boolean;
  setActiveTagIds: (value: number[] | ((current: number[]) => number[])) => void;
}

/**
 * Tag lookups, filter options and the backend search fallback.
 *
 * Search is two-sided: the local haystack answers instantly, but list rows ship
 * with `notes` blanked out, so a private note can only be matched by SQLite.
 * This asks the backend for the authoritative hit set once typing pauses; a game
 * shows up when either side matches.
 */
export function useLibraryTags({
  games,
  tags,
  links,
  search,
  loading,
  folderOverview,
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
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      .map((tag) => ({ value: String(tag.id), label: tag.name, hint: String(tag.count) }));
  }, [usedTags, tagById, tagsByGame]);

  const [searchHits, setSearchHits] = useState<{ needle: string; ids: Set<number>; rows: Game[] } | null>(null);
  useEffect(() => {
    const needle = search.trim();
    // Invalidate backend-only rows after edits, deletions and library reloads.
    setSearchHits(null);
    if (!needle) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void gamesList({ search: needle })
        .then((rows) => {
          if (cancelled) return;
          // Stamp the query: hits computed for an older keyword must never
          // surface a row the current keyword does not actually match.
          setSearchHits({ needle: needle.toLowerCase(), ids: new Set(rows.map((row) => row.id)), rows });
        })
        .catch((cause) => {
          if (!cancelled) console.warn('[library] search:', cause);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, games]);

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
