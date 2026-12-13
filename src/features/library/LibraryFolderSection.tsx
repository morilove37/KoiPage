import { useTranslate } from "@/lib/i18n";
import { BackButton } from '@/components/ui/back-button';

import { FolderPanel } from './FolderPanel';
import { FolderTile } from './FolderTile';
import { SocietyFolderTile } from './SocietyFolderTile';
import type { FolderDropProps } from './useFolderDrag';
import type { LibraryFolder } from './folders';
import type { FolderStatistics } from './folder-operations';
import type { FolderTab } from './library-filter';

export interface LibraryFolderSectionProps {
  folderTab: FolderTab;
  folderOverview: boolean;
  customFolderView: boolean;
  folders: LibraryFolder[];
  activeFolder: string;
  foldersLoaded: boolean;
  folderBusy: boolean;
  loading: boolean;
  batchBusy: boolean;
  childFolders: LibraryFolder[];
  folderStats: ReadonlyMap<string, FolderStatistics>;
  societyFolders: ReadonlyArray<{ name: string; value: string; gameIds: number[] }>;
  statusFolders: ReadonlyArray<{ value: string; name: string; count: number }>;
  canReset: boolean;
  gameCount: number;
  dropProps: (folderId: string) => FolderDropProps;
  onResetFolder: () => Promise<boolean>;
  onMoveFolder: () => void;
  onClassify: () => void;
  onStatusTab: () => void;
  onSocietyTab: () => void;
  onSelectFolder: (id: string) => void;
  onSaveFolders: (folders: LibraryFolder[]) => Promise<boolean>;
  onOpenFolder: (id: string) => void;
  onOpenStatusFolder: (value: string) => void;
  onOpenSociety: (value: string) => void;
}

export function LibraryFolderSection({
  folderTab,
  folderOverview,
  customFolderView,
  folders,
  activeFolder,
  foldersLoaded,
  folderBusy,
  loading,
  batchBusy,
  childFolders,
  folderStats,
  societyFolders,
  statusFolders,
  canReset,
  gameCount,
  dropProps,
  onResetFolder,
  onMoveFolder,
  onClassify,
  onStatusTab,
  onSocietyTab,
  onSelectFolder,
  onSaveFolders,
  onOpenFolder,
  onOpenStatusFolder,
  onOpenSociety,
}: LibraryFolderSectionProps) {
  const t = useTranslate();
  return (
    <>
      <FolderPanel
        folders={folders}
        active={activeFolder}
        society={folderTab === 'society'}
        statusMode={folderTab === 'status'}
        busy={!foldersLoaded || folderBusy || loading || batchBusy}
        dropProps={dropProps}
        canReset={canReset}
        onReset={onResetFolder}
        onMove={onMoveFolder}
        onClassify={onClassify}
        onStatus={onStatusTab}
        onSociety={onSocietyTab}
        onSelect={onSelectFolder}
        onSave={onSaveFolders}
      />
      {customFolderView ? (
        childFolders.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-4" aria-label={t("libraryFolder.subfolders")}>
            {childFolders.map((folder) => (
              <FolderTile
                key={folder.id}
                name={folder.name}
                count={folderStats.get(folder.id)?.gameCount ?? 0}
                interaction={dropProps(folder.id)}
                description={t("libraryFolder.subfolders2", { count: folderStats.get(folder.id)?.childCount ?? 0 })}
                onClick={() => onOpenFolder(folder.id)}
              />
            ))}
          </div>
        ) : null
      ) : folderOverview && folderTab === 'status' ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-4">
          {statusFolders.map((folder) => (
            <FolderTile key={folder.value} name={folder.name} count={folder.count} status={folder.value} total={gameCount} onClick={() => onOpenStatusFolder(folder.value)} />
          ))}
        </div>
      ) : folderOverview ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-4">
          {societyFolders.map((folder) => (
            <SocietyFolderTile
              key={folder.value}
              name={folder.name}
              value={folder.value}
              count={folder.gameIds.length}
              onClick={() => onOpenSociety(folder.value)}
            />
          ))}
          {!loading && gameCount === 0 ? <p className="text-sm text-muted-foreground">{t("libraryFolder.gamesAreGroupedByStudioAutomatically")}</p> : null}
        </div>
      ) : folderTab === 'society' ? (
        <div className="flex items-center gap-3">
          <BackButton onClick={onSocietyTab}>{t("libraryFolder.backToStudios")}</BackButton>
        </div>
      ) : folderTab === 'status' ? (
        <div className="flex items-center gap-3">
          <BackButton onClick={onStatusTab}>{t("libraryFolder.backToPlayStatus")}</BackButton>
        </div>
      ) : null}
    </>
  );
}
