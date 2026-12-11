/**
 * 详情页左栏：封面 + 游玩统计 + 元信息。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。`onDimensions` 必须原样上抛：
 * 页面靠它算封面宽高比来决定左栏布局是横版还是竖版，塞在子组件里就没法
 * 参与 `data-detail-layout` 的计算。
 *
 * 窄栏（内容区 < 620px）先给一行紧凑概览：小封面 + 时长 + 评分 + 「展开」。
 * 封面和完整统计折在这行后面，当前标签的内容因此能更早出现在视野里；
 * 宽栏则直接铺开，不需要用户多点一次。
 */

import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { CoverImage } from '@/components/ui/cover-image';
import { CoverControls } from '@/features/covers/CoverControls';
import { formatRating } from '@/lib/rating';
import { formatPlayTime } from '@/types/game';
import type { GameDetail } from '@/types/game';
import { formatDateTime } from './form-state';

export interface DetailSummaryProps {
  game: GameDetail;
  /** 裁切编辑器浮层，由页面通过 `useCoverCropEditor` 提供。 */
  cropOverlay: ReactNode;
  /** 裁切相关按钮组，同上。 */
  cropControls: ReactNode;
  onDimensions: (size: { width: number; height: number } | null) => void;
}

export function DetailSummary({ game, cropOverlay, cropControls, onDimensions }: DetailSummaryProps) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();

  return (
    <Card className="detail-summary h-fit min-w-0 rounded-xl" data-expanded={expanded}>
      {/* 窄栏专用的一行概览：不占高度，点开才铺封面和完整统计。 */}
      <div className="detail-summary-compact items-center gap-3 p-3">
        <div className="h-14 w-10 shrink-0 overflow-hidden rounded bg-muted">
          <CoverImage
            gameId={game.id}
            thumbnail
            path={game.coverPath}
            alt=""
            className="h-full w-full object-cover"
            fallbackText=""
          />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-muted-foreground" title={game.developer ?? undefined}>
            {game.developer || '未填写开发商'}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
            <span className="tabular-nums">{formatPlayTime(game.playTimeSeconds)}</span>
            <span className={game.rating === null ? 'text-muted-foreground' : 'font-semibold text-primary'}>
              {game.rating === null ? '未评分' : formatRating(game.rating)}
            </span>
          </p>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((current) => !current)}
          className="min-h-8 shrink-0 rounded-lg border border-border px-2 py-1 text-xs text-muted-foreground hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? '收起' : '封面与统计'}
        </button>
      </div>

      <CardContent id={contentId} className="detail-summary-content p-3 sm:p-4">
        <div className="min-w-0">
          <div data-detail-cover className="detail-cover-frame relative w-full overflow-hidden rounded-lg bg-muted">
            <CoverImage
              gameId={game.id}
              loading="eager"
              path={game.coverPath}
              alt={game.title}
              className="h-full w-full object-contain"
              onDimensions={onDimensions}
            />
            {cropOverlay}
          </div>
          <CoverControls gameId={game.id} sourcePath={game.coverPath} title={game.title} cropControls={cropControls} />
        </div>
        <div className="min-w-0 space-y-3">
          <dl data-detail-records className="detail-stats grid gap-2">
            <div>
              <dt>游玩时长</dt>
              <dd>{formatPlayTime(game.playTimeSeconds)}</dd>
            </div>
            <div>
              <dt>评分</dt>
              <dd className={game.rating === null ? undefined : 'text-primary'}>{game.rating === null ? '未评分' : formatRating(game.rating)}</dd>
            </div>
            <div>
              <dt>最近游玩</dt>
              <dd>{formatDateTime(game.lastPlayedAt)}</dd>
            </div>
          </dl>
          <dl data-detail-metadata className="detail-metadata grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 border-t border-border pt-3 text-xs">
            <dt>开发商</dt>
            <dd>{game.developer || '未填写'}</dd>
            <dt>发售日</dt>
            <dd>{game.releaseDate || '未填写'}</dd>
            <dt>创建于</dt>
            <dd>{formatDateTime(game.createdAt)}</dd>
            <dt>更新于</dt>
            <dd>{formatDateTime(game.updatedAt)}</dd>
          </dl>
        </div>
      </CardContent>
    </Card>
  );
}
