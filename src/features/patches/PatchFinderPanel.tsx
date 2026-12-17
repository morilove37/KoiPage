import { formatDateTime } from "../../lib/date-format.ts";
import { useEffect, useMemo, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/features/io/io';
import { TwoDfanVerification } from '@/features/metadata/TwoDfanVerification';
import { useTranslate } from '@/lib/i18n';
import { patchSearch } from './api';
import { usePatchDownloadStore } from './download-store';
import {
  filterPatchCandidates,
  formatLanguageList,
  formatPatchBytes,
  PATCH_CATEGORIES,
  patchCategoryLabel,
} from './model';
import type {
  PatchCandidate,
  PatchCategory,
  PatchSearchResult,
} from './types';
import type { PatchInstallSeed } from './PatchInstallDialog';

export interface PatchFinderPanelProps {
  gameId: number;
  onOpenSourcesDialog: () => void;
  onDownloadedForInstall: (seed: PatchInstallSeed) => void;
  /** 安装向导打开期间不自动弹出新的安装向导（下载仍会完成并保留结果）。 */
  installBusy?: boolean;
}

export function PatchFinderPanel({
  gameId,
  onOpenSourcesDialog,
  onDownloadedForInstall,
  installBusy = false,
}: PatchFinderPanelProps) {
  const t = useTranslate();
  const [result, setResult] = useState<PatchSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PatchCategory | 'all'>('all');
  const [hideMtl, setHideMtl] = useState(false);

  // 搜索请求版本号：较早发出的慢请求（例如首次自动查找）晚到时不能覆盖用户刚发起的
  // 关键词搜索或刷新结果，也不能把 loading 提前熄掉。
  const searchRequest = useRef(0);

  const activeTask = usePatchDownloadStore((s) => s.active);
  const downloadError = usePatchDownloadStore((s) => s.error);
  const completedDownload = usePatchDownloadStore((s) => s.completed);
  const startDownload = usePatchDownloadStore((s) => s.start);
  const cancelDownload = usePatchDownloadStore((s) => s.cancel);
  const dismissError = usePatchDownloadStore((s) => s.dismissError);
  const takeCompleted = usePatchDownloadStore((s) => s.takeCompleted);

  const task = activeTask && activeTask.gameId === gameId ? activeTask : null;
  const downloadingId = task?.candidateId ?? null;
  const progress = task?.progress ?? null;
  const visibleDownloadError =
    downloadError && downloadError.gameId === gameId ? downloadError : null;

  function describeSearchError(cause: unknown): string {
    const msg = errorMessage(cause);
    if (msg.includes('not found') || msg.includes('no such table')) {
      return t('patches.yourKoiPageDesktopBuildIsOutdated', { count: msg });
    }
    return msg;
  }

  async function load(forceRefresh: boolean, customKeyword?: string) {
    const kw = (customKeyword ?? activeKeyword).trim();
    const request = ++searchRequest.current;
    setLoading(true);
    setError(null);
    try {
      const res = await patchSearch(gameId, forceRefresh, kw || null);
      if (request !== searchRequest.current) return;
      setResult(res);
    } catch (cause) {
      if (request !== searchRequest.current) return;
      setError(describeSearchError(cause));
    } finally {
      if (request === searchRequest.current) setLoading(false);
    }
  }

  useEffect(() => {
    let alive = true;
    const request = ++searchRequest.current;
    setLoading(true);
    setError(null);
    void patchSearch(gameId, false, null)
      .then((res) => {
        if (alive && request === searchRequest.current) setResult(res);
      })
      .catch((cause) => {
        if (!alive || request !== searchRequest.current) return;
        setError(describeSearchError(cause));
      })
      .finally(() => {
        if (alive && request === searchRequest.current) setLoading(false);
      });
    return () => {
      alive = false;
      // 让本组件已发出的请求全部作废，后续任何晚到响应都不会再 setState。
      searchRequest.current += 1;
    };
    // describeSearchError 仅依赖 t；语种切换不重跑搜索。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  // 下载在模块级 store 中进行：本面板卸载后完成的结果仍保留在这里，回到补丁页时
  // 自动接续打开安装向导。安装向导已打开时不抢种子，等它关闭后的下一次渲染再接续。
  useEffect(() => {
    if (installBusy) return;
    if (!completedDownload || completedDownload.gameId !== gameId) return;
    const done = takeCompleted(gameId);
    if (!done) return;
    onDownloadedForInstall({
      paths: [done.filePath],
      suggestedTitle: done.title,
      source: done.source,
      sourceUrl: done.sourceUrl,
    });
  }, [completedDownload, gameId, installBusy, onDownloadedForInstall, takeCompleted]);

  const filteredCandidates = useMemo(
    () =>
      filterPatchCandidates(
        result?.candidates ?? [],
        categoryFilter,
        hideMtl,
      ),
    [result, categoryFilter, hideMtl],
  );

  const needsTwodfanVerification = Boolean(
    result?.providers.some((p) => p.provider === 'twodfan' && p.needsVerification),
  );

  function startDirectDownload(candidate: PatchCandidate) {
    void startDownload(gameId, candidate);
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <CardTitle>{t('patches.finderTitle')}</CardTitle>
          {result ? (
            <p className="text-[11px] text-muted-foreground">
              {result.fromCache ? t('patches.fromCache') : t('patches.justSynced')} ·{' '}
              {formatDateTime(new Date(result.fetchedAt))}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onOpenSourcesDialog}>
            {t('patches.sourcesSettings')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={loading}
            disabled={loading}
            onClick={() => void load(true)}
          >
            {t('patches.refreshSearch')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          role="note"
          className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
        >
          {t('patches.finderSafetyNote')}
        </div>

        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = keyword.trim();
            setActiveKeyword(trimmed);
            void load(true, trimmed);
          }}
        >
          <Input
            aria-label={t('patches.searchKeywordLabel')}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('patches.searchPlaceholder')}
            className="min-w-48 flex-1"
            disabled={loading}
          />
          <Button type="submit" size="sm" variant="outline" disabled={loading}>
            {t('patches.searchByKeyword')}
          </Button>
          {activeKeyword ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading}
              onClick={() => {
                setKeyword('');
                setActiveKeyword('');
                void load(true, '');
              }}
            >
              {t('patches.resetDefault')}
            </Button>
          ) : null}
        </form>

        {result ? (
          <div className="flex flex-wrap gap-2">
            {result.providers.map((p) => (
              <div
                key={p.provider}
                title={p.error ?? undefined}
                className="flex items-center gap-1.5 rounded-full border border-border bg-muted/20 px-2.5 py-1 text-[11px]"
              >
                <span className="font-medium">{p.label}</span>
                {p.ok ? (
                  <span className="text-muted-foreground">
                    {p.error ? p.error : t('patches.providerCount', { count: p.count })}
                  </span>
                ) : (
                  <span className="text-destructive">{p.error ?? t('patches.providerFailed')}</span>
                )}
              </div>
            ))}
          </div>
        ) : null}

        {needsTwodfanVerification ? (
          <TwoDfanVerification onRetry={() => load(true)} />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant={categoryFilter === 'all' ? 'secondary' : 'ghost'}
              className="h-7 px-2.5 text-xs"
              onClick={() => setCategoryFilter('all')}
            >
              {t('patches.all')}
            </Button>
            {PATCH_CATEGORIES.map((cat) => (
              <Button
                key={cat}
                size="sm"
                variant={categoryFilter === cat ? 'secondary' : 'ghost'}
                className="h-7 px-2.5 text-xs"
                onClick={() => setCategoryFilter(cat)}
              >
                {patchCategoryLabel(cat)}
              </Button>
            ))}
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={hideMtl}
              onChange={(e) => setHideMtl(e.target.checked)}
            />
            <span>{t('patches.hideMachineTranslation')}</span>
          </label>
        </div>

        {visibleDownloadError ? (
          <div
            role="alert"
            className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <span className="min-w-0 flex-1">
              {t('patches.downloadFailedWithTitle', {
                title: visibleDownloadError.title,
                error: visibleDownloadError.message,
              })}
            </span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={dismissError}>
              {t('patches.dismiss')}
            </Button>
          </div>
        ) : null}

        {progress ? (
          <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span>
                {t('patches.downloadingPatch', { downloaded: formatPatchBytes(progress.downloaded) })}
                {progress.total > 0 ? ` / ${formatPatchBytes(progress.total)}` : ''}
              </span>
              <Button size="sm" variant="ghost" onClick={() => void cancelDownload()}>
                {t('patches.cancelDownload')}
              </Button>
            </div>
            <progress
              className="h-2 w-full accent-primary"
              max={progress.total > 0 ? progress.total : undefined}
              value={progress.total > 0 ? progress.downloaded : undefined}
            />
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {t('patches.searchFailed', { error })}
          </p>
        ) : null}

        {loading && !result ? (
          <p className="text-xs text-muted-foreground">{t('patches.searching')}</p>
        ) : filteredCandidates.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            {t('patches.noOnlineMatches')}
          </p>
        ) : (
          <div className="space-y-2">
            {filteredCandidates.map((item) => {
              const langLabel = formatLanguageList(item.languages);
              const isDownloading = downloadingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-card/60 p-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{item.title}</span>
                      <Badge variant="outline">{item.providerLabel}</Badge>
                      <Badge variant="secondary">
                        {patchCategoryLabel(item.category)}
                      </Badge>
                      {item.official ? <Badge variant="default">{t('patches.official')}</Badge> : null}
                      {item.machineTranslation ? <Badge variant="status">{t('patches.machineTranslation')}</Badge> : null}
                      {langLabel ? <Badge variant="outline">{langLabel}</Badge> : null}
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                      {item.producer ? <span>{t('patches.producer', { name: item.producer })}</span> : null}
                      {item.version ? <span>{t('patches.versionLabel', { version: item.version })}</span> : null}
                      {item.released ? <span>{t('patches.released', { date: item.released })}</span> : null}
                    </div>
                    {item.notes ? (
                      <p className="line-clamp-2 text-muted-foreground">{item.notes}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {item.directDownloadUrl ? (
                      <Button
                        size="sm"
                        disabled={downloadingId !== null}
                        loading={isDownloading}
                        onClick={() => startDirectDownload(item)}
                      >
                        {t('patches.downloadAndInstall')}
                      </Button>
                    ) : null}
                    {item.url ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void openUrl(item.url!)}
                      >
                        {t('patches.openReleasePage')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {result && result.quickLinks.length > 0 ? (
          <div className="space-y-2 border-t border-border pt-3">
            <div className="text-xs font-medium text-muted-foreground">{t('patches.quickLinks')}</div>
            <div className="flex flex-wrap gap-2">
              {result.quickLinks.map((link) => (
                <Button
                  key={link.id}
                  size="sm"
                  variant="outline"
                  onClick={() => void openUrl(link.url)}
                >
                  {link.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
