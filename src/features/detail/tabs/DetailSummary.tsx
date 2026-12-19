import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef } from "react";
import type { CSSProperties, ReactNode } from 'react';
import { CoverImage } from '@/components/ui/cover-image';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { CoverControls } from '@/features/covers/CoverControls';
import { formatRating } from '@/lib/rating';
import { formatPlayTime, type GameDetail } from '@/types/game';
import { formatDateTime } from './form-state';

export interface DetailCoverProps {
  cropOverlay: ReactNode;
  cropControls: ReactNode;
  landscape: boolean;
  ratio: number;
  onDimensions: (size: { width: number; height: number } | null) => void;
}

interface DetailSummaryProps extends DetailCoverProps {
  game: GameDetail;
  reading: boolean;
  onHistory: () => void;
  children: ReactNode;
}

// Decorative scenery is independent of the cover and its visibility preferences.
function Horizon() {
  return <svg aria-hidden="true" className="detail-horizon" viewBox="0 0 520 320" preserveAspectRatio="xMaxYMax slice">
    <circle cx="403" cy="116" r="72" fill="currentColor" opacity=".09"/>
    <circle cx="403" cy="116" r="59" fill="currentColor" opacity=".12"/>
    <circle cx="403" cy="116" r="44" fill="currentColor" opacity=".32"/>
    <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none" opacity=".55">
      <path d="M281 83q7-1 12 5 3-9 13-11M316 62q5 0 8 4 2-6 9-8M264 109q5 0 8 3 2-5 8-6"/>
    </g>
    <g fill="currentColor">
      <path opacity=".12" d="M0 228 126 175 181 187 264 144 329 174 387 137 439 162 519 105 520 320H0Z"/>
      <path opacity=".23" d="M0 283 122 215 159 227 283 168 353 202 409 177 452 184 520 147V320H0Z"/>
      <path opacity=".28" d="M0 280Q99 183 214 227T424 203L520 189V320H0Z"/>
      <path opacity=".42" d="M0 300Q75 319 263 251T520 237V320H0Z"/>
      <path opacity=".58" d="M160 320Q243 258 326 270T520 235V320Z"/>
    </g>
    <g fill="currentColor" opacity=".72">
      {[300, 325, 352, 376, 392, 422, 439, 469, 490, 510].map((x, i) =>
        <path key={x} transform={`translate(${x} ${300 - (x - 300) * .18}) scale(${.5 + (i % 3) * .22})`} d="M0-65 -10-39H-5L-16-19H-8L-21 1H-2V13H2V1H21L8-19H16L5-39H10Z"/>)}
      <path d="M200 320Q310 276 389 279T520 238V320Z"/>
    </g>
  </svg>;
}

export function DetailSummary({ game, reading, landscape, ratio, cropOverlay, cropControls, onDimensions, onHistory, children }: DetailSummaryProps) {
  const t = useTranslate();
  const menuRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    menu.open = false;
    const position = () => {
      if (menu.open) menu.style.setProperty('--cover-left', menu.offsetLeft + 'px');
    };
    const dismiss = (event: PointerEvent) => {
      if (!menu.open || !(event.target instanceof Element) || menu.contains(event.target)) return;
      if (event.target.closest('[data-detail-cover], [role="dialog"]')) return;
      menu.open = false;
    };
    const observer = new ResizeObserver(position);
    observer.observe(menu.parentElement!);
    menu.addEventListener('toggle', position);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      observer.disconnect();
      menu.removeEventListener('toggle', position);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [game.id, reading]);
  return (
    <section className="detail-hero bg-card" data-detail-toolbar data-reading={reading} data-detail-layout={landscape ? 'landscape' : 'portrait'}
      style={{ '--detail-cover-ratio': ratio } as CSSProperties}>
      <Horizon />
      <div className="detail-summary">
        <div data-detail-cover className="detail-cover-frame">
          <CoverImage gameId={game.id} loading="eager" path={game.coverPath} alt={game.title}
            fallbackClassName="detail-cover-empty" fallbackText={Array.from(game.title).slice(0, 20).join('')}
            className="h-full w-full object-contain" onDimensions={onDimensions} />
          {cropOverlay}
        </div>
      </div>
      <div className="detail-heading">
        <p className="detail-byline">
          {game.developer && <span title={game.developer} className="truncate">{game.developer}</span>}
          {game.releaseDate && <span><GeometryIcon name="calendar" className="size-3.5"/>{game.releaseDate}</span>}
        </p>
        <h1 title={game.title}>{game.title}</h1>
        {game.originalTitle && game.originalTitle !== game.title &&
          <p className="truncate text-sm text-muted-foreground" title={game.originalTitle}>{game.originalTitle}</p>}
      </div>
      <dl data-detail-records className="detail-stats">
        <div>
          <dt><GeometryIcon name="clock"/>{t("detailSummary.playtime")}</dt>
          <dd>{formatPlayTime(game.playTimeSeconds)}</dd>
        </div>
        <div>
          <dt><GeometryIcon name="heart"/>{t("relations.rating")}</dt>
          <dd>{game.rating === null ? t("friends.unrated") : formatRating(game.rating)}</dd>
        </div>
        <div>
          <dt><GeometryIcon name="history"/>{t("detailSummary.lastPlayed")}</dt>
          <dd><button type="button" onClick={onHistory} title={t("detailSummary.viewPlayHistory")}>
            {formatDateTime(game.lastPlayedAt)} <GeometryIcon name="arrow-left" className="rotate-180"/>
          </button></dd>
        </div>
      </dl>
      <div className="detail-actions">
        {children}
        <details ref={menuRef} className="detail-cover-menu" onKeyDown={event => {
          if (event.key !== 'Escape' || !event.currentTarget.open || !event.currentTarget.contains(event.target as Node)) return;
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }}>
          <summary><GeometryIcon name="settings" className="size-4"/>{t("detailSummary.coverSettings")}</summary>
          <CoverControls gameId={game.id} sourcePath={game.coverPath} title={game.title} cropControls={cropControls} />
        </details>
      </div>
    </section>
  );
}
