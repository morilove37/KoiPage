import { ready } from '@/lib/db';
import { notifyLibraryDataChanged } from '@/lib/library-signal';
import { invoke } from '@/lib/logging';
import type { GameStatus } from '@/types/game';
export interface LibraryBatchPatch { status?: GameStatus; favorite?: boolean; addTagIds?: number[]; removeTagIds?: number[] }
export function gamesBatchUpdate(ids: number[], patch: LibraryBatchPatch): Promise<number> {
 return ready
   .then(() => invoke<number>('games_batch_update', { ids, patch }))
   // The shared library cache renders these rows; a batch edit made here or by
   // the AI 助手 has to invalidate it, same as a single `game_update`.
   .then(count => { notifyLibraryDataChanged(); return count; });
}

/**
 * Persist a hand-placed grid order.
 *
 * `order` is the visible row ids in screen order; the backend writes 1..n as
 * `sort_order` and skips ids it cannot find (another window may have deleted
 * one mid-drag). The library cache is invalidated because the grid reads the
 * new positions straight from the refetched rows.
 */
export function libraryOrderSet(order: number[]): Promise<number> {
 return ready
   .then(() => invoke<number>('library_order_set', { order }))
   .then(count => { notifyLibraryDataChanged(); return count; });
}

/** Clear every manual position, returning the grid to alphabetical order. */
export function libraryOrderReset(): Promise<void> {
 return ready
   .then(() => invoke<void>('library_order_reset'))
   .then(() => { notifyLibraryDataChanged(); });
}
