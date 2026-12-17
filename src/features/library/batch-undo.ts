/**
 * D4：批量修改后的「撤销」快照。
 *
 * 批量改状态 / 收藏 / 标签之前，先把受影响游戏的旧值记下来；用户点「撤销」时
 * 按快照逐项写回。纯函数、无 React 依赖，方便用 node:test 覆盖。
 *
 * 为什么按 id 记旧值而不是只存一份反向 patch：同一批里各游戏原来的状态/收藏
 * 可能各不相同（例如只筛了「在玩」再全选），反向 patch 必须逐项还原，不能把
 * 整批统一设成某个值。标签则按后端语义做集合差：加过的减掉、减过的加回，
 * 用户在这期间手动动过的其他标签不受影响。
 */
import type { LibraryBatchPatch } from './api';
import type { Game } from '@/types/game';

export interface BatchUndoTarget {
  id: number;
  /** 修改前的状态；只有 patch 动了状态时才需要。 */
  status?: Game['status'];
  /** 修改前的收藏值（0/1）；只有 patch 动了收藏时才需要。 */
  favorite?: number;
  /** 修改前的标签集合；只有 patch 动了标签时才需要。 */
  tagIds?: number[];
}

export interface BatchUndoSnapshot {
  /** 递增序号，用作 PersistentToast 的 key，让相同的文案也能重新弹出。 */
  revision: number;
  /** 实际被改动的游戏数量（以后端返回为准，可能少于请求数）。 */
  count: number;
  /** 这次批量修改本身，撤销时据此决定反向操作。 */
  patch: LibraryBatchPatch;
  targets: BatchUndoTarget[];
}

/**
 * 在提交批量修改前采集快照。`ids` 是要修改的游戏；`games` 是当前内存里的行，
 * `tagsByGame` 是 `[gameId] -> tagIds`。找不到的行直接跳过（后端也会跳过）。
 */
export function createBatchUndoSnapshot(
  revision: number,
  patch: LibraryBatchPatch,
  ids: readonly number[],
  games: readonly Game[],
  tagsByGame: ReadonlyMap<number, number[]>,
): BatchUndoSnapshot {
  const byId = new Map(games.map((game) => [game.id, game]));
  const targets: BatchUndoTarget[] = [];
  for (const id of ids) {
    const game = byId.get(id);
    if (!game) continue;
    const target: BatchUndoTarget = { id };
    if (patch.status !== undefined) target.status = game.status;
    if (patch.favorite !== undefined) target.favorite = game.favorite;
    if (patch.addTagIds?.length || patch.removeTagIds?.length) target.tagIds = [...(tagsByGame.get(id) ?? [])];
    targets.push(target);
  }
  return { revision, count: ids.length, patch, targets };
}

/** 这次批量修改是否可撤销：至少动了一个可还原的字段。 */
export function canUndoBatch(patch: LibraryBatchPatch): boolean {
  return patch.status !== undefined
    || patch.favorite !== undefined
    || Boolean(patch.addTagIds?.length)
    || Boolean(patch.removeTagIds?.length);
}

/**
 * 把快照翻译成「逐游戏写回」的操作计划。
 *
 * 状态/收藏是单字段覆盖，按原值写回即可；标签是集合操作，撤销时交换加减：
 * 原本 add 的现在 remove，原本 remove 的现在 add。若一次修改里同一个标签既
 * 加又减（调用方不应这样做，但后端不保证拒绝），以「加」优先，撤销时只减。
 */
export interface BatchUndoPlanItem {
  id: number;
  status?: Game['status'];
  favorite?: number;
  addTagIds?: number[];
  removeTagIds?: number[];
}

export function planBatchUndo(snapshot: BatchUndoSnapshot): BatchUndoPlanItem[] {
  const added = snapshot.patch.addTagIds ?? [];
  const removed = snapshot.patch.removeTagIds ?? [];
  const undoAdd = removed.filter((tagId) => !added.includes(tagId));
  const undoRemove = added;
  return snapshot.targets.map((target) => {
    const item: BatchUndoPlanItem = { id: target.id };
    if (target.status !== undefined) item.status = target.status;
    if (target.favorite !== undefined) item.favorite = target.favorite;
    if (target.tagIds !== undefined) {
      if (undoAdd.length) item.addTagIds = [...undoAdd];
      if (undoRemove.length) item.removeTagIds = [...undoRemove];
    }
    return item;
  });
}

/** 把操作计划拆成可直接发给 `games_batch_update` 的分组：每个游戏一条 patch。 */
export function batchUndoPatches(snapshot: BatchUndoSnapshot): Array<{ ids: number[]; patch: LibraryBatchPatch }> {
  const result: Array<{ ids: number[]; patch: LibraryBatchPatch }> = [];
  for (const item of planBatchUndo(snapshot)) {
    const patch: LibraryBatchPatch = {};
    if (item.status !== undefined) patch.status = item.status;
    if (item.favorite !== undefined) patch.favorite = item.favorite === 1;
    if (item.addTagIds?.length) patch.addTagIds = item.addTagIds;
    if (item.removeTagIds?.length) patch.removeTagIds = item.removeTagIds;
    if (Object.keys(patch).length === 0) continue;
    result.push({ ids: [item.id], patch });
  }
  return result;
}
