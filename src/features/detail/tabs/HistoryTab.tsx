import { useTranslate } from "@/lib/i18n";
/**
 * 「游玩历史」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。这里保留「先显示旧数据、失败
 * 时在下面补一条可重试的提示」的结构：历史读取失败不该把已经拿到的会话
 * 列表也一起清掉。
 */

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import PlayHistoryPanel from '../PlayHistoryPanel';
import { DetailLoadStatus } from './shared';
import type { GameDetail, PlaySession } from '@/types/game';

export interface HistoryTabProps {
  game: GameDetail;
  rows: PlaySession[] | null;
  error: string | null;
  onRetry: () => void;
}

export function HistoryTab({ game, rows, error, onRetry }: HistoryTabProps) {
  const t = useTranslate();
  return (
    <>
      {rows ? <PlayHistoryPanel game={game} sessions={rows} /> : null}
      {error !== null || !rows ? (
        <Card>
          <CardHeader><CardTitle>{rows ? t("history.couldNotRefreshHistory") : t("playHistory.playHistory")}</CardTitle></CardHeader>
          <CardContent>
            <DetailLoadStatus label={t("history.loadingPlayHistory")} error={error} onRetry={onRetry} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
