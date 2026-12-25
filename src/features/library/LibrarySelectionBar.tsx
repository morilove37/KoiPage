import { useTranslate } from "@/lib/i18n";
import { Button } from '@/components/ui/button';
import { LabeledSelect } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';

import { folderPath, getFolderMode } from './folders';
import type { LibraryFolder } from './folders';
import { statusOptions } from './library-sort';
import { useStatusLabel } from '@/features/i18n/status-label';
import type { GameStatus, Tag } from '@/types/game';

export interface LibrarySelectionBarProps {
  folderPage: boolean;
  folders: LibraryFolder[];
  activeFolder: string;
  foldersLoaded: boolean;
  folderBusy: boolean;
  loading: boolean;
  tags: Tag[];
  tagName: (name: string) => string;
  selectedCount: number;
  selectedGameCount: number;
  visibleCount: number;
  allVisibleSelected: boolean;
  batchBusy: boolean;
  batchStatus: string;
  batchTag: string;
  folderTarget: string;
  onBatchStatusChange: (value: string) => void;
  onBatchTagChange: (value: string) => void;
  onFolderTargetChange: (value: string) => void;
  onApplyStatus: (status: GameStatus) => void;
  onApplyFavorite: (favorite: boolean) => void;
  onAddTag: (tagId: number) => void;
  onRemoveTag: (tagId: number) => void;
  onAddToFolder: (folderId: string) => void;
  onRemoveFromActiveFolder: () => void;
  onSelectAll: () => void;
  onInvertSelection: () => void;
  onClearSelection: () => void;
  onRequestDelete: () => void;
}

