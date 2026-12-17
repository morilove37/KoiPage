import { matchesInstallation } from '@/features/installation/model';
import { matchesPinyinSearch, needsSearchIndex } from '@/lib/pinyin-search';
import { isFavorite } from '@/types/game';
import type { Game, Tag } from '@/types/game';

import { matchesSociety, societyIdentity } from './folders';
import type { LibraryFolder } from './folders';
import { matchesFolder } from './folders';
import { matchesTags } from './tag-filter';
import type { TagMatchMode } from './tag-filter';
import type { SortDirection, SortKey } from './preferences';

export type FolderTab = 'society' | 'status' | 'custom';

export interface LibraryFilterInput {
  personGameIds?: ReadonlySet<number>;
  games: Game[];
  /** `folderPage` is true on 游戏文件夹; the library page ignores folder scope. */
  folderPage: boolean;
  folderTab: FolderTab;
  activeFolder: string;
  activeSociety: string | null;
  activeStatus: string | null;
  folders: LibraryFolder[];
  installation: 'all' | 'installed' | 'archived';
  archived: Record<number, boolean>;
  search: string;
  /** Backend hit set (and optional rows for paged libraries) for the current keyword; `null` while pending. */
  searchHits: { needle: string; ids: Set<number>; rows?: readonly Game[] } | null;
  tagsByGame: ReadonlyMap<number, number[]>;
  tagById: ReadonlyMap<number, Tag>;
  statuses: string[];
  favoriteOnly: boolean;
  developerIdentities: ReadonlySet<string>;
  activeTagIds: number[];
  tagMode: TagMatchMode;
}

/**
 * Rows passing every active scope: the folder/society/status page, the
 * installation filter, search, and the toolbar filters.
 *
 * Search is deliberately two-sided. The local haystack answers instantly, but
 * list rows ship with `notes` blanked out, so a private note can only be matched
 * by the backend; a game shows up when either side matches.
 */
export function filterLibraryGames(input: LibraryFilterInput): Game[] {
  const needle = input.search.trim().toLowerCase();
  const remoteHits = input.searchHits?.needle === needle ? input.searchHits.ids : null;
  const remoteRows = needle && input.searchHits?.needle === needle ? input.searchHits.rows : undefined;
  let candidates: readonly Game[] = input.games;
  if (remoteRows && remoteRows.length > 0) {
    const seen = new Set(input.games.map((game) => game.id));
    const extras = remoteRows.filter((game) => !seen.has(game.id));
    if (extras.length > 0) candidates = [...input.games, ...extras];
  }
  return candidates.filter((game) => {
    if (input.personGameIds && !input.personGameIds.has(game.id)) return false;
    if (input.folderPage && input.folderTab === 'custom' && !matchesFolder(input.folders, input.activeFolder, game.id)) return false;
    if (input.folderPage && input.folderTab === 'society' && input.activeSociety !== null && !matchesSociety(input.activeSociety, game)) return false;
    if (
      input.folderPage &&
      input.folderTab === 'status' &&
      input.activeStatus !== null &&
      (input.activeStatus === 'waiting'
        ? game.status !== 'unplayed' && game.status !== 'wishlist'
        : game.status !== input.activeStatus)
    ) return false;
    if (!matchesInstallation(input.installation, Boolean(input.archived[game.id]))) return false;
    if (needle) {
      const tagNames = (input.tagsByGame.get(game.id) ?? [])
        .map((tagId) => input.tagById.get(tagId)?.name ?? '')
        .filter(Boolean);
      const fields = [game.title, game.originalTitle, game.developer]
        .filter((value): value is string => Boolean(value));
      const haystack = [...fields, ...tagNames].join('\n').toLowerCase();
      // 子串命中优先：中文/日文输入时它一定够准，且不花任何换算成本。
      if (!haystack.includes(needle) && !remoteHits?.has(game.id)) {
        // 拉丁输入才值得再算一遍拼音——「ry」「liao」要能搜到「恋」；
        // 假名输入要先把片/平假名归一，否则「ぴゅあ」搜不到「ピュア」。
        // 用 fields 而不是 haystack：后者已被小写化且拼进换行，会污染逐字索引。
        // 标签逐个参与拼音匹配，而不是把整串标签名拼成一块再算：`matchesPinyinSearch`
        // 的逐字索引按字段缓存，拼接后的整串会出现「A\nB」这样的伪字段，每个组合
        // 都让缓存里多一条永远不会再命中的新键。
        const indexHit = needsSearchIndex(needle) && (
          fields.some((value) => matchesPinyinSearch(value, needle)) ||
          tagNames.some((tag) => matchesPinyinSearch(tag, needle))
        );
        if (!indexHit) return false;
      }
    }
    // Multi-select: an empty list means "全部"; otherwise any selected value matches.
    if (
      !(input.folderPage && input.folderTab === 'status' && input.activeStatus) &&
      input.statuses.length > 0 &&
      !input.statuses.includes(game.status)
    ) return false;
    if (input.favoriteOnly && !isFavorite(game)) return false;
    if (input.developerIdentities.size > 0 && !input.developerIdentities.has(societyIdentity(game.developer))) return false;
    if (input.activeTagIds.length > 0) {
      const gameTags = input.tagsByGame.get(game.id) ?? [];
      // `any` (default) widens: adding a tag never empties the grid.
      // `all` narrows: a game must carry every selected tag.
      if (!matchesTags(gameTags, input.activeTagIds, input.tagMode)) return false;
    }
    return true;
  });
}

/**
 * Identity of the current view for the render-count memory.
 *
 * The multi-select arrays are sorted before stringifying: the same selection
 * reached by clicking the options in a different order is the same view, and
 * `JSON.stringify` on the raw array would otherwise mint a fresh cache entry
 * (and a fresh batch size) for it.
 */
export function libraryRenderScope(input: {
  folderPage: boolean;
  person?: string;
  folderParams: string;
  search: string;
  statuses: string[];
  favoriteOnly: boolean;
  developerNames: string[];
  activeTagIds: number[];
  tagMode: TagMatchMode;
  installation: string;
  sortKey: string;
  sortDirection: string;
}): string {
  return JSON.stringify([
    input.folderPage,
    input.folderParams,
    input.person,
    input.search,
    [...input.statuses].sort(),
    input.favoriteOnly,
    [...input.developerNames].sort(),
    [...input.activeTagIds].sort(),
    input.tagMode,
    input.installation,
    input.sortKey,
    input.sortDirection,
  ]);
}

/**
 * 是否需要把分页模式下尚未读取的剩余游戏全部拉取到内存。
 *
 * 只有在未筛选、未开启多选/文件夹/选择弹窗且使用库默认游标顺序
 * （`manual` 或 `title asc`）时，已翻到的前几页才等价于真实列表前缀；
 * 一旦启用搜索、筛选、其他排序、多选或文件夹视图，必须覆盖全部游戏。
 */
export function needsFullLibraryGames(input: {
  hasFilters: boolean;
  folderPage: boolean;
  selectMode: boolean;
  pickerOpen: boolean;
  sortKey: SortKey;
  sortDirection: SortDirection;
}): boolean {
  return (
    input.hasFilters ||
    input.folderPage ||
    input.selectMode ||
    input.pickerOpen ||
    (input.sortKey !== 'manual' && !(input.sortKey === 'title' && input.sortDirection === 'asc'))
  );
}
