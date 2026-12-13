import { useTranslate } from "@/lib/i18n";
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
  const t = useTranslate();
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
                disabled={saving}
                onChange={value => onFormChange(before => ({ ...before, savePath: value }))}
              />
            </Field>
            <details className="rounded-lg border border-border">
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
                <LaunchProfilePanel gameId={gameId} />
                <LaunchPresetPanel gameId={gameId} exePath={form.exePath} />
              </div>
            </details>
          </fieldset>
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
          {sectionActions('files', t("files.savePaths"))}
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
