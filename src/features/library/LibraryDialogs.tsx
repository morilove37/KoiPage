import { useTranslate, currentTranslate } from "@/lib/i18n";
import { lazy, Suspense, useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

import { GameContextMenu } from './GameContextMenu';
import type { GameContextAction, GameContextActionId } from './context-menu';
import { FolderGamePicker } from './FolderGamePicker';
import { FolderMoveDialog } from './FolderMoveDialog';
import type { LibraryFolder } from './folders';
import LaunchDialog from '@/features/launch/LaunchDialog';
import MetadataDialog from '@/features/metadata/MetadataDialog';
import ScanDialog from '@/features/scan/ScanDialog';
import BatchImportDialog from '@/features/scan/BatchImportDialog';
import type { PendingImport } from '@/features/scan/BatchImportDialog';
import { GAME_STATUSES, GAME_STATUS_LABELS } from '@/types/game';
import type { Game, GameInput } from '@/types/game';

const ShareDialog = lazy(() => import('@/features/share/ShareDialog'));

/** The context-menu snapshot the page took when the menu was opened. */
export interface LibraryContextMenuSnapshot {
  key: number;
  gameIds: number[];
  point: { x: number; y: number };
  scope: string;
}

export interface LibraryDialogsProps {
  contextMenu: LibraryContextMenuSnapshot | null;
  /** The snapshot still addresses the current view and no modal covers it. */
  contextMenuCurrent: boolean;
  contextGames: Game[];
  contextActions: readonly GameContextAction[];
  onCloseContextMenu: (restoreFocus?: boolean) => void;
  onContextAction: (id: GameContextActionId) => void;

  launchGame: Game | null;
  onCloseLaunch: () => void;
  onLaunched: () => void;

  metadataEditGame: Game | null;
  onCloseMetadataEdit: () => void;
  onMetadataApplied: () => void;

  scanOpen: boolean;
  pendingScanPaths: string[] | null;
  onCloseScan: () => void;
  onScanConfirmed: (
    games: GameInput[],
    mode: 'manual' | 'automatic',
    options?: { initialManual?: boolean },
  ) => void;

  pickerFolder: LibraryFolder | null;
  games: Game[];
  folderBusy: boolean;
  onClosePicker: () => void;
  onSavePicker: (ids: number[]) => Promise<boolean>;

  movingFolderId: string | null;
  folders: LibraryFolder[];
  moveBusy: boolean;
  onCloseMove: () => void;
  onMoveFolder: (parentId: string | undefined, beforeId: string | undefined) => Promise<boolean>;

  shareOpen: boolean;
  onCloseShare: () => void;

  metadataGame: GameInput | null;
  /** Unique key per queued draft, distinguishing multiple fileless drafts. */
  metadataKey: string;
  /** Whether the queued item skips online search and opens manual entry. */
  metadataManual: boolean;
  importProgressLabel: string;
  onFinishMetadataStep: () => void;
  onMetadataCreated: (game: Game) => void;
  onCancelMetadataBatch: () => void;

  batchDrafts: GameInput[] | null;
  onBatchFinished: () => void;
  onCloseBatch: () => void;
  onBatchManual: (remaining: PendingImport[]) => void;

  keyboardHelp: boolean;
  onCloseKeyboardHelp: () => void;

  confirmBulkDelete: boolean;
  /** Count shown in the title — the raw selection, not just the visible rows. */
  selectedCount: number;
  selectedGames: Game[];
  deleting: boolean;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}

const KEYBOARD_HELP: ReadonlyArray<readonly [string, string]> = [
  ['← / →', currentTranslate("libraryDialogs.previousNextGame")],
  ['↑ / ↓', currentTranslate("libraryDialogs.previousNextRowPreviousNextGame")],
  ['Page Up / Page Down', currentTranslate("libraryDialogs.backForwardTenGames")],
  ['Home / End', currentTranslate("libraryDialogs.firstLastGame")],
  ['Enter', currentTranslate("libraryDialogs.openDetails")],
  ['/', currentTranslate("libraryDialogs.focusSearch")],
  ['Shift + F', currentTranslate("libraryDialogs.toggleFilters")],
  ['L', currentTranslate("libraryDialogs.launchWithSavedProfile")],
  ['F', currentTranslate("libraryDialogs.toggleFavorite")],
  ['X', currentTranslate("libraryDialogs.selectThisGameAndEnterMulti")],
  ['Ctrl / Cmd + A', currentTranslate("libraryDialogs.selectAllFilteredGamesInMulti")],
  ['1 – 6', currentTranslate("libraryDialogs.setStatusTo", { count: GAME_STATUSES.map((status) => GAME_STATUS_LABELS[status]).join(' / ') })],
  ['Esc', currentTranslate("libraryDialogs.exitMultiSelectOrClearKeyboard")],
  [currentTranslate("libraryDialogs.orF1"), currentTranslate("libraryDialogs.showThisHelp")],
];

/**
 * Every dialog the library can open, mounted from one place so the page body
 * stays a layout. Nothing here fetches: each dialog gets its data and its
 * closing callback from the page, which owns the state machine.
 */
export function LibraryDialogs({
  contextMenu,
  contextMenuCurrent,
  contextGames,
  contextActions,
  onCloseContextMenu,
  onContextAction,
  launchGame,
  onCloseLaunch,
  onLaunched,
  metadataEditGame,
  onCloseMetadataEdit,
  onMetadataApplied,
  scanOpen,
  pendingScanPaths,
  onCloseScan,
  onScanConfirmed,
  pickerFolder,
  games,
  folderBusy,
  onClosePicker,
  onSavePicker,
  movingFolderId,
  folders,
  moveBusy,
  onCloseMove,
  onMoveFolder,
  shareOpen,
  onCloseShare,
  metadataGame,
  metadataKey,
  metadataManual,
  importProgressLabel,
  onFinishMetadataStep,
  onMetadataCreated,
  onCancelMetadataBatch,
  batchDrafts,
  onBatchFinished,
  onCloseBatch,
  onBatchManual,
  keyboardHelp,
  onCloseKeyboardHelp,
  confirmBulkDelete,
  selectedCount,
  selectedGames,
  deleting,
  onConfirmDelete,
  onCancelDelete,
}: LibraryDialogsProps) {
  const t = useTranslate();
  const existingTitles = useMemo(() => {
    const titles: string[] = [];
    for (const game of games) {
      if (game.title.trim()) titles.push(game.title);
      if (game.originalTitle?.trim()) titles.push(game.originalTitle);
    }
    return titles;
  }, [games]);

  return (
    <>
      {contextMenu && contextMenuCurrent && contextGames.length > 0 ? (
        <GameContextMenu
          key={contextMenu.key}
          title={contextGames.length > 1 ? t("libraryDialogs.gamesSelected", { count: contextGames.length }) : contextGames[0].title}
          point={contextMenu.point}
          actions={contextActions}
          onClose={onCloseContextMenu}
          onAction={onContextAction}
        />
      ) : null}
      {launchGame ? (
        <LaunchDialog open game={launchGame} onClose={onCloseLaunch} onLaunched={onLaunched} />
      ) : null}
      {metadataEditGame ? (
        <MetadataDialog
          open
          gameId={metadataEditGame.id}
          installPath={metadataEditGame.installPath}
          initialQuery={metadataEditGame.title}
          onClose={onCloseMetadataEdit}
          onApplied={onMetadataApplied}
        />
      ) : null}

      <ScanDialog
        open={scanOpen}
        onClose={onCloseScan}
        onConfirmed={onScanConfirmed}
        initialPaths={pendingScanPaths ?? undefined}
        existingTitles={existingTitles}
      />
      {pickerFolder ? (
        <FolderGamePicker
          key={pickerFolder.id}
          folder={pickerFolder}
          games={games}
          busy={folderBusy}
          onClose={onClosePicker}
          onSave={onSavePicker}
        />
      ) : null}
      {movingFolderId ? (
        <FolderMoveDialog
          key={movingFolderId}
          folderId={movingFolderId}
          folders={folders}
          busy={moveBusy}
          onClose={onCloseMove}
          onMove={onMoveFolder}
        />
      ) : null}
      {shareOpen ? (
        <Suspense fallback={<p role="status" className="text-xs text-muted-foreground">{t("libraryDialogs.openingShareDialog")}</p>}>
          <ShareDialog games={games} onClose={onCloseShare} />
        </Suspense>
      ) : null}

      {metadataGame ? (
        <MetadataDialog
          key={metadataKey}
          open
          draft={metadataGame}
          draftKey={metadataKey}
          installPath={metadataGame.installPath}
          initialQuery={metadataGame.title}
          autoSearchOnOpen={!metadataManual && Boolean(metadataGame.title.trim())}
          initialMode={metadataManual ? 'manual' : 'search'}
          progressLabel={importProgressLabel}
          onClose={onFinishMetadataStep}
          onCreated={onMetadataCreated}
          onCancelBatch={onCancelMetadataBatch}
        />
      ) : null}

      {batchDrafts ? (
        <BatchImportDialog
          drafts={batchDrafts}
          onFinished={onBatchFinished}
          onClose={onCloseBatch}
          onManual={onBatchManual}
        />
      ) : null}

      {/*
        Keyboard cheat sheet. Discoverability is the weak point of a shortcut
        system, so the same list is reachable from the header and from `?`.
        The keys are read-only documentation; the handler in keyboard.ts is the
        single source of truth for behaviour.
      */}
      <Dialog
        open={keyboardHelp}
        onClose={onCloseKeyboardHelp}
        title={t("libraryDialogs.keyboardControls")}
        description={t("libraryDialogs.useTheseKeysInTheLibrary")}
        className="max-w-md"
        footer={
          <Button type="button" variant="outline" onClick={onCloseKeyboardHelp}>{t("common.close")} </Button>
        }
      >
        <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm">
          {KEYBOARD_HELP.map(([keys, meaning]) => (
            <div key={keys} className="contents">
              <dt className="justify-self-end whitespace-nowrap rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs">{keys}</dt>
              <dd className="text-muted-foreground">{meaning}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{t("libraryDialogs.shortcutsAreInactiveInInputFields")} </p>
      </Dialog>

      {/*
        Bulk-delete confirmation. The body names the games rather than only
        counting them, because a count cannot reveal that the selection contains
        something you did not mean to tick. Only the database rows go — the
        folders on disk are left alone, which the description says outright.
      */}
      <ConfirmDialog
        open={confirmBulkDelete}
        title={t("libraryDialogs.deleteSelectedGames", { count: selectedCount })}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("libraryDialogs.thisDeletesTheLibraryRecordsTag")} <strong className="text-foreground">{t("libraryDialogs.gameFilesOnDiskWillBe")}</strong>{t("libraryDialogs.thisActionCannotBeUndone")} </span>
            <span className="max-h-40 overflow-y-auto rounded border border-border bg-background/60 p-2 text-xs">
              {selectedGames.slice(0, 30).map((game) => (
                <span key={game.id} className="block truncate">
                  · {game.title}
                </span>
              ))}
              {selectedGames.length > 30 ? (
                <span className="mt-1 block text-muted-foreground">{t("libraryDialogs.and")} {selectedGames.length - 30} {t("friends.gamesUnit")} </span>
              ) : null}
            </span>
          </span>
        }
        confirmText={deleting ? t("tags.deleting") : t("route.confirmDeletion")}
        cancelText={t("common.cancel")}
        destructive
        busy={deleting}
        onConfirm={onConfirmDelete}
        onCancel={onCancelDelete}
      />
    </>
  );
}
