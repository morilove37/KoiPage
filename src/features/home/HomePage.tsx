/**
 * i18n 接入范围（C7）：
 * - 已接入：页面标题与统计副标题、顶部四个动作按钮、拖拽覆盖层、载入失败提示、
 *   大封面区的引导语/开发商兜底/评分/简介兜底/上次游玩/启动按钮组、空态、
 *   四张统计卡、等待清单、游戏库进度、自定义首页 Dialog 与卡片名、全部 aria-label。
 * - 仍保留中文：`playedAt()` 的日期格式（`toLocaleString("zh-CN")`，属本地化数据而非界面文案）、
 *   游戏标题/开发商/简介/标签名等用户数据、`launcher.error` 与 `error` 里透出的后端原始消息。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { CoverImage } from "@/components/ui/cover-image";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import LaunchDialog from "@/features/launch/LaunchDialog";
import { useGameLauncher } from "@/features/launch/useGameLauncher";
import { useGameProcess } from "@/features/launch/useGameProcess";
import { ensureLibraryData, refreshLibraryData, useLibraryDataStore } from "@/features/library/data-store";
import { useStatusLabel } from "@/features/i18n/status-label";
import { useTranslate } from "@/lib/i18n";
import { useLocalizedTags } from "@/lib/localization";
import { formatRating } from "@/lib/rating";
import { useAppStore } from "@/store/app";
import { normalizeFilters } from '@/features/library/preferences';
import { GAME_STATUSES, formatPlayTime, isFavorite } from "@/types/game";
import type { Game, GameStatus, Tag } from "@/types/game";
import { PlayTimeChart } from "./PlayTimeChart";
import { RecentPlayHistory } from "./RecentPlayHistory";
import { BirthdayCard } from "@/features/birthdays/BirthdayCard";
import { FriendPicksCard } from "./FriendPicksCard";
import { homeCards, homeCardPreferencesKey, readHiddenHomeCards } from "./card-preferences";
import type { HomeCardId } from "./card-preferences";

const STATUS_COLORS: Record<GameStatus, string> = {
  unplayed: "bg-primary/50", wishlist: "bg-sky-500", playing: "bg-primary",
  completed: "bg-emerald-500", on_hold: "bg-amber-500", dropped: "bg-slate-400",
};

/**
 * 卡片名在 `card-preferences.ts` 里是硬编码中文的模块级常量（那个文件不在本次改动范围），
 * 所以在页面这一层按 id 映射到字典 key。这样卡片偏好本身仍是纯数据，不掺文案。
 */
const HOME_CARD_KEYS: Record<HomeCardId, string> = {
  hero: "home.cardHero",
  filters: "home.cardFilters",
  total: "home.cardTotal",
  playing: "home.cardPlaying",
  completed: "home.cardCompleted",
  upNext: "home.cardUpNext",
  recent: "home.cardRecent",
  statistics: "home.cardStatistics",
  friends: "home.cardFriends",
  birthdays: "home.cardBirthdays",
  waiting: "home.cardWaiting",
  progress: "home.cardProgress",
};

