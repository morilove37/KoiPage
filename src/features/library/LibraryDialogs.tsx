import { lazy, Suspense } from 'react';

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
  onScanConfirmed: (games: GameInput[], mode: 'manual' | 'automatic') => void;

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
  /** Paths the user chose to fill in by hand; those skip the auto search. */
  customImportPaths: ReadonlySet<string>;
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
  ['← / →', '上一部 / 下一部'],
  ['↑ / ↓', '上一行 / 下一行（列表视图为上一部 / 下一部）'],
  ['Page Up / Page Down', '上翻 / 下翻十部'],
  ['Home / End', '跳到第一部 / 最后一部'],
  ['Enter', '打开详情'],
  ['/', '跳到搜索框'],
  ['Shift + F', '展开或收起筛选面板'],
  ['L', '按已保存的启动配置启动'],
  ['F', '收藏或取消收藏'],
  ['X', '多选这一部（自动进入多选）'],
  ['Ctrl / Cmd + A', '全选当前筛选结果（仅多选时）'],
  ['1 – 6', `设为${GAME_STATUSES.map((status) => GAME_STATUS_LABELS[status]).join(' / ')}`],
  ['Esc', '退出多选，或清除键盘焦点'],
  ['? 或 F1', '打开这份说明'],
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
  customImportPaths,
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
  return (
    <>
      {contextMenu && contextMenuCurrent && contextGames.length > 0 ? (
        <GameContextMenu
          key={contextMenu.key}
          title={contextGames.length > 1 ? `已选 ${contextGames.length} 部游戏` : contextGames[0].title}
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
        <Suspense fallback={<p role="status" className="text-xs text-muted-foreground">正在打开分享…</p>}>
          <ShareDialog games={games} onClose={onCloseShare} />
        </Suspense>
      ) : null}

      {metadataGame ? (
        <MetadataDialog
          key={metadataGame.installPath}
          open
          draft={metadataGame}
          installPath={metadataGame.installPath}
          initialQuery={metadataGame.title}
          autoSearchOnOpen={!customImportPaths.has(metadataGame.installPath)}
          initialMode={customImportPaths.has(metadataGame.installPath) ? 'manual' : 'search'}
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
        title="键盘操作"
        description="在游戏库或文件夹页按这些键，焦点所在的那部游戏会被操作。"
        className="max-w-md"
        footer={
          <Button type="button" variant="outline" onClick={onCloseKeyboardHelp}>
            关闭
          </Button>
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
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          输入框和下拉框里不响应这些快捷键；全屏时 Esc 仍然用于退出全屏。
        </p>
      </Dialog>

      {/*
        Bulk-delete confirmation. The body names the games rather than only
        counting them, because a count cannot reveal that the selection contains
        something you did not mean to tick. Only the database rows go — the
        folders on disk are left alone, which the description says outright.
      */}
      <ConfirmDialog
        open={confirmBulkDelete}
        title={`删除选中的 ${selectedCount} 部游戏？`}
        description={
          <span className="flex flex-col gap-2">
            <span>
              将删除这些游戏的库记录、标签关联与游玩历史。
              <strong className="text-foreground">磁盘上的游戏文件不会被删除。</strong>
              此操作不可撤销。
            </span>
            <span className="max-h-40 overflow-y-auto rounded border border-border bg-background/60 p-2 text-xs">
              {selectedGames.slice(0, 30).map((game) => (
                <span key={game.id} className="block truncate">
                  · {game.title}
                </span>
              ))}
              {selectedGames.length > 30 ? (
                <span className="mt-1 block text-muted-foreground">
                  …以及其余 {selectedGames.length - 30} 部
                </span>
              ) : null}
            </span>
          </span>
        }
        confirmText={deleting ? '删除中…' : '确认删除'}
        cancelText="取消"
        destructive
        busy={deleting}
        onConfirm={onConfirmDelete}
        onCancel={onCancelDelete}
      />
    </>
  );
}
