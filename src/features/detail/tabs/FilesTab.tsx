/**
 * 「路径与启动」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。这块的输入框都走
 * `setForm(before => ...)` 的函数式更新：路径选择器是异步弹窗，回来时
 * `form` 可能已经被别的字段改过，用旧闭包值会丢掉那部分改动。
 */

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { PathInput } from '@/components/ui/path-input';
import { ArchivePanel } from '@/features/installation/ArchivePanel';
import { LaunchPresetPanel } from '@/features/launch/LaunchPresetPanel';
import { LaunchProfilePanel } from '@/features/launch/LaunchProfilePanel';
import { patchList } from '@/features/patches/api';
import type { DetailSection } from '../detail-edits';
import { isScriptPath } from './form-state';
import type { FormState } from './form-state';

export interface FilesTabProps {
  gameId: number;
  form: FormState;
  onFormChange: (update: (before: FormState) => FormState) => void;
  error: string | null;
  saving: boolean;
  choosingLauncher: boolean;
  onOpenInstallFolder: () => void;
  onOpenPatches?: () => void;
  sectionActions: (section: DetailSection, label: string) => ReactNode;
}

export function FilesTab({
  gameId, form, onFormChange, error, saving, choosingLauncher, onOpenInstallFolder, onOpenPatches, sectionActions,
}: FilesTabProps) {
  const [patchSummary, setPatchSummary] = useState<{ enabled: number; total: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void patchList(gameId)
      .then((list) => {
        if (!alive) return;
        const enabled = list.filter((p) => p.status === 'enabled').length;
        setPatchSummary({ enabled, total: list.length });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [gameId]);
  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>路径与启动</CardTitle>
          <Button size="sm" variant="outline" onClick={onOpenInstallFolder}>打开安装目录</Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            <Field label="启动文件">
              <PathInput
                label="可执行文件"
                kind="file"
                value={form.exePath}
                disabled={saving || choosingLauncher}
                onChange={value => onFormChange(before => ({ ...before, exePath: value }))}
              />
            </Field>
            <Field label="安装路径">
              <PathInput
                label="安装路径"
                kind="directory"
                value={form.installPath}
                disabled={saving}
                onChange={value => onFormChange(before => ({ ...before, installPath: value }))}
              />
            </Field>
            {isScriptPath(form.exePath) ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                当前使用 .bat/.cmd 启动脚本，恋页会跟踪脚本启动的游戏进程。需要转区时，请选择游戏 exe。
              </p>
            ) : null}
            <Field label="存档路径">
              <PathInput
                label="存档路径"
                kind="either"
                value={form.savePath}
                disabled={saving}
                onChange={value => onFormChange(before => ({ ...before, savePath: value }))}
              />
            </Field>
            <details className="rounded-lg border border-border">
              <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">高级启动设置</summary>
              <div className="space-y-3 border-t border-border p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="启动参数">
                    <Input value={form.launchArgs} onChange={event => onFormChange(before => ({ ...before, launchArgs: event.target.value }))} />
                  </Field>
                  <Field label="工作目录" hint="留空时使用可执行文件所在目录">
                    <PathInput
                      label="工作目录"
                      kind="directory"
                      value={form.workdir}
                      disabled={saving}
                      onChange={value => onFormChange(before => ({ ...before, workdir: value }))}
                    />
                  </Field>
                </div>
                <LaunchProfilePanel gameId={gameId} />
                <LaunchPresetPanel gameId={gameId} exePath={form.exePath} />
              </div>
            </details>
          </fieldset>
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
          {sectionActions('files', '保存路径')}
        </CardContent>
      </Card>
      <ArchivePanel key={gameId} gameId={gameId} />
      {onOpenPatches ? (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
            <span className="text-muted-foreground">
              {patchSummary && patchSummary.total > 0
                ? `补丁管理：已启用 ${patchSummary.enabled} 个补丁（共记录 ${patchSummary.total} 个）`
                : '补丁管理：可查找汉化/R18/官方补丁，支持安全备份、差分与一键回滚'}
            </span>
            <Button size="sm" variant="outline" onClick={onOpenPatches}>
              管理 / 查找补丁
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
