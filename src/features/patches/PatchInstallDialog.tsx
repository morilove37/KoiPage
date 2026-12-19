import { useEffect, useMemo, useRef, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { launchPresetActivate, launchPresetsGet, launchPresetsSave } from '@/features/launch/preset-api';
import { gameUpdate } from '@/lib/db';
import { useTranslate } from '@/lib/i18n';
import {
  patchApply,
  patchInspect,
  patchRunInstaller,
  patchStagingDiscard,
} from './api';
import {
  filterPatchFiles,
  PATCH_PREVIEW_LIMIT,
  PATCH_CATEGORIES,
  patchCategoryLabel,
  patchInstallBlocker,
  patchModeLabel,
  formatPatchBytes,
  summarizePatchSelection,
} from './model';
import type {
  PatchApplyResult,
  PatchCategory,
  PatchInspectResult,
  PatchInstallerRunResult,
  PatchInstallMode,
} from './types';

export interface PatchInstallSeed {
  paths: string[];
  suggestedTitle?: string;
  source?: string;
  sourceUrl?: string;
}

export interface PatchInstallDialogProps {
  open: boolean;
  gameId: number;
  installPath: string;
  seed: PatchInstallSeed | null;
  onClose: () => void;
  onInstalled: (launcherUpdated: boolean) => void;
}

export function PatchInstallDialog({
  open,
  gameId,
  installPath,
  seed,
  onClose,
  onInstalled,
}: PatchInstallDialogProps) {
  const t = useTranslate();
  const [inspecting, setInspecting] = useState(false);
  const [applying, setApplying] = useState(false);
  // 应用/安装程序运行期间即使对话框被外力卸载，也绝不能把正在使用的暂存目录当垃圾清掉。
  // 后端有超时清理兜底，这里仅在「未提交且非应用进行中」时主动丢弃。
  const applyingRef = useRef(false);
  // 首次解析/重新解析的并发保护：切换版本分支、勾选解压顶层目录、输入密码可能连发，
  // 只有最后一次请求的结果可以落到表单上（否则旧结果会把模式/勾选覆盖回去）。
  const inspectRequest = useRef(0);
  const [inspect, setInspect] = useState<PatchInspectResult | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [category, setCategory] = useState<PatchCategory>('translation');
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [mode, setMode] = useState<PatchInstallMode>('overlay');
  const [selectedSubroot, setSelectedSubroot] = useState<string | null>(null);
  const [stripRoot, setStripRoot] = useState(false);
  const [selectedRelPaths, setSelectedRelPaths] = useState<Set<string>>(new Set());
  const [deltaTargets, setDeltaTargets] = useState<Record<string, string>>({});
  const [keepToggleCopy, setKeepToggleCopy] = useState(false);
  const [useLocaleEmulator, setUseLocaleEmulator] = useState(true);
  const [activeReadmeIdx, setActiveReadmeIdx] = useState(0);
  const [fileQuery, setFileQuery] = useState('');

  const [doneResult, setDoneResult] = useState<{
    message: string;
    newLaunchers: string[];
    launcherBound: boolean;
  } | null>(null);

  useEffect(() => {
    if (!open || !seed || seed.paths.length === 0) return;
    let alive = true;
    const request = ++inspectRequest.current;
    applyingRef.current = false;
    setApplying(false);
    setInspecting(true);
    setError(null);
    setInspect(null);
    setDoneResult(null);
    setPassword('');
    setName(seed.suggestedTitle ?? '');
    setVersion('');
    setNotes('');
    setKeepToggleCopy(false);
    setUseLocaleEmulator(true);
    setActiveReadmeIdx(0);
    setFileQuery('');

    void patchInspect({ gameId, paths: seed.paths })
      .then((res) => {
        if (!alive || request !== inspectRequest.current) return;
        applyInspectToForm(res, seed);
      })
      .catch((cause) => {
        if (alive && request === inspectRequest.current) setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive && request === inspectRequest.current) setInspecting(false);
      });

    return () => {
      alive = false;
      // 让本次种子已发出的解析请求全部作废。
      inspectRequest.current += 1;
    };
  }, [open, gameId, seed]);

  function applyInspectToForm(res: PatchInspectResult, currentSeed: PatchInstallSeed | null) {
    setInspect(res);
    setName((prev) => prev || currentSeed?.suggestedTitle || res.suggestedName);
    setCategory(res.suggestedCategory);
    setMode(res.detectedMode);
    setSelectedSubroot(res.selectedSubroot);
    setStripRoot(res.stripRootApplied);
    setSelectedRelPaths(new Set(res.plannedFiles.map((f) => f.relPath)));
    const map: Record<string, string> = {};
    for (const d of res.deltaCandidates) {
      map[d.patchRelPath] = d.suggestedTargetRelPath ?? '';
    }
    setDeltaTargets(map);
  }

  async function reinspect(opts: {
    pw?: string;
    subroot?: string | null;
    strip?: boolean;
  }) {
    if (!seed || applying) return;
    const request = ++inspectRequest.current;
    setInspecting(true);
    setError(null);
    try {
      const res = await patchInspect({
        gameId,
        paths: seed.paths,
        password: opts.pw ?? (password.trim() || null),
        stagingId: inspect?.stagingId || null,
        subroot: opts.subroot !== undefined ? opts.subroot : selectedSubroot,
        stripRoot: opts.strip !== undefined ? opts.strip : stripRoot,
      });
      if (request !== inspectRequest.current) return;
      setInspect(res);
      if (res.status === 'ok') {
        if (!name) setName(seed.suggestedTitle || res.suggestedName);
        setMode(res.detectedMode);
        setSelectedSubroot(res.selectedSubroot);
        setStripRoot(res.stripRootApplied);
        setSelectedRelPaths(new Set(res.plannedFiles.map((f) => f.relPath)));
        const map: Record<string, string> = {};
        for (const d of res.deltaCandidates) {
          map[d.patchRelPath] = d.suggestedTargetRelPath ?? '';
        }
        setDeltaTargets(map);
      }
    } catch (cause) {
      if (request === inspectRequest.current) setError(errorMessage(cause));
    } finally {
      if (request === inspectRequest.current) setInspecting(false);
    }
  }

  async function handleClose() {
    // 应用补丁 / 运行安装程序期间，Esc、点遮罩或右上角关闭都不能销毁 staging，
    // 否则后端正在读取的解包目录会被删掉，留下半套文件。
    if (applying || applyingRef.current) return;
    if (inspect?.stagingId && !doneResult) {
      void patchStagingDiscard(inspect.stagingId).catch(() => {});
    }
    // 丢弃旧种子的解析结果：种子关闭后任何在途解析都不能再写回。
    inspectRequest.current += 1;
    onClose();
  }

  async function pickDeltaTarget(patchRelPath: string) {
    const picked = await openDialog({
      title: t('patches.pickDeltaTargetTitle'),
      multiple: false,
      directory: false,
      defaultPath: installPath,
    });
    if (typeof picked !== 'string') return;
    const normInstall = installPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const normPicked = picked.replace(/\\/g, '/');
    if (normPicked.toLowerCase().startsWith(`${normInstall.toLowerCase()}/`)) {
      const rel = normPicked.slice(normInstall.length + 1);
      setDeltaTargets((prev) => ({ ...prev, [patchRelPath]: rel }));
    } else {
      setError(t('patches.deltaTargetOutsideGame'));
    }
  }

  async function handleInstall() {
    if (!inspect || inspect.status !== 'ok' || applying) return;
    const blocker = patchInstallBlocker({
      mode,
      totalFiles: inspect.plannedFiles.length,
      selectedFiles: selectedRelPaths.size,
      name,
    });
    if (blocker === 'name') {
      setError(t('patches.enterPatchName'));
      return;
    }
    if (blocker === 'emptySelection') {
      setError(t('patches.selectAtLeastOneFile'));
      return;
    }
    if (mode === 'installer' && !inspect.installerExe) {
      setError(t('patches.installerMissing'));
      return;
    }
    const deltaMappings =
      mode === 'delta'
        ? inspect.deltaCandidates.map((d) => ({
            patchRelPath: d.patchRelPath,
            targetRelPath: (deltaTargets[d.patchRelPath] ?? '').trim(),
          }))
        : [];
    if (mode === 'delta' && deltaMappings.some((m) => !m.targetRelPath)) {
      setError(t('patches.enterDeltaTargets'));
      return;
    }
    if (inspecting) return;
    applyingRef.current = true;
    setApplying(true);
    setError(null);
    try {
      if (mode === 'installer') {
        const res: PatchInstallerRunResult = await patchRunInstaller({
          gameId,
          stagingId: inspect.stagingId,
          installerPath: inspect.installerExe!,
          name: name.trim(),
          category,
          version: version.trim() || null,
          source: seed?.source ?? 'local',
          sourceUrl: seed?.sourceUrl ?? null,
          notes: notes.trim() || null,
          useLocaleEmulator,
        });
        setDoneResult({
          message: res.message ?? t('patches.installerFinished'),
          newLaunchers: res.newLaunchers,
          launcherBound: false,
        });
        onInstalled(false);
      } else {
        const res: PatchApplyResult = await patchApply({
          gameId,
          stagingId: inspect.stagingId,
          name: name.trim(),
          category,
          version: version.trim() || null,
          source: seed?.source ?? 'local',
          sourceUrl: seed?.sourceUrl ?? null,
          notes: notes.trim() || null,
          mode,
          subroot: selectedSubroot,
          stripRoot,
          selectedRelPaths: Array.from(selectedRelPaths),
          deltaMappings,
          keepToggleCopy,
        });
        setDoneResult({
          message: t('patches.installSuccess', {
            added: res.patch.addedCount,
            overwritten: res.patch.overwrittenCount,
          }),
          newLaunchers: res.newLaunchers,
          launcherBound: false,
        });
        onInstalled(false);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  }

  async function setAsDefaultLauncher(exePath: string) {
    try {
      await gameUpdate(gameId, { exePath });
      setDoneResult((prev) => (prev ? { ...prev, launcherBound: true } : prev));
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: gameId }));
      onInstalled(true);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function addAsPreset(exePath: string) {
    try {
      const current = await launchPresetsGet(gameId);
      const presetName = name.trim() || t('patches.presetDefaultName');
      const next = {
        ...current,
        presets: [
          ...current.presets,
          { name: presetName, exePath, launchArgs: '', workdir: '' },
        ],
      };
      const saved = await launchPresetsSave(gameId, next);
      await launchPresetActivate(gameId, saved.presets.length - 1);
      // LaunchPresetPanel 监听此事件重新读取启动配置，否则详情页仍显示旧预设。
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: gameId }));
      setDoneResult((prev) => (prev ? { ...prev, launcherBound: true } : prev));
      onInstalled(true);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  const selection = useMemo(
    () => summarizePatchSelection(inspect?.plannedFiles ?? [], selectedRelPaths),
    [inspect, selectedRelPaths],
  );
  const overwrittenCount = selection.overwritten;
  const addedCount = selection.added;
  // 搜索针对完整清单；未搜索时也最多渲染 PATCH_PREVIEW_LIMIT 行，但计数与提示始终来自全量勾选状态。
  const matchedFiles = useMemo(
    () => filterPatchFiles(inspect?.plannedFiles ?? [], fileQuery),
    [inspect, fileQuery],
  );
  const visibleFiles = matchedFiles.slice(0, PATCH_PREVIEW_LIMIT);
  const overlayBlocked = Boolean(inspect) && selection.selected === 0;

  return (
    <Dialog
      open={open}
      onClose={() => void handleClose()}
      title={t('patches.wizardTitle')}
      description={
        doneResult
          ? t('patches.wizardDoneDescription')
          : t('patches.wizardDescription')
      }
      className="max-w-2xl" workspaceSize="large"
      footer={
        doneResult ? (
          <Button type="button" onClick={onClose}>
            {t('patches.done')}
          </Button>
        ) : (
          <>
            <Button type="button" variant="outline" onClick={() => void handleClose()} disabled={applying}>
              {t('common.cancel')}
            </Button>
            {inspect?.status === 'ok' ? (
              <Button
                type="button"
                onClick={() => void handleInstall()}
                loading={applying}
                disabled={inspecting || (mode === 'overlay' && overlayBlocked)}
              >
                {mode === 'installer' ? t('patches.runInstaller') : t('patches.installAndBackup')}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {inspecting && !inspect ? (
        <div className="py-8 text-center text-sm text-muted-foreground">{t('patches.inspecting')}</div>
      ) : null}

      {doneResult ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm">
            {doneResult.message}
          </div>
          {doneResult.newLaunchers.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="text-xs font-semibold">{t('patches.newLaunchersFound')}</div>
              <p className="text-xs text-muted-foreground">
                {t('patches.newLaunchersHint')}
              </p>
              <div className="space-y-2">
                {doneResult.newLaunchers.map((exe) => (
                  <div
                    key={exe}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono" title={exe}>
                      {exe}
                    </span>
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={doneResult.launcherBound}
                        onClick={() => void setAsDefaultLauncher(exe)}
                      >
                        {t('patches.setAsDefaultLauncher')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={doneResult.launcherBound}
                        onClick={() => void addAsPreset(exe)}
                      >
                        {t('patches.saveAsPreset')}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
              {doneResult.launcherBound ? (
                <p className="text-xs text-primary">{t('patches.launcherUpdated')}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {!doneResult &&
      inspect &&
      (inspect.status === 'passwordRequired' || inspect.status === 'wrongPassword') ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {inspect.status === 'wrongPassword'
              ? t('patches.wrongPassword')
              : t('patches.passwordRequired')}
          </p>
          <div className="flex gap-2">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('patches.passwordPlaceholder')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void reinspect({ pw: password });
              }}
            />
            <Button
              type="button"
              onClick={() => void reinspect({ pw: password })}
              loading={inspecting}
            >
              {t('patches.unlockAndPreview')}
            </Button>
          </div>
        </div>
      ) : null}

      {!doneResult && inspect && inspect.status === 'failed' ? (
        <p role="alert" className="text-sm text-destructive">
          {inspect.message ?? t('patches.parseFailed')}
        </p>
      ) : null}

      {!doneResult && inspect && inspect.status === 'ok' ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('patches.patchName')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t('patches.category')}>
                <Select
                  aria-label={t('patches.patchCategory')}
                  value={category}
                  onValueChange={(v) => setCategory(v as PatchCategory)}
                  options={PATCH_CATEGORIES.map((c) => ({
                    value: c,
                    label: patchCategoryLabel(c),
                  }))}
                />
              </Field>
              <Field label={t('patches.versionOptional')}>
                <Input
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder={t('patches.versionPlaceholder')}
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
            <Badge variant="secondary">{patchModeLabel(mode)}</Badge>
            <span className="text-muted-foreground">
              {t('patches.totalFilesSummary', {
                count: inspect.plannedFiles.length,
                size: formatPatchBytes(inspect.totalBytes),
              })}
            </span>
            {inspect.subroots.length > 0 ? (
              <label className="ml-auto flex items-center gap-1.5">
                <span>{t('patches.versionBranch')}</span>
                <select
                  aria-label={t('patches.versionSubfolder')}
                  className="h-7 rounded border border-border bg-background px-2 text-xs"
                  value={selectedSubroot ?? ''}
                  onChange={(e) => void reinspect({ subroot: e.target.value })}
                >
                  {inspect.subroots.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="ml-auto flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={stripRoot}
                  onChange={(e) => void reinspect({ strip: e.target.checked })}
                />
                <span>{t('patches.stripRoot')}</span>
              </label>
            )}
          </div>

          {inspect.conflicts.length > 0 ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              {t('patches.conflictWarning', { names: inspect.conflicts.join(t('patches.listSeparator')) })}
            </div>
          ) : null}

          {inspect.readmes.length > 0 ? (
            <div className="rounded-lg border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5 text-xs">
                <span className="font-medium">{t('patches.embeddedReadmes')}</span>
                <div className="flex gap-1">
                  {inspect.readmes.map((r, idx) => (
                    <Button
                      key={r.relPath}
                      type="button"
                      size="sm"
                      variant={idx === activeReadmeIdx ? 'secondary' : 'ghost'}
                      className="h-6 px-2 text-[11px]"
                      onClick={() => setActiveReadmeIdx(idx)}
                    >
                      {r.relPath.split('/').pop()} ({r.encoding})
                    </Button>
                  ))}
                </div>
              </div>
              <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words p-3 font-sans text-xs leading-relaxed text-muted-foreground">
                {inspect.readmes[activeReadmeIdx]?.content}
              </pre>
            </div>
          ) : null}

          {mode === 'installer' && inspect.installerExe ? (
            <div className="space-y-3 rounded-lg border border-border p-3 text-xs">
              <div className="font-medium">{t('patches.installerDetected')}</div>
              <div className="truncate font-mono text-muted-foreground" title={inspect.installerExe}>
                {inspect.installerExe}
              </div>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={useLocaleEmulator}
                  onChange={(e) => setUseLocaleEmulator(e.target.checked)}
                />
                <span>{t('patches.useLocaleEmulator')}</span>
              </label>
              <p className="text-muted-foreground">
                {t('patches.installerTrackNote')}
              </p>
            </div>
          ) : null}

          {mode === 'delta' ? (
            <div className="space-y-2">
              <div className="text-xs font-semibold">{t('patches.deltaMappingTitle')}</div>
              {inspect.deltaCandidates.map((d) => (
                <div
                  key={d.patchRelPath}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-mono font-medium">
                      {d.patchRelPath}{' '}
                      <Badge variant="outline" className="ml-1 text-[10px] uppercase">
                        {d.format}
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <span className="text-muted-foreground">{t('patches.applyTo')}</span>
                      <Input
                        value={deltaTargets[d.patchRelPath] ?? ''}
                        onChange={(e) =>
                          setDeltaTargets((prev) => ({
                            ...prev,
                            [d.patchRelPath]: e.target.value,
                          }))
                        }
                        placeholder={t('patches.deltaTargetPlaceholder')}
                        className="h-7 flex-1 font-mono text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7"
                        onClick={() => void pickDeltaTarget(d.patchRelPath)}
                      >
                        {t('patches.browse')}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {mode === 'overlay' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">
                  {t('patches.previewTitle', { added: addedCount, overwritten: overwrittenCount })}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() =>
                      setSelectedRelPaths(new Set(inspect.plannedFiles.map((f) => f.relPath)))
                    }
                  >
                    {t('patches.selectAll')}
                  </button>
                  <button
                    type="button"
                    className="text-muted-foreground hover:underline"
                    onClick={() => setSelectedRelPaths(new Set())}
                  >
                    {t('patches.clearSelection')}
                  </button>
                </div>
              </div>
              <Input
                aria-label={t('patches.searchFilesLabel')}
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
                placeholder={t('patches.searchFilesPlaceholder')}
                className="h-8 text-xs"
              />
              <div className="max-h-44 overflow-y-auto rounded-md border border-border divide-y divide-border text-xs">
                {visibleFiles.length === 0 ? (
                  <div className="px-2.5 py-3 text-center text-muted-foreground">
                    {t('patches.noMatchingFiles')}
                  </div>
                ) : null}
                {visibleFiles.map((f) => {
                  const checked = selectedRelPaths.has(f.relPath);
                  return (
                    <label
                      key={f.relPath}
                      className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 hover:bg-muted/30"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedRelPaths((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(f.relPath);
                            else next.delete(f.relPath);
                            return next;
                          })
                        }
                      />
                      <Badge
                        variant={f.action === 'overwritten' ? 'secondary' : 'outline'}
                        className="shrink-0 text-[10px]"
                      >
                        {f.action === 'overwritten' ? t('patches.actionOverwritten') : t('patches.actionAdded')}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate font-mono" title={f.relPath}>
                        {f.relPath}
                      </span>
                      {f.conflictPatchName ? (
                        <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">
                          {t('patches.conflictPrefix', { name: f.conflictPatchName })}
                        </span>
                      ) : null}
                      <span className="shrink-0 text-muted-foreground">
                        {formatPatchBytes(f.size)}
                      </span>
                    </label>
                  );
                })}
              </div>
              {matchedFiles.length > PATCH_PREVIEW_LIMIT ? (
                <p className="text-[11px] text-muted-foreground">
                  {t('patches.previewTruncated', {
                    shown: PATCH_PREVIEW_LIMIT,
                    matched: matchedFiles.length,
                    total: inspect.plannedFiles.length,
                  })}
                </p>
              ) : null}
              {inspect.plannedFiles.length > 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  {selection.allSelected
                    ? t('patches.previewAllSelected')
                    : t('patches.previewNotAllSelected')}
                </p>
              ) : null}
              {overlayBlocked ? (
                <p className="text-[11px] text-destructive">{t('patches.noFilesSelectedHint')}</p>
              ) : null}
            </div>
          ) : null}

          {mode !== 'installer' ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={keepToggleCopy}
                onChange={(e) => setKeepToggleCopy(e.target.checked)}
              />
              <span>{t('patches.keepToggleCopy', { size: formatPatchBytes(inspect.totalBytes) })}</span>
            </label>
          ) : null}

          <Field label={t('patches.notesOptional')}>
            <Input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('patches.notesPlaceholder')}
            />
          </Field>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
