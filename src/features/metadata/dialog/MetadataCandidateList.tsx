/**
 * 候选列表：搜索中骨架屏、空结果提示、候选按钮组。
 *
 * 单独成文件的理由：它是唯一知道「什么算作已搜索」「什么时候该提示数据源
 * 报错」的地方，这些判断和字段勾选无关。
 */

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/card';
import { CoverImage } from '@/components/ui/cover-image';
import { Skeleton } from '@/components/ui/skeleton';
import type { MetadataCandidate } from '@/lib/db';
import { cn } from '@/lib/utils';

import { formatScore } from '../fields';

export interface MetadataCandidateListProps {
  searching: boolean;
  searched: boolean;
  candidates: MetadataCandidate[];
  /** Per-provider failures, already unwrapped from the search result. */
  errorCount: number;
  searchError: string | null;
  selected: MetadataCandidate | null;
  applying: boolean;
  onChoose: (candidate: MetadataCandidate) => void;
  onManualMode: () => void;
}

export function MetadataCandidateList({
  searching,
  searched,
  candidates,
  errorCount,
  searchError,
  selected,
  applying,
  onChoose,
  onManualMode,
}: MetadataCandidateListProps) {
  return (
    <>
      {searching && candidates.length === 0 ? (
        <div className="flex flex-col gap-2" aria-busy>
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-md border border-border px-3 py-2"
            >
              <Skeleton variant="shimmer" className="h-16 w-12 shrink-0 rounded" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-1/4" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {!searching && searched && candidates.length === 0 && !searchError ? (
        <EmptyState
          title={errorCount > 0 ? "暂时未能取得搜索结果" : "没有找到匹配的作品"}
          description={
            errorCount > 0
              ? "至少一个数据源查询失败（见上方错误），候选可能因此为空。可以稍后重试，或直接手动填写。"
              : "所选数据源都没有返回候选。可以换个关键词，或直接手动填写这些字段。"
          }
          action={
            <Button variant="outline" onClick={onManualMode}>
              手动填写字段
            </Button>
          }
        />
      ) : null}

      {candidates.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-muted-foreground">
            {searching ? `已找到 ${candidates.length} 个候选，其余数据源仍在搜索，可以先选择：` : `共 ${candidates.length} 个候选，点击一个查看详情：`}
          </p>
          <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1">
            {candidates.map((candidate) => {
              const active =
                selected?.provider === candidate.provider &&
                selected.externalId === candidate.externalId;
              return (
                <button
                  key={`${candidate.provider}-${candidate.externalId}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChoose(candidate)}
                  disabled={applying}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left tap",
                    "hover:border-primary/50 hover:bg-accent",
                    active ? "border-primary bg-accent" : "border-border",
                  )}
                >
                  <div className="h-16 w-12 shrink-0 overflow-hidden rounded bg-muted">
                    <CoverImage
                      path={candidate.coverUrl}
                      alt={candidate.title}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="secondary">{candidate.sourceLabel}</Badge>
                      {candidate.rating !== null ? (
                        <Badge variant="outline">{formatScore(candidate.rating)}</Badge>
                      ) : null}
                      {candidate.releaseDate ? (
                        <span className="text-xs text-muted-foreground">
                          {candidate.releaseDate}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 truncate text-sm font-medium">{candidate.title}</p>
                    {candidate.aliases && candidate.aliases.length > 0 ? <p className="truncate text-xs text-muted-foreground" title={candidate.aliases.join(' / ')}>别名：{candidate.aliases.join(' / ')}</p> : null}
                    {candidate.originalTitle &&
                    candidate.originalTitle !== candidate.title ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {candidate.originalTitle}
                      </p>
                    ) : null}
                    <p className="truncate text-[11px] text-muted-foreground">
                      {candidate.provider}:{candidate.externalId}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </>
  );
}
