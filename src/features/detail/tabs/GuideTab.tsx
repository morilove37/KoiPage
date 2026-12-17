/**
 * 「攻略与关联」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。两个面板都带 `key`：切换游戏
 * 时必须重建，否则旧游戏的攻略列表会短暂留在新游戏页面上（面板内部是
 * 自己拉数据的，不随 props 变化自动重置）。
 */

import { GuidePanel } from '../GuidePanel';
import { RelationsPanel } from '../RelationsPanel';
import type { GameDetail } from '@/types/game';

export interface GuideTabProps {
  game: GameDetail;
  onBindSubject: (subjectId: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenGame: (id: number) => void;
}

export function GuideTab({ game, onBindSubject, onOpenUrl, onOpenGame }: GuideTabProps) {
  return (
    <>
      <GuidePanel
        key={`guide:${game.id}`}
        gameId={game.id}
        twodfanId={game.twodfanId}
        gameTitle={game.title}
        onBindSubject={onBindSubject}
        onOpenUrl={onOpenUrl}
      />
      <RelationsPanel
        key={`relations:${game.id}:${game.vndbId ?? ''}`}
        vndbId={game.vndbId}
        onOpenUrl={onOpenUrl}
        onOpenGame={onOpenGame}
      />
    </>
  );
}
