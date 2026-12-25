import { lazy, Suspense, useCallback, useMemo, useRef } from 'react';
import { PersistentToast, ToastNotice, useToast } from "@/components/Toast";
import { useTranslate } from "@/lib/i18n";
import { Button } from '@/components/ui/button';

import { normalizeFilters } from './preferences';
import { replaceFolderGames, resetEmptyFolder, canResetFolder, moveFolder } from './folder-operations';
import { assignFolder, getFolderMode, selectFolderMode } from './folders';
import { loadAllLibraryGames } from './data-store';
import { LibraryHeader } from './LibraryHeader';
import { LibraryFilterBar } from './LibraryFilterBar';
import { LibrarySelectionBar } from './LibrarySelectionBar';
import { LibraryResults } from './LibraryResults';
import { LibraryFolderSection } from './LibraryFolderSection';
import { LibraryEmptyState } from './LibraryEmptyState';
import { LibraryDialogs } from './LibraryDialogs';
import { BatchFolderDialog, DeleteGamesDialog, QuickTagEditDialog } from './LibraryOrganizeDialogs';
import { BacklogDisclosure } from '@/features/backlog/BacklogDisclosure';
import { useLibraryPageState } from "./useLibraryPageState";
import { LibraryQuickFilters } from "./LibraryQuickFilters";
import { openGlobalShortcuts } from "@/features/search/shortcuts-event";
import type { Game } from "@/types/game";
import { useCreditsSyncStatus } from "./useCreditsSyncStatus";

const ShareToFriendDialog = lazy(() =>
  import('@/features/friends/ShareToFriendDialog').then((module) => ({ default: module.ShareToFriendDialog })),
);

/**
 * `history.state.idx` 作为文件夹进出的深度标记写进 DOM，供过渡动画判断方向。
 *
 * React Router 在首次进入时可能把 `idx` 留成 `NaN`（`state` 被别的代码整体
 * 覆盖过就会这样）。直接渲染会让 React 报 `Received NaN for the
 * data-folder-history attribute`，而且属性值变成字符串 `"NaN"`，读它的代码
 * 会当成一个有效的深度。这里统一收成 `undefined`，属性就不会出现在 DOM 上。
 */
function folderHistoryIndex(): number | undefined {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' && Number.isFinite(idx) ? idx : undefined;
}

