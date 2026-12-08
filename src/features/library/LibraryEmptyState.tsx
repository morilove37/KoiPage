import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/card';

export interface LibraryEmptyStateProps {
  /** Nothing imported at all — offer the scan flow. */
  libraryEmpty: boolean;
  folderPage: boolean;
  customFolderView: boolean;
  /** No filter is narrowing the result, so the folder itself is empty. */
  unfiltered: boolean;
  foldersReady: boolean;
  onAddGame: () => void;
  onPickFolderGames: () => void;
  onResetFilters: () => void;
}

/**
 * Two different "nothing here" stories: an empty library needs an import path,
 * while an empty result set needs a way back to the unfiltered view.
 */
export function LibraryEmptyState({
  libraryEmpty,
  folderPage,
  customFolderView,
  unfiltered,
  foldersReady,
  onAddGame,
  onPickFolderGames,
  onResetFilters,
}: LibraryEmptyStateProps) {
  if (libraryEmpty) {
    return (
      <EmptyState
        title="游戏库还是空的"
        description="选择一个或多个 exe，或者扫描装着 galgame 的目录。"
        action={<Button onClick={onAddGame}>添加游戏</Button>}
      />
    );
  }

  const folderIsEmpty = folderPage && customFolderView && unfiltered;
  const pickFolderGames = customFolderView && unfiltered;
  return (
    <EmptyState
      title={folderIsEmpty ? '此文件夹内暂无游戏' : '没有匹配的游戏'}
      description={pickFolderGames ? '点击「直接添加游戏」，从库中选择游戏加入当前文件夹。' : '换个关键词，或清除当前筛选条件。'}
      action={
        <Button
          variant="outline"
          disabled={pickFolderGames && !foldersReady}
          onClick={pickFolderGames ? onPickFolderGames : onResetFilters}
        >
          {pickFolderGames ? '直接添加游戏' : '清除筛选'}
        </Button>
      }
    />
  );
}
