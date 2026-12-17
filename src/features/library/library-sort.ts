import type { SortDirection, SortKey } from './preferences';
import { GAME_STATUSES } from '@/types/game';
import type { Game, GameStatus } from '@/types/game';

import { societyIdentity } from './folders';

/**
 * D3：排序与状态选项改为按当前语言实时生成。
 *
 * 原来是在模块求值时用 `currentTranslate()` 算好的常量：语言切换后不会更新，
 * 英文界面会一直显示中文。改成函数后由组件在渲染期传入 `useTranslate()` 的
 * `t` 与 `useStatusLabel()` 的状态名，切换语言立刻生效。
 */
export interface LabeledOption<T extends string = string> {
  value: T;
  label: string;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

export function sortOptions(t: Translate): ReadonlyArray<LabeledOption<SortKey>> {
  return [
    { value: 'manual', label: t("librarySort.manualOrder") },
    { value: 'title', label: t("info.title") },
    { value: 'developer', label: t("info.developer") },
    { value: 'createdAt', label: t("librarySort.recentlyAdded") },
    { value: 'releaseDate', label: t("info.releaseDate") },
    { value: 'rating', label: t("relations.rating") },
    { value: 'lastPlayedAt', label: t("detailSummary.lastPlayed") },
    { value: 'playTime', label: t("detailSummary.playtime") },
    { value: 'diskSize', label: t("librarySort.diskSize") },
  ];
}

export function statusOptions(
  t: Translate,
  statusLabel: (status: GameStatus) => string,
): ReadonlyArray<LabeledOption> {
  return [
    { value: '', label: t("collectionImport.allStatuses") },
    ...GAME_STATUSES.map((status) => ({ value: status as string, label: statusLabel(status) })),
  ];
}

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
  /** Optional cached per-game disk sizes in bytes. */
  diskSizes?: Readonly<Record<number, number>>;
}

/**
 * Order the already-filtered rows. Sorts in place: the caller hands in the
 * fresh array produced by filtering, and the grid re-sorts locally after every
 * filter change, so the backend's ordering cannot be relied on.
 */
export function sortLibraryGames(games: Game[], context: LibrarySortContext): Game[] {
  const { sortKey, sortDirection, societiesByIdentity, diskSizes = {} } = context;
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
      case 'diskSize':
        return (
          compareNullable(diskSizes[a.id] ?? null, diskSizes[b.id] ?? null, sortDirection) ||
          compareNullable(a.title, b.title, 'asc')
        );
      default:
        return 0;
    }
  });
}
