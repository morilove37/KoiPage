/**
 * 「影音」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出。`key={game.id}` 保留：面板内部按游戏
 * 拉取媒体清单与播放状态，换游戏不重建会残留上一个游戏的播放器实例。
 * 截图与 CG 相册已独立为前置的「游戏截图」分区。
 */

import { GameMediaPanel } from '@/features/media/GameMediaPanel';
import type { GameDetail } from '@/types/game';

export interface MediaTabProps {
  game: GameDetail;
}

export function MediaTab({ game }: MediaTabProps) {
  return (
    <div className="space-y-4">
      <GameMediaPanel key={game.id} game={game} />
    </div>
  );
}
