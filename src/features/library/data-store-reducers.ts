/**
 * Pure reducers behind the library cache (Wave1 G1).
 *
 * Every function here is side-effect free and returns a new state object
 * (untouched slices are shared by reference), so `data-store.ts` can apply an
 * incremental update atomically and node tests can pin the tricky cases:
 * paging cursors, merged tags and derived statistics.
 *
 * Invariants kept by every reducer:
 * - `games` keeps the server order while the cache is complete (not paging);
 *   in paging mode the loaded pages stay in place and only existing rows are
 *   patched in place — unknown rows return `null` so the caller falls back to a
 *   full refresh instead of guessing which page a row belongs to.
 * - `links` holds unique `[gameId, tagId]` pairs sorted by game then tag, the
 *   same order `games_tags_get` returns.
 * - `tags` is sorted like `tags_list` (name, case-insensitive, then id).
 * - `stats.byStatus` is sorted by status key and drops buckets that reach zero
 *   (the server's `GROUP BY status` also only returns non-empty buckets).
 *
 * A `null` return means "cannot apply safely — refresh from the backend".
 */

import type { Game, GameStats, GameStatus, Tag } from '@/types/game';

/** The slice of the library cache the reducers read and write. */
export interface LibraryCacheState {
  games: Game[];
  tags: Tag[];
  links: Array<[number, number]>;
  stats: GameStats | null;
  /** True once the rows were read at least once. */
  loaded: boolean;
  paging: boolean;
  nextCursor: string | null;
  pagedTotal: number | null;
}

/** Patch `stats` with a partial summary (or replace it with a fresh snapshot). */
export function patchStats(stats: GameStats | null, partial: Partial<GameStats>): GameStats | null {
  if (!stats) return stats;
  return {
    total: partial.total ?? stats.total,
    favorite: partial.favorite ?? stats.favorite,
    playTimeSeconds: partial.playTimeSeconds ?? stats.playTimeSeconds,
    byStatus: partial.byStatus ? partial.byStatus.map(([key, count]) => [key, count]) : stats.byStatus.slice(),
  };
}

function addStatus(byStatus: GameStats['byStatus'], status: GameStatus, delta: number): GameStats['byStatus'] {
  const buckets = new Map<string, number>();
  for (const [key, count] of byStatus) buckets.set(key, (buckets.get(key) ?? 0) + count);
  const next = (buckets.get(status) ?? 0) + delta;
  if (next > 0) buckets.set(status, next);
  else buckets.delete(status);
  return [...buckets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) as GameStats['byStatus'];
}

/** Offset one game's contribution out of `stats`. */
function subtractGame(stats: GameStats, game: Game): GameStats {
  return {
    total: Math.max(0, stats.total - 1),
    favorite: Math.max(0, stats.favorite - (Number(game.favorite) === 1 ? 1 : 0)),
    playTimeSeconds: Math.max(0, stats.playTimeSeconds - (game.playTimeSeconds ?? 0)),
    byStatus: addStatus(stats.byStatus ?? [], game.status, -1),
  };
}

/** Add one game's contribution to `stats`. */
function addGame(stats: GameStats, game: Game): GameStats {
  return {
    total: stats.total + 1,
    favorite: stats.favorite + (Number(game.favorite) === 1 ? 1 : 0),
    playTimeSeconds: stats.playTimeSeconds + (game.playTimeSeconds ?? 0),
    byStatus: addStatus(stats.byStatus ?? [], game.status, 1),
  };
}

/** Ordering `games_list` uses: manual-sort rows first, then title (NOCASE), then id. */
export function compareGames(a: Game, b: Game): number {
  const aManual = a.sortOrder !== 0 ? 0 : 1;
  const bManual = b.sortOrder !== 0 ? 0 : 1;
  if (aManual !== bManual) return aManual - bManual;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const at = a.title.toLowerCase();
  const bt = b.title.toLowerCase();
  if (at !== bt) return at < bt ? -1 : 1;
  return a.id - b.id;
}

/** Ordering of `tags_list`: name (NOCASE), then id. */
export function compareTags(a: Tag, b: Tag): number {
  const an = a.name.toLowerCase();
  const bn = b.name.toLowerCase();
  if (an !== bn) return an < bn ? -1 : 1;
  return a.id - b.id;
}

