import { useTranslate } from "@/lib/i18n";
import { lazy, Suspense, useMemo } from 'react';
import { useStatusLabel } from '@/features/i18n/status-label';

import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

import { GameContextMenu } from './GameContextMenu';
import type { GameContextAction, GameContextActionId } from './context-menu';
import { FolderGamePicker } from './FolderGamePicker';
import { FolderMoveDialog } from './FolderMoveDialog';
import type { LibraryFolder } from './folders';
import type { PendingImport } from '@/features/scan/BatchImportDialog';
import type { MetadataIdLookup } from '@/features/metadata/id-lookup';
import { GAME_STATUSES } from '@/types/game';
import type { Game, GameInput } from '@/types/game';

const ShareDialog = lazy(() => import('@/features/share/ShareDialog'));
/**
 * 低频弹窗按需加载：启动器、元数据抓取/编辑、扫描与批量导入各带着自己的表单、
 * 网络与解析逻辑，只有真正打开时才值得进入主入口 chunk。懒加载后组件仍接收
 * 同样的 props，只是首次打开要多等一个 chunk。
 */
const LaunchDialog = lazy(() => import('@/features/launch/LaunchDialog'));
const MetadataDialog = lazy(() => import('@/features/metadata/MetadataDialog'));
const ScanDialog = lazy(() => import('@/features/scan/ScanDialog'));
const BatchImportDialog = lazy(() => import('@/features/scan/BatchImportDialog'));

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
    options?: { initialManual?: boolean; initialIds?: MetadataIdLookup },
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
  metadataInitialIds?: MetadataIdLookup;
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

/**
 * 快捷键速查表在渲染时按当前语言现算，而不是模块加载时冻结一份——
 * 那样切换语言后弹窗内容仍是旧语种，直到整页刷新。
 */
function keyboardHelpRows(
  t: (key: string, params?: Record<string, string | number>) => string,
  statusLabelOf: (status: (typeof GAME_STATUSES)[number]) => string,
): ReadonlyArray<readonly [string, string]> {
  return [
    ['← / →', t("libraryDialogs.previousNextGame")],
    ['↑ / ↓', t("libraryDialogs.previousNextRowPreviousNextGame")],
    ['Page Up / Page Down', t("libraryDialogs.backForwardTenGames")],
    ['Home / End', t("libraryDialogs.firstLastGame")],
    ['Enter', t("libraryDialogs.openDetails")],
    ['/', t("libraryDialogs.focusSearch")],
    ['Shift + F', t("libraryDialogs.toggleFilters")],
    ['L', t("libraryDialogs.launchWithSavedProfile")],
    ['F', t("libraryDialogs.toggleFavorite")],
    ['X', t("libraryDialogs.selectThisGameAndEnterMulti")],
    ['Alt / Cmd + A', t("libraryDialogs.selectAllFilteredGamesInMulti")],
    ['1 – 6', t("libraryDialogs.setStatusTo", { count: GAME_STATUSES.map((status) => statusLabelOf(status)).join(' / ') })],
    ['Esc', t("libraryDialogs.exitMultiSelectOrClearKeyboard")],
    [t("libraryDialogs.orF1"), t("libraryDialogs.showThisHelp")],
  ];
}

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
  metadataInitialIds,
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
  const statusLabelOf = useStatusLabel();
  const keyboardHelpRowsForRender = useMemo(
    () => keyboardHelpRows(t, statusLabelOf),
    [t, statusLabelOf],
  );
  // 弹窗关着时直接返回空数组，不遍历整库 games；只有打开扫描弹窗时才收集现有标题。
  const scanTitles = useMemo(() => {
    if (!scanOpen) return [];
    const titles: string[] = [];
    for (const game of games) {
      if (game.title.trim()) titles.push(game.title);
      if (game.originalTitle?.trim()) titles.push(game.originalTitle);
    }
    return titles;
  }, [scanOpen, games]);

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
        <Suspense fallback={null}>
          <LaunchDialog open game={launchGame} onClose={onCloseLaunch} onLaunched={onLaunched} />
        </Suspense>
      ) : null}
      {metadataEditGame ? (
        <Suspense fallback={null}>
          <MetadataDialog
            open
            gameId={metadataEditGame.id}
            installPath={metadataEditGame.installPath}
            initialQuery={metadataEditGame.title}
            savedIds={{
              vndbId: metadataEditGame.vndbId ?? undefined,
              twodfanId: metadataEditGame.twodfanId ?? undefined,
            }}
            onClose={onCloseMetadataEdit}
            onApplied={onMetadataApplied}
          />
        </Suspense>
      ) : null}

      {scanOpen ? (
        <Suspense fallback={<p role="status" className="text-xs text-muted-foreground">{t("libraryDialogs.loadingScanDialog")}</p>}>
          <ScanDialog
            open={scanOpen}
            onClose={onCloseScan}
            onConfirmed={onScanConfirmed}
            initialPaths={pendingScanPaths ?? undefined}
            existingTitles={scanTitles}
            existingGames={games}
          />
        </Suspense>
      ) : null}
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
        <Suspense fallback={<p role="status" className="text-xs text-muted-foreground">{t("libraryDialogs.loadingMetadataDialog")}</p>}>
          <MetadataDialog
            key={metadataKey}
            open
            draft={metadataGame}
            draftKey={metadataKey}
            installPath={metadataGame.installPath}
            initialQuery={metadataGame.title}
            initialIds={metadataInitialIds}
            autoSearchOnOpen={!metadataManual && !metadataInitialIds && Boolean(metadataGame.title.trim())}
            initialMode={metadataManual ? 'manual' : 'search'}
            progressLabel={importProgressLabel}
            onClose={onFinishMetadataStep}
            onCreated={onMetadataCreated}
            onCancelBatch={onCancelMetadataBatch}
          />
        </Suspense>
      ) : null}

      {batchDrafts ? (
        <Suspense fallback={<p role="status" className="text-xs text-muted-foreground">{t("libraryDialogs.loadingBatchImportDialog")}</p>}>
          <BatchImportDialog
            drafts={batchDrafts}
            onFinished={onBatchFinished}
            onClose={onCloseBatch}
            onManual={onBatchManual}
          />
        </Suspense>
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
          {keyboardHelpRowsForRender.map(([keys, meaning]) => (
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
