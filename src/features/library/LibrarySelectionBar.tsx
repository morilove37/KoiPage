import { Button } from '@/components/ui/button';
import { LabeledSelect } from '@/components/ui/select';

import { folderPath, getFolderMode } from './folders';
import type { LibraryFolder } from './folders';
import { STATUS_OPTIONS } from './library-sort';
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
  // Only folders that hold games themselves accept a bulk drop; folder-only
  // containers would silently absorb the selection into a hidden child list.
  const assignable = folders.filter(
    (folder) => getFolderMode(folders, folder.id) !== 'folders' && getFolderMode(folders, folder.id) !== 'mixed',
  );
  const targetAssignable = assignable.some((folder) => folder.id === folderTarget);
  const hasActiveFolder = folders.some((folder) => folder.id === activeFolder);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2 motion-safe:animate-[fade-in_160ms_ease-out]">
      <span className="text-sm font-medium tabular-nums" aria-live="polite" aria-atomic="true">
        已选 {selectedCount} 部
      </span>
      <span className="text-xs text-muted-foreground">（当前显示 {visibleCount} 部）</span>
      <div className="ml-auto flex flex-wrap items-center gap-2" aria-busy={batchBusy}>
        {folderPage ? (
          <>
            <LabeledSelect
              label="批量文件夹"
              className="w-48"
              value={folderTarget}
              onValueChange={onFolderTargetChange}
              options={[
                { value: '', label: '选择文件夹' },
                ...assignable.map((folder) => ({
                  value: folder.id,
                  label: folderPath(folders, folder.id).map((item) => item.name).join(' / '),
                })),
              ]}
            />
            <Button
              variant="outline"
              disabled={!foldersLoaded || !selectedGameCount || !targetAssignable || folderBusy || batchBusy || loading}
              onClick={() => onAddToFolder(folderTarget)}
            >
              加入文件夹
            </Button>
            <Button
              variant="outline"
              disabled={!foldersLoaded || !selectedGameCount || !hasActiveFolder || folderBusy || batchBusy || loading}
              onClick={onRemoveFromActiveFolder}
            >
              移出当前文件夹
            </Button>
          </>
        ) : null}
        <LabeledSelect
          label="批量状态"
          className="w-28"
          value={batchStatus}
          onValueChange={onBatchStatusChange}
          options={[{ value: '', label: '选择状态' }, ...STATUS_OPTIONS.slice(1)]}
        />
        <Button variant="outline" disabled={!selectedGameCount || !batchStatus || batchBusy} onClick={() => onApplyStatus(batchStatus as GameStatus)}>
          设定状态
        </Button>
        <Button variant="outline" disabled={!selectedGameCount || batchBusy} onClick={() => onApplyFavorite(true)}>
          收藏
        </Button>
        <Button variant="outline" disabled={!selectedGameCount || batchBusy} onClick={() => onApplyFavorite(false)}>
          取消收藏
        </Button>
        <LabeledSelect
          label="批量标签"
          className="w-28"
          value={batchTag}
          onValueChange={onBatchTagChange}
          options={[{ value: '', label: '选择标签' }, ...tags.map((tag) => ({ value: String(tag.id), label: tagName(tag.name) }))]}
        />
        <Button variant="outline" disabled={!selectedGameCount || !batchTag || batchBusy} onClick={() => onAddTag(Number(batchTag))}>
          添加标签
        </Button>
        <Button variant="outline" disabled={!selectedGameCount || !batchTag || batchBusy} onClick={() => onRemoveTag(Number(batchTag))}>
          移除标签
        </Button>
        <Button variant="outline" onClick={onSelectAll} disabled={visibleCount === 0 || allVisibleSelected}>
          {allVisibleSelected ? '已全选' : '全选'}
        </Button>
        <Button variant="outline" onClick={onInvertSelection} disabled={visibleCount === 0}>
          反选
        </Button>
        <Button variant="outline" onClick={onClearSelection} disabled={selectedCount === 0 || batchBusy}>
          清除选择
        </Button>
        <Button variant="destructive" onClick={onRequestDelete} disabled={selectedCount === 0 || batchBusy}>
          删除选中{selectedCount > 0 ? `（${selectedCount}）` : ''}
        </Button>
      </div>
    </div>
  );
}
