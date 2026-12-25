import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { errorMessage } from "@/features/io/io";
import { galleryArrowDirection, stepGalleryIndex } from "@/features/media/gallery-nav";
import { coverSrc } from "@/lib/asset";
import { formatDateTime } from "@/lib/date-format";
import { initDatabase } from "@/lib/db";
import { useTranslate } from "@/lib/i18n";
import { invoke } from "@/lib/logging";
import { useAppStore } from "@/store/app";
import { cn } from "@/lib/utils";
import type { Game } from "@/types/game";
import {
  HOME_SCREENSHOTS_FETCH_LIMIT,
  HOME_SCREENSHOTS_MODE_KEY,
  HOME_SCREENSHOTS_PAGE_SIZE,
  paginateScreenshots,
  pickQuickScreenshotsGame,
  readScreenshotsMode,
} from "./home-screenshots";
import type { HomeScreenshotItem, HomeScreenshotsFeed, HomeScreenshotsMode } from "./home-screenshots";

function formatShortDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return formatDateTime(new Date(ms), { month: "numeric", day: "numeric" });
}

function formatShotTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatDateTime(new Date(ms), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function loadInitialMode(): HomeScreenshotsMode {
  try {
    return readScreenshotsMode(localStorage.getItem(HOME_SCREENSHOTS_MODE_KEY));
  } catch {
    return "recent";
  }
}

export function ScreenshotsCard({ games, refreshKey }: { games: readonly Game[]; refreshKey: number }) {
  const t = useTranslate();
  const navigate = useNavigate();
  const safeScreenshots = useAppStore((state) => state.safeMode.enabled && state.safeMode.blurScreenshots);
  const [mode, setMode] = useState<HomeScreenshotsMode>(loadInitialMode);
  const [shuffleSeq, setShuffleSeq] = useState(0);
  const [captureSeq, setCaptureSeq] = useState(0);
  const [retrySeq, setRetrySeq] = useState(0);
  const [feed, setFeed] = useState<HomeScreenshotsFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [activeShot, setActiveShot] = useState<HomeScreenshotItem | null>(null);
  const [brokenIds, setBrokenIds] = useState<ReadonlySet<number>>(() => new Set());

  const requestSeq = useRef(0);
  const items = useMemo(() => feed?.items ?? [], [feed]);
  const itemsRef = useRef<HomeScreenshotItem[]>([]);
  itemsRef.current = items;
  const activeRef = useRef<HomeScreenshotItem | null>(null);
  activeRef.current = activeShot;

  const quickGameId = useMemo(() => pickQuickScreenshotsGame(games), [games]);

  useEffect(() => {
    let alive = true;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    void initDatabase()
      .then(() => invoke<HomeScreenshotsFeed>("screenshots_recent", {
        limit: HOME_SCREENSHOTS_FETCH_LIMIT,
        mode,
      }))
      .then((data) => {
        if (!alive || seq !== requestSeq.current) return;
        setFeed(data);
        setPage(0);
        setBrokenIds(new Set());
        setActiveShot((current) => {
          if (!current) return null;
          return data.items.find((item) => item.id === current.id) ?? null;
        });
      })
      .catch((cause) => {
        if (!alive || seq !== requestSeq.current) return;
        setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive && seq === requestSeq.current) setLoading(false);
      });
    return () => { alive = false; };
  }, [mode, shuffleSeq, captureSeq, retrySeq, refreshKey]);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen("screenshot-captured", () => {
      if (alive) setCaptureSeq((seq) => seq + 1);
    }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    }).catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!activeShot) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = galleryArrowDirection(event.key);
      if (direction === null || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const current = activeRef.current;
      const list = itemsRef.current;
      const nextId = stepGalleryIndex(list.map((item) => item.id), current?.id, direction);
      if (nextId === null) return;
      const next = list.find((item) => item.id === nextId);
      if (!next) return;
      event.preventDefault();
      setActiveShot(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeShot]);

  function selectMode(next: HomeScreenshotsMode) {
    if (next === mode) {
      if (next === "random") setShuffleSeq((seq) => seq + 1);
      return;
    }
    setMode(next);
    try {
      localStorage.setItem(HOME_SCREENSHOTS_MODE_KEY, next);
    } catch {
      /* keep mode for current session */
    }
  }

  function stepLightbox(direction: -1 | 1) {
    const current = activeRef.current;
    const nextId = stepGalleryIndex(itemsRef.current.map((item) => item.id), current?.id, direction);
    if (nextId === null) return;
    const next = itemsRef.current.find((item) => item.id === nextId);
    if (next) setActiveShot(next);
  }

  function markBroken(id: number) {
    setBrokenIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }

  const paged = paginateScreenshots(items, page, HOME_SCREENSHOTS_PAGE_SIZE);
  const activeIndex = activeShot ? items.findIndex((item) => item.id === activeShot.id) : -1;

  return (
    <>
      <section
        data-home-screenshots
        aria-labelledby="home-screenshots-heading"
        className="home-screenshots-card min-w-0 overflow-hidden bg-card text-card-foreground"
      >
        <header className="home-screenshots-header">
          <h2 id="home-screenshots-heading" className="flex items-center gap-2 font-semibold">
            <GeometryIcon name="image" />{t("home.screenshotsTitle")}
          </h2>
          <div className="flex items-center gap-1.5">
            {mode === "random" && feed && feed.total > 1 ? (
              <button
                type="button"
                className="home-screenshots-shuffle"
                disabled={loading}
                onClick={() => setShuffleSeq((seq) => seq + 1)}
              >
                {t("home.screenshotsShuffle")}
              </button>
            ) : null}
            <div className="home-screenshots-tabs" role="group" aria-label={t("home.screenshotsTitle")}>
              <button
                type="button"
                className="home-screenshots-tab"
                aria-pressed={mode === "recent"}
                onClick={() => selectMode("recent")}
              >
                {t("home.screenshotsModeRecent")}
              </button>
              <button
                type="button"
                className="home-screenshots-tab"
                aria-pressed={mode === "random"}
                onClick={() => selectMode("random")}
              >
                {t("home.screenshotsModeRandom")}
              </button>
            </div>
          </div>
        </header>

        {error && !feed ? (
          <div className="home-screenshots-empty">
            <p role="alert" className="max-w-[20rem] text-xs leading-relaxed text-destructive">
              {t("home.screenshotsLoadFailed", { error })}
            </p>
            <Button size="sm" variant="outline" onClick={() => setRetrySeq((seq) => seq + 1)}>
              {t("common.retry")}
            </Button>
          </div>
        ) : loading && !feed ? (
          <div className="home-screenshots-body">
            <div className="home-screenshots-grid" aria-busy="true">
              {Array.from({ length: HOME_SCREENSHOTS_PAGE_SIZE }, (_, idx) => (
                <div key={idx} className="home-screenshot-skeleton shimmer" />
              ))}
            </div>
          </div>
        ) : !feed || feed.items.length === 0 ? (
          <div className="home-screenshots-empty">
            <span className="home-screenshots-empty-emblem" aria-hidden="true">
              <GeometryIcon name="image" />
            </span>
            <p className="text-sm font-medium text-foreground">{t("home.screenshotsEmptyTitle")}</p>
            <p className="max-w-[20rem] text-xs leading-relaxed text-muted-foreground">
              {t("home.screenshotsEmptyDesc")}
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              {quickGameId !== null ? (
                <Link
                  to={`/library/${quickGameId}?tab=screenshots`}
                  className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t("home.screenshotsOpenRecentGame")}
                </Link>
              ) : null}
              <Link
                to="/settings"
                className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("home.screenshotsOpenSettings")}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="home-screenshots-body">
              <div className="home-screenshots-grid">
                {paged.items.map((shot) => {
                  const src = coverSrc(shot.filePath);
                  const broken = !src || brokenIds.has(shot.id);
                  const blurred = shot.spoiler || safeScreenshots;
                  const primary = shot.caption || shot.gameTitle;
                  const secondary = shot.caption ? shot.gameTitle : formatShortDate(shot.createdAt);
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      className="home-screenshot-tile group"
                      title={shot.caption ? `${shot.gameTitle} · ${shot.caption}` : shot.gameTitle}
                      onClick={() => setActiveShot(shot)}
                    >
                      {broken ? (
                        <span className="home-screenshot-fallback">
                          <GeometryIcon name="image" className="size-5 opacity-55" />
                          <span>{t("home.screenshotsImageMissing")}</span>
                        </span>
                      ) : (
                        <img
                          src={src}
                          alt={primary}
                          loading="lazy"
                          decoding="async"
                          onError={() => markBroken(shot.id)}
                          className={cn(
                            "h-full w-full object-cover",
                            blurred && "scale-110 blur-lg",
                          )}
                        />
                      )}
                      {blurred ? (
                        <span className="home-screenshot-blur-badge">
                          {safeScreenshots ? t("home.screenshotsSafeBlur") : t("home.screenshotsSpoiler")}
                        </span>
                      ) : null}
                      <span className="home-screenshot-scrim">
                        <span className="home-screenshot-title">{primary}</span>
                        {secondary ? <span className="home-screenshot-meta">{secondary}</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <footer className="home-screenshots-footer">
              <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
                <span className="tabular-nums">{t("home.screenshotsCount", { count: feed.total })}</span>
                {error ? (
                  <button
                    type="button"
                    className="home-screenshots-retry"
                    onClick={() => setRetrySeq((seq) => seq + 1)}
                  >
                    {t("common.retry")}
                  </button>
                ) : null}
              </div>
              {paged.pages > 1 ? (
                <div className="home-screenshots-pager">
                  <button
                    type="button"
                    aria-label={t("common.previous")}
                    onClick={() => setPage((paged.page + paged.pages - 1) % paged.pages)}
                  >
                    <GeometryIcon name="arrow-left" className="size-3.5" />
                  </button>
                  <span role="status" className="tabular-nums">{paged.page + 1} / {paged.pages}</span>
                  <button
                    type="button"
                    aria-label={t("common.next")}
                    onClick={() => setPage((paged.page + 1) % paged.pages)}
                  >
                    <GeometryIcon name="arrow-left" className="size-3.5 rotate-180" />
                  </button>
                </div>
              ) : null}
            </footer>
          </>
        )}
      </section>

      <Dialog
        open={activeShot !== null}
        onClose={() => setActiveShot(null)}
        className="max-w-3xl"
        title={activeShot?.caption || activeShot?.gameTitle || t("screenshotGallery.screenshotDetails")}
        description={
          activeShot ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <Link
                to={`/library/${activeShot.gameId}?tab=screenshots`}
                onClick={() => setActiveShot(null)}
                className="font-medium text-primary hover:underline"
              >
                {activeShot.gameTitle}
              </Link>
              <span aria-hidden="true">·</span>
              <span>{formatShotTime(activeShot.createdAt)}</span>
            </span>
          ) : undefined
        }
        footer={
          activeShot ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={items.length < 2}
                aria-label={t("screenshotGallery.previousScreenshot")}
                onClick={() => stepLightbox(-1)}
              >
                {t("screenshotGallery.previousScreenshot")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={items.length < 2}
                aria-label={t("screenshotGallery.nextScreenshot")}
                onClick={() => stepLightbox(1)}
              >
                {t("screenshotGallery.nextScreenshot")}
              </Button>
              <span className="mr-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {Math.max(0, activeIndex) + 1} / {items.length}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const targetGameId = activeShot.gameId;
                  setActiveShot(null);
                  navigate(`/library/${targetGameId}?tab=screenshots`);
                }}
              >
                {t("home.screenshotsOpenGameGallery")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void revealItemInDir(activeShot.filePath).catch(() => {})}
              >
                {t("screenshotGallery.showInFolder")}
              </Button>
              <Button type="button" size="sm" onClick={() => setActiveShot(null)}>
                {t("common.close")}
              </Button>
            </>
          ) : null
        }
      >
        {activeShot ? (
          <div className="space-y-3">
            <div className="overflow-hidden rounded-lg border border-border bg-black/75">
              {brokenIds.has(activeShot.id) ? (
                <div className="flex h-56 flex-col items-center justify-center gap-2 text-xs text-white/70">
                  <GeometryIcon name="image" className="size-8 opacity-60" />
                  <span>{t("home.screenshotsImageMissing")}</span>
                </div>
              ) : (
                <img
                  src={coverSrc(activeShot.filePath)}
                  alt={activeShot.caption || activeShot.gameTitle}
                  onError={() => markBroken(activeShot.id)}
                  className={cn(
                    "mx-auto max-h-[58vh] w-auto object-contain",
                    safeScreenshots && "blur-lg",
                  )}
                />
              )}
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
