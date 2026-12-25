import { ToastNotice } from "@/components/Toast";
import { useTranslate } from "@/lib/i18n";
import { gameTabCounts } from "@/lib/db";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";

import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { isEnteringGameDetail, returnFromGameDetailLink } from "@/lib/game-detail-transition";
import { useCoverStore } from "@/features/covers/store";
import { useFriendsStore } from "@/features/friends/store";
import { shareBlockReason } from "@/features/friends/interaction-model";
import type { ShareableBlockReason } from "@/features/friends/types";

import { DetailHeader } from "./tabs/DetailHeader";
import { FilesTab } from "./tabs/FilesTab";
import { HistoryTab } from "./tabs/HistoryTab";
import { InfoTab } from "./tabs/InfoTab";
import { TagsTab } from "./tabs/TagsTab";
import { detailTabs } from "./tabs/shared";
import type { DetailTab } from "./tabs/shared";
import { useGameDetailState } from "./tabs/useGameDetailState";
import "./detail-page.css";

const GuideTab = lazy(() => import("./tabs/GuideTab").then(module => ({ default: module.GuideTab })));
const PatchesTab = lazy(() => import("./tabs/PatchesTab").then(module => ({ default: module.PatchesTab })));
const MediaTab = lazy(() => import("./tabs/MediaTab").then(module => ({ default: module.MediaTab })));
const ScreenshotGalleryPanel = lazy(() => import("@/features/media/ScreenshotGalleryPanel").then(module => ({ default: module.ScreenshotGalleryPanel })));
const SavesTab = lazy(() => import("./tabs/SavesTab").then(module => ({ default: module.SavesTab })));
const RoutesTab = lazy(() => import("./tabs/RoutesTab").then(module => ({ default: module.RoutesTab })));
const LaunchDialog = lazy(() => import("@/features/launch/LaunchDialog"));
const MetadataDialog = lazy(() => import("@/features/metadata/MetadataDialog"));
const ShareToFriendDialog = lazy(() =>
  import("@/features/friends/ShareToFriendDialog").then(module => ({ default: module.ShareToFriendDialog })),
);

function shareBlockReasonText(
  reason: ShareableBlockReason | null,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (reason === 'custom_cover') return t('friends.shareBlock.customCover');
  if (reason === 'hidden') return t('friends.shareBlock.hidden');
  return t('friends.shareBlock.customGame');
}

/**
 * 游戏详情页。
 *
 * 为什么这么薄：状态、副作用与保存逻辑全部在 useGameDetailState 里（原样搬运，
 * 行为未变），这里只保留两处早返回和布局，改动 UI 时不必在千行文件里翻找。
 */
