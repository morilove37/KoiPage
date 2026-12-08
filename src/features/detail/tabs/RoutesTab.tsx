/**
 * 「路线进度」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出。这里只是 `RoutePanel` 的薄壳，单独成文件
 * 是为了让八个分区在 `GameDetailPage.tsx` 里保持同一种「一行一个分区」的形状，
 * 后续哪个分区要长成复杂组件时不用再动主文件。
 */

import RoutePanel from '../RoutePanel';

export interface RoutesTabProps {
  gameId: number;
}

export function RoutesTab({ gameId }: RoutesTabProps) {
  return <RoutePanel gameId={gameId} />;
}
