import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CoverImage } from '@/components/ui/cover-image';
import { EmptyState } from '@/components/ui/empty-state';
import { Badge } from '@/components/ui/badge';
import { GAME_STATUS_LABELS, formatPlayTime } from '@/types/game';
import type { GameStatus } from '@/types/game';
import { libraryOverlap, type OverlapGame } from '@/features/insights/api';
import { friendsProfile } from './api';
import { loadOverlapLibrary } from './model';
import type { FriendProfile, ProfileFilters } from './types';

const previewSize = 12;

export function SharedTastePanel({ target, initialPage }: { target: string; initialPage: FriendProfile | null }) {
  const [result, setResult] = useState<OverlapGame[] | 'loading' | 'unavailable' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  useEffect(() => {
    let active = true;
    let stopWaiting: (() => void) | undefined;
    async function readPage(input: ProfileFilters) {
      if (input.offset === 0 && initialPage && attempt === 0) return initialPage;
      try {
        return await friendsProfile(input);
      } catch (error) {
        if (!active || !String(error).includes('FRIENDS_RATE')) throw error;
        // Large libraries can span more pages than the server permits per minute.
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 60_000);
          stopWaiting = () => { window.clearTimeout(timer); resolve(); };
        });
        if (!active) throw error;
        return friendsProfile(input);
      }
    }
    async function compare() {
      try {
        const games = await loadOverlapLibrary(target, readPage, () => active);
        if (!active) return;
        if (games === null) { setResult('unavailable'); return; }
        const rows = games.length ? await libraryOverlap({
          vndbIds: games.flatMap(game => game.vndbId ? [game.vndbId] : []),
          bangumiIds: games.flatMap(game => game.bangumiId ? [game.bangumiId] : []),
          titles: games.map(game => game.title),
        }) : [];
        if (active) setResult(rows);
      } catch (error) {
        if (active) setResult(String(error).includes('FRIENDS_UNAVAILABLE') ? 'unavailable' : 'error');
      }
    }
    void compare();
    return () => { active = false; stopWaiting?.(); };
  }, [target, initialPage, attempt]);

  if (result === 'unavailable') return null;
  const rows = Array.isArray(result) ? result : [];

  return (
    <Card className="space-y-3 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">重合作品</h2>
        {rows.length > 0 ? <p className="text-xs text-muted-foreground">共 {rows.length} 部</p> : null}
      </div>
      {result === 'loading' ? <p role="status" className="text-sm text-muted-foreground">正在比较公开游戏库…</p> : null}
      {result === 'error' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-muted-foreground">暂时无法计算重合作品。</p>
          <Button size="sm" variant="outline" onClick={() => { setResult('loading'); setAttempt(value => value + 1); }}>重试</Button>
        </div>
      ) : null}
      {Array.isArray(result) && !rows.length ? (
        <EmptyState
          compact
          icon="friends"
          title="还没有共同收藏的作品"
          description="你们的公开游戏库中暂未出现重复条目。"
        />
      ) : null}
      {rows.length > 0 ? (
        <ul id={listId} className="grid gap-3 sm:grid-cols-2">
          {(expanded ? rows : rows.slice(0, previewSize)).map(game => (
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
      ) : null}
      {rows.length > previewSize ? (
        <Button size="sm" variant="outline" aria-controls={listId} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起重合作品' : `查看全部 ${rows.length} 部`}
        </Button>
      ) : null}
    </Card>
  );
}
