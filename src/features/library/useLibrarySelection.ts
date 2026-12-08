import { useCallback, useEffect, useMemo, useState } from 'react';

import { gamesDelete } from '@/lib/db';

import type { Game } from '@/types/game';

export interface LibrarySelection {
  selectMode: boolean;
  setSelectMode: (value: boolean) => void;
  selectedIds: Set<number>;
  setSelectedIds: (value: Set<number>) => void;
  confirmBulkDelete: boolean;
  setConfirmBulkDelete: (value: boolean) => void;
  deleting: boolean;
  toggleSelected: (gameId: number) => void;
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
}

/**
 * Multi-select for bulk deletion.
 *
 * Entries are pruned against what is currently visible: that matters because
 * this selection feeds a **destructive** action. If a hidden-but-still-selected
 * row survived a filter change, the delete confirmation would end up removing
 * games the user could not see.
 */
export function useLibrarySelection({ visibleGames, reload, setError }: LibrarySelectionOptions): LibrarySelection {
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  /** Drop selected ids that are no longer visible. */
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) return current;
      const visible = new Set(visibleGames.map((game) => game.id));
      const next = new Set<number>();
      for (const id of current) if (visible.has(id)) next.add(id);
      // Only replace when something actually changed, so this cannot loop.
      return next.size === current.size ? current : next;
    });
  }, [visibleGames]);

  const toggleSelected = useCallback((gameId: number) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(gameId)) next.delete(gameId);
      else next.add(gameId);
      return next;
    });
  }, []);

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

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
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
      setSelectedIds(new Set());
      // Leaving select mode after a delete avoids a stale "已选 0 部" toolbar.
      setSelectMode(false);
      await reload();
      if (result.missing.length > 0) {
        setError(`已删除 ${result.deleted} 部；另有 ${result.missing.length} 部已不存在（可能被其他窗口删除）。`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setConfirmBulkDelete(false);
    } finally {
      setDeleting(false);
    }
  }, [selectedVisibleIds, reload, setError]);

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
