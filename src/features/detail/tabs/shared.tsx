import { useTranslate } from "@/lib/i18n";
/**
 * 详情页八个分区的公共零件。
 *
 * `DetailLoadStatus` 被 info / tags / history 三个分区共用——它承载的是
 * 「正在载入」与「载入失败可重试」这一种交互，三处各写一份就会在改文案时漏改。
 */

import { Button } from '@/components/ui/button';

export const detailTabs = ['info', 'screenshots', 'guide', 'routes', 'history', 'files', 'patches', 'saves', 'tags', 'media'] as const;

export type DetailTab = (typeof detailTabs)[number];

export function requestedTab(params: URLSearchParams): DetailTab {
  const requested = params.get('tab');
  return detailTabs.includes(requested as DetailTab) ? (requested as DetailTab) : 'info';
}

export function DetailLoadStatus({ label, error, onRetry }: { label: string; error: string | null; onRetry: () => void }) {
  const t = useTranslate();
  if (error === null) return <p role="status" className="text-xs text-muted-foreground">{label}</p>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-xs text-destructive">{error}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>{t("common.retry")}</Button>
    </div>
  );
}