export function LibrarySelectionBar({
  folderPage,
  folders,
  activeFolder,
  foldersLoaded,
  folderBusy,
  loading,
  tags,
  tagName,
  selectedCount,
  selectedGameCount,
  visibleCount,
  allVisibleSelected,
  batchBusy,
  batchStatus,
  batchTag,
  folderTarget,
  onBatchStatusChange,
  onBatchTagChange,
  onFolderTargetChange,
  onApplyStatus,
  onApplyFavorite,
  onAddTag,
  onRemoveTag,
  onAddToFolder,
  onRemoveFromActiveFolder,
  onSelectAll,
  onInvertSelection,
  onClearSelection,
  onRequestDelete,
}: LibrarySelectionBarProps) {
  const t = useTranslate();
  const statusLabelOf = useStatusLabel();
  // Only folders that hold games themselves accept a bulk drop; folder-only
  // containers would silently absorb the selection into a hidden child list.
  const assignable = folders.filter(
    (folder) => getFolderMode(folders, folder.id) !== 'folders' && getFolderMode(folders, folder.id) !== 'mixed',
  );
  const targetAssignable = assignable.some((folder) => folder.id === folderTarget);
  const hasActiveFolder = folders.some((folder) => folder.id === activeFolder);
  const busyReason = (folderBusy || batchBusy || loading) ? t("disabledReason.busyWorking") : null;
  const needGamesReason = !selectedGameCount ? t("disabledReason.selectGamesFirst") : null;
  const addToFolderReason = !foldersLoaded || folderBusy || batchBusy || loading
    ? t("disabledReason.busyWorking")
    : needGamesReason ?? (!targetAssignable ? t("disabledReason.chooseTargetFolder") : null);
  const removeFolderReason = !foldersLoaded || folderBusy || batchBusy || loading
    ? t("disabledReason.busyWorking")
    : needGamesReason;
  const setStatusReason = batchBusy
    ? t("disabledReason.busyWorking")
    : needGamesReason ?? (!batchStatus ? t("disabledReason.chooseStatusFirst") : null);
  const favoriteReason = batchBusy ? t("disabledReason.busyWorking") : needGamesReason;
  const tagReason = batchBusy
    ? t("disabledReason.busyWorking")
    : needGamesReason ?? (!batchTag ? t("disabledReason.chooseTagFirst") : null);
  const selectAllReason = visibleCount === 0
    ? t("libraryHeader.noGamesAvailableToSelect")
    : allVisibleSelected ? t("disabledReason.allVisibleSelected") : null;
  const invertReason = visibleCount === 0 ? t("libraryHeader.noGamesAvailableToSelect") : null;
  const clearOrDeleteReason = batchBusy ? t("disabledReason.busyWorking") : selectedCount === 0 ? t("disabledReason.selectGamesFirst") : null;

  return (
    <div className="sticky top-0 z-30 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2 shadow-sm motion-safe:animate-[fade-in_160ms_ease-out]">
      <span className="text-sm font-medium tabular-nums" aria-live="polite" aria-atomic="true">{t("collectionImport.selected")} {selectedCount} {t("friends.gamesUnit")} </span>
      <span className="text-xs text-muted-foreground">{t("librarySelectionBar.showing")} {visibleCount} {t("librarySelectionBar.label")}</span>
      <div className="ml-auto flex flex-wrap items-center gap-2" aria-busy={batchBusy}>
        {/* D4：只要存在可装入游戏的文件夹，在游戏库页也给出「加入文件夹」；
            只有确实身处某个文件夹/状态/社团视图时才显示「移出当前文件夹」。 */}
        {assignable.length > 0 ? (
          <>
            <LabeledSelect
              label={t("librarySelectionBar.bulkFolderActions")}
              className="w-48"
              value={folderTarget}
              onValueChange={onFolderTargetChange}
              options={[
                { value: '', label: t("ui.chooseFolder") },
                ...assignable.map((folder) => ({
                  value: folder.id,
                  label: folderPath(folders, folder.id).map((item) => item.name).join(' / '),
                })),
              ]}
            />
            <Tooltip content={addToFolderReason}>
              <Button
                variant="outline"
                disabled={!foldersLoaded || !selectedGameCount || !targetAssignable || folderBusy || batchBusy || loading}
                onClick={() => onAddToFolder(folderTarget)}
              >{t("librarySelectionBar.addToFolder")} </Button>
            </Tooltip>
          </>
        ) : null}
        {hasActiveFolder && (folderPage || assignable.length > 0) ? (
          <Tooltip content={removeFolderReason}>
            <Button
              variant="outline"
              disabled={!foldersLoaded || !selectedGameCount || folderBusy || batchBusy || loading}
              onClick={onRemoveFromActiveFolder}
            >{t("librarySelectionBar.removeFromCurrentFolder")} </Button>
          </Tooltip>
        ) : null}
        <LabeledSelect
          label={t("librarySelectionBar.bulkStatusChange")}
          className="w-28"
          value={batchStatus}
          onValueChange={onBatchStatusChange}
          options={[
            { value: '', label: t("librarySelectionBar.chooseStatus") },
            ...statusOptions(t, statusLabelOf).filter((option) => option.value !== ''),
          ]}
        />
        <Tooltip content={setStatusReason}>
          <Button variant="outline" disabled={!selectedGameCount || !batchStatus || batchBusy} onClick={() => onApplyStatus(batchStatus as GameStatus)}>{t("librarySelectionBar.setStatus")} </Button>
        </Tooltip>
        <Tooltip content={favoriteReason}>
          <Button variant="outline" disabled={!selectedGameCount || batchBusy} onClick={() => onApplyFavorite(true)}>{t("detailHeader.favorite")} </Button>
        </Tooltip>
        <Tooltip content={favoriteReason}>
          <Button variant="outline" disabled={!selectedGameCount || batchBusy} onClick={() => onApplyFavorite(false)}>{t("gameCard.removeFromFavorites")} </Button>
        </Tooltip>
        <LabeledSelect
          label={t("librarySelectionBar.bulkTagActions")}
          className="w-28"
          value={batchTag}
          onValueChange={onBatchTagChange}
          options={[{ value: '', label: t("librarySelectionBar.selectTag") }, ...tags.map((tag) => ({ value: String(tag.id), label: tagName(tag.name) }))]}
        />
        <Tooltip content={tagReason}>
          <Button variant="outline" disabled={!selectedGameCount || !batchTag || batchBusy} onClick={() => onAddTag(Number(batchTag))}>{t("tags.addTag")} </Button>
        </Tooltip>
        <Tooltip content={tagReason}>
          <Button variant="outline" disabled={!selectedGameCount || !batchTag || batchBusy} onClick={() => onRemoveTag(Number(batchTag))}>{t("librarySelectionBar.removeTag")} </Button>
        </Tooltip>
        <Tooltip content={selectAllReason}>
          <Button variant="outline" onClick={onSelectAll} disabled={visibleCount === 0 || allVisibleSelected}>
            {allVisibleSelected ? t("librarySelectionBar.allSelected") : t("common.selectAll")}
          </Button>
        </Tooltip>
        <Tooltip content={invertReason}>
          <Button variant="outline" onClick={onInvertSelection} disabled={visibleCount === 0}>{t("librarySelectionBar.invertSelection")} </Button>
        </Tooltip>
        <Tooltip content={clearOrDeleteReason ?? busyReason}>
          <Button variant="outline" onClick={onClearSelection} disabled={selectedCount === 0 || batchBusy}>{t("librarySelectionBar.clearSelection")} </Button>
        </Tooltip>
        <Tooltip content={clearOrDeleteReason ?? busyReason}>
          <Button variant="destructive" onClick={onRequestDelete} disabled={selectedCount === 0 || batchBusy}>{t("librarySelectionBar.deleteSelected")}{selectedCount > 0 ? `（${selectedCount}）` : ''}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
