import { currentTranslate } from "../../lib/i18n-runtime.ts";
/**
 * 列表模式的列定义。
 *
 * 表头原来写在 `LibraryResults` 里、单元格写在 `GameRow` 里，两边各写一遍宽度，
 * 改一处就会错位。这里按列表容器的可用宽度给出三档列集，表头和数据行都按
 * `key` 渲染同一份 `className`，宽度和对齐不可能再走散。
 *
 * 分档依据是**容器**宽度而不是窗口宽度：侧栏可折叠、窗口可缩放，只有容器
 * 自己知道还剩多少横向空间。
 */

/** 列表密度：窄栏只有作品信息与操作，宽栏才是完整表格。 */
export type ListDensity = 'narrow' | 'medium' | 'wide';

export type ListColumnKey =
  | 'select'
  | 'cover'
  | 'title'
  | 'developer'
  | 'status'
  | 'rating'
  | 'playTime'
  | 'lastPlayed'
  | 'censor'
  | 'favorite'
  | 'actions';

export interface ListColumn {
  key: ListColumnKey;
  /** 表头文案；空串表示这一列只有内容、不需要标题。 */
  label: string;
  /** 表头与单元格共用的宽度/对齐类。 */
  className: string;
}

/**
 * 密度门槛（列表容器内容宽度，单位 px）。
 *
 * 960 宽的窗口扣掉侧栏与页面内边距后约 700，落在 medium——正是「作品、状态、
 * 评分、时长、操作」这套列需要的宽度；再窄就只剩作品信息与操作。
 */
export const LIST_MEDIUM_MIN_WIDTH = 640;
export const LIST_WIDE_MIN_WIDTH = 940;

export function listDensity(width: number): ListDensity {
  if (!Number.isFinite(width) || width < LIST_MEDIUM_MIN_WIDTH) return 'narrow';
  return width < LIST_WIDE_MIN_WIDTH ? 'medium' : 'wide';
}

const COLUMNS: Record<ListColumnKey, ListColumn> = {
  select: { key: 'select', label: '', className: 'w-4 shrink-0' },
  cover: { key: 'cover', label: '', className: 'w-8 shrink-0' },
  title: { key: 'title', label: currentTranslate("libraryColumns.game"), className: 'min-w-0 flex-1' },
  developer: { key: 'developer', label: currentTranslate("info.developer"), className: 'w-32 shrink-0' },
  status: { key: 'status', label: currentTranslate("common.status"), className: 'w-20 shrink-0' },
  rating: { key: 'rating', label: currentTranslate("relations.rating"), className: 'w-14 shrink-0 text-right' },
  playTime: { key: 'playTime', label: currentTranslate("detailSummary.playtime"), className: 'w-24 shrink-0 text-right' },
  lastPlayed: { key: 'lastPlayed', label: currentTranslate("detailSummary.lastPlayed"), className: 'w-28 shrink-0 text-right' },
  censor: { key: 'censor', label: currentTranslate("libraryColumns.cover"), className: 'w-20 shrink-0 text-center' },
  favorite: { key: 'favorite', label: '', className: 'w-8 shrink-0' },
  actions: { key: 'actions', label: '', className: 'w-9 shrink-0' },
};

/**
 * 某一档密度下的列顺序。
 *
 * 中等与窄栏把开发商、最近游玩、评分、时长并进标题下方的次要信息，所以它们
 * 不再是独立列；多选模式下首列换成勾选框，封面列仍然保留（那是行的视觉锚点）。
 */
export function listColumns(density: ListDensity, options: { selectMode: boolean }): readonly ListColumn[] {
  const head = options.selectMode ? [COLUMNS.select, COLUMNS.cover] : [COLUMNS.cover];
  if (density === 'wide') {
    return [
      ...head,
      COLUMNS.title,
      COLUMNS.developer,
      COLUMNS.status,
      COLUMNS.rating,
      COLUMNS.playTime,
      COLUMNS.lastPlayed,
      ...(options.selectMode ? [] : [COLUMNS.censor]),
      COLUMNS.favorite,
    ];
  }
  if (density === 'medium') {
    return [...head, COLUMNS.title, COLUMNS.status, COLUMNS.rating, COLUMNS.playTime, COLUMNS.favorite, ...(options.selectMode ? [] : [COLUMNS.actions])];
  }
  return [...head, COLUMNS.title, COLUMNS.status, COLUMNS.favorite, ...(options.selectMode ? [] : [COLUMNS.actions])];
}
