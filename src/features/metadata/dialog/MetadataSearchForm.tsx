/**
 * 资料对话框的搜索条：作品名输入 + 数据源勾选 + 逐源进度。
 *
 * 拆出来的理由：这一段只关心「查什么、查哪些源」，和候选列表、字段勾选没有
 * 任何共享状态。原来它夹在 1000 行的对话框中间，读一次搜索流程要跨三屏。
 */

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Tabs } from '@/components/ui/tabs';
import type { MetadataProvider } from '@/lib/db';

import { PROVIDER_LABELS } from '../fields';
import {
  formatIdLookupLabel,
  parseTwodfanId,
  parseVndbId,
  type MetadataIdLookup,
} from '../id-lookup';
import { SourceSearchPanel } from '../SourceSearchPanel';
import { TwoDfanVerification } from '../TwoDfanVerification';
import type { SourceSearchSnapshot } from '../source-search-session';

export interface MetadataSearchFormProps {
  lookupMode: 'search' | 'id';
  onLookupModeChange: (mode: 'search' | 'id') => void;
  query: string;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  vndbIdInput: string;
  onVndbIdChange: (value: string) => void;
  twodfanIdInput: string;
  onTwodfanIdChange: (value: string) => void;
  idLoading: boolean;
  idValidationError: string | null;
  onSubmitIds: () => void;
  detectedInlineIds: MetadataIdLookup | null;
  onUseDetectedIds: (ids: MetadataIdLookup) => void;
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
  lookupMode,
  onLookupModeChange,
  query,
  onQueryChange,
  onSubmit,
  vndbIdInput,
  onVndbIdChange,
  twodfanIdInput,
  onTwodfanIdChange,
  idLoading,
  idValidationError,
  onSubmitIds,
  detectedInlineIds,
  onUseDetectedIds,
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
  const parsedVndb = parseVndbId(vndbIdInput);
  const parsedTwodfan = parseTwodfanId(twodfanIdInput);
  const busy = searching || idLoading || applying;

  return (
    <>
      <Tabs
        label="查找方式"
        value={lookupMode}
        onValueChange={(next) => {
          if (busy) return;
          onLookupModeChange(next === 'id' ? 'id' : 'search');
        }}
        items={[
          { value: 'search', label: '按作品名搜索' },
          { value: 'id', label: '按 ID 获取' },
        ]}
      />

      {lookupMode === 'id' ? (
        <form
          className="motion-safe:animate-fade-in flex flex-col gap-3 rounded-xl border border-border bg-muted/20 p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitIds();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Field
                label="VNDB ID / 链接"
                hint={
                  parsedVndb.error
                    ? undefined
                    : parsedVndb.id
                      ? `已识别为 ${parsedVndb.id}`
                      : '支持 v17、17 或 https://vndb.org/v17'
                }
              >
                <Input
                  value={vndbIdInput}
                  onChange={(event) => onVndbIdChange(event.target.value)}
                  placeholder="例如：v17 或 https://vndb.org/v17"
                  spellCheck={false}
                  disabled={busy}
                  autoFocus
                />
              </Field>
              {parsedVndb.error ? (
                <p className="text-xs text-destructive">{parsedVndb.error}</p>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <Field
                label="2DFan ID / 链接"
                hint={
                  parsedTwodfan.error
                    ? undefined
                    : parsedTwodfan.id
                      ? `已识别为 ${parsedTwodfan.id}`
                      : '支持 21 或 https://2dfan.com/subjects/21'
                }
              >
                <Input
                  value={twodfanIdInput}
                  onChange={(event) => onTwodfanIdChange(event.target.value)}
                  placeholder="例如：21 或 https://2dfan.com/subjects/21"
                  spellCheck={false}
                  disabled={busy}
                />
              </Field>
              {parsedTwodfan.error ? (
                <p className="text-xs text-destructive">{parsedTwodfan.error}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              可只填其中一个，或同时填写 VNDB 与 2DFan ID 自动合并资料并双向绑定。
            </p>
            <Button
              type="submit"
              loading={idLoading}
              disabled={
                busy ||
                Boolean(parsedVndb.error || parsedTwodfan.error) ||
                (!parsedVndb.id && !parsedTwodfan.id)
              }
            >
              获取资料
            </Button>
          </div>

          {idValidationError ? (
            <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {idValidationError}
            </div>
          ) : null}
        </form>
      ) : (
        <>
          <form
            className="motion-safe:animate-fade-in flex flex-col gap-2"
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
                  placeholder="例如：CLANNAD / 命运石之门（也可粘贴 VNDB / 2DFan 链接）"
                  disabled={busy}
                  autoFocus
                />
              </div>
              <Button type="submit" loading={searching} disabled={busy || !preferencesReady}>
                搜索
              </Button>
            </div>

            {detectedInlineIds ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-1.5 text-xs">
                <span className="text-muted-foreground">
                  识别到 <strong className="font-medium text-foreground">{formatIdLookupLabel(detectedInlineIds)}</strong>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs"
                  disabled={busy}
                  onClick={() => onUseDetectedIds(detectedInlineIds)}
                >
                  改用按 ID 获取
                </Button>
              </div>
            ) : null}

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
                    disabled={busy}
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
      )}
    </>
  );
}
