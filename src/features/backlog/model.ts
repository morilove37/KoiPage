/**
 * 待玩队列的纯逻辑：移动、去重、越界、重排序号。
 *
 * 这些函数不碰 IPC，也不依赖 React，所有状态变化都返回新数组而不是原地修改 ——
 * 队列是 React 里的一块渲染数据，原地 `splice` 会让引用不变，组件不会重渲染。
 * 放在这里也让 `node --test` 能直接覆盖边界情况（移到顶部、移到底部、空队列、
 * 重复 id）。
 */

import type { BacklogEntry } from "./api";

/** 队列项的最小形状：只要 id，便于测试里用假数据。 */
export interface QueueItem {
  id: number;
}

/** `delta` 的合法取值：一次只走一格。 */
export const STEP = 1;

/**
 * 把 `index` 处的元素移动 `delta` 格。
 *
 * 越界时返回**同一引用**的浅拷贝（内容相同）：调用方用 `===` 判断有没有变化，
 * 就能避免在顶部继续点「上移」时白跑一次 IPC。
 */
export function moveItem<T>(items: readonly T[], index: number, delta: number): T[] {
  const next = items.slice();
  const from = Math.round(index);
  const step = Math.trunc(delta);
  if (!Number.isFinite(from) || !Number.isFinite(step) || step === 0) return next;
  if (from < 0 || from >= next.length) return next;
  const to = from + step;
  if (to < 0 || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** 按 id 找位置；找不到返回 -1。 */
export function indexOfId<T extends QueueItem>(items: readonly T[], id: number): number {
  return items.findIndex((item) => item.id === id);
}

/**
 * 按 id 移动一格。
 *
 * 返回 `{ items, moved }`：`moved === false` 表示没找到或已经在边界，界面据此
 * 决定要不要调用后端（也可以据此给出「已经在最前面了」的提示）。
 */
export function moveById<T extends QueueItem>(
  items: readonly T[],
  id: number,
  delta: number,
): { items: T[]; moved: boolean } {
  const index = indexOfId(items, id);
  if (index < 0) return { items: items.slice(), moved: false };
  const next = moveItem(items, index, delta);
  const moved = next.some((item, position) => items[position]?.id !== item.id);
  return { items: next, moved };
}

/** 能否上移：不在顶部。 */
export function canMoveUp(items: readonly QueueItem[], id: number): boolean {
  const index = indexOfId(items, id);
  return index > 0;
}

/** 能否下移：不在队尾。 */
export function canMoveDown(items: readonly QueueItem[], id: number): boolean {
  const index = indexOfId(items, id);
  return index >= 0 && index < items.length - 1;
}

/**
 * 去重：同一部游戏只保留第一次出现的那条。
 *
 * 数据库用 `game_id` 做主键，正常不会重复；但本地乐观更新与后端回包竞态时可能
 * 短暂拼出重复项，渲染前先过一遍这里，React 的 key 才不会撞。
 */
export function dedupeById<T extends QueueItem>(items: readonly T[]): T[] {
  const seen = new Set<number>();
  const result: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

/** 判断某部游戏是否已在队列里。 */
export function isQueued(items: readonly QueueItem[], id: number): boolean {
  return items.some((item) => item.id === id);
}

export function newBacklogGameIds(ids: readonly number[], queue: readonly QueueItem[]): number[] {
  const queued = new Set(queue.map(item => item.id));
  return [...new Set(ids)].filter(id => !queued.has(id));
}

/**
 * 把 `position` 重排成 1..n。
 *
 * 后端每次写入都会重排，所以这里主要是给乐观更新用：前端本地先移动再重排，
 * 界面上的序号立刻正确，等后端回包再覆盖。
 */
export function normalizePositions<T extends QueueItem>(items: readonly T[]): (T & { position: number })[] {
  return items.map((item, index) => ({ ...item, position: index + 1 }));
}

/** 队列总时长，用于列表底部的小结。 */
export function totalPlayTime(items: readonly Pick<BacklogEntry, "playTimeSeconds">[]): number {
  return items.reduce((sum, item) => sum + Math.max(0, item.playTimeSeconds), 0);
}

/**
 * 从游戏列表里筛出还没进队列的候选。
 *
 * 「待玩」面板旁边可能有个「从库里挑一部」的入口，已经排队的游戏不该再出现在
 * 候选里，否则用户会以为点了没反应（后端是幂等的，确实什么都不会发生）。
 */
export function queueCandidates<T extends QueueItem>(library: readonly T[], queue: readonly QueueItem[]): T[] {
  const queued = new Set(queue.map((item) => item.id));
  return library.filter((game) => !queued.has(game.id));
}

/** 候选列表里能参与搜索的字段；`Game` 的这三个字段都可空。 */
export interface SearchableCandidate extends QueueItem {
  title: string;
  originalTitle?: string | null;
  developer?: string | null;
}

/**
 * 候选 + 关键词过滤，供「添加游戏」对话框使用。
 *
 * 搜索命中标题、原名与开发商三个字段：用户可能记得的是日文原名或社团名，
 * 只匹配标题会让他以为库里没有这部游戏。空关键词表示不过滤，仍然排除已排队的项。
 */
export function filterQueueCandidates<T extends SearchableCandidate>(
  library: readonly T[],
  queue: readonly QueueItem[],
  search: string,
): T[] {
  const needle = search.trim().toLowerCase();
  const candidates = queueCandidates(library, queue);
  if (!needle) return candidates;
  return candidates.filter((game) =>
    [game.title, game.originalTitle, game.developer].some((value) => value?.toLowerCase().includes(needle)),
  );
}
