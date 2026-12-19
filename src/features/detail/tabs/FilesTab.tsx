import { useTranslate } from "@/lib/i18n";
/**
 * 「路径与启动」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。这块的输入框都走
 * `setForm(before => ...)` 的函数式更新：路径选择器是异步弹窗，回来时
 * `form` 可能已经被别的字段改过，用旧闭包值会丢掉那部分改动。
 */

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { PathInput } from '@/components/ui/path-input';
import { initDatabase } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { errorMessage } from '@/features/io/io';
import { ArchivePanel } from '@/features/installation/ArchivePanel';
import { LaunchPresetPanel } from '@/features/launch/LaunchPresetPanel';
import { LaunchProfilePanel } from '@/features/launch/LaunchProfilePanel';
import { patchList } from '@/features/patches/api';
import { snapshotDate, type SaveDetectResult } from '@/features/save-backups/model';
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
  const t = useTranslate();
  const [patchSummary, setPatchSummary] = useState<{ enabled: number; total: number } | null>(null);
  // 「自动探测存档位置」快捷入口：结果只填进表单草稿，与手动输入/选择路径一致，点保存后生效。
  const [detecting, setDetecting] = useState(false);
  const [detectResult, setDetectResult] = useState<SaveDetectResult | null>(null);
  const [detectNotice, setDetectNotice] = useState('');
  const detectAlive = useRef(true);
  const detectRequest = useRef(0);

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

  useEffect(() => {
    detectAlive.current = true;
    return () => { detectAlive.current = false; };
  }, []);

  // 切换游戏后旧的候选目录不再属于当前游戏。
  useEffect(() => {
    detectRequest.current++;
    setDetectResult(null);
    setDetectNotice('');
    setDetecting(false);
  }, [gameId]);

  function detectSavePaths() {
    if (detecting || saving) return;
    const request = ++detectRequest.current;
    setDetecting(true);
    setDetectNotice('');
    setDetectResult(null);
    void initDatabase()
      .then(() => invoke<SaveDetectResult>('save_path_detect', { gameId }))
      .then((result) => {
        if (!detectAlive.current || request !== detectRequest.current) return;
        setDetectResult(result);
        if (result.candidates.length === 0) {
          setDetectNotice(result.engine
            ? t("saveBackup.detectedButFoundNoLikelySave", { count: result.engine })
            : t("saveBackup.noMatchingSavePathInCommon"));
        }
      })
      .catch((cause) => {
        if (detectAlive.current && request === detectRequest.current) setDetectNotice(errorMessage(cause));
      })
      .finally(() => {
        if (detectAlive.current && request === detectRequest.current) setDetecting(false);
      });
  }

  function applyDetectedSavePath(path: string) {
    onFormChange(before => ({ ...before, savePath: path }));
    setDetectResult(null);
    setDetectNotice(t("files.detectedSavePathFilled"));
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>{t("detailHeader.pathsAndLaunch")}</CardTitle>
          <Button
            size="sm"
            variant="outline"
            disabled={!form.installPath.trim()}
            title={!form.installPath.trim() ? t("files.noInstallationPathSet") : undefined}
            onClick={onOpenInstallFolder}
          >{t("files.openInstallationFolder")} </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <fieldset disabled={saving} className="detail-paths min-w-0 space-y-3">
            <Field label={t("files.launchFile")}>
              <PathInput
                label={t("files.executable")}
                kind="file"
                value={form.exePath}
                disabled={saving || choosingLauncher}
                onChange={value => onFormChange(before => ({ ...before, exePath: value }))}
              />
            </Field>
            <Field label={t("files.installationPath")}>
              <PathInput
                label={t("files.installationPath")}
                kind="directory"
                value={form.installPath}
                disabled={saving}
                onChange={value => onFormChange(before => ({ ...before, installPath: value }))}
              />
            </Field>
            {isScriptPath(form.exePath) ? (
              <p className="text-xs leading-relaxed text-muted-foreground">{t("files.koipageTracksGameProcessesStartedBy")} </p>
            ) : null}
            <Field label={t("files.savePath")}>
              <PathInput
                label={t("files.savePath")}
                kind="either"
                value={form.savePath}
                disabled={saving || detecting}
                onChange={value => onFormChange(before => ({ ...before, savePath: value }))}
                actions={<Button type="button" variant="outline" size="sm" disabled={saving || detecting} loading={detecting} onClick={detectSavePaths}>{t("saveBackup.detectSaveLocation")}</Button>}
              />
            </Field>
            {detectNotice ? <p role="status" className="text-xs leading-relaxed text-muted-foreground">{detectNotice}</p> : null}
            {detectResult && detectResult.candidates.length > 0 ? (
              <div className="space-y-2 rounded-md border border-border bg-muted/25 p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{t("saveBackup.foundFolders", { count: detectResult.candidates.length })} {detectResult.engine ? <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">{t("saveBackup.engine")}{detectResult.engine}</span> : null}
                  </span>
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setDetectResult(null)}>{t("common.less")}</Button>
                </div>
                <ul className="space-y-1.5">
                  {detectResult.candidates.map((candidate) => (
                    <li key={candidate.path} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 bg-background/60 px-2.5 py-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="break-all font-medium">{candidate.path}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {candidate.reason} · {t("saveBackup.fileCount", { count: candidate.fileCount })} {candidate.latestModifiedAt ? t("saveBackup.lastModified", { count: snapshotDate(candidate.latestModifiedAt) }) : ''}
                        </p>
                      </div>
                      <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => applyDetectedSavePath(candidate.path)}>{t("saveBackup.useThisPath")}</Button>
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] leading-relaxed text-muted-foreground">{t("files.detectedSavePathFilled")}</p>
              </div>
            ) : null}
            <details data-disclosure className="rounded-lg border border-border">
              <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("files.advancedLaunchSettings")}</summary>
              <div className="space-y-3 border-t border-border p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("files.launchArguments")}>
                    <Input value={form.launchArgs} onChange={event => onFormChange(before => ({ ...before, launchArgs: event.target.value }))} />
                  </Field>
                  <Field label={t("files.workingDirectory")} hint={t("files.defaultsToTheExecutableSFolder")}>
                    <PathInput
                      label={t("files.workingDirectory")}
                      kind="directory"
                      value={form.workdir}
                      disabled={saving}
                      onChange={value => onFormChange(before => ({ ...before, workdir: value }))}
                    />
                  </Field>
                </div>
              </div>
            </details>
          </fieldset>
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
          <p className="text-xs text-muted-foreground">{t("files.saveBoundaryHint")}</p>
          {sectionActions('files', t("files.savePathsAndArguments"))}
          {/* 转区/Magpie/Luna 与启动预设各自有独立的保存按钮与已保存基线，放在主表单 fieldset 之外，避免主表单保存时被连带禁用或误以为一并提交。 */}
          <div className="space-y-4">
            <LaunchProfilePanel gameId={gameId} />
            <LaunchPresetPanel gameId={gameId} exePath={form.exePath} />
          </div>
        </CardContent>
      </Card>
      <ArchivePanel key={gameId} gameId={gameId} />
      {onOpenPatches ? (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
            <span className="text-muted-foreground">
              {patchSummary && patchSummary.total > 0
                ? t("files.patchesEnabledOf", { count: patchSummary.enabled, v1: patchSummary.total })
                : t("files.findTranslationR18AndOfficialPatches")}
            </span>
            <Button size="sm" variant="outline" onClick={onOpenPatches}>{t("files.manageFindPatches")} </Button>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
