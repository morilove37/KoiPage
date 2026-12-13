import { useTranslate } from "@/lib/i18n";
import { Button } from '@/components/ui/button';
import { GeometryIcon } from '@/components/ui/geometry-icon';

export interface LibraryEmptyStateProps {
  /** Nothing imported at all — offer the scan flow. */
  libraryEmpty: boolean;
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
  customFolderView,
  unfiltered,
  foldersReady,
  onAddGame,
  onPickFolderGames,
  onResetFilters,
}: LibraryEmptyStateProps) {
  const t = useTranslate();
  const folderEmpty = !libraryEmpty && customFolderView && unfiltered;
  const state = libraryEmpty
    ? {
        icon: 'library',
        title: t("libraryEmptyState.yourLibraryIsEmpty"),
        description: t("libraryEmptyState.chooseAnExecutableScanAGame"),
        label: t("libraryEmptyState.addGame"),
        onClick: onAddGame,
      } as const
    : folderEmpty
      ? {
          icon: 'folder',
          title: t("libraryEmptyState.thisFolderIsEmpty"),
          description: t("libraryEmptyState.chooseGamesFromYourLibraryTo"),
          label: t("libraryEmptyState.addFromLibrary"),
          onClick: onPickFolderGames,
        } as const
      : {
          icon: 'search',
          title: t("libraryEmptyState.noMatchingGames"),
          description: t("libraryEmptyState.tryAnotherKeywordOrClearThe"),
          label: t("libraryEmptyState.clearFilters"),
          onClick: onResetFilters,
        } as const;

  return (
    <div className="flex flex-col items-center rounded-2xl border border-border bg-gradient-to-b from-primary/5 to-transparent px-5 py-10 text-center">
      <div className="mb-4 grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
        <GeometryIcon name={state.icon} className="size-6" />
      </div>
      <div role="status">
        <h2 className="text-base font-semibold text-foreground">{state.title}</h2>
        <p className="mt-1.5 max-w-md text-balance text-sm leading-6 text-muted-foreground">
          {state.description}
        </p>
      </div>
      <Button
        className="mt-5"
        variant={libraryEmpty || folderEmpty ? 'default' : 'outline'}
        disabled={folderEmpty && !foldersReady}
        onClick={state.onClick}
      >
        {folderEmpty && !foldersReady ? t("libraryEmptyState.updatingFolder") : state.label}
      </Button>
    </div>
  );
}
