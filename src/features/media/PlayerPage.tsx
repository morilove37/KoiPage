// i18n: 页面标题、加载/错误/空态、侧栏标题与搜索框、无匹配提示、显示更多已接入 i18n；
// 仍保留中文的是后端返回的错误文本（error 原样渲染）以及游戏标题等用户数据。
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ensureLibraryData, loadAllLibraryGames, refreshLibraryData, useLibraryDataStore } from "@/features/library/data-store";
import { useTranslate } from "@/lib/i18n";
import { GameMediaPanel } from "./GameMediaPanel";
import type { MediaKind } from "./model";
import "./player.css";

const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const batchSize = 80;

export default function PlayerPage() {
  const t = useTranslate();
  const games = useLibraryDataStore((state) => state.games);
  const loaded = useLibraryDataStore((state) => state.loaded);
  const hasMorePages = useLibraryDataStore((state) => state.nextCursor !== null);
  const loading = useLibraryDataStore((state) => state.loading);
  const error = useLibraryDataStore((state) => state.error);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(batchSize);
  /** Narrow-window game picker; ignored from `lg` up, where the column is static. */
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerBodyId = useId();
  const pickerToggleRef = useRef<HTMLButtonElement>(null);

  /** Close the picker and put focus back on its summary row.
   *
   *  Collapsing with `display: none` (see player.css) removes the focused game
   *  button from the document, which would drop focus onto `<body>` — the next
   *  Tab would then start from the top of the page instead of from the picker. */
  function closePicker() {
    if (!pickerOpen) return;
    setPickerOpen(false);
    const toggle = pickerToggleRef.current;
    if (toggle && toggle.offsetParent !== null) toggle.focus();
  }
  const kind = params.get("kind") === "ost" ? "ost" : "pv";
  const gameId = Number(params.get("game"));
  const selectedGame = games.find((game) => game.id === gameId) || games[0];
  const visibleGameId = !loading && !error ? selectedGame?.id : undefined;
  const panelRef = useRef<HTMLDivElement>(null);
  const previousPanel = useRef<{ gameId: number; kind: MediaKind } | null>(null);

  useEffect(() => { void ensureLibraryData(); }, []);

  useEffect(() => {
    if (!loaded || !hasMorePages || error) return;
    void loadAllLibraryGames();
  }, [loaded, hasMorePages, error]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const previous = previousPanel.current;
    previousPanel.current = visibleGameId === undefined ? null : { gameId: visibleGameId, kind };
    if (!panel || !previous || (previous.gameId === visibleGameId && previous.kind === kind)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof panel.animate !== 'function') return;

    const motion = panel.animate([
      { transform: 'translateY(6px)', opacity: 0.92 },
      { transform: 'none', opacity: 1 },
    ], { id: 'player-panel-enter', duration: 165, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    return () => motion.cancel();
  }, [visibleGameId, kind]);

  const matches = useMemo(() => {
    const term = normalize(query);
    return term ? games.filter((game) => [game.title, game.originalTitle || ""].some((name) => normalize(name).includes(term))) : games;
  }, [games, query]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6" data-player-page>
      <header className="page-header -mx-4 -mt-5 mb-2 flex items-center gap-2.5 px-4 pt-5 pb-2 sm:-mx-6 sm:px-6">
        <GeometryIcon name="music" className="size-6 text-primary" />
        <h1 className="text-2xl font-semibold tracking-tight">{t('page.player.title')}</h1>
      </header>
      {loading ? (
        /* Compact placeholder shaped like the real layout: the eye lands where the
           play area will be, and nothing jumps when the library arrives. */
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[12.5rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)]">
          <div aria-hidden className="hidden space-y-2 rounded-xl border border-border bg-card p-3 lg:block">
            <Skeleton className="h-4 w-16" />
            <Skeleton variant="shimmer" className="h-9 w-full rounded-lg" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-4/5" />
          </div>
          <div aria-busy="true" className="min-w-0">
            <div className="flex min-h-44 flex-wrap items-center gap-5 rounded-xl border border-border bg-card p-5 sm:p-6">
              <Skeleton variant="shimmer" className="h-24 w-20 shrink-0 rounded-lg sm:h-36 sm:w-28" />
              <div className="min-w-0 flex-[1_1_10rem] space-y-2">
                <Skeleton variant="shimmer" className="h-5 w-2/3" />
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="mt-3 h-8 w-28 rounded-xl" />
              </div>
            </div>
            <p role="status" className="mt-3 text-sm text-muted-foreground">{t('player.loading')}</p>
          </div>
        </div>
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{error}
          <Button variant="outline" size="sm" onClick={() => void refreshLibraryData()}>{t('common.retry')}</Button>
        </div>
      ) : !selectedGame ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <p className="mb-3 text-sm text-muted-foreground">{t('player.empty')}</p>
          <Link to="/library" className="text-sm font-medium text-primary hover:underline">{t('player.openLibrary')}</Link>
        </div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[12.5rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)]">
          {/* Narrow windows: one summary row instead of a full-width block, so the
              media panel stays on the first screen. `lg` restores the plain
              sticky column and the summary row is hidden. */}
          <aside
            aria-label={t('player.selectGame')}
            className="player-picker min-w-0 space-y-2 rounded-xl border border-border bg-card p-3 lg:sticky lg:top-[4.25rem]"
            data-open={pickerOpen ? 'true' : 'false'}
            onKeyDown={(event) => {
              // Escape folds the picker away from anywhere inside it, matching how
              // the disclosure behaves to a keyboard user.
              if (event.key === 'Escape' && pickerOpen) {
                event.stopPropagation();
                closePicker();
              }
            }}
          >
            <button
              ref={pickerToggleRef}
              type="button"
              className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:hidden"
              aria-expanded={pickerOpen}
              aria-controls={pickerBodyId}
              onClick={() => setPickerOpen((open) => !open)}
            >
              <GeometryIcon name="library" className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{selectedGame.title}</span>
                <span className="block text-xs text-muted-foreground">{t('player.library')} · {matches.length}</span>
              </span>
              <GeometryIcon name="arrow-left" className="player-picker-indicator size-4 text-muted-foreground" />
            </button>
            <h2 className="hidden px-1 text-sm font-semibold lg:block">{t('player.library')}</h2>
            <div id={pickerBodyId} className="player-picker-body space-y-2">
              <div className="relative">
                <GeometryIcon name="search" className="pointer-events-none absolute left-2 top-2.5 size-4 text-muted-foreground" />
                <Input aria-label={t('player.searchPlaceholder')} placeholder={t('player.searchPlaceholder')} className="pl-8" value={query} onChange={(event) => {
                  setQuery(event.target.value);
                  setLimit(batchSize);
                }} />
              </div>
              <div className="player-picker-list max-h-36 overflow-y-auto lg:max-h-[calc(100vh-18rem)]">
                {matches.length ? (
                  <ul className="space-y-1">
                    {matches.slice(0, limit).map((game) => (
                      <li key={game.id}>
                        <button
                          type="button"
                          aria-pressed={selectedGame.id === game.id}
                          title={game.title}
                          className="flex w-full min-w-0 items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left text-sm text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:border-primary/20 aria-pressed:bg-primary/10 aria-pressed:text-foreground"
                          onClick={() => {
                            setParams({ game: String(game.id), kind }, { replace: true });
                            // Narrow windows: picking a game is the end of the picker's job.
                            closePicker();
                          }}
                        >
                          {selectedGame.id === game.id ? <GeometryIcon name="play" className="size-4 text-primary" /> : null}
                          <span className="truncate">{game.title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="px-1 py-2 text-sm text-muted-foreground">{t('player.noMatch')}</p>}
                {matches.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(limit + batchSize)}>{t('player.showMore')}</Button> : null}
              </div>
            </div>
          </aside>
          <div ref={panelRef} className="min-w-0" data-player-panel>
            <GameMediaPanel key={selectedGame.id} game={selectedGame} player={{
              kind,
              selectKind: (next) => { if (next !== kind) setParams({ game: String(selectedGame.id), kind: next }, { replace: true }); },
            }} />
          </div>
        </div>
      )}
    </div>
  );
}
