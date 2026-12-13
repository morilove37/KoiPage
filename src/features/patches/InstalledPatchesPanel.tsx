import { formatDateTime } from "../../lib/date-format.ts";
import { useEffect, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { errorMessage } from '@/features/io/io';
import {
  patchFilesList,
  patchToggle,
  patchUninstall,
} from './api';
import {
  formatPatchBytes,
  PATCH_CATEGORY_LABELS,
  PATCH_MODE_LABELS,
  PATCH_SOURCE_LABELS,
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
  onStartInstall: (seed: PatchInstallSeed) => void;
  onRefresh: () => void;
}

export function InstalledPatchesPanel({
  patches,
  loading,
  error,
  onStartInstall,
  onRefresh,
}: InstalledPatchesPanelProps) {
  const [dragging, setDragging] = useState(false);
  const [expandedPatchId, setExpandedPatchId] = useState<string | null>(null);
  const [patchFiles, setPatchFiles] = useState<Record<string, PatchFileRecord[]>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [conflictPrompt, setConflictPrompt] = useState<{
    patch: InstalledPatch;
    conflicts: PatchConflictDetail[];
  } | null>(null);

  useEffect(() => {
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
  }, [onStartInstall]);

  async function pickFiles() {
    const picked = await openDialog({
      title: '选择补丁压缩包或文件',
      multiple: true,
      directory: false,
    });
    if (Array.isArray(picked) && picked.length > 0) {
      onStartInstall({ paths: picked, source: 'local' });
    } else if (typeof picked === 'string') {
      onStartInstall({ paths: [picked], source: 'local' });
    }
  }

  async function pickFolder() {
    const picked = await openDialog({
      title: '选择已解压的补丁文件夹',
      multiple: false,
      directory: true,
    });
    if (typeof picked === 'string') {
      onStartInstall({ paths: [picked], source: 'local' });
    }
  }

  async function toggleFilesDrawer(patchId: string) {
    if (expandedPatchId === patchId) {
      setExpandedPatchId(null);
      return;
    }
    setExpandedPatchId(patchId);
    if (!patchFiles[patchId]) {
      try {
        const files = await patchFilesList(patchId);
        setPatchFiles((prev) => ({ ...prev, [patchId]: files }));
      } catch (cause) {
        setActionError(errorMessage(cause));
      }
    }
  }

  async function handleToggle(patch: InstalledPatch) {
    setBusyId(patch.id);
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
      setBusyId(null);
    }
  }

  async function handleUninstall(patch: InstalledPatch, strategy: UninstallStrategy = 'abortOnConflict') {
    setBusyId(patch.id);
    setActionError(null);
    try {
      const res = await patchUninstall({ patchId: patch.id, strategy });
      if (!res.removed && res.conflicts.length > 0) {
        setConflictPrompt({ patch, conflicts: res.conflicts });
      } else {
        setConflictPrompt(null);
        onRefresh();
      }
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>已安装补丁与本地安装</CardTitle>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => void pickFiles()}>
            选择压缩包 / 文件
          </Button>
          <Button size="sm" variant="outline" onClick={() => void pickFolder()}>
            选择补丁文件夹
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
          支持将 <span className="font-medium text-foreground">.zip / .7z / .rar</span> 补丁包、
          <span className="font-medium text-foreground">补丁文件夹</span>、
          <span className="font-medium text-foreground">.xdelta / .ips / .bps</span> 差分补丁或
          <span className="font-medium text-foreground">独立安装 .exe</span> 直接拖入窗口安装；原压缩包不会被删除。
        </div>

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            加载补丁记录失败：{error}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-xs text-destructive">
            {actionError}
          </p>
        ) : null}

        {loading ? (
          <p className="text-xs text-muted-foreground">正在加载已安装补丁…</p>
        ) : patches.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            当前游戏尚未安装记录在案的补丁。你可以从上方拖入本地补丁包，或在下方查找可用补丁。
          </p>
        ) : (
          <div className="space-y-2.5">
            {patches.map((patch) => {
              const busy = busyId === patch.id;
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
                          {PATCH_CATEGORY_LABELS[patch.category]}
                        </Badge>
                        <Badge variant="outline">
                          {PATCH_MODE_LABELS[patch.installMode]}
                        </Badge>
                        {patch.status === 'disabled' ? (
                          <Badge variant="status">已停用</Badge>
                        ) : (
                          <Badge variant="default">已启用</Badge>
                        )}
                        {patch.version ? (
                          <span className="text-muted-foreground">{patch.version}</span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                        <span>来源：{PATCH_SOURCE_LABELS[patch.source] ?? patch.source}</span>
                        <span>
                          变更：新增 {patch.addedCount} · 覆盖 {patch.overwrittenCount}
                        </span>
                        {patch.backupBytes > 0 ? (
                          <span>备份占用：{formatPatchBytes(patch.backupBytes)}</span>
                        ) : null}
                        <span>安装于 {formatDateTime(new Date(patch.installedAt))}</span>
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
                        {isExpanded ? '收起清单' : '变更清单'}
                      </Button>
                      {patch.keepToggleCopy ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          loading={busy}
                          onClick={() => void handleToggle(patch)}
                        >
                          {patch.status === 'enabled' ? '停用' : '重新启用'}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        disabled={busy}
                        loading={busy}
                        onClick={() => void handleUninstall(patch)}
                      >
                        卸载回滚
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="mt-3 max-h-44 overflow-y-auto rounded border border-border bg-muted/20 divide-y divide-border">
                      {!files ? (
                        <div className="p-2 text-muted-foreground">正在读取文件清单…</div>
                      ) : files.length === 0 ? (
                        <div className="p-2 text-muted-foreground">无记录文件</div>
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
                              {f.action === 'overwritten' ? '覆盖原文件' : '新增'} ·{' '}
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

      <Dialog
        open={conflictPrompt !== null}
        onClose={() => setConflictPrompt(null)}
        title="卸载补丁存在冲突"
        description="检测到部分文件已被更新的补丁覆盖或在外部被手动修改。"
        className="max-w-lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setConflictPrompt(null)}>
              取消
            </Button>
            {conflictPrompt ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => void handleUninstall(conflictPrompt.patch, 'skipConflicts')}
                >
                  跳过冲突文件仅卸载其余部分
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => void handleUninstall(conflictPrompt.patch, 'force')}
                >
                  强制恢复原版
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
