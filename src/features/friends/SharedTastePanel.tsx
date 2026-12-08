import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { CoverImage } from '@/components/ui/cover-image';
import { Badge } from '@/components/ui/badge';
import { GAME_STATUS_LABELS, formatPlayTime } from '@/types/game';
import type { GameStatus } from '@/types/game';
import { libraryOverlap, type OverlapGame } from '@/features/insights/api';
import type { SharedLibraryGame } from './types';

/** Which of the friend's shared games are also in this library. */
export function SharedTastePanel({ games, isSelf }: { games: readonly SharedLibraryGame[]; isSelf: boolean }) {
  const [rows, setRows] = useState<OverlapGame[]>([]);
  const [failed, setFailed] = useState(false);
  // The ids make a stable dependency: the same page of games must not refetch.
  const signature = useMemo(
    () => games.map(game => game.key).join(','),
    [games],
  );

  useEffect(() => {
    if (!games.length) { setRows([]); setFailed(false); return; }
    let alive = true;
    setFailed(false);
    void libraryOverlap({
      vndbIds: games.map(game => game.vndbId).filter((id): id is string => Boolean(id)),
      bangumiIds: games.map(game => game.bangumiId).filter((id): id is string => Boolean(id)),
      titles: games.map(game => game.title),
    })
      .then(value => { if (alive) setRows(value); })
      .catch(() => { if (alive) { setRows([]); setFailed(true); } });
    return () => { alive = false; };
    // `signature` stands in for `games`, whose array identity changes per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (!games.length) return null;
  if (failed) return null;

  return (
    <Card className="space-y-3 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{isSelf ? '你的作品与对方重合' : '你们收藏了同一部作品'}</h2>
        <p className="text-xs text-muted-foreground">{rows.length ? `共 ${rows.length} 部` : '暂时没有重合'}</p>
      </div>
      {rows.length ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {rows.slice(0, 12).map(game => (
            <li key={game.id}>
              <Link to={`/library/${game.id}`} className="flex items-center gap-3 rounded-lg border border-border p-2 transition-colors hover:bg-accent">
                <div className="w-10 shrink-0 overflow-hidden rounded">
                  <CoverImage path={game.coverPath} gameId={game.id} alt="" fitLandscape className="aspect-[3/4]" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{game.title}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {GAME_STATUS_LABELS[game.status as GameStatus] ?? game.status} · {formatPlayTime(game.playTimeSeconds)}
                  </p>
                </div>
                {game.matchedBy === 'title' ? <Badge variant="secondary">同名</Badge> : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">你们的公开收藏里还没有相同的作品。</p>
      )}
    </Card>
  );
}
