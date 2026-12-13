/**
 * 「影音」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出。`key={game.id}` 保留：面板内部按游戏
 * 拉取媒体清单与播放状态，换游戏不重建会残留上一个游戏的播放器实例。
 */

import { GameMediaPanel } from '@/features/media/GameMediaPanel';
import { ScreenshotGalleryPanel } from '@/features/media/ScreenshotGalleryPanel';
import type { GameDetail } from '@/types/game';

export interface MediaTabProps {
  game: GameDetail;
}

export function MediaTab({ game }: MediaTabProps) {
  return (
    <div className="space-y-4">
      <GameMediaPanel key={game.id} game={game} />
      <ScreenshotGalleryPanel key={`shots-${game.id}`} gameId={game.id} />
    </div>
  );
}