function timestamp(value: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 只把「尚未游玩」这句交给字典；具体日期仍用 `zh-CN` 数字格式，属本地化数据。 */
function playedAt(value: string | null, neverPlayed: string): string {
  if (!timestamp(value)) return neverPlayed;
  return new Date(value!).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

interface Selection {
  id: number | null;
  previousId: number | null;
  direction: 1 | -1;
  revision: number;
}

const INITIAL_SELECTION: Selection = { id: null, previousId: null, direction: 1, revision: 0 };

function GameSelector({ games, currentIndex, onSelect, onMove }: {
  games: Game[];
  currentIndex: number;
  onSelect: (index: number) => void;
  onMove: (direction: 1 | -1) => void;
}) {
  const t = useTranslate();
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; scrollLeft: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const move = useRef(onMove);
  const previousIndex = useRef(currentIndex);

  useEffect(() => { move.current = onMove; }, [onMove]);

  useEffect(() => {
    const container = rail.current;
    if (!container) return;
    const updateOverflow = () => { container.dataset.overflow = String(container.scrollWidth > container.clientWidth + 1); };
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(container);
    updateOverflow();
    let accumulated = 0;
    let lastWheelAt = 0;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientWidth : 1;
      // The wheel selects games even when every cover fits. Keep ownership at
      // both ends so wrapping never scrolls the page away from the pointer.
      event.preventDefault();
      const now = performance.now();
      if (now - lastWheelAt > 180 || Math.sign(accumulated) !== Math.sign(delta)) accumulated = 0;
      lastWheelAt = now;
      accumulated += delta * unit;
      // Accumulate fine trackpad movement, but a mouse notch (even a large
      // one) advances exactly one game rather than skipping several covers.
      if (Math.abs(accumulated) < 40) return;
      const direction = accumulated > 0 ? 1 : -1;
      accumulated = 0;
      move.current(direction);
    };
    container.addEventListener("wheel", wheel, { passive: false });
    return () => { observer.disconnect(); container.removeEventListener("wheel", wheel); };
  }, [games.length]);

  const endDrag = (container: HTMLDivElement, pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return;
    drag.current = null;
    delete container.dataset.dragging;
    if (container.hasPointerCapture(pointerId)) container.releasePointerCapture(pointerId);
  };
  useEffect(() => {
    const container = rail.current;
    const selected = container?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (!container || !selected) return;
    const wrapped = games.length > 2 && Math.abs(currentIndex - previousIndex.current) === games.length - 1;
    previousIndex.current = currentIndex;
    // Scroll only the cover strip; changing games must not move the page.
    const left = selected.offsetLeft - 8;
    const right = selected.offsetLeft + selected.offsetWidth + 8;
    const next = left < container.scrollLeft ? left
      : right > container.scrollLeft + container.clientWidth ? right - container.clientWidth
      : container.scrollLeft;
    container.scrollTo({ left: next, behavior: wrapped || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [currentIndex, games]);

  return (
    <div ref={rail} role="tablist" aria-label={t("home.selectorAria")} aria-orientation="horizontal" className="home-game-selector"
      aria-description={t("home.selectorDescription")}
      onDragStart={event => event.preventDefault()}
      onPointerDown={event => {
        suppressClick.current = false;
        if (event.button !== 0 || event.pointerType !== "mouse" || event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
        drag.current = { pointerId: event.pointerId, x: event.clientX, scrollLeft: event.currentTarget.scrollLeft, moved: false };
      }}
      onPointerMove={event => {
        const gesture = drag.current;
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        const distance = event.clientX - gesture.x;
        if (!gesture.moved && Math.abs(distance) <= 6) return;
        if (!gesture.moved) {
          gesture.moved = true;
          suppressClick.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.dataset.dragging = "true";
        }
        event.preventDefault();
        event.currentTarget.scrollLeft = gesture.scrollLeft - distance;
      }}
      onPointerUp={event => endDrag(event.currentTarget, event.pointerId)}
      onPointerCancel={event => endDrag(event.currentTarget, event.pointerId)}
      onLostPointerCapture={event => endDrag(event.currentTarget, event.pointerId)}
      onPointerLeave={() => { if (!drag.current?.moved) drag.current = null; }}
      onClickCapture={event => {
        if (!suppressClick.current || event.detail === 0) return;
        event.preventDefault();
        event.stopPropagation();
        suppressClick.current = false;
      }}
      onKeyDown={event => {
        let index: number;
        if (event.key === "ArrowRight") index = (currentIndex + 1) % games.length;
        else if (event.key === "ArrowLeft") index = (currentIndex - 1 + games.length) % games.length;
        else if (event.key === "Home") index = 0;
        else if (event.key === "End") index = games.length - 1;
        else return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") onMove(event.key === "ArrowRight" ? 1 : -1);
        else onSelect(index);
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus({ preventScroll: true });
      }}>
      {games.map((game, index) => (
        <button key={game.id} type="button" role="tab" id={`home-game-tab-${game.id}`}
          aria-label={game.title} aria-selected={index === currentIndex} aria-controls="home-game-panel"
          tabIndex={index === currentIndex ? 0 : -1} title={game.title}
          className="home-game-choice" onClick={() => onSelect(index)}>
          <span className="home-game-thumbnail">
            <CoverImage gameId={game.id} path={game.coverPath} thumbnail alt="" loading={index < 10 ? "eager" : "lazy"}
              className="h-full w-full object-cover" fallbackClassName="bg-slate-800 text-white/75" fallbackText={t("home.noCover")} />
          </span>
          <span className="home-game-caption">{game.title}</span>
        </button>
      ))}
    </div>
  );
}

function HeroGame({ game, tags, lastPlayedId, active, onLaunch }: {
  game: Game;
  tags: Tag[];
  lastPlayedId: number | undefined;
  active: boolean;
  onLaunch?: () => void;
}) {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  // 标签名走离线词典，和界面语言是两套机制，改名避免遮蔽界面 `t`。
  const { t: tagLabel } = useLocalizedTags(tags.length > 0);
  const process = useGameProcess(game.id, active);
  const launching = process.status === "starting";

  return (
    <>
      <div aria-hidden="true" className="home-game-artwork absolute inset-0 overflow-hidden">
        <CoverImage gameId={game.id} path={game.coverPath} alt="" loading="eager" fitLandscape className="h-full w-full object-cover" fallbackText="" />
        <div className="home-game-shade absolute inset-0" />
      </div>
      <div className="home-game-copy text-white">
        <div className="flex items-center gap-2 text-xs font-medium tracking-wide text-white/75">
          <span className="h-px w-5 bg-white/50" aria-hidden="true" />
          {game.id === lastPlayedId ? t("home.continueStory") : lastPlayedId === undefined ? t("home.startHere") : t("home.nextStory")}
        </div>
        <h2 className="home-game-title line-clamp-2 break-words font-semibold leading-tight tracking-tight" title={game.title}>{game.title}</h2>
        <p className="line-clamp-1 text-xs text-white/65">{game.developer || t("home.unknownDeveloper")}{game.releaseDate ? ` · ${game.releaseDate}` : ""}</p>
        <div className="flex gap-1.5 overflow-hidden whitespace-nowrap text-xs [&>*]:shrink-0">
          <Link to={`/folders?tab=status&status=${game.status}`} onClick={() => useAppStore.getState().setLibraryFilters(normalizeFilters({}))} className="rounded-full border border-white/20 bg-white/10 px-2.5 py-1 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">{statusLabel(game.status)}</Link>
          {game.rating !== null ? <span className="rounded-full border border-white/20 bg-white/10 px-2.5 py-1">{t("home.rating", { rating: formatRating(game.rating) })}</span> : null}
          {tags.slice(0, 2).map(tag => <span key={tag.id} title={tag.name} className="max-w-24 truncate rounded-full border border-white/15 px-2.5 py-1 text-white/75">{tagLabel(tag.name)}</span>)}
        </div>
        <p className="line-clamp-2 whitespace-pre-line text-sm leading-relaxed text-white/75">
          {game.description || t("home.detailsHint")}
        </p>
        <p className="text-xs text-white/55">{timestamp(game.lastPlayedAt) ? `${t("home.lastPlayed", { time: playedAt(game.lastPlayedAt, t("home.neverPlayed")) })} · ` : ""}{t("home.totalPlayed", { time: formatPlayTime(game.playTimeSeconds) })}</p>
        <div className="home-game-actions">
          {active ? (
            <>
              <button type="button" className="home-game-play disabled:cursor-wait disabled:opacity-60" disabled={launching} aria-busy={launching} onClick={onLaunch}><GeometryIcon name="play" />{launching ? t("home.launching") : process.status === "running" ? t("home.running") : game.playTimeSeconds > 0 ? t("home.continuePlay") : t("home.play")}</button>
              <Link to={`/library/${game.id}`} className="home-game-details">{t("home.details")} <span aria-hidden="true">↗</span></Link>
            </>
          ) : <span className="home-game-play"><GeometryIcon name="play" />{game.playTimeSeconds > 0 ? t("home.continuePlay") : t("home.play")}</span>}
        </div>
      </div>
    </>
  );
}

export default function HomePage() {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  const navigate = useNavigate();
  const playTimeRevision = useAppStore(state => state.playTimeRevision);
  const presets = useAppStore(state => state.library.presets);
  // The rows live in a shared store: 首页, 游戏库 and 游戏文件夹 all render the
  // same game/tag rows, so re-entering this page reuses them instead of
  // refetching everything and blanking the hero.
  const games = useLibraryDataStore(state => state.games);
  const tags = useLibraryDataStore(state => state.tags);
  const links = useLibraryDataStore(state => state.links);
  const loading = useLibraryDataStore(state => state.loading);
  const refreshing = useLibraryDataStore(state => state.refreshing);
  const error = useLibraryDataStore(state => state.error);
  const dataRevision = useLibraryDataStore(state => state.revision);
  const [friendRefresh, setFriendRefresh] = useState(0);
  const [selection, setSelection] = useState<Selection>(INITIAL_SELECTION);
  const [dragging, setDragging] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [hiddenCards, setHiddenCards] = useState<HomeCardId[]>(() => {
    try { return readHiddenHomeCards(localStorage.getItem(homeCardPreferencesKey)); }
    catch { return []; }
  });
  const [preferenceError, setPreferenceError] = useState(false);
  const visible = (id: HomeCardId) => !hiddenCards.includes(id);
  const changeCards = (next: HomeCardId[]) => {
    setHiddenCards(next);
    try {
      localStorage.setItem(homeCardPreferencesKey, JSON.stringify(next));
      setPreferenceError(false);
    } catch {
      setPreferenceError(true);
    }
  };
  const launcher = useGameLauncher();

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      const blocked = Boolean(document.querySelector('[aria-modal="true"]'));
      setDragging(!blocked && (payload.type === 'enter' || payload.type === 'over'));
      if (!blocked && payload.type === 'drop' && payload.paths.length) {
        navigate('/library', { state: { scanPaths: payload.paths } });
      }
    }).then(remove => { if (disposed) remove(); else unlisten = remove; })
      .catch(cause => console.warn('[home] import drag-drop listener:', cause));
    return () => { disposed = true; unlisten?.(); };
  }, [navigate]);

  // Join the startup prefetch, or start one if this is the first page.
  useEffect(() => {
    void ensureLibraryData();
  }, []);

  // Drop a selection whose game disappeared (deleted from 游戏库, or filtered
  // away by a refresh) instead of rendering a stale hero.
  useEffect(() => {
    if (dataRevision === 0) return;
    setSelection(state => state.id === null || games.some(game => game.id === state.id)
      ? state
      : { ...state, id: null, previousId: null, revision: state.revision + 1 });
  }, [dataRevision, games]);

  /**
   * Refetch when play sessions changed. The cached rows stay on screen while
   * the new ones load, so returning to 首页 never shows the shimmer again.
   */
  const seenPlayTimeRevision = useRef(playTimeRevision);
  useEffect(() => {
    if (seenPlayTimeRevision.current === playTimeRevision) return;
    seenPlayTimeRevision.current = playTimeRevision;
    void refreshLibraryData();
  }, [playTimeRevision]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("game-exited", () => { void refreshLibraryData(); }).then(remove => {
      if (disposed) remove();
      else unlisten = remove;
    }).catch(cause => console.warn("[home] game-exited listener:", cause));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  // A recent play always leads; unplayed games follow by import date.
  const orderedGames = useMemo(() => [...games].sort((a, b) =>
    timestamp(b.lastPlayedAt) - timestamp(a.lastPlayedAt)
    || timestamp(b.createdAt) - timestamp(a.createdAt)
    || b.id - a.id,
  ), [games]);
  const lastPlayedId = orderedGames.find(game => timestamp(game.lastPlayedAt) > 0)?.id;
  const currentIndex = Math.max(0, orderedGames.findIndex(game => game.id === selection.id));
  const current = orderedGames[currentIndex];
  const previous = orderedGames.find(game => game.id === selection.previousId);
  const gameTags = useMemo(() => {
    const byId = new Map(tags.map(tag => [tag.id, tag]));
    const map = new Map<number, Tag[]>();
    for (const [gameId, tagId] of links) {
      const tag = byId.get(tagId);
      if (tag) {
        const list = map.get(gameId);
        if (list) list.push(tag);
        else map.set(gameId, [tag]);
      }
    }
    return map;
  }, [tags, links]);

  useEffect(() => {
    if (selection.previousId === null) return;
    const revision = selection.revision;
    const timer = window.setTimeout(() => {
      setSelection(state => state.revision === revision ? { ...state, previousId: null } : state);
    }, 360);
    return () => window.clearTimeout(timer);
  }, [selection.previousId, selection.revision]);

  const move = (direction: 1 | -1) => {
    if (orderedGames.length < 2) return;
    setSelection(state => {
      const index = Math.max(0, orderedGames.findIndex(game => game.id === state.id));
      const next = (index + direction + orderedGames.length) % orderedGames.length;
      return { id: orderedGames[next].id, previousId: orderedGames[index].id, direction, revision: state.revision + 1 };
    });
  };

  const selectGame = (index: number) => {
    const target = orderedGames[index];
    if (!target) return;
    setSelection(state => {
      const from = Math.max(0, orderedGames.findIndex(game => game.id === state.id));
      if (orderedGames[from].id === target.id) return state;
      return { id: target.id, previousId: orderedGames[from].id, direction: index > from ? 1 : -1, revision: state.revision + 1 };
    });
  };

  const randomGame = () => {
    if (games.length === 0) return;
    const picked = games[Math.floor(Math.random() * games.length)];
    navigate(`/library/${picked.id}`);
  };
  const waitingGames = useMemo(() => games
    .filter(game => game.status === "unplayed" || game.status === "wishlist")
    .sort((a, b) => b.favorite - a.favorite || timestamp(b.createdAt) - timestamp(a.createdAt) || b.id - a.id), [games]);
  const statusCounts = useMemo(() => GAME_STATUSES.map(status => ({ status, count: games.filter(game => game.status === status).length })), [games]);
  const completedCount = games.filter(game => game.status === "completed").length;
  const completionRate = games.length > 0 ? Math.round(completedCount / games.length * 100) : 0;
  const leftCards = visible("recent") || visible("statistics");
  const rightCards = visible("friends") || visible("birthdays") || visible("waiting") || visible("progress");

  return (
    <div className="flex flex-col gap-4 px-4 py-3" data-home-page>
      <header className="page-header -mx-4 -mt-3 -mb-2 flex flex-wrap items-center justify-between gap-3 px-4 pt-3 pb-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{t("home.title")}</h1>
          <p className="text-xs text-muted-foreground">{loading ? t("home.loading") : t("home.subtitle", { games: games.length, favorites: games.filter(isFavorite).length, playTime: formatPlayTime(games.reduce((sum, game) => sum + game.playTimeSeconds, 0)) })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" title={t("home.quickImportHint")} onClick={() => navigate('/library', { state: { scanPaths: [] } })}>
            <GeometryIcon name="folder" />{t("home.quickImport")}
          </Button>
          <Button variant="outline" aria-haspopup="dialog" onClick={() => setCustomizing(true)}><GeometryIcon name="settings" />{t("home.customize")}</Button>
          <Button variant="outline" loading={loading || refreshing} onClick={() => {
            void refreshLibraryData();
            setFriendRefresh(key => key + 1);
          }}>{t("common.refresh")}</Button>
          <Button disabled={loading || games.length === 0} onClick={randomGame}>{t("home.random")} <span aria-hidden="true">↗</span></Button>
        </div>
      </header>

      {visible("filters") && presets.length ? <section aria-label={t("home.filtersAria")} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
        <h2 className="mr-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><GeometryIcon name="search" className="size-4" />{t("home.presets")}</h2>
        {presets.map(preset => <Button key={preset.name} variant="outline" size="sm" className="h-7 max-w-full text-xs" title={preset.name} onClick={() => {
          useAppStore.getState().setLibraryFilters(preset.filters);
          navigate('/library');
        }}><span className="truncate">{preset.name}</span></Button>)}
      </section> : null}

      {dragging ? <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-background/75 p-8 backdrop-blur-sm">
        <div className="grid h-full w-full place-content-center justify-items-center gap-2 rounded-xl border-2 border-dashed border-primary bg-primary/5">
          <GeometryIcon name="folder" className="size-10 text-primary" />
          <p className="text-lg font-semibold">{t("home.dropTitle")}</p>
          <p className="text-sm text-muted-foreground">{t("home.dropDescription")}</p>
        </div>
      </div> : null}

      {error ? <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">{t("home.loadFailed", { error })}</div> : null}
      {launcher.error ? <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">{launcher.error}</p> : null}

      {!visible("hero") ? null : loading && games.length === 0 ? (
        <div role="status" aria-label={t("home.loadingAria")} className="home-hero shimmer rounded-xl border border-border" />
      ) : current ? (
        <section
          className="home-hero relative overflow-hidden rounded-xl border border-border bg-slate-950 shadow-sm"
          aria-label={t("home.heroAria")}
          tabIndex={0}
          onKeyDown={event => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              move(event.key === "ArrowRight" ? 1 : -1);
            }
          }}
          style={{ "--home-slide-direction": selection.direction } as CSSProperties}
        >
          {previous && previous.id !== current.id ? (
            <div key={`previous-${selection.revision}`} aria-hidden="true" className="home-hero-slide home-hero-slide-out pointer-events-none absolute inset-0">
              <HeroGame game={previous} tags={gameTags.get(previous.id) ?? []} lastPlayedId={lastPlayedId} active={false} />
            </div>
          ) : null}
          <div key={`${current.id}-${selection.revision}`} id="home-game-panel" role="tabpanel" aria-labelledby={`home-game-tab-${current.id}`} className={`home-hero-slide absolute inset-0${selection.revision > 0 ? " home-hero-slide-in" : ""}`} data-home-game-id={current.id}>
            <HeroGame game={current} tags={gameTags.get(current.id) ?? []} lastPlayedId={lastPlayedId} active onLaunch={() => void launcher.launch(current)} />
          </div>
          <div className="home-game-picker">
            <GameSelector games={orderedGames} currentIndex={currentIndex} onSelect={selectGame} onMove={move} />
          </div>
          <div className="absolute bottom-4 left-6 right-6 z-10 flex items-center justify-between gap-4 lg:left-8 lg:right-8">
            <div className="flex items-center gap-3 text-xs text-white/65">
              <span aria-live="polite" aria-atomic="true">{currentIndex + 1} / {orderedGames.length}</span>
              <div aria-hidden="true" className="h-0.5 w-20 overflow-hidden rounded-full bg-white/20">
                <div className="h-full bg-white/80 transition-[width] duration-300" style={{ width: `${((currentIndex + 1) / orderedGames.length) * 100}%` }} />
              </div>
            </div>
          </div>
        </section>
      ) : !error ? (
        <EmptyState title={t("home.emptyTitle")} description={t("home.emptyPrompt")} action={<Link to="/library" className="text-sm font-medium text-primary underline-offset-4 hover:underline">{t("home.emptyAction")}</Link>} />
      ) : null}

      {games.length > 0 && (["total", "playing", "completed", "upNext"] as const).some(visible) ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t("home.overview")}>
          {([
            { id: "total", icon: "clock", label: t("home.statTotal"), value: formatPlayTime(games.reduce((sum, game) => sum + game.playTimeSeconds, 0)), hint: t("home.statTotalHint"), status:null },
            { id: "playing", icon: "play", label: t("home.statPlaying"), value: t("home.countGames", { count: games.filter(game => game.status === "playing").length }), hint: t("home.statPlayingHint"), status:'playing' },
            { id: "completed", icon: "check", label: t("home.statCompleted"), value: t("home.countGames", { count: completedCount }), hint: t("home.statCompletedHint", { percent: completionRate }), status:'completed' },
            { id: "upNext", icon: "bookmark", label: t("home.statUpNext"), value: t("home.countGames", { count: waitingGames.length }), hint: t("home.statUpNextHint"), status:'waiting' },
          ] as const).filter(stat => visible(stat.id)).map(stat => (
            <div key={stat.label} className="relative flex min-w-0 items-center gap-3 rounded-lg border border-border bg-card px-3 py-3 text-card-foreground">
              {stat.status ? <Link to={`/folders?tab=status&status=${stat.status}`} aria-label={t("home.viewStatGames", { label: stat.label })} onClick={() => useAppStore.getState().setLibraryFilters(normalizeFilters({}))} className="absolute inset-0 rounded-lg transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" /> : null}
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><GeometryIcon name={stat.icon} className="size-5" /></span>
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{stat.label}</p>
                <p className="truncate text-sm font-semibold tabular-nums" title={stat.value}>{stat.value}</p>
                <p className="truncate text-[11px] text-muted-foreground">{stat.hint}</p>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {games.length > 0 && (leftCards || rightCards) ? (
        <div className={`grid items-start gap-4${leftCards && rightCards ? " xl:grid-cols-[minmax(0,1.5fr)_minmax(250px,1fr)]" : ""}`}>
          {leftCards ? <div className="flex min-w-0 flex-col gap-4">
            {visible("recent") ? <RecentPlayHistory games={games} refreshKey={`${playTimeRevision}:${dataRevision}`} /> : null}
            {visible("statistics") ? <PlayTimeChart games={games} refreshKey={`${playTimeRevision}:${dataRevision}`} /> : null}
          </div> : null}

          {rightCards ? <div className="flex min-w-0 flex-col gap-4">
            {visible("friends") ? <FriendPicksCard games={games} refreshKey={friendRefresh} /> : null}
            {visible("birthdays") ? <BirthdayCard games={games} /> : null}
            {visible("waiting") ? <section aria-labelledby="home-waiting-heading" className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
              <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
                <h2 id="home-waiting-heading" className="flex items-center gap-2 text-sm font-semibold"><GeometryIcon name="bookmark" className="text-primary" />{t("home.waitingTitle")}</h2>
                <span className="text-xs text-muted-foreground">{t("home.countGames", { count: waitingGames.length })}</span>
              </div>
              {waitingGames.length > 0 ? (
                <div className="divide-y divide-border">
                  {waitingGames.slice(0, 3).map(game => (
                    <Link key={game.id} to={`/library/${game.id}`} className="flex min-w-0 items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                      <div className="h-12 w-9 shrink-0 overflow-hidden rounded bg-muted"><CoverImage gameId={game.id} path={game.coverPath} thumbnail alt={game.title} className="h-full w-full object-cover" fallbackText="" /></div>
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-sm font-medium">{game.title}</h3>
                        <p className="mt-1 text-xs text-muted-foreground">{isFavorite(game) ? t("home.favoriteMark") : ""}{statusLabel(game.status)}</p>
                      </div>
                      <span aria-hidden="true" className="text-xs text-muted-foreground">↗</span>
                    </Link>
                  ))}
                </div>
              ) : <p className="px-4 py-5 text-xs text-muted-foreground">{t("home.waitingEmpty")}</p>}
            </section> : null}

            {visible("progress") ? <section aria-labelledby="home-progress-heading" className="rounded-lg border border-border bg-card p-4 text-card-foreground">
              <div className="flex items-center justify-between gap-2">
                <h2 id="home-progress-heading" className="flex items-center gap-2 text-sm font-semibold"><GeometryIcon name="check" className="text-primary" />{t("home.progressTitle")}</h2>
                <span className="text-lg font-semibold tabular-nums text-primary">{completionRate}%</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{t("home.progressDetail", { completed: completedCount, total: games.length })}</p>
              <div aria-hidden="true" className="my-3 flex h-2 overflow-hidden rounded-full bg-muted">
                {statusCounts.filter(item => item.count > 0).map(item => <span key={item.status} className={STATUS_COLORS[item.status]} style={{ width: `${item.count / games.length * 100}%` }} />)}
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                {statusCounts.map(item => (
                  <div key={item.status} className="relative flex items-center gap-1.5">
                    <Link to={`/folders?tab=status&status=${item.status}`} aria-label={t("home.viewStatGames", { label: statusLabel(item.status) })} onClick={() => useAppStore.getState().setLibraryFilters(normalizeFilters({}))} className="absolute inset-0 rounded transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                    <span aria-hidden="true" className={`size-1.5 rounded-full ${STATUS_COLORS[item.status]}`} />
                    <dt className="text-muted-foreground">{statusLabel(item.status)}</dt>
                    <dd className="ml-auto font-medium tabular-nums">{item.count}</dd>
                  </div>
                ))}
              </dl>
            </section> : null}
          </div> : null}
        </div>
      ) : null}
      {hiddenCards.length === homeCards.length ? <EmptyState title={t("home.allHidden")}
        action={<Button variant="outline" onClick={() => setCustomizing(true)}>{t("home.chooseCards")}</Button>} /> : null}
      {customizing ? <Dialog open title={t("home.dialogTitle")} description={t("home.dialogDescription")} onClose={() => setCustomizing(false)}
        footer={<>
          <Button variant="outline" disabled={!hiddenCards.length} onClick={() => changeCards([])}>{t("home.restoreDefaults")}</Button>
          <Button onClick={() => setCustomizing(false)}>{t("common.done")}</Button>
        </>}>
        <div className="grid gap-2 sm:grid-cols-2">
          {homeCards.map(card => <label key={card.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2.5 text-sm hover:bg-muted/40">
            <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={visible(card.id)}
              onChange={event => changeCards(event.target.checked ? hiddenCards.filter(id => id !== card.id) : [...hiddenCards, card.id])} />
            <span>{t(HOME_CARD_KEYS[card.id])}</span>
          </label>)}
        </div>
        {preferenceError ? <p role="alert" className="mt-3 text-xs text-destructive">{t("home.prefError")}</p> : null}
      </Dialog> : null}
      {launcher.dialogGame ? <LaunchDialog open game={launcher.dialogGame} onClose={launcher.closeDialog} /> : null}
    </div>
  );
}