/**
 * Insert or replace one game row.
 *
 * Existing rows are patched in place (both full and paged caches); statistics
 * are adjusted by the difference between the old and the new row. A new row is
 * only inserted into a complete cache; in paging mode it may belong to an
 * unloaded page, so `null` is returned for the caller to refresh.
 */
export function applyUpsertGame<S extends LibraryCacheState>(state: S, game: Game): S | null {
  if (!state.loaded) return null;
  const index = state.games.findIndex(row => row.id === game.id);
  if (index === -1) {
    if (state.paging || !state.stats) return null;
    const games = [...state.games, game].sort(compareGames);
    return { ...state, games, stats: addGame(state.stats, game) };
  }
  const previous = state.games[index];
  const games = state.games.slice();
  games[index] = game;
  const orderChanged = previous.sortOrder !== game.sortOrder || previous.title !== game.title;
  if (orderChanged && !state.paging) games.sort(compareGames);
  const stats = state.stats ? addGame(subtractGame(state.stats, previous), game) : state.stats;
  return { ...state, games, stats };
}

/**
 * Remove one game row and its tag links, adjusting statistics and the paged
 * total. An id that is not cached returns `null`: the row may live on a page
 * that was never loaded, so the caller asks the backend for the truth.
 */
export function applyRemoveGame<S extends LibraryCacheState>(state: S, id: number): S | null {
  if (!state.loaded) return null;
  const previous = state.games.find(row => row.id === id);
  if (!previous) return null;
  const games = state.games.filter(row => row.id !== id);
  const links = state.links.filter(([gameId]) => gameId !== id);
  const stats = state.stats ? subtractGame(state.stats, previous) : state.stats;
  const pagedTotal = state.paging && state.pagedTotal !== null
    ? Math.max(0, state.pagedTotal - 1)
    : state.pagedTotal;
  return { ...state, games, links, stats, pagedTotal };
}

/**
 * Replace one game's tag links with `tagIds` (duplicates dropped, sorted like
 * `games_tags_get`). Returns `null` when the game is not cached.
 */
export function applySetGameTags<S extends LibraryCacheState>(state: S, gameId: number, tagIds: readonly number[]): S | null {
  if (!state.loaded || !state.games.some(row => row.id === gameId)) return null;
  const links = state.links.filter(([id]) => id !== gameId);
  for (const tagId of new Set(tagIds)) links.push([gameId, tagId]);
  links.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  return { ...state, links };
}

/** Insert or replace a tag, keeping the `tags_list` order. */
export function applyUpsertTag<S extends LibraryCacheState>(state: S, tag: Tag): S | null {
  if (!state.loaded) return null;
  const index = state.tags.findIndex(row => row.id === tag.id);
  const tags = state.tags.slice();
  if (index === -1) tags.push(tag);
  else tags[index] = tag;
  tags.sort(compareTags);
  return { ...state, tags };
}

/** Remove a tag and every link pointing at it. Unknown ids fall back. */
export function applyRemoveTag<S extends LibraryCacheState>(state: S, id: number): S | null {
  if (!state.loaded || !state.tags.some(tag => tag.id === id)) return null;
  return {
    ...state,
    tags: state.tags.filter(tag => tag.id !== id),
    links: state.links.filter(([, tagId]) => tagId !== id),
  };
}

/**
 * Merge `removedId` into `targetId`: links move over, duplicates collapse, the
 * removed tag disappears. Returns `null` when either tag is unknown (the cache
 * is stale — refresh instead).
 */
export function applyMergeTag<S extends LibraryCacheState>(state: S, removedId: number, targetId: number): S | null {
  if (removedId === targetId) return state;
  if (!state.loaded) return null;
  if (!state.tags.some(tag => tag.id === removedId) || !state.tags.some(tag => tag.id === targetId)) return null;
  const seen = new Set<string>();
  const links: Array<[number, number]> = [];
  for (const [gameId, tagId] of state.links) {
    const mapped = tagId === removedId ? targetId : tagId;
    const key = `${gameId}:${mapped}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push([gameId, mapped]);
  }
  links.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  return {
    ...state,
    tags: state.tags.filter(tag => tag.id !== removedId),
    links,
  };
}
