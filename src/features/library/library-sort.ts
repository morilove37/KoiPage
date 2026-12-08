import type { SortDirection, SortKey } from './preferences';
import { GAME_STATUSES, GAME_STATUS_LABELS } from '@/types/game';
import type { Game } from '@/types/game';

import { societyIdentity } from './folders';

export const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: 'manual', label: '手动排序' },
  { value: 'title', label: '标题' },
  { value: 'developer', label: '开发商' },
  { value: 'createdAt', label: '最近添加' },
  { value: 'releaseDate', label: '发售日' },
  { value: 'rating', label: '评分' },
  { value: 'lastPlayedAt', label: '最近游玩' },
  { value: 'playTime', label: '游玩时长' },
];

export const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  ...GAME_STATUSES.map((status) => ({
    value: status as string,
    label: GAME_STATUS_LABELS[status],
  })),
];

/**
 * Compare two nullable strings/numbers for sorting.
 *
 * Empty values (`null` / `''`) always sink to the bottom regardless of
 * direction: an unrated game should not outrank a rated one just because the
 * user flipped the arrow.
 */
export function compareNullable<T>(
  a: T | null | undefined,
  b: T | null | undefined,
  direction: SortDirection,
): number {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  const order = a < b ? -1 : a > b ? 1 : 0;
  return direction === 'asc' ? order : -order;
}

export interface LibrarySortContext {
  sortKey: SortKey;
  sortDirection: SortDirection;
  /** Society groups, so "开发商" sorts by the displayed (merged) name. */
  societiesByIdentity: ReadonlyMap<string, { name: string; value: string }>;
}

/**
 * Order the already-filtered rows. Sorts in place: the caller hands in the
 * fresh array produced by filtering, and the grid re-sorts locally after every
 * filter change, so the backend's ordering cannot be relied on.
 */
export function sortLibraryGames(games: Game[], context: LibrarySortContext): Game[] {
  const { sortKey, sortDirection, societiesByIdentity } = context;
  return games.sort((a, b) => {
    switch (sortKey) {
      // Manual order: games the user dragged sort by their position, and
      // everything never dragged keeps the alphabetical tail.
      case 'manual':
        return (
          Number(a.sortOrder === 0) - Number(b.sortOrder === 0) ||
          a.sortOrder - b.sortOrder ||
          compareNullable(a.title, b.title, 'asc') ||
          compareNullable(a.id, b.id, 'asc')
        );
      case 'title':
        return (
          compareNullable(a.title, b.title, sortDirection) ||
          compareNullable(a.id, b.id, 'asc')
        );
      case 'developer': {
        const folderA = societiesByIdentity.get(societyIdentity(a.developer));
        const folderB = societiesByIdentity.get(societyIdentity(b.developer));
        return (
          compareNullable(
            folderA?.value ? folderA.name : '',
            folderB?.value ? folderB.name : '',
            sortDirection,
          ) || compareNullable(a.title, b.title, 'asc')
        );
      }
      case 'createdAt':
        return (
          compareNullable(a.createdAt, b.createdAt, sortDirection) ||
          compareNullable(a.id, b.id, sortDirection)
        );
      case 'releaseDate':
        return compareNullable(a.releaseDate, b.releaseDate, sortDirection);
      case 'rating':
        return compareNullable(a.rating, b.rating, sortDirection);
      case 'lastPlayedAt':
        return compareNullable(a.lastPlayedAt, b.lastPlayedAt, sortDirection);
      case 'playTime':
        return compareNullable(a.playTimeSeconds, b.playTimeSeconds, sortDirection);
      default:
        return 0;
    }
  });
}
