import { useSyncExternalStore } from 'react';

import { backlogList } from './api';

/**
 * 待玩队列的 id 快照。
 *
 * 「加入待玩」有三个入口：库右键菜单、详情页下拉、待玩面板自己的选择框。前两个
 * 都需要判断「这部游戏是不是已经在队列里」，但它们并不持有队列列表——待玩面板
 * 可能还没展开，甚至当前根本不在库页。这里存一份共享的 id 集合：谁写入了新队列
 * 就把回包灌进来，其它入口读同一份，不必各自再发一次 IPC。
 *
 * 只存 id 而不是整行：菜单和详情页只关心「在不在队列里」，整行数据（封面、时长）
 * 是待玩面板自己的渲染数据，混进来只会让两边的刷新时机互相牵连。
 */
let ids: ReadonlySet<number> = new Set();
const listeners = new Set<() => void>();
const writeListeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** 当前快照。引用只在内容变化时更换，可以直接作为 `useSyncExternalStore` 的快照。 */
export function queuedGameIds(): ReadonlySet<number> {
  return ids;
}

/** 用一次读取的完整回包替换快照。不通知写入订阅者。 */
export function setQueuedGameIds(entries: readonly { id: number }[]): void {
  ids = new Set(entries.map((entry) => entry.id));
  emit();
}

/**
 * 记录一次成功的写操作，并通知待玩面板重新读取。
 *
 * 写和读分开通知：面板自己读回来的队列如果再触发它重读，就是一次自激循环。
 * 只有「别处刚加入/移出」才需要面板刷新自己的顺序与序号。
 */
export function applyQueuedGameIdsWrite(entries: readonly { id: number }[]): void {
  setQueuedGameIds(entries);
  for (const listener of [...writeListeners]) listener();
}

export function subscribeQueuedGameIds(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 订阅「别处写入过队列」，待玩面板据此重读列表。 */
export function subscribeQueuedGameWrites(listener: () => void): () => void {
  writeListeners.add(listener);
  return () => { writeListeners.delete(listener); };
}

let inFlight: Promise<void> | null = null;

/**
 * 读一次队列刷新快照。
 *
 * 并发调用共享同一个请求：右键菜单每次打开都会调它，连点几下不该排出一串
 * 相同的 `backlog_list`。读失败时保留上一次的快照——菜单里少一条「已在队列中」
 * 的提示，比整块菜单报错要好。
 */
export function refreshQueuedGameIds(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = backlogList()
    .then((entries) => { setQueuedGameIds(entries); })
    .catch(() => { /* 保留旧快照，等下一次入口再刷新 */ })
    .finally(() => { inFlight = null; });
  return inFlight;
}

/** 组件侧订阅：队列变化时重渲染。 */
export function useQueuedGameIds(): ReadonlySet<number> {
  return useSyncExternalStore(subscribeQueuedGameIds, queuedGameIds, queuedGameIds);
}
