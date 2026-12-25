import { formatDateTime } from "../../lib/date-format.ts";
import { useTranslate } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { updateCoverPreferences } from '@/features/covers/store';
import { errorMessage } from '@/features/io/io';
import { refreshLibraryData } from '@/features/library/data-store';
import { coverSrc } from '@/lib/asset';
import { initDatabase } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { useAppStore } from '@/store/app';
import { cn } from '@/lib/utils';
import { galleryArrowDirection, isGalleryMetaDirty, stepGalleryIndex } from './gallery-nav';

export interface GameScreenshot {
  id: number;
  gameId: number;
  filePath: string;
  caption: string;
  spoiler: boolean;
  createdAt: string;
}

export interface ScreenshotGalleryPanelProps {
  gameId: number;
  onChanged?: () => void;
}

function formatShotTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatDateTime(new Date(ms), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const GALLERY_BATCH_SIZE = 48;

export function ScreenshotGalleryPanel({ gameId, onChanged }: ScreenshotGalleryPanelProps) {
  const t = useTranslate();
  const toast = useToast();
  const safeScreenshots = useAppStore((state) => state.safeMode.enabled && state.safeMode.blurScreenshots);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const [shots, setShots] = useState<GameScreenshot[]>([]);
  const [visibleCount, setVisibleCount] = useState(GALLERY_BATCH_SIZE);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeShot, setActiveShot] = useState<GameScreenshot | null>(null);
  const [captionDraft, setCaptionDraft] = useState('');
  const [spoilerDraft, setSpoilerDraft] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<GameScreenshot | null>(null);
  /** Latest drafts, so async switches/close always see current input. */
  const drafts = useRef({ caption: '', spoiler: false });
  drafts.current = { caption: captionDraft, spoiler: spoilerDraft };
  const activeRef = useRef<GameScreenshot | null>(null);
  activeRef.current = activeShot;
  const shotsRef = useRef<GameScreenshot[]>([]);
  shotsRef.current = shots;
  const metaDirty = isGalleryMetaDirty(activeShot, captionDraft, spoilerDraft);

  const reloadSeq = useRef(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    setVisibleCount(GALLERY_BATCH_SIZE);
  }, [gameId]);

  const reload = useCallback(async () => {
    const requestId = ++reloadSeq.current;
    setLoading(true);
    setError(null);
    try {
      await initDatabase();
      const rows = await invoke<GameScreenshot[]>('screenshots_list', { gameId });
      if (!aliveRef.current || requestId !== reloadSeq.current) return;
      setShots(rows);
    } catch (cause) {
      if (!aliveRef.current || requestId !== reloadSeq.current) return;
      setError(errorMessage(cause));
    } finally {
      if (aliveRef.current && requestId === reloadSeq.current) setLoading(false);
    }
  }, [gameId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<{ gameId: number }>('screenshot-captured', ({ payload }) => {
      if (alive && payload.gameId === gameId) {
        onChangedRef.current?.();
        void reload();
      }
    }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    }).catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [gameId, reload]);

  function openLightbox(shot: GameScreenshot) {
    setActiveShot(shot);
    setCaptionDraft(shot.caption);
    setSpoilerDraft(shot.spoiler);
    drafts.current = { caption: shot.caption, spoiler: shot.spoiler };
  }

  async function importScreenshots() {
    if (busy) return;
    const picked = await open({
      multiple: true,
      directory: false,
      title: t("screenshotGallery.importScreenshotsCGs"),
      filters: [{ name: t("screenshotGallery.imageFiles"), extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
    });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length === 0) return;

    setBusy(true);
    setError(null);
    try {
      await initDatabase();
      const imported = await invoke<GameScreenshot[]>('screenshot_import', { gameId, paths });
      toast(t("screenshotGallery.importedScreenshots", { count: imported.length }));
      onChangedRef.current?.();
      await reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function captureNow() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await initDatabase();
      await invoke<GameScreenshot>('screenshot_capture_now', { gameId });
      toast(t("screenshotGallery.savedAScreenshotOfTheActive"));
      onChangedRef.current?.();
      await reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Persist caption/spoiler for `shot`. Returns the updated row, or `null`
   * when the write failed (the error is shown in the panel).
   */
  async function persistMeta(shot: GameScreenshot, caption: string, spoiler: boolean): Promise<GameScreenshot | null> {
    try {
      const updated = await invoke<GameScreenshot>('screenshot_update', {
        id: shot.id,
        caption,
        spoiler,
      });
      setShots((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      return updated;
    } catch (cause) {
      setError(errorMessage(cause));
      return null;
    }
  }

  async function saveMeta() {
    const shot = activeRef.current;
    if (!shot || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await persistMeta(shot, drafts.current.caption, drafts.current.spoiler);
      if (updated && activeRef.current?.id === updated.id) {
        setActiveShot(updated);
        setCaptionDraft(updated.caption);
        setSpoilerDraft(updated.spoiler);
        drafts.current = { caption: updated.caption, spoiler: updated.spoiler };
        toast(t("screenshotGallery.captionSaved"));
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * Autosave pending caption/spoiler edits before leaving the current shot
   * (switching with prev/next or closing). A failed save keeps the lightbox
   * open on the original shot so the user's text is not silently dropped.
   */
  async function flushBeforeLeave(): Promise<boolean> {
    const shot = activeRef.current;
    if (!shot) return true;
    if (busy) return false;
    if (!isGalleryMetaDirty(shot, drafts.current.caption, drafts.current.spoiler)) return true;
    setBusy(true);
    setError(null);
    try {
      const updated = await persistMeta(shot, drafts.current.caption, drafts.current.spoiler);
      return updated !== null;
    } finally {
      setBusy(false);
    }
  }

  async function stepShot(direction: -1 | 1) {
    const current = activeRef.current;
    if (!current || busy) return;
    const nextId = stepGalleryIndex(shotsRef.current.map((item) => item.id), current.id, direction);
    if (nextId === null) return;
    const ok = await flushBeforeLeave();
    if (!ok) return;
    const next = shotsRef.current.find((item) => item.id === nextId);
    if (next) openLightbox(next);
  }

  async function closeLightbox() {
    if (busy) return;
    const ok = await flushBeforeLeave();
    if (!ok) return;
    setActiveShot(null);
  }

  // Left/Right arrows move between screenshots while the lightbox is open.
  // Ignored while typing in the caption field so caret movement still works.
  const stepShotRef = useRef(stepShot);
  stepShotRef.current = stepShot;
  useEffect(() => {
    if (!activeShot) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = galleryArrowDirection(event.key);
      if (direction === null || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      void stepShotRef.current(direction);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeShot]);

  async function setAsCover(shot: GameScreenshot) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const coverPath = await invoke<string>('screenshot_set_as_cover', { id: shot.id });
      await updateCoverPreferences(gameId, { customPath: coverPath });
      await refreshLibraryData();
      toast(t("screenshotGallery.screenshotSetAsTheGameCover"));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || busy) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setBusy(true);
    setError(null);
    try {
      await invoke<boolean>('screenshot_delete', { id: target.id });
      setShots((prev) => prev.filter((item) => item.id !== target.id));
      if (activeShot?.id === target.id) setActiveShot(null);
      onChangedRef.current?.();
      toast(t("screenshotGallery.screenshotDeleted"));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="rounded-xl">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle className="text-base">{t("screenshotGallery.screenshotsAndCGs")} {shots.length}</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">{t("screenshotGallery.enableTheGlobalShortcutInSettings")} </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void importScreenshots()}>{t("screenshotGallery.importImages")} </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} loading={busy} onClick={() => void captureNow()}>{t("screenshotGallery.captureNow")} </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

        {loading ? (
          <p className="py-6 text-center text-xs text-muted-foreground">{t("screenshotGallery.loadingGallery")}</p>
        ) : shots.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border py-10 text-center text-xs text-muted-foreground">{t("screenshotGallery.noScreenshotsYetUseTheScreenshot")} </p>
        ) : (
          <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {shots.slice(0, visibleCount).map((shot) => {
              const src = coverSrc(shot.filePath);
              const blurred = shot.spoiler || safeScreenshots;
              return (
                <button
                  key={shot.id}
                  type="button"
                  onClick={() => openLightbox(shot)}
                  className="group relative flex flex-col overflow-hidden rounded-lg border border-border bg-muted/20 text-left transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-muted">
                    {src ? (
                      <img
                        src={src}
                        alt={shot.caption || t("screenshotGallery.gameScreenshot")}
                        loading="lazy"
                        decoding="async"
                        className={cn(
                          'h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]',
                          blurred && 'scale-110 blur-lg',
                        )}
                      />
                    ) : null}
                    {blurred ? (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 px-2 text-center text-[11px] font-medium text-white">{t("screenshotGallery.spoilerClickToReveal")} </span>
                    ) : null}
                  </div>
                  <div className="space-y-0.5 px-2.5 py-2">
                    <p className="truncate text-xs font-medium">
                      {shot.caption || t("screenshotGallery.noCaption")}
                    </p>
                    <p className="text-[10px] text-muted-foreground">{formatShotTime(shot.createdAt)}</p>
                  </div>
                </button>
              );
            })}
          </div>
          {shots.length > visibleCount ? (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setVisibleCount((count) => count + GALLERY_BATCH_SIZE)}
              >
                {t("libraryResults.loadMoreShowingOf", { count: visibleCount, v1: shots.length })}
              </Button>
            </div>
          ) : null}
          </>
        )}
      </CardContent>

      <Dialog
        open={activeShot !== null}
        onClose={() => void closeLightbox()}
        className="max-w-3xl"
        title={activeShot?.caption || t("screenshotGallery.screenshotDetails")}
        description={activeShot ? formatShotTime(activeShot.createdAt) : undefined}
        footer={
          activeShot ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || shots.length < 2}
                aria-label={t("screenshotGallery.previousScreenshot")}
                title={t("screenshotGallery.previousScreenshot")}
                onClick={() => void stepShot(-1)}
              >{t("screenshotGallery.previousScreenshot")} </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || shots.length < 2}
                aria-label={t("screenshotGallery.nextScreenshot")}
                title={t("screenshotGallery.nextScreenshot")}
                onClick={() => void stepShot(1)}
              >{t("screenshotGallery.nextScreenshot")} </Button>
              <span className="mr-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {Math.max(0, shots.findIndex((item) => item.id === activeShot.id)) + 1} / {shots.length}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void revealItemInDir(activeShot.filePath).catch(() => {})}
              >{t("screenshotGallery.showInFolder")} </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void setAsCover(activeShot)}
              >{t("screenshotGallery.setAsCover")} </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => setDeleteTarget(activeShot)}
              >{t("common.delete")} </Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => void closeLightbox()}>{t("common.close")} </Button>
            </>
          ) : null
        }
      >
        {activeShot ? (
          <div className="space-y-4">
            <div className="overflow-hidden rounded-lg border border-border bg-black/75">
              <img
                src={coverSrc(activeShot.filePath)}
                alt={activeShot.caption || t("screenshotGallery.gameScreenshot")}
                className={cn(
                  'mx-auto max-h-[55vh] w-auto object-contain',
                  safeScreenshots && 'blur-lg',
                )}
              />
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-48 flex-1">
                <label className="mb-1 block text-xs font-medium">{t("screenshotGallery.caption")}</label>
                <Input
                  value={captionDraft}
                  disabled={busy}
                  onChange={(event) => setCaptionDraft(event.target.value)}
                  placeholder={t("screenshotGallery.saveAQuoteOrDescribeThis")}
                />
              </div>
              <label className="flex h-9 items-center gap-2 rounded-md border border-border px-3 text-xs">
                <input
                  type="checkbox"
                  checked={spoilerDraft}
                  disabled={busy}
                  onChange={(event) => setSpoilerDraft(event.target.checked)}
                  className="accent-primary"
                />{t("screenshotGallery.hideSpoilers")} </label>
              <Button type="button" size="sm" disabled={busy} loading={busy} onClick={() => void saveMeta()}>{t("screenshotGallery.saveCaption")} </Button>
              {metaDirty ? <span className="text-xs text-muted-foreground">{t("screenshotGallery.unsavedChangesAutoSave")}</span> : null}
            </div>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        destructive
        title={t("screenshotGallery.deleteThisScreenshot")}
        description={t("screenshotGallery.thisPermanentlyRemovesTheGalleryEntry")}
        confirmText={t("common.delete")}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </Card>
  );
}
