import { formatDateTime } from "../../lib/date-format.ts";
import { useCallback, useEffect, useMemo, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/features/io/io';
import { TwoDfanVerification } from '@/features/metadata/TwoDfanVerification';
import {
  onPatchDownloadProgress,
  patchDownload,
  patchDownloadCancel,
  patchSearch,
} from './api';
import {
  filterPatchCandidates,
  formatLanguageList,
  formatPatchBytes,
  PATCH_CATEGORIES,
  PATCH_CATEGORY_LABELS,
} from './model';
import type {
  PatchCandidate,
  PatchCategory,
  PatchDownloadProgress,
  PatchSearchResult,
} from './types';
import type { PatchInstallSeed } from './PatchInstallDialog';

export interface PatchFinderPanelProps {
  gameId: number;
  onOpenSourcesDialog: () => void;
  onDownloadedForInstall: (seed: PatchInstallSeed) => void;
}

export function PatchFinderPanel({
  gameId,
  onOpenSourcesDialog,
  onDownloadedForInstall,
}: PatchFinderPanelProps) {
  const [result, setResult] = useState<PatchSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PatchCategory | 'all'>('all');
  const [hideMtl, setHideMtl] = useState(false);

  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [progress, setProgress] = useState<PatchDownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const load = useCallback(
    async (forceRefresh: boolean, customKeyword?: string) => {
      const kw = (customKeyword ?? activeKeyword).trim();
      setLoading(true);
      setError(null);
      try {
        const res = await patchSearch(gameId, forceRefresh, kw || null);
        setResult(res);
      } catch (cause) {
        const msg = errorMessage(cause);
        if (msg.includes('not found') || msg.includes('no such table')) {
          setError(`${msg}（提示：当前运行的恋页桌面端为旧进程，请完全退出后重新启动以启用补丁后端与数据库表）`);
        } else {
          setError(msg);
        }
      } finally {
        setLoading(false);
      }
    },
    [gameId, activeKeyword],
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    void patchSearch(gameId, false, null)
      .then((res) => {
        if (alive) setResult(res);
      })
      .catch((cause) => {
        if (!alive) return;
        const msg = errorMessage(cause);
        if (msg.includes('not found') || msg.includes('no such table')) {
          setError(`${msg}（提示：当前运行的恋页桌面端为旧进程，请完全退出后重新启动以启用补丁后端与数据库表）`);
        } else {
          setError(msg);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [gameId]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onPatchDownloadProgress((payload) => {
      if (alive) setProgress(payload);
    }).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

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

  async function startDirectDownload(candidate: PatchCandidate) {
    if (!candidate.directDownloadUrl) return;
    const dlId = `dl_${Date.now()}`;
    setDownloadingId(candidate.id);
    setDownloadError(null);
    setProgress({ downloadId: dlId, downloaded: 0, total: 0 });
    try {
      const downloaded = await patchDownload(
        dlId,
        candidate.directDownloadUrl,
        candidate.expectedSha256,
        null,
      );
      onDownloadedForInstall({
        paths: [downloaded.filePath],
        suggestedTitle: candidate.title,
        source: candidate.provider.startsWith('custom:') ? 'custom' : candidate.provider,
        sourceUrl: candidate.url ?? candidate.directDownloadUrl,
      });
    } catch (cause) {
      setDownloadError(errorMessage(cause));
    } finally {
      setDownloadingId(null);
      setProgress(null);
    }
  }

  async function cancelActiveDownload() {
    if (!progress) return;
    await patchDownloadCancel(progress.downloadId).catch(() => {});
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <CardTitle>在线查找补丁</CardTitle>
          {result ? (
            <p className="text-[11px] text-muted-foreground">
              {result.fromCache ? '来自本地缓存' : '刚刚同步'} ·{' '}
              {formatDateTime(new Date(result.fetchedAt))}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onOpenSourcesDialog}>
            补丁源与工具设置
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={loading}
            disabled={loading}
            onClick={() => void load(true)}
          >
            刷新查找
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          role="note"
          className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
        >
          安全提示：以下补丁信息、发布页与快捷检索均指向第三方站点或自定义社区源，恋页不托管也不担保外部内容安全。访问外链、下载压缩包或运行安装程序前，请务必注意甄别链接内内容与文件来源，谨防恶意软件或仿冒页面。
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
            aria-label="补丁搜索关键词"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="可选：输入日文原名、英文名或关键词（如 Senren Banka）重新搜索"
            className="min-w-48 flex-1"
            disabled={loading}
          />
          <Button type="submit" size="sm" variant="outline" disabled={loading}>
            按关键词查找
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
              重置默认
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
                    {p.error ? p.error : `${p.count} 条`}
                  </span>
                ) : (
                  <span className="text-destructive">{p.error ?? '查询失败'}</span>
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
              全部
            </Button>
            {PATCH_CATEGORIES.map((cat) => (
              <Button
                key={cat}
                size="sm"
                variant={categoryFilter === cat ? 'secondary' : 'ghost'}
                className="h-7 px-2.5 text-xs"
                onClick={() => setCategoryFilter(cat)}
              >
                {PATCH_CATEGORY_LABELS[cat]}
              </Button>
            ))}
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={hideMtl}
              onChange={(e) => setHideMtl(e.target.checked)}
            />
            <span>隐藏机翻</span>
          </label>
        </div>

        {downloadError ? (
          <p role="alert" className="text-xs text-destructive">
            {downloadError}
          </p>
        ) : null}

        {progress ? (
          <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span>
                正在下载补丁… {formatPatchBytes(progress.downloaded)}
                {progress.total > 0 ? ` / ${formatPatchBytes(progress.total)}` : ''}
              </span>
              <Button size="sm" variant="ghost" onClick={() => void cancelActiveDownload()}>
                取消下载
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
            补丁查找失败：{error}
          </p>
        ) : null}

        {loading && !result ? (
          <p className="text-xs text-muted-foreground">正在从各数据源查找补丁信息…</p>
        ) : filteredCandidates.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            当前筛选条件下暂无匹配的在线补丁记录。你可以绑定 VNDB / 2DFan 条目，或使用下方快捷检索。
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
                        {PATCH_CATEGORY_LABELS[item.category]}
                      </Badge>
                      {item.official ? <Badge variant="default">官方</Badge> : null}
                      {item.machineTranslation ? <Badge variant="status">机翻</Badge> : null}
                      {langLabel ? <Badge variant="outline">{langLabel}</Badge> : null}
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                      {item.producer ? <span>发布方：{item.producer}</span> : null}
                      {item.version ? <span>版本：{item.version}</span> : null}
                      {item.released ? <span>日期：{item.released}</span> : null}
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
                        onClick={() => void startDirectDownload(item)}
                      >
                        下载并安装
                      </Button>
                    ) : null}
                    {item.url ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void openUrl(item.url!)}
                      >
                        打开发布页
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
            <div className="text-xs font-medium text-muted-foreground">快捷外链检索</div>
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
