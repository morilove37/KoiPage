import { formatDateTime } from "../../lib/date-format.ts";
import { useEffect, useRef, useState } from 'react';
import { useTranslate } from '@/lib/i18n';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { errorMessage } from '@/features/io/io';
import {
  patchFilesList,
  patchToggle,
  patchUninstall,
} from './api';
import {
  formatPatchBytes,
  patchCategoryLabel,
  patchModeLabel,
  patchSourceLabel,
  summarizeConflicts,
} from './model';
import type {
  InstalledPatch,
  PatchConflictDetail,
  PatchFileRecord,
  UninstallStrategy,
} from './types';
import type { PatchInstallSeed } from './PatchInstallDialog';

export interface InstalledPatchesPanelProps {
  patches: InstalledPatch[];
  loading: boolean;
  error: string | null;
  /** 安装向导打开期间为 true：暂停全局拖放，避免拖入的文件覆盖当前安装种子。 */
  dropDisabled?: boolean;
  onStartInstall: (seed: PatchInstallSeed) => void;
  onRefresh: () => void;
}

type BusyAction = { id: string; action: 'toggle' | 'uninstall' };

export function InstalledPatchesPanel({
  patches,
  loading,
  error,
  dropDisabled = false,
  onStartInstall,
  onRefresh,
}: InstalledPatchesPanelProps) {
  const t = useTranslate();
  const [dragging, setDragging] = useState(false);
  const [expandedPatchId, setExpandedPatchId] = useState<string | null>(null);
  const [patchFiles, setPatchFiles] = useState<Record<string, PatchFileRecord[]>>({});
  // 启用/停用与卸载各自独立转圈；任意一个进行中时其它操作一律禁用，避免并发改写同一批文件。
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const filesRequest = useRef(0);

  const [uninstallTarget, setUninstallTarget] = useState<InstalledPatch | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<{
    patch: InstalledPatch;
    conflicts: PatchConflictDetail[];
  } | null>(null);

  // 列表刷新后旧的文件清单可能已经过期（启用/停用会改写磁盘），统一作废缓存并收起抽屉。
  useEffect(() => {
    filesRequest.current += 1;
    setPatchFiles({});
    setExpandedPatchId(null);
  }, [patches]);

  // 切走页面时丢弃仍在途的清单请求。
  useEffect(() => () => { filesRequest.current += 1; }, []);

  useEffect(() => {
    if (dropDisabled) {
      setDragging(false);
      return;
    }
    let alive = true;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!alive) return;
        if (event.payload.type === 'enter' || event.payload.type === 'over') {
          setDragging(true);
        } else if (event.payload.type === 'leave') {
          setDragging(false);
        } else if (event.payload.type === 'drop') {
          setDragging(false);
          if (event.payload.paths.length > 0) {
            onStartInstall({ paths: event.payload.paths, source: 'local' });
          }
        }
      })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [dropDisabled, onStartInstall]);

  async function pickFiles() {
    try {
      const picked = await openDialog({
        title: t('patches.pickFilesTitle'),
        multiple: true,
        directory: false,
      });
      if (Array.isArray(picked) && picked.length > 0) {
        onStartInstall({ paths: picked, source: 'local' });
      } else if (typeof picked === 'string') {
        onStartInstall({ paths: [picked], source: 'local' });
      }
    } catch (cause) {
      setActionError(errorMessage(cause));
    }
  }

  async function pickFolder() {
    try {
      const picked = await openDialog({
        title: t('patches.pickFolderTitle'),
        multiple: false,
        directory: true,
      });
      if (typeof picked === 'string') {
        onStartInstall({ paths: [picked], source: 'local' });
      }
    } catch (cause) {
      setActionError(errorMessage(cause));
    }
  }

  async function toggleFilesDrawer(patchId: string) {
    if (expandedPatchId === patchId) {
      filesRequest.current += 1;
      setExpandedPatchId(null);
      return;
    }
    const request = ++filesRequest.current;
    setExpandedPatchId(patchId);
    if (!patchFiles[patchId]) {
      try {
        const files = await patchFilesList(patchId);
        if (filesRequest.current !== request) return;
        setPatchFiles((prev) => ({ ...prev, [patchId]: files }));
      } catch (cause) {
        if (filesRequest.current === request) setActionError(errorMessage(cause));
      }
    }
  }

  async function handleToggle(patch: InstalledPatch) {
    if (busy) return;
    setBusy({ id: patch.id, action: 'toggle' });
    setActionError(null);
    try {
      const res = await patchToggle(patch.id, patch.status !== 'enabled');
      if (res.conflicts.length > 0) {
        setActionError(res.message ?? summarizeConflicts(res.conflicts));
      } else {
        onRefresh();
      }
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function handleUninstall(patch: InstalledPatch, strategy: UninstallStrategy = 'abortOnConflict') {
    if (busy) return;
    setBusy({ id: patch.id, action: 'uninstall' });
    setActionError(null);
    try {
      const res = await patchUninstall({ patchId: patch.id, strategy });
      if (!res.removed && res.conflicts.length > 0) {
        setUninstallTarget(null);
        setConflictPrompt({ patch, conflicts: res.conflicts });
      } else {
        setUninstallTarget(null);
        setConflictPrompt(null);
        onRefresh();
      }
    } catch (cause) {
      setUninstallTarget(null);
      setActionError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  const uninstalling = busy?.action === 'uninstall';

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{t('patches.installedTitle')}</CardTitle>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void pickFiles()}>
            {t('patches.chooseArchiveOrFile')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void pickFolder()}>
            {t('patches.choosePatchFolder')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          className={`rounded-lg border border-dashed px-4 py-4 text-center text-xs transition-colors ${
            dragging
              ? 'border-primary bg-primary/10 text-foreground'
              : 'border-border bg-muted/20 text-muted-foreground'
          }`}
        >
          {t('patches.dropHint')}
        </div>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {t('patches.loadRecordsFailed', { error })}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-xs text-destructive">
            {actionError}
          </p>
        ) : null}

        {loading ? (
          <p className="text-xs text-muted-foreground">{t('patches.loadingInstalled')}</p>
        ) : patches.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('patches.emptyInstalled')}</p>
        ) : (
          <div className="space-y-2.5">
            {patches.map((patch) => {
              const toggling = busy?.id === patch.id && busy.action === 'toggle';
              const uninstallingThis = busy?.id === patch.id && busy.action === 'uninstall';
              const isExpanded = expandedPatchId === patch.id;
              const files = patchFiles[patch.id];
              return (
                <div
                  key={patch.id}
                  className="rounded-lg border border-border bg-card/60 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold">{patch.name}</span>
                        <Badge variant="secondary">
                          {patchCategoryLabel(patch.category)}
                        </Badge>
                        <Badge variant="outline">
                          {patchModeLabel(patch.installMode)}
                        </Badge>
                        {patch.status === 'disabled' ? (
                          <Badge variant="status">{t('patches.statusDisabled')}</Badge>
                        ) : (
                          <Badge variant="default">{t('patches.statusEnabled')}</Badge>
                        )}
                        {patch.version ? (
                          <span className="text-muted-foreground">{patch.version}</span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                        <span>{t('patches.sourceLabel', { source: patchSourceLabel(patch.source) })}</span>
                        <span>
                          {t('patches.changeSummary', { added: patch.addedCount, overwritten: patch.overwrittenCount })}
                        </span>
                        {patch.backupBytes > 0 ? (
                          <span>{t('patches.backupUsage', { size: formatPatchBytes(patch.backupBytes) })}</span>
                        ) : null}
                        <span>{t('patches.installedAt', { date: formatDateTime(new Date(patch.installedAt)) })}</span>
                      </div>
                      {patch.notes ? (
                        <p className="text-muted-foreground">{patch.notes}</p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void toggleFilesDrawer(patch.id)}
                      >
                        {isExpanded ? t('patches.hideFileList') : t('patches.showFileList')}
                      </Button>
                      {patch.keepToggleCopy ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy !== null}
                          loading={toggling}
                          onClick={() => void handleToggle(patch)}
                        >
                          {patch.status === 'enabled' ? t('patches.disable') : t('patches.reenable')}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        disabled={busy !== null}
                        loading={uninstallingThis}
                        onClick={() => {
                          setActionError(null);
                          setUninstallTarget(patch);
                        }}
                      >
                        {t('patches.uninstallRollback')}
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="mt-3 max-h-44 overflow-y-auto rounded border border-border bg-muted/20 divide-y divide-border">
                      {!files ? (
                        <div className="p-2 text-muted-foreground">{t('patches.loadingFileList')}</div>
                      ) : files.length === 0 ? (
                        <div className="p-2 text-muted-foreground">{t('patches.noRecordedFiles')}</div>
                      ) : (
                        files.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1"
                          >
                            <span className="min-w-0 flex-1 truncate font-mono" title={f.relPath}>
                              {f.relPath}
                            </span>
                            <span className="shrink-0 text-muted-foreground">
                              {f.action === 'overwritten' ? t('patches.actionOverwritten') : t('patches.actionAdded')} ·{' '}
                              {formatPatchBytes(f.patchSize)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={uninstallTarget !== null}
        title={t('patches.uninstallConfirmTitle')}
        description={uninstallTarget ? t('patches.uninstallConfirmDescription', {
          name: uninstallTarget.name,
          files: uninstallTarget.addedCount + uninstallTarget.overwrittenCount,
        }) : undefined}
        confirmText={t('patches.uninstallConfirmAction')}
        destructive
        busy={uninstalling}
        onCancel={() => { if (!busy) setUninstallTarget(null); }}
        onConfirm={() => {
          if (uninstallTarget) void handleUninstall(uninstallTarget);
        }}
      />

      <Dialog
        open={conflictPrompt !== null}
        onClose={() => { if (!busy) setConflictPrompt(null); }}
        title={t('patches.uninstallConflictTitle')}
        description={t('patches.uninstallConflictDescription')}
        className="max-w-lg"
        footer={
          <>
            <Button variant="outline" disabled={busy !== null} onClick={() => setConflictPrompt(null)}>
              {t('common.cancel')}
            </Button>
            {conflictPrompt ? (
              <>
                <Button
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void handleUninstall(conflictPrompt.patch, 'skipConflicts')}
                >
                  {t('patches.skipConflicts')}
                </Button>
                <Button
                  variant="destructive"
                  disabled={busy !== null}
                  loading={uninstalling}
                  onClick={() => void handleUninstall(conflictPrompt.patch, 'force')}
                >
                  {t('patches.forceRestore')}
                </Button>
              </>
            ) : null}
          </>
        }
      >
        {conflictPrompt ? (
          <div className="max-h-60 space-y-1.5 overflow-y-auto text-xs">
            {conflictPrompt.conflicts.map((c) => (
              <div key={c.relPath} className="rounded border border-border p-2">
                <div className="font-mono font-medium">{c.relPath}</div>
                <div className="text-muted-foreground">{c.reason}</div>
              </div>
            ))}
          </div>
        ) : null}
      </Dialog>
    </Card>
  );
}
