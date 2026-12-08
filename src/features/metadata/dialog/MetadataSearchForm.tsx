/**
 * 资料对话框的搜索条：作品名输入 + 数据源勾选 + 逐源进度。
 *
 * 拆出来的理由：这一段只关心「查什么、查哪些源」，和候选列表、字段勾选没有
 * 任何共享状态。原来它夹在 1000 行的对话框中间，读一次搜索流程要跨三屏。
 */

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { MetadataProvider } from '@/lib/db';

import { PROVIDER_LABELS } from '../fields';
import { SourceSearchPanel } from '../SourceSearchPanel';
import { TwoDfanVerification } from '../TwoDfanVerification';
import type { SourceSearchSnapshot } from '../source-search-session';

export interface MetadataSearchFormProps {
  query: string;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  searching: boolean;
  applying: boolean;
  manualSaving: boolean;
  /** False until the enabled-source preference has been read. */
  preferencesReady: boolean;
  /** Enabled sources with the default provider hoisted to the front. */
  orderedProviders: MetadataProvider[];
  sources: MetadataProvider[];
  enabledSources: MetadataProvider[];
  defaultSource: MetadataProvider;
  onToggleSource: (provider: MetadataProvider, value: boolean) => void;
  sourceSnapshot: SourceSearchSnapshot;
  onRetrySource: (provider: MetadataProvider) => void;
}

export function MetadataSearchForm({
  query,
  onQueryChange,
  onSubmit,
  searching,
  applying,
  manualSaving,
  preferencesReady,
  orderedProviders,
  sources,
  enabledSources,
  defaultSource,
  onToggleSource,
  sourceSnapshot,
  onRetrySource,
}: MetadataSearchFormProps) {
  const twodfanSearch = sourceSnapshot.sources.find(source => source.provider === '2dfan');

  return (
    <>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <div className="flex items-end gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">作品名</span>
            <Input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="例如：CLANNAD / 命运石之门"
              disabled={searching || applying}
              autoFocus
            />
          </div>
          <Button type="submit" loading={searching} disabled={searching || applying || !preferencesReady}>
            搜索
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">数据源</span>
          {orderedProviders.map((provider) => (
            <label
              key={provider}
              className="flex cursor-pointer items-center gap-1.5 text-xs"
            >
              <input
                type="checkbox"
                className="size-3.5 shrink-0 accent-primary"
                checked={sources.includes(provider)}
                disabled={searching || applying}
                onChange={(event) => onToggleSource(provider, event.target.checked)}
              />
              {PROVIDER_LABELS[provider]}{provider === defaultSource ? '（默认）' : ''}
            </label>
          ))}
          <span className="text-xs text-muted-foreground">
            搜索范围可在设置 → 资料匹配中调整。
          </span>
        </div>
      </form>

      <SourceSearchPanel sources={sourceSnapshot.sources} query={sourceSnapshot.query} disabled={applying || manualSaving}
        onRetry={provider => { if (enabledSources.includes(provider)) onRetrySource(provider); }} />
      {twodfanSearch && enabledSources.includes('2dfan') ? (
        <div hidden={!twodfanSearch.message?.includes('2DFan 登录 / 验证')}>
          <TwoDfanVerification disabled={applying || manualSaving || twodfanSearch.phase === 'searching'}
            onRetry={async () => { if (enabledSources.includes('2dfan')) onRetrySource('2dfan'); }} />
        </div>
      ) : null}
    </>
  );
}
