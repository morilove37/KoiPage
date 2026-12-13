import { formatDateTime } from "../../lib/date-format.ts";
import { useTranslate } from "@/lib/i18n";
import { useCallback, useEffect, useState } from 'react';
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
import { cn } from '@/lib/utils';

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

export function ScreenshotGalleryPanel({ gameId }: ScreenshotGalleryPanelProps) {
  const t = useTranslate();
  const toast = useToast();
  const [shots, setShots] = useState<GameScreenshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeShot, setActiveShot] = useState<GameScreenshot | null>(null);
  const [captionDraft, setCaptionDraft] = useState('');
  const [spoilerDraft, setSpoilerDraft] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<GameScreenshot | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await initDatabase();
      const rows = await invoke<GameScreenshot[]>('screenshots_list', { gameId });
      setShots(rows);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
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
      await reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveMeta() {
    if (!activeShot || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await invoke<GameScreenshot>('screenshot_update', {
        id: activeShot.id,
        caption: captionDraft,
        spoiler: spoilerDraft,
      });
      setShots((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setActiveShot(updated);
      toast(t("screenshotGallery.captionSaved"));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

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
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {shots.map((shot) => {
              const src = coverSrc(shot.filePath);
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
                        className={cn(
                          'h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]',
                          shot.spoiler && 'scale-110 blur-lg',
                        )}
                      />
                    ) : null}
                    {shot.spoiler ? (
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
        )}
      </CardContent>

      <Dialog
        open={activeShot !== null}
        onClose={() => setActiveShot(null)}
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
              <Button type="button" size="sm" onClick={() => setActiveShot(null)}>{t("common.close")} </Button>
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
                className="mx-auto max-h-[55vh] w-auto object-contain"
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