export default function GameDetailPage() {
  const t = useTranslate();
  const {
    gameId, game, setGame, form, setForm, formBaseline, loading, error, setError,
    saving, deleting, launching, choosingLauncher, running, statusSaving, favorite,
    displayCoverPath, dimensions, landscape, setCoverSize, cropEditor, installation,
    launcher, tab, selectTab, contentRef, tabsRef, moreActions, editButton,
    editingInfo, setEditingInfo, expandedDescription, setExpandedDescription,
    expandedTags, setExpandedTags, description, longDescription, previewTags, visibleTags,
    hiddenTagCount, needsTags, tagCatalog, tagCatalogReady, translateTag, tags, allTags,
    selectedTagIds, setSelectedTagIds, newTagName, setNewTagName, pendingTagNames,
    setPendingTagNames, tagError, setTagError, addTag, sectionActions, pathState,
    needsLauncher, goBack, changeStatus, toggleFavorite, openMetadata, closeMetadata,
    setConfirmDelete, confirmDelete, remove, confirmMetadata, setConfirmMetadata,
    metadataOpen, setMetadataOpen, setMetadataDirty, chooseLaunchFile, openInstallFolder, openExternal,
    bindTwodfanSubject, navigate, resetDraft, historyResult, historyError, refreshHistory,
    refreshQuietly, addToBacklog, inBacklog,
    quickSaveNote, dirtySections, hasUnsavedDraft,
  } = useGameDetailState();

  const [reading, setReading] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const previousPanel = useRef<{ gameId: number; tab: DetailTab } | null>(null);
  const visibleGameId = !loading && game?.id === gameId && form ? gameId : undefined;

  // 「带选项启动」弹窗：独立于 launcher 的进程管理弹窗，用于启动前临时调整预设/环境。
  const [launchOptionsOpen, setLaunchOptionsOpen] = useState(false);
  const [shareToFriendOpen, setShareToFriendOpen] = useState(false);
  useEffect(() => { setLaunchOptionsOpen(false); setShareToFriendOpen(false); }, [gameId]);

  const friendsStatus = useFriendsStore(state => state.status);
  const coverPrefs = useCoverStore(state => (game ? state.preferences[game.id] : undefined));
  const friendsSignedIn = Boolean(friendsStatus?.account && friendsStatus.config.enabled);
  const shareReason = game && friendsSignedIn
    ? shareBlockReason({
        vndbId: game.vndbId,
        bangumiId: game.bangumiId,
        twodfanId: game.twodfanId,
        customCoverPath: coverPrefs?.customPath ?? null,
        hidden: friendsStatus?.config.hiddenGameIds.includes(game.id),
      })
    : null;

  // ---- 未保存草稿离开守卫 ------------------------------------------------
  // 返回、点击相关游戏、点击应用内任意链接或刷新/关闭窗口前，若有未保存的
  // 资料/路径/标签草稿，先弹确认框；确认放弃后才真正执行离开动作。
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const requestLeave = useCallback((action: () => void) => {
    if (hasUnsavedDraft) setPendingLeave(() => action);
    else action();
  }, [hasUnsavedDraft]);

  useEffect(() => {
    if (!hasUnsavedDraft) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedDraft]);

  useEffect(() => {
    if (!hasUnsavedDraft) return;
    // 侧边栏导航、顶部链接等不经过本页回调的站内跳转，同样先确认再放行。
    const onClick = (event: globalThis.MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin !== location.origin) return;
      const next = url.pathname + url.search + url.hash;
      const here = location.pathname + location.search + location.hash;
      if (next === here) return;
      event.preventDefault();
      event.stopPropagation();
      const targetPath = next;
      setPendingLeave(() => () => navigate(targetPath));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [hasUnsavedDraft, navigate]);

  // Keep GuideTab mounted once visited for this gameId so guide state stays intact.
  const [guideVisitedGameId, setGuideVisitedGameId] = useState<number | null>(() => (tab === "guide" ? gameId : null));
  if (tab === "guide" && guideVisitedGameId !== gameId) {
    setGuideVisitedGameId(gameId);
  }
  const [countsRevision, setCountsRevision] = useState(0);

  // ---- Tab 数量角标：路线 / 存档备份 / 补丁 / 媒体 ------------------------
  const [counts, setCounts] = useState<{ id: number; values: Partial<Record<string, number>> } | null>(null);
  const tabCounts = counts?.id === gameId ? counts.values : {};
  const countsReady = !loading && game?.id === gameId;
  useEffect(() => {
    if (!countsReady) return;
    let alive = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void gameTabCounts(gameId)
        .then(summary => {
          if (!alive || current !== request) return;
          setCounts({
            id: gameId,
            values: {
              screenshots: summary.screenshots,
              patches: summary.patches,
              saves: summary.saves,
              media: summary.media,
              routes: summary.routesTotal,
            },
          });
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    let unlisten: (() => void) | undefined;
    void listen<{ gameId: number }>("screenshot-captured", ({ payload }) => {
      if (alive && payload.gameId === gameId) refresh();
    }).then(stop => {
      if (alive) unlisten = stop;
      else stop();
    }).catch(() => {});
    return () => { alive = false; window.removeEventListener("focus", refresh); unlisten?.(); };
  }, [countsReady, gameId, countsRevision]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const previous = previousPanel.current;
    previousPanel.current = visibleGameId === undefined ? null : { gameId: visibleGameId, tab };
    if (!panel || !previous || previous.gameId !== visibleGameId || previous.tab === tab) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof panel.animate !== 'function') return;

    const offset = detailTabs.indexOf(tab) > detailTabs.indexOf(previous.tab) ? 12 : -12;
    const motion = panel.animate([
      { transform: `translateX(${offset}px)`, opacity: 0.88 },
      { transform: 'none', opacity: 1 },
    ], { id: 'detail-tab-enter', duration: 185, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    return () => motion.cancel();
  }, [visibleGameId, tab]);

  // Play once when the loaded page mounts, after the route's loading state.
  const entered = useRef(false);
  const enterDetailPage = useCallback((page: HTMLDivElement | null) => {
    if (!page || entered.current) return;
    entered.current = true;
    if (isEnteringGameDetail(gameId)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof page.animate !== 'function') return;

    page.animate([
      { transform: 'translateX(clamp(32px, 7%, 64px))', opacity: 0.75 },
      { transform: 'none', opacity: 1 },
    ], { id: 'game-detail-enter', duration: 300, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  }, [gameId]);
  const returnToLibrary = (event: MouseEvent<HTMLAnchorElement>) => {
    if (hasUnsavedDraft) {
      event.preventDefault();
      setPendingLeave(() => () => navigate("/library"));
      return;
    }
    returnFromGameDetailLink(event, () => navigate("/library"));
  };

  const leaveAfterDiscard = () => {
    const leave = pendingLeave;
    setPendingLeave(null);
    leave?.();
  };

  if (loading) {
    return (
      <div className="flex flex-col items-start gap-3 p-5" data-detail-state="loading" data-game-id={gameId}>
        <BackButton onClick={goBack} title={t("gameDetail.goBack")} />
        <div className="text-sm text-muted-foreground">{t("gameDetail.loading")}</div>
      </div>
    );
  }

  if (!game || game.id !== gameId || !form) {
    return (
      <div className="flex flex-col items-start gap-3 p-5" data-detail-state="error" data-game-id={gameId}>
        <BackButton onClick={goBack} title={t("gameDetail.goBack")} />
        <p className="text-sm text-destructive">{t("gameDetail.couldNotLoadGame")}{error ?? t("gameDetail.recordNotFound")}
        </p>
        <Link
          to="/library"
          onClick={returnToLibrary}
          className="text-sm text-primary underline-offset-4 hover:underline"
        >{t("gameDetail.backToLibrary")} </Link>
      </div>
    );
  }

  return (
    <div ref={enterDetailPage} className="flex h-full min-h-0 flex-col gap-3 px-3 py-4 sm:px-5" data-game-detail data-game-id={game.id}>
      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto pb-3 [scrollbar-gutter:stable]" data-detail-scroll>
      <DetailHeader
        cover={{
          cropOverlay: cropEditor.overlay,
          cropControls: cropEditor.controls,
          landscape,
          ratio: dimensions ? dimensions.width / dimensions.height : 3 / 4,
          onDimensions: size => setCoverSize(size ? { path: displayCoverPath, ...size } : null),
        }}
        game={game}
        favorite={favorite}
        statusSaving={statusSaving}
        saving={saving}
        deleting={deleting}
        launching={launching}
        choosingLauncher={choosingLauncher}
        running={running}
        needsLauncher={needsLauncher}
        archived={installation.archived}
        installationLoaded={installation.loaded}
        tab={tab}
        moreActions={moreActions}
        tabsRef={tabsRef}
        onBack={() => requestLeave(() => goBack())}
        reading={reading}
        onToggleReading={() => setReading(value => !value)}
        onReturnToLibrary={returnToLibrary}
        onChangeStatus={status => void changeStatus(status)}
        onToggleFavorite={() => void toggleFavorite()}
        onOpenMetadata={openMetadata}
        onAddToBacklog={() => void addToBacklog()}
        inBacklog={inBacklog}
        onRequestDelete={() => setConfirmDelete(true)}
        shareToFriend={{
          visible: friendsSignedIn,
          disabled: Boolean(shareReason),
          hint: shareReason ? shareBlockReasonText(shareReason, t) : undefined,
        }}
        onShareToFriend={() => setShareToFriendOpen(true)}
        onLaunch={() => void (needsLauncher ? chooseLaunchFile() : launcher.launch(game))}
        onLaunchOptions={() => setLaunchOptionsOpen(true)}
        dirtyTabs={dirtySections}
        tabCounts={tabCounts}
        onSelectTab={selectTab}
      />

      {installation.archived ? <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
        <span>{t("gameDetail.uninstalledAndArchivedGameDetailsPlay")}</span>
        <Button size="sm" variant="outline" onClick={() => selectTab("files")}>{t("gameDetail.updatePathAndInstallationStatus")}</Button>
      </div> : null}
      {needsLauncher ? <p role="status" className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
        {pathState === "offline" ? t("gameDetail.theInstallationDriveIsDisconnectedReconnect")
          : pathState === "missingFolder" ? t("gameDetail.installationFolderMissingCheckThePath")
          : game.exePath ? t("gameDetail.executableMissingChooseANewFile") : t("gameDetail.noExecutableSelected")}
      </p> : null}
      {error && tab !== "files" && !(tab === "info" && editingInfo) ? (
        <ToastNotice message={error} />
      ) : null}

      <div className="detail-layout" data-reading={reading}>
        {/* Panels -------------------------------------------------------- */}
        <div ref={panelRef} className="min-w-0 space-y-3" data-detail-panel>
        {tab === "info" ? (
          <InfoTab
            game={game}
            form={form}
            onFormChange={setForm}
            error={error}
            saving={saving}
            editingInfo={editingInfo}
            onStartEditing={() => {
              setError(null);
              resetDraft("info", game);
              setEditingInfo(true);
            }}
            editButton={editButton}
            sectionActions={sectionActions}
            description={description}
            longDescription={longDescription}
            expandedDescription={expandedDescription}
            onToggleDescription={() => setExpandedDescription(value => !value)}
            previewTags={previewTags}
            visibleTags={visibleTags}
            hiddenTagCount={hiddenTagCount}
            expandedTags={expandedTags}
            onManageTags={() => selectTab("tags")}
            onToggleTags={() => setExpandedTags(value => !value)}
            needsTags={needsTags}
            tagCatalogReady={tagCatalogReady}
            tagCatalog={tagCatalog}
            translateTag={translateTag}
            onQuickSaveNote={quickSaveNote}
          />
        ) : null}

        {tab === "screenshots" ? (
          <Suspense fallback={null}>
            <ScreenshotGalleryPanel
              key={`shots-${game.id}`}
              gameId={game.id}
              onChanged={() => setCountsRevision(v => v + 1)}
            />
          </Suspense>
        ) : null}

        {tab === "media" ? (
          <Suspense fallback={null}><MediaTab game={game} /></Suspense>
        ) : null}

        {guideVisitedGameId === gameId ? (
          <div hidden={tab !== "guide"} className="space-y-3">
            <Suspense fallback={null}>
              <GuideTab
                game={game}
                onBindSubject={subjectId => { void bindTwodfanSubject(subjectId); }}
                onOpenUrl={openExternal}
                onOpenGame={targetId => requestLeave(() => navigate(`/library/${targetId}`))}
              />
            </Suspense>
          </div>
        ) : null}

        {tab === "files" ? (
          <FilesTab
            gameId={gameId}
            form={form}
            onFormChange={update => setForm(current => current ? update(current) : current)}
            error={error}
            saving={saving}
            choosingLauncher={choosingLauncher}
            onOpenInstallFolder={() => void openInstallFolder()}
            onOpenPatches={() => selectTab("patches")}
            sectionActions={sectionActions}
          />
        ) : null}

        {tab === "patches" ? (
          <Suspense fallback={null}>
            <PatchesTab
              game={game}
              onGameUpdated={() => { setCountsRevision(v => v + 1); void refreshQuietly(); }}
            />
          </Suspense>
        ) : null}

        {tab === 'saves' ? (
          <Suspense fallback={null}>
            <SavesTab
              game={game}
              onSavePathSaved={path => {
                setGame(current => current?.id === game.id ? { ...current, savePath: path } : current);
                if (formBaseline.current) formBaseline.current = { ...formBaseline.current, savePath: path };
                setForm(current => current ? { ...current, savePath: path } : current);
                setCountsRevision(v => v + 1);
              }}
            />
          </Suspense>
        ) : null}

        {tab === "tags" ? (
          <TagsTab
            tags={tags}
            allTags={allTags}
            selectedTagIds={selectedTagIds}
            onSelectedTagIdsChange={setSelectedTagIds}
            newTagName={newTagName}
            onNewTagNameChange={setNewTagName}
            pendingTagNames={pendingTagNames}
            onPendingTagNamesChange={setPendingTagNames}
            tagError={tagError}
            onTagErrorChange={setTagError}
            onAddTag={addTag}
            tagCatalogReady={tagCatalogReady}
            tagCatalog={tagCatalog}
            saving={saving}
            sectionActions={sectionActions}
            translateTag={translateTag}
          />
        ) : null}

        {tab === "routes" ? (
          <Suspense fallback={null}><RoutesTab gameId={game.id} /></Suspense>
        ) : null}

        {tab === "history" ? (
          <HistoryTab
            game={game}
            rows={historyResult?.rows ?? null}
            error={historyError}
            onRetry={refreshHistory}
          />
        ) : null}
        </div>
      </div>

      </div>

      <ConfirmDialog
        open={confirmDelete}
        destructive
        busy={deleting}
        title={t("gameDetail.deleteThisGame")}
        description={t("gameDetail.thisPermanentlyDeletesItsTagAssociations", { count: game.title })}
        confirmText={t("common.delete")}
        onConfirm={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      />

      <ConfirmDialog
        open={confirmMetadata}
        title={t("gameDetail.unsavedChanges")}
        description={t("gameDetail.applyingMetadataWillReloadThisPage")}
        confirmText={t("gameDetail.discardAndContinue")}
        onConfirm={() => {
          setConfirmMetadata(false);
          setMetadataOpen(true);
        }}
        onCancel={() => setConfirmMetadata(false)}
      />

      {metadataOpen ? (
        <Suspense fallback={null}>
          <MetadataDialog
            open
            gameId={gameId}
            // The persisted path, not the (possibly unsaved) form value: the cover
            // must land in the directory the database actually points at.
            installPath={game.installPath}
            initialQuery={game.title}
            savedIds={{ vndbId: game.vndbId ?? undefined, twodfanId: game.twodfanId ?? undefined }}
            autoSearchOnOpen
            onClose={closeMetadata}
            onApplied={() => setMetadataDirty(true)}
          />
        </Suspense>
      ) : null}
      <ConfirmDialog
        open={pendingLeave !== null}
        destructive
        title={t("gameDetail.unsavedDraftLeaveTitle")}
        description={t("gameDetail.unsavedDraftLeaveDescription")}
        confirmText={t("gameDetail.discardAndLeave")}
        cancelText={t("gameDetail.keepEditing")}
        onConfirm={leaveAfterDiscard}
        onCancel={() => setPendingLeave(null)}
      />

      {launchOptionsOpen ? (
        <Suspense fallback={null}>
          <LaunchDialog
            open
            game={game}
            onClose={() => setLaunchOptionsOpen(false)}
            onLaunched={() => { setLaunchOptionsOpen(false); void refreshQuietly(); }}
            onOpenPaths={() => { setLaunchOptionsOpen(false); selectTab("files"); }}
          />
        </Suspense>
      ) : null}
      {launcher.dialogGame ? (
        <Suspense fallback={null}>
          <LaunchDialog
            open
            game={launcher.dialogGame}
            onClose={launcher.closeDialog}
            // Silent refresh: a full `load()` would flip `loading` and unmount this
            // very dialog the moment the game starts.
            onLaunched={() => void refreshQuietly()}
            onOpenPaths={() => { launcher.closeDialog(); selectTab("files"); }}
          />
        </Suspense>
      ) : null}
      {friendsSignedIn && shareToFriendOpen ? (
        <Suspense fallback={null}>
          <ShareToFriendDialog
            open
            initialKind="game_share"
            initialGameId={game.id}
            onClose={() => setShareToFriendOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
