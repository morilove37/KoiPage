import { useTranslate } from "@/lib/i18n";
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CoverImage } from '@/components/ui/cover-image';
import { Dialog } from '@/components/ui/dialog';
import { useStatusLabel } from '@/features/i18n/status-label';
import { useLocalizedTags } from '@/lib/localization';
import { formatRating } from '@/lib/rating';
import { cn } from '@/lib/utils';
import type { Game, Tag } from '@/types/game';
import {
  RECOMMEND_SCOPES,
  pickRandomCandidate,
  recommendGames,
} from './recommender';
import type { RecommendScope } from './recommender';

export interface RecommendDialogProps {
  open: boolean;
  onClose: () => void;
  games: readonly Game[];
  tags: readonly Tag[];
  links: ReadonlyArray<readonly [number, number]>;
  queuedIds: ReadonlySet<number>;
  onOpenGame: (id: number) => void;
  onLaunchGame: (game: Game) => void;
}

export function RecommendDialog({
  open,
  onClose,
  games,
  tags,
  links,
  queuedIds,
  onOpenGame,
  onLaunchGame,
}: RecommendDialogProps) {
  const t = useTranslate();
  const statusLabel = useStatusLabel();
  const { t: translateTag } = useLocalizedTags(tags.length > 0);
  const [scope, setScope] = useState<RecommendScope>('default');
  const [round, setRound] = useState(0);
  const [seenIds, setSeenIds] = useState<number[]>([]);

  const recommendations = useMemo(() => {
    if (!open) return [];
    return recommendGames({
      games,
      tags,
      links,
      queuedIds,
      scope,
      excludeIds: new Set(seenIds),
      limit: 3,
      translateTag,
    });
    // `round` intentionally refreshes the jittered batch when clicking「换一批」.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, games, tags, links, queuedIds, scope, seenIds, translateTag, round, t]);

  const handleScopeChange = (next: RecommendScope) => {
    setScope(next);
    setSeenIds([]);
    setRound((value) => value + 1);
  };

  const handleReroll = () => {
    const currentIds = recommendations.map((item) => item.game.id);
    setSeenIds((prev) => {
      const merged = new Set([...prev, ...currentIds]);
      return merged.size >= games.length ? currentIds : [...merged];
    });
    setRound((value) => value + 1);
  };

  const handleBlindBox = () => {
    const picked = pickRandomCandidate(games, scope, queuedIds);
    if (!picked) return;
    onClose();
    onOpenGame(picked.id);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      className="max-w-2xl" workspaceSize="medium"
      title={t("recommend.whatToPlayNext")}
      description={t("recommend.getSuggestionsBasedOnYourBacklog")}
      footer={
        <>
          <Button type="button" variant="outline" disabled={recommendations.length === 0} onClick={handleReroll}>{t("recommend.refreshPicks")} </Button>
          <Button type="button" variant="outline" disabled={games.length === 0} onClick={handleBlindBox}>{t("recommend.randomPick")} </Button>
          <Button type="button" onClick={onClose}>{t("common.close")} </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("recommend.recommendationPool")}>
          {RECOMMEND_SCOPES.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={scope === option.id}
              onClick={() => handleScopeChange(option.id)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                scope === option.id
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-accent-foreground',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>

        {recommendations.length === 0 ? (
          <p className="motion-safe:animate-fade-in rounded-lg border border-dashed border-border py-10 text-center text-sm text-muted-foreground">{t("recommend.noGamesMatchThisFilterChange")} </p>
        ) : (
          <div key={round} className="motion-safe:animate-fade-in space-y-2.5">
            {recommendations.map(({ game, reasons }) => (
              <div
                key={game.id}
                className="flex items-center gap-3 rounded-lg border border-border bg-background/50 p-2.5 transition-colors hover:bg-muted/30"
              >
                <div className="h-20 w-14 shrink-0 overflow-hidden rounded-md border border-border bg-muted">
                  <CoverImage
                    gameId={game.id}
                    path={game.coverPath}
                    thumbnail
                    alt={game.title}
                    className="h-full w-full object-cover"
                    fallbackText={t("ui.coverNone")}
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-sm font-semibold" title={game.title}>
                      {game.title}
                    </h3>
                    <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                      {statusLabel(game.status)}
                    </span>
                    {game.rating !== null ? (
                      <span className="shrink-0 text-xs font-medium text-primary">
                        ★ {formatRating(game.rating)}
                      </span>
                    ) : null}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {game.developer || t("home.unknownDeveloper")}
                    {game.releaseDate ? ` · ${game.releaseDate}` : ''}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {reasons.map((reason) => (
                      <span
                        key={reason}
                        className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] text-primary"
                      >
                        {reason}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onClose();
                      onOpenGame(game.id);
                    }}
                  >{t("recommend.details")} </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!game.exePath?.trim()}
                    title={game.exePath?.trim() ? t("home.play") : t("recommend.noExecutableSet")}
                    onClick={() => {
                      onClose();
                      onLaunchGame(game);
                    }}
                  >{t("recommend.launch")} </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
