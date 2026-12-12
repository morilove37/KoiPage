import { useState } from "react";
import { Link } from "react-router-dom";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { CoverImage } from "@/components/ui/cover-image";
import { useStatusLabel } from "@/features/i18n/status-label";
import { normalizeFilters } from "@/features/library/preferences";
import { useTranslate } from "@/lib/i18n";
import { useAppStore } from "@/store/app";
import { isFavorite, type Game, type GameStatus } from "@/types/game";

const colors: Record<GameStatus, string> = {
  unplayed: "#ab98ef", wishlist: "#3da6ed", playing: "hsl(var(--primary))",
  completed: "#12b88c", on_hold: "#eda137", dropped: "#93a1b7",
};

function resetFilters() {
  useAppStore.getState().setLibraryFilters(normalizeFilters({}));
}

export function LibraryProgress({ counts }: { counts: { status: GameStatus; count: number }[] }) {
  const t = useTranslate();
  const label = useStatusLabel();
  const [hovered, setHovered] = useState<GameStatus | null>(null);
  const [focused, setFocused] = useState<GameStatus | null>(null);
  const active = hovered ?? focused ?? "completed";
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const count = (status: GameStatus) => counts.find(item => item.status === status)?.count ?? 0;
  const percent = (value: number) => total ? value / total * 100 : 0;
  const detail = t("home.progressDetail", { completed: count("completed"), total });
  return (
    <section aria-labelledby="home-progress-heading" className="home-progress bg-card p-4 text-card-foreground">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-progress-heading" className="flex items-center gap-2 font-semibold">
          <GeometryIcon name="check" />{t("home.progressTitle")}
        </h2>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </header>
      <div className="home-completion">
        <div className="home-ring">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="42" stroke="currentColor" opacity=".1" />
            {counts.map(({ status, count }, index) => {
              const length = percent(count);
              const offset = percent(counts.slice(0, index).reduce((sum, item) => sum + item.count, 0));
              return <circle key={status} cx="50" cy="50" r="42" pathLength="100"
                stroke={colors[status]} strokeDashoffset={-offset}
                strokeDasharray={`${length === 100 ? 100 : length * .975} 100`}
                strokeWidth={active === status ? 12 : 8} opacity={active === status ? 1 : .65} />;
            })}
          </svg>
          <div key={active}><strong>{Math.round(percent(count(active)))}%</strong><span>{label(active)}</span></div>
        </div>
        <div className="home-legend" onMouseLeave={() => setHovered(null)}>
          {counts.map(({ status, count }) => (
            <Link key={status} to={`/folders?tab=status&status=${status}`} onClick={resetFilters}
              data-highlight={status === active} onMouseEnter={() => setHovered(status)}
              onFocus={() => setFocused(status)} onBlur={() => setFocused(null)}
              aria-label={`${t("home.viewStatGames", { label: label(status) })} · ${count}`}>
              <i style={{ background: colors[status] }} /><span>{label(status)}</span><strong>{count}</strong>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

export function WaitingShelf({ games }: { games: Game[] }) {
  const t = useTranslate();
  const label = useStatusLabel();
  const [page, setPage] = useState(0);
  const pages = Math.ceil(games.length / 3);
  const current = Math.max(0, Math.min(page, pages - 1));
  return (
    <section aria-labelledby="home-waiting-heading" className="bg-card p-4 text-card-foreground">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-waiting-heading" className="flex items-center gap-2 font-semibold">
          <GeometryIcon name="bookmark" />{t("home.waitingTitle")}
        </h2>
        <Link className="home-more" to="/folders?tab=status&status=waiting" onClick={resetFilters}>
          {t("home.countGames", { count: games.length })}<GeometryIcon name="arrow-left" className="size-4 rotate-180" />
        </Link>
      </header>
      {games.length ? (
        <div className="home-shelf" key={current}>
          {games.slice(current * 3, current * 3 + 3).map(game => (
            <Link key={game.id} to={`/library/${game.id}`} title={game.title}>
              <div className="home-mini-cover">
                <CoverImage gameId={game.id} path={game.coverPath} thumbnail alt="" className="h-full w-full object-cover" fallbackText="" />
              </div>
              <h3 className="truncate text-sm font-medium">{game.title}</h3>
              <p className="truncate text-xs text-muted-foreground">{isFavorite(game) ? t("home.favoriteMark") : ""}{label(game.status)}</p>
            </Link>
          ))}
        </div>
      ) : <p className="py-5 text-xs text-muted-foreground">{t("home.waitingEmpty")}</p>}
      {pages > 1 && <div className="home-shelf-controls">
        <button type="button" aria-label={t("common.previous")} onClick={() => setPage((current + pages - 1) % pages)}><GeometryIcon name="arrow-left" /></button>
        <span role="status" className="tabular-nums">{current + 1} / {pages}</span>
        <button type="button" aria-label={t("common.next")} onClick={() => setPage((current + 1) % pages)}><GeometryIcon name="arrow-left" className="rotate-180" /></button>
      </div>}
    </section>
  );
}