export default function LibraryPage({ folderPage = false }: { folderPage?: boolean }) {
  const t = useTranslate();
  const toast = useToast();
  const creditsSync = useCreditsSyncStatus();
  const creditsSyncBusy = creditsSync.status.running || creditsSync.starting;
  const creditsSyncLabel = creditsSync.status.total > 0
    ? t("libraryHeader.syncingPeople", { completed: creditsSync.status.completed, total: creditsSync.status.total })
    : t("credits.syncStarting");
  const state = useLibraryPageState(folderPage);
  const {
    folderView, scrollKey, folderTab, activeFolder, activeStatus, customFolderView, insideFolder,
    viewMode, sortKey, sortDirection, presets, setViewMode, setSort, games, tags, stats, folders,
    foldersLoaded, loading, refreshing, loadError, paging, hasMorePages, loadingMore, loadingAll,
    pagedTotal, error, setError, customMode, folderOverview, pickerFolderId, setPickerFolderId,
    movingFolderId, setMovingFolderId, folderTarget, setFolderTarget, setLibraryFilters,
    saveLibraryPreset, deleteLibraryPreset, search, deferredSearch, favoriteOnly, activeTagIds, installation,
    tagMode, statuses, rootRef, animateResults, holdResultMotion, stopResultMotion, setFilter,
    setSearch, setFavoriteOnly, setStatuses, setDevelopers, setActiveTagIds, setTagMode,
    toggleTagFilter, batchBusy, batchStatus, setBatchStatus, batchTag, setBatchTag,
    metadataEditGame, setMetadataEditGame, gridRef, changeFolderView, scanOpen, setScanOpen,
    pendingScanPaths, setPendingScanPaths, setImportNotice, backlogDrop, shareOpen, setShareOpen,
    shareToFriendGameId, setShareToFriendGameId,
    filterBarRef, setFocusedId, folderCommands, reload, launcher,
    tagById, tagFilterOptions, t: translateTag, importQueue, societyFolders, developerNames, searchHistory,
    searchSuggestions, pickSuggestion, submitSearch, forgetSearchHistory, clearSearchHistory,
    statusFolders, childFolders, existingGameIds, folderStats, folderDrag, visibleGames,
    renderCount, renderedGames, revealMore, revealSentinel, selectMode, setSelectMode, selectedIds,
    confirmBulkDelete, setConfirmBulkDelete, deleting, toggleSelected, invertSelection,
    clearSelection, exitSelectMode, selectedGames, selectedVisibleIds, allVisibleSelected,
    bulkDelete, hasFilters, needsFullLibrary, handleSelectAll, manualOrder, applyBatch,
    resetFilters, selectCustomFolder, handleToggleFavorite, tagsForGame, resetManualOrder,
    contextMenu, focusedGameId, pageTitle, pageSubtitle, highlightTagIds, batchUndo, undoBatch,
    organizeDialog, organizeDeleting, closeOrganizeDialog, confirmOrganizeFolder,
    confirmOrganizeDelete, setOrganizeDialog, tagsByGame,
  } = state;

  const developerOptions = useMemo(
    () => societyFolders.filter(folder => folder.value).map(folder => ({ value: folder.value, label: folder.name })),
    [societyFolders],
  );
  const quickTagGames = useMemo(
    () => (organizeDialog?.games ?? []).map((game) => ({ id: game.id, title: game.title, tagIds: tagsByGame.get(game.id) ?? [] })),
    [organizeDialog?.games, tagsByGame],
  );

  const launchRef = useRef(launcher.launch);
  launchRef.current = launcher.launch;
  const handleLaunchGame = useCallback((game: Game) => {
    void launchRef.current(game);
  }, []);

  return (
    <div
      ref={rootRef}
      className="flex flex-col gap-4 px-6 py-4"
      data-library-state={loading ? 'loading' : error ? 'error' : 'ready'}
      data-folder-view={folderView}
      data-folder-history={folderPage ? folderHistoryIndex() : undefined}
      onPointerDownCapture={holdResultMotion}
      onDragStartCapture={stopResultMotion}
    >
      <LibraryHeader
        folderPage={folderPage}
        folderOverview={folderOverview}
        customFolderView={customFolderView}
        customMode={customMode}
        title={pageTitle}
        subtitle={pageSubtitle}
        loading={loading}
        refreshing={refreshing}
        folderBusy={folderCommands.folderBusy}
        selectMode={selectMode}
        visibleCount={visibleGames.length}
        creditsSyncBusy={creditsSyncBusy}
        creditsSyncLabel={creditsSyncLabel}
        onAddGame={() => setScanOpen(true)}
        onShare={() => setShareOpen(true)}
        onEnterSelectMode={() => setSelectMode(true)}
        onExitSelectMode={exitSelectMode}
        onKeyboardHelp={() => openGlobalShortcuts()}
        onSyncCredits={() => {
          void creditsSync.syncAll(true)
            .then(() => toast(t("libraryHeader.syncPeopleStarted")))
            .catch(cause => setError(cause instanceof Error ? cause.message : String(cause)));
        }}
        onReload={() => void reload()}
      />

      {folderPage ? (
        <LibraryFolderSection
          folderTab={folderTab}
          folderOverview={folderOverview}
          customFolderView={customFolderView}
          folders={folders}
          activeFolder={activeFolder}
          foldersLoaded={foldersLoaded}
          folderBusy={folderCommands.folderBusy}
          loading={loading}
          batchBusy={batchBusy}
          childFolders={childFolders}
          folderStats={folderStats}
          societyFolders={societyFolders}
          statusFolders={statusFolders}
          canReset={canResetFolder(folders, activeFolder, existingGameIds)}
          gameCount={games.length}
          dropProps={folderDrag.targetProps}
          onResetFolder={async () => {
            const next = resetEmptyFolder(folders, activeFolder, existingGameIds);
            if (await folderCommands.saveFolders(next)) {
              setImportNotice(t("library.folderResetChooseANewType"));
              return true;
            }
            return false;
          }}
          onMoveFolder={() => setMovingFolderId(activeFolder)}
          onClassify={() => {
            void (async () => {
              try {
                if (getFolderMode(folders, activeFolder) === 'games' || getFolderMode(folders, activeFolder) === 'mixed' || await folderCommands.saveFolders(selectFolderMode(folders, activeFolder, 'games'))) {
                  setLibraryFilters(normalizeFilters({}));
                  setPickerFolderId(activeFolder);
                }
              } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
            })();
          }}
          onStatusTab={() => changeFolderView({ tab: 'status' }, insideFolder, exitSelectMode)}
          onSocietyTab={() => changeFolderView({}, insideFolder, exitSelectMode)}
          onSelectFolder={selectCustomFolder}
          onSaveFolders={folderCommands.saveFolders}
          onOpenFolder={selectCustomFolder}
          onOpenStatusFolder={value => changeFolderView({ tab: 'status', status: value }, false, () => setLibraryFilters(normalizeFilters({})))}
          onOpenSociety={value => changeFolderView({ society: value }, false)}
        />
      ) : null}
      {folderDrag.hint ? <p role="status" className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
        {backlogDrop.over ? t("library.releaseToAddToBacklog") : folderDrag.hint}
      </p> : null}
      {folderCommands.folderUndo ? <PersistentToast key={folderCommands.folderUndo.revision} message={folderCommands.folderUndo.message}>
        <Button size="sm" variant="outline" disabled={folderCommands.folderBusy || loading} onClick={() => void folderCommands.undoFolderOperation()}>{t("library.undo")}</Button>
      </PersistentToast> : null}
      {batchUndo ? <PersistentToast key={batchUndo.revision} message={t("library.batchUndone", { count: batchUndo.count })}>
        <Button size="sm" variant="outline" disabled={batchBusy || loading} onClick={() => void undoBatch()}>{t("library.undo")}</Button>
      </PersistentToast> : null}

      {/*
        Selection bar. Only rendered in select mode, directly under the header so
        it is impossible to miss what is about to be deleted.
      */}
      {selectMode && !folderOverview ? (
        <LibrarySelectionBar
          folderPage={folderPage}
          folders={folders}
          activeFolder={activeFolder}
          foldersLoaded={foldersLoaded}
          folderBusy={folderCommands.folderBusy}
          loading={loading}
          tags={tags}
          tagName={translateTag}
          selectedCount={selectedIds.size}
          selectedGameCount={selectedGames.length}
          visibleCount={visibleGames.length}
          allVisibleSelected={allVisibleSelected}
          batchBusy={batchBusy}
          batchStatus={batchStatus}
          batchTag={batchTag}
          folderTarget={folderTarget}
          onBatchStatusChange={setBatchStatus}
          onBatchTagChange={setBatchTag}
          onFolderTargetChange={setFolderTarget}
          onApplyStatus={status => void applyBatch({ status })}
          onApplyFavorite={favorite => void applyBatch({ favorite })}
          onAddTag={tagId => void applyBatch({ addTagIds: [tagId] })}
          onRemoveTag={tagId => void applyBatch({ removeTagIds: [tagId] })}
          onAddToFolder={folderId => { void (async () => {
            const ids = selectedVisibleIds;
            if (await folderCommands.saveFolders(assignFolder(folders, folderId, ids, true))) setImportNotice(t("library.addedGamesToTheFolder", { count: ids.length }));
          })(); }}
          onRemoveFromActiveFolder={() => { void (async () => {
            const ids = selectedVisibleIds;
            if (await folderCommands.saveFolders(assignFolder(folders, activeFolder, ids, false))) setImportNotice(t("library.removedGamesFromThisFolder", { count: ids.length }));
          })(); }}
          onSelectAll={handleSelectAll}
          onInvertSelection={invertSelection}
          onClearSelection={clearSelection}
          onRequestDelete={() => setConfirmBulkDelete(true)}
        />
      ) : null}

      {/* Quick-filter status bar ----------------------------------------- */}
      {!folderOverview && stats && stats.total > 0 ? <LibraryQuickFilters state={state} /> : null}

      {!folderOverview ? <BacklogDisclosure {...backlogDrop} /> : null}

      {/* Filters --------------------------------------------------------- */}
      {!folderOverview ? (
        <LibraryFilterBar
          ref={filterBarRef}
          folderPage={folderPage}
          lockedStatus={folderPage && folderTab === 'status' && activeStatus ? activeStatus : null}
          search={search}
          installation={installation}
          statuses={statuses}
          personFilter={state.personFilter}
          onPersonChange={value => setFilter('person', value)}
          developerNames={developerNames}
          developerOptions={developerOptions}
          activeTagIds={activeTagIds}
          tagMode={tagMode}
          tagOptions={tagFilterOptions}
          tagName={tagId => tagById.get(tagId)?.name ?? `#${tagId}`}
          sortKey={sortKey}
          sortDirection={sortDirection}
          favoriteOnly={favoriteOnly}
          hasFilters={hasFilters}
          manualSaving={manualOrder.saving}
          presets={presets}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          onSearchChange={setSearch}
          onInstallationChange={value => setFilter('installation', value)}
          onStatusesChange={setStatuses}
          onDevelopersChange={setDevelopers}
          onActiveTagIdsChange={setActiveTagIds}
          onTagModeChange={setTagMode}
          onToggleTag={toggleTagFilter}
          onSortChange={(next, direction) => animateResults(() => setSort(next, direction))}
          onResetManualOrder={() => void resetManualOrder()}
          onFavoriteOnlyChange={setFavoriteOnly}
          onResetFilters={resetFilters}
          onSavePreset={saveLibraryPreset}
          onDeletePreset={deleteLibraryPreset}
          onApplyPreset={preset => animateResults(() => setLibraryFilters(preset))}
          history={searchHistory}
          suggestions={searchSuggestions}
          onPickSuggestion={pickSuggestion}
          onSubmitSearch={submitSearch}
          onForgetHistory={forgetSearchHistory}
          onClearHistory={clearSearchHistory}
          onPrepareFullLibrary={() => { if (hasMorePages && !loadError) void loadAllLibraryGames(); }}
        />
      ) : null}

      {error ? (
        <ToastNotice message={t("library.actionFailed") + error} />
      ) : null}

      {/* Results --------------------------------------------------------- */}
      {folderOverview ? null : !loading && games.length === 0 ? (
        <LibraryEmptyState
          libraryEmpty
          customFolderView={customFolderView}
          unfiltered={!hasFilters}
          foldersReady={foldersLoaded}
          onAddGame={() => setScanOpen(true)}
          onPickFolderGames={() => setPickerFolderId(activeFolder)}
          onResetFilters={resetFilters}
        />
      ) : !loading && visibleGames.length === 0 && ((needsFullLibrary && hasMorePages && !loadError) || loadingAll) ? (
        <div role="status" className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <span>{t("library.loadingAll")} {pagedTotal ?? stats?.total ?? games.length} {t("library.gamesForSearchAndFiltering")}</span>
        </div>
      ) : !loading && visibleGames.length === 0 ? (
        <LibraryEmptyState
          libraryEmpty={false}
          customFolderView={customFolderView}
          unfiltered={!hasFilters}
          foldersReady={foldersLoaded && !folderCommands.folderBusy}
          onAddGame={() => setScanOpen(true)}
          onPickFolderGames={() => setPickerFolderId(activeFolder)}
          onResetFilters={resetFilters}
        />
      ) : (
        // Restore the destination scroll against its own virtual window.
        <LibraryResults
          key={scrollKey}
          viewMode={viewMode}
          gridRef={gridRef}
          games={renderedGames}
          tagsForGame={tagsForGame}
          selectMode={selectMode}
          selectedIds={selectedIds}
          focusedGameId={focusedGameId}
          onToggleFavorite={handleToggleFavorite}
          onToggleSelected={toggleSelected}
          onFocusEntry={setFocusedId}
          onOpenContextMenu={contextMenu.openContextMenu}
          onTagClick={toggleTagFilter}
          onLaunchGame={handleLaunchGame}
          sortAreaProps={!folderPage ? manualOrder.areaProps : undefined}
          dragAreaProps={folderDrag.areaProps}
          highlightTagIds={highlightTagIds}
          remaining={!loading && renderCount < visibleGames.length
            ? {
                rendered: renderCount,
                total: !hasFilters && hasMorePages
                  ? Math.max(visibleGames.length, pagedTotal ?? stats?.total ?? visibleGames.length)
                  : visibleGames.length,
              }
            : null}
          pages={paging && hasMorePages && (!hasFilters || loadingAll) ? { loaded: games.length, total: pagedTotal ?? stats?.total ?? games.length } : null}
          loadingMore={loadingMore || loadingAll}
          revealSentinel={revealSentinel}
          onRevealMore={revealMore}
          searchNeedle={deferredSearch}
        />
      )}

      <LibraryDialogs
        contextMenu={contextMenu.contextMenu}
        contextMenuCurrent={contextMenu.contextMenuCurrent}
        contextGames={contextMenu.contextGames}
        contextActions={contextMenu.contextActions}
        onCloseContextMenu={contextMenu.closeContextMenu}
        onContextAction={id => { void contextMenu.runContextAction(id); }}
        launchGame={launcher.dialogGame}
        onCloseLaunch={launcher.closeDialog}
        onLaunched={() => { void reload(); }}
        metadataEditGame={metadataEditGame}
        onCloseMetadataEdit={() => setMetadataEditGame(null)}
        onMetadataApplied={() => { void reload(); }}
        scanOpen={scanOpen}
        pendingScanPaths={pendingScanPaths}
        onCloseScan={() => { setScanOpen(false); setPendingScanPaths(null); }}
        onScanConfirmed={importQueue.handleConfirmed}
        pickerFolder={pickerFolderId ? folders.find(folder => folder.id === pickerFolderId) ?? null : null}
        games={games}
        folderBusy={folderCommands.folderBusy}
        onClosePicker={() => setPickerFolderId(null)}
        onSavePicker={async ids => {
          if (!pickerFolderId) return false;
          const result = replaceFolderGames(folders, pickerFolderId, ids, existingGameIds);
          const saved = await folderCommands.saveFolders(result.folders);
          if (saved) {
            setLibraryFilters(normalizeFilters({}));
            setImportNotice(t("library.folderChangesSavedAddedRemoved", { count: result.added, v1: result.removed }));
          }
          return saved;
        }}
        movingFolderId={movingFolderId}
        folders={folders}
        moveBusy={folderCommands.folderBusy || loading}
        onCloseMove={() => setMovingFolderId(null)}
        onMoveFolder={async (parentId, beforeId) => {
          if (!movingFolderId) return false;
          return folderCommands.commitFolderOperation(moveFolder(folders, movingFolderId, parentId, beforeId), t("library.folderMoved"));
        }}
        shareOpen={shareOpen}
        onCloseShare={() => setShareOpen(false)}
        metadataGame={importQueue.metadataGame}
        metadataKey={importQueue.metadataKey}
        metadataManual={importQueue.metadataManual}
        metadataInitialIds={importQueue.metadataInitialIds}
        importProgressLabel={importQueue.progressLabel}
        onFinishMetadataStep={importQueue.finishMetadataStep}
        onMetadataCreated={importQueue.handleCreated}
        onCancelMetadataBatch={importQueue.cancelBatch}
        batchDrafts={importQueue.batchDrafts}
        onBatchFinished={importQueue.handleBatchFinished}
        onCloseBatch={importQueue.closeBatch}
        onBatchManual={importQueue.handleBatchManual}
        confirmBulkDelete={confirmBulkDelete}
        selectedCount={selectedIds.size}
        selectedGames={selectedGames}
        deleting={deleting}
        onConfirmDelete={() => void bulkDelete()}
        onCancelDelete={() => setConfirmBulkDelete(false)}
      />

      <BatchFolderDialog
        open={organizeDialog?.kind === 'folder'}
        folders={folders}
        count={organizeDialog?.games.length ?? 0}
        busy={folderCommands.folderBusy || loading}
        onClose={closeOrganizeDialog}
        onConfirm={(folderId) => { void confirmOrganizeFolder(folderId); }}
      />
      <QuickTagEditDialog
        open={organizeDialog?.kind === 'tags'}
        games={quickTagGames}
        tags={tags}
        busy={batchBusy}
        onClose={closeOrganizeDialog}
        onApply={(patch, ids) => {
          setOrganizeDialog(null);
          void applyBatch(patch, ids, () => t('library.quickTagsDone'));
        }}
      />
      <DeleteGamesDialog
        games={organizeDialog?.kind === 'delete' ? organizeDialog.games : null}
        deleting={organizeDeleting}
        onCancel={closeOrganizeDialog}
        onConfirm={() => { void confirmOrganizeDelete(); }}
      />
      {shareToFriendGameId !== null ? (
        <Suspense fallback={null}>
          <ShareToFriendDialog
            open
            initialKind="game_share"
            initialGameId={shareToFriendGameId}
            onClose={() => setShareToFriendGameId(null)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
