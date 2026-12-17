import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { gamesDelete } from '@/lib/db';

import type { Game } from '@/types/game';
import { rangeSelectedIds } from './selection-range';

export interface LibrarySelection {
  selectMode: boolean;
  setSelectMode: (value: boolean) => void;
  selectedIds: Set<number>;
  setSelectedIds: (value: Set<number>) => void;
  confirmBulkDelete: boolean;
  setConfirmBulkDelete: (value: boolean) => void;
  deleting: boolean;
  /**
   * Toggle one game. With `shiftKey` the click extends from the last anchor to
   * this game across the currently visible order (Shift+click range select).
   */
  toggleSelected: (gameId: number, shiftKey?: boolean) => void;
  selectAllVisible: () => void;
  invertSelection: () => void;
  clearSelection: () => void;
  exitSelectMode: () => void;
  selectedGames: Game[];
  selectedVisibleIds: number[];
  allVisibleSelected: boolean;
  bulkDelete: () => Promise<void>;
}

export interface LibrarySelectionOptions {
  visibleGames: Game[];
  reload: () => Promise<void>;
  setError: (message: string | null) => void;
  /** Localized notice for a delete that left some ids behind (another window removed them). */
  missingNotice?: (deleted: number, missing: number) => string;
}

/**
 * D4：Shift 连选的纯函数部分 —— 从锚点到目标（含两端）在可见顺序里的全部 id。
 *
 * 抽出来是为了能脱离 React 直接测：越界、锚点不在可见列表、同点重复点击
 * 这些边界在界面上很难手动复现。锚点或目标不在可见集合里时返回空数组，
 * 调用方据此退回普通单击语义。
 */
/** D4：Shift 连选的纯函数部分放在 `selection-range.ts`，方便脱离 React 直接测试。 */
export { rangeSelectedIds } from './selection-range';

/**
 * Multi-select for bulk deletion.
 *
 * Entries are pruned against what is currently visible: that matters because
 * this selection feeds a **destructive** action. If a hidden-but-still-selected
 * row survived a filter change, the delete confirmation would end up removing
 * games the user could not see.
 */
export function useLibrarySelection({ visibleGames, reload, setError, missingNotice }: LibrarySelectionOptions): LibrarySelection {
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** Last plainly-clicked game; the origin for Shift+click range selection. */
  const anchorGameId = useRef<number | null>(null);

  /** Drop selected ids that are no longer visible. */
  useEffect(() => {
    if (anchorGameId.current !== null && !visibleGames.some((game) => game.id === anchorGameId.current)) {
      anchorGameId.current = null;
    }
    setSelectedIds((current) => {
      if (current.size === 0) return current;
      const visible = new Set(visibleGames.map((game) => game.id));
      const next = new Set<number>();
      for (const id of current) if (visible.has(id)) next.add(id);
      // Only replace when something actually changed, so this cannot loop.
      return next.size === current.size ? current : next;
    });
  }, [visibleGames]);

  const toggleSelected = useCallback((gameId: number, shiftKey?: boolean) => {
    if (shiftKey) {
      const range = rangeSelectedIds(visibleGames.map((game) => game.id), anchorGameId.current, gameId);
      if (range.length > 0) {
        setSelectedIds((previous) => {
          const next = new Set(previous);
          for (const id of range) next.add(id);
          return next;
        });
        // Keep the original anchor so a subsequent Shift+click re-extends from it.
        return;
      }
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(gameId)) next.delete(gameId);
      else next.add(gameId);
      return next;
    });
    anchorGameId.current = gameId;
  }, [visibleGames]);

  /** Select every game currently passing the filters. */
  const selectAllVisible = useCallback(() => {
    setSelectedIds(new Set(visibleGames.map((game) => game.id)));
  }, [visibleGames]);

  /** Swap: everything visible that was not selected becomes selected. */
  const invertSelection = useCallback(() => {
    setSelectedIds((current) => {
      const next = new Set<number>();
      for (const game of visibleGames) if (!current.has(game.id)) next.add(game.id);
      return next;
    });
  }, [visibleGames]);

  const clearSelection = useCallback(() => {
    anchorGameId.current = null;
    setSelectedIds(new Set());
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    anchorGameId.current = null;
    setSelectedIds(new Set());
  }, []);

  /** Games backing the current selection, in display order (for the confirm). */
  const selectedGames = useMemo(
    () => visibleGames.filter((game) => selectedIds.has(game.id)),
    [visibleGames, selectedIds],
  );
  const selectedVisibleIds = useMemo(() => selectedGames.map((game) => game.id), [selectedGames]);
  const allVisibleSelected = visibleGames.length > 0 && selectedGames.length === visibleGames.length;

  const bulkDelete = useCallback(async () => {
    const ids = selectedVisibleIds;
    if (ids.length === 0) return;
    setDeleting(true);
    setError(null);
    try {
      const result = await gamesDelete(ids);
      setConfirmBulkDelete(false);
      anchorGameId.current = null;
      setSelectedIds(new Set());
      // Leaving select mode after a delete avoids a stale "已选 0 部" toolbar.
      setSelectMode(false);
      await reload();
      if (result.missing.length > 0) {
        setError(missingNotice ? missingNotice(result.deleted, result.missing.length)
          : `已删除 ${result.deleted} 部；另有 ${result.missing.length} 部已不存在（可能被其他窗口删除）。`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setConfirmBulkDelete(false);
    } finally {
      setDeleting(false);
    }
  }, [selectedVisibleIds, reload, setError, missingNotice]);

  return {
    selectMode,
    setSelectMode,
    selectedIds,
    setSelectedIds,
    confirmBulkDelete,
    setConfirmBulkDelete,
    deleting,
    toggleSelected,
    selectAllVisible,
    invertSelection,
    clearSelection,
    exitSelectMode,
    selectedGames,
    selectedVisibleIds,
    allVisibleSelected,
    bulkDelete,
  };
}
