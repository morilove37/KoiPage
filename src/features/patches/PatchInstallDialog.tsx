import { useEffect, useMemo, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/features/io/io';
import { launchPresetActivate, launchPresetsGet, launchPresetsSave } from '@/features/launch/preset-api';
import { gameUpdate } from '@/lib/db';
import {
  patchApply,
  patchInspect,
  patchRunInstaller,
  patchStagingDiscard,
} from './api';
import {
  PATCH_CATEGORIES,
  PATCH_CATEGORY_LABELS,
  PATCH_MODE_LABELS,
  formatPatchBytes,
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
  const [inspecting, setInspecting] = useState(false);
  const [applying, setApplying] = useState(false);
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

  const [doneResult, setDoneResult] = useState<{
    message: string;
    newLaunchers: string[];
    launcherBound: boolean;
  } | null>(null);

  useEffect(() => {
    if (!open || !seed || seed.paths.length === 0) return;
    let alive = true;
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

    void patchInspect({ gameId, paths: seed.paths })
      .then((res) => {
        if (!alive) return;
        applyInspectToForm(res, seed);
      })
      .catch((cause) => {
        if (alive) setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive) setInspecting(false);
      });

    return () => {
      alive = false;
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
    if (!seed) return;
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
      setError(errorMessage(cause));
    } finally {
      setInspecting(false);
    }
  }

  async function handleClose() {
    if (inspect?.stagingId && !doneResult) {
      void patchStagingDiscard(inspect.stagingId).catch(() => {});
    }
    onClose();
  }

  async function pickDeltaTarget(patchRelPath: string) {
    const picked = await openDialog({
      title: '选择游戏目录中的目标原文件',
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
      setError('差分目标文件必须位于当前游戏安装目录内');
    }
  }

  async function handleInstall() {
    if (!inspect || inspect.status !== 'ok') return;
    if (!name.trim()) {
      setError('请填写补丁名称');
      return;
    }
    setApplying(true);
    setError(null);
    try {
      if (mode === 'installer') {
        if (!inspect.installerExe) {
          setError('未识别到可执行的补丁安装程序');
          setApplying(false);
          return;
        }
        const res: PatchInstallerRunResult = await patchRunInstaller({
          gameId,
          stagingId: inspect.stagingId,
          installerPath: inspect.installerExe,
          name: name.trim(),
          category,
          version: version.trim() || null,
          source: seed?.source ?? 'local',
          sourceUrl: seed?.sourceUrl ?? null,
          notes: notes.trim() || null,
          useLocaleEmulator,
        });
        setDoneResult({
          message: res.message ?? '补丁安装程序运行结束',
          newLaunchers: res.newLaunchers,
          launcherBound: false,
        });
        onInstalled(false);
      } else {
        const deltaMappings =
          mode === 'delta'
            ? inspect.deltaCandidates.map((d) => ({
                patchRelPath: d.patchRelPath,
                targetRelPath: (deltaTargets[d.patchRelPath] ?? '').trim(),
              }))
            : [];
        if (mode === 'delta' && deltaMappings.some((m) => !m.targetRelPath)) {
          setError('请为所有差分补丁指定游戏目录中的目标原文件');
          setApplying(false);
          return;
        }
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
          message: `安装完成：新增 ${res.patch.addedCount} 个文件，覆盖 ${res.patch.overwrittenCount} 个文件（已自动备份原文件）。`,
          newLaunchers: res.newLaunchers,
          launcherBound: false,
        });
        onInstalled(false);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setApplying(false);
    }
  }

  async function setAsDefaultLauncher(exePath: string) {
    try {
      await gameUpdate(gameId, { exePath });
      setDoneResult((prev) => (prev ? { ...prev, launcherBound: true } : prev));
      onInstalled(true);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function addAsPreset(exePath: string) {
    try {
      const current = await launchPresetsGet(gameId);
      const presetName = name.trim() || '汉化版启动';
      const next = {
        ...current,
        presets: [
          ...current.presets,
          { name: presetName, exePath, launchArgs: '', workdir: '' },
        ],
      };
      await launchPresetsSave(gameId, next);
      await launchPresetActivate(gameId, next.presets.length - 1);
      setDoneResult((prev) => (prev ? { ...prev, launcherBound: true } : prev));
      onInstalled(true);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  const overwrittenCount = useMemo(
    () =>
      inspect?.plannedFiles.filter(
        (f) => selectedRelPaths.has(f.relPath) && f.action === 'overwritten',
      ).length ?? 0,
    [inspect, selectedRelPaths],
  );
  const addedCount = useMemo(
    () =>
      inspect?.plannedFiles.filter(
        (f) => selectedRelPaths.has(f.relPath) && f.action === 'added',
      ).length ?? 0,
    [inspect, selectedRelPaths],
  );

  return (
    <Dialog
      open={open}
      onClose={() => void handleClose()}
      title="补丁安装向导"
      description={
        doneResult
          ? '补丁应用完成，可继续设置启动入口或关闭窗口。'
          : '先预览文件变更与说明，恋页会自动备份将被覆盖的原文件。'
      }
      className="max-w-2xl"
      footer={
        doneResult ? (
          <Button type="button" onClick={onClose}>
            完成
          </Button>
        ) : (
          <>
            <Button type="button" variant="outline" onClick={() => void handleClose()} disabled={applying}>
              取消
            </Button>
            {inspect?.status === 'ok' ? (
              <Button
                type="button"
                onClick={() => void handleInstall()}
                loading={applying}
                disabled={inspecting}
              >
                {mode === 'installer' ? '运行安装程序并追踪改动' : '确认备份并安装'}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {inspecting && !inspect ? (
        <div className="py-8 text-center text-sm text-muted-foreground">正在解包并分析补丁内容…</div>
      ) : null}

      {doneResult ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm">
            {doneResult.message}
          </div>
          {doneResult.newLaunchers.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="text-xs font-semibold">检测到补丁新增可执行文件</div>
              <p className="text-xs text-muted-foreground">
                如果是汉化启动程序，可直接设为默认启动文件，或作为独立启动预设保存：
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
                        设为默认启动
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={doneResult.launcherBound}
                        onClick={() => void addAsPreset(exe)}
                      >
                        存为启动预设
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
              {doneResult.launcherBound ? (
                <p className="text-xs text-primary">已更新游戏启动配置。</p>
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
              ? '解压密码不正确，请重新输入密码：'
              : '该补丁压缩包已加密，请输入解压密码：'}
          </p>
          <div className="flex gap-2">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入解压密码"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void reinspect({ pw: password });
              }}
            />
            <Button
              type="button"
              onClick={() => void reinspect({ pw: password })}
              loading={inspecting}
            >
              解锁并预览
            </Button>
          </div>
        </div>
      ) : null}

      {!doneResult && inspect && inspect.status === 'failed' ? (
        <p role="alert" className="text-sm text-destructive">
          {inspect.message ?? '补丁解析失败'}
        </p>
      ) : null}

      {!doneResult && inspect && inspect.status === 'ok' ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="补丁名称">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="分类">
                <Select
                  aria-label="补丁分类"
                  value={category}
                  onValueChange={(v) => setCategory(v as PatchCategory)}
                  options={PATCH_CATEGORIES.map((c) => ({
                    value: c,
                    label: PATCH_CATEGORY_LABELS[c],
                  }))}
                />
              </Field>
              <Field label="版本（可选）">
                <Input
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  placeholder="如 v1.2"
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
            <Badge variant="secondary">{PATCH_MODE_LABELS[mode]}</Badge>
            <span className="text-muted-foreground">
              共 {inspect.plannedFiles.length} 个文件（{formatPatchBytes(inspect.totalBytes)}）
            </span>
            {inspect.subroots.length > 0 ? (
              <label className="ml-auto flex items-center gap-1.5">
                <span>版本分支：</span>
                <select
                  aria-label="版本子目录"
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
                <span>剥离顶层包装目录</span>
              </label>
            )}
          </div>

          {inspect.conflicts.length > 0 ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              注意：本次安装将覆盖已安装补丁（{inspect.conflicts.join('、')}）的部分文件。
            </div>
          ) : null}

          {inspect.readmes.length > 0 ? (
            <div className="rounded-lg border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5 text-xs">
                <span className="font-medium">内嵌说明文档</span>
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
              <div className="font-medium">检测到独立补丁安装程序</div>
              <div className="truncate font-mono text-muted-foreground" title={inspect.installerExe}>
                {inspect.installerExe}
              </div>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={useLocaleEmulator}
                  onChange={(e) => setUseLocaleEmulator(e.target.checked)}
                />
                <span>使用内置 Locale Emulator（日区转区）启动安装程序（推荐 32 位日文安装包）</span>
              </label>
              <p className="text-muted-foreground">
                恋页会在安装程序运行前后自动对比游戏目录文件，记录新增与改动清单。
              </p>
            </div>
          ) : null}

          {mode === 'delta' ? (
            <div className="space-y-2">
              <div className="text-xs font-semibold">差分补丁与目标原文件映射</div>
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
                      <span className="text-muted-foreground">应用到：</span>
                      <Input
                        value={deltaTargets[d.patchRelPath] ?? ''}
                        onChange={(e) =>
                          setDeltaTargets((prev) => ({
                            ...prev,
                            [d.patchRelPath]: e.target.value,
                          }))
                        }
                        placeholder="游戏目录相对路径（如 data.xp3）"
                        className="h-7 flex-1 font-mono text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7"
                        onClick={() => void pickDeltaTarget(d.patchRelPath)}
                      >
                        浏览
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
                  变更预览（新增 {addedCount} · 覆盖 {overwrittenCount}）
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() =>
                      setSelectedRelPaths(new Set(inspect.plannedFiles.map((f) => f.relPath)))
                    }
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    className="text-muted-foreground hover:underline"
                    onClick={() => setSelectedRelPaths(new Set())}
                  >
                    清空
                  </button>
                </div>
              </div>
              <div className="max-h-44 overflow-y-auto rounded-md border border-border divide-y divide-border text-xs">
                {inspect.plannedFiles.slice(0, 300).map((f) => {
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
                        {f.action === 'overwritten' ? '覆盖' : '新增'}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate font-mono" title={f.relPath}>
                        {f.relPath}
                      </span>
                      {f.conflictPatchName ? (
                        <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">
                          冲突: {f.conflictPatchName}
                        </span>
                      ) : null}
                      <span className="shrink-0 text-muted-foreground">
                        {formatPatchBytes(f.size)}
                      </span>
                    </label>
                  );
                })}
                {inspect.plannedFiles.length > 300 ? (
                  <div className="px-2.5 py-1.5 text-center text-muted-foreground">
                    仅展示前 300 项，其余 {inspect.plannedFiles.length - 300} 项将一并应用
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {mode !== 'installer' ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={keepToggleCopy}
                onChange={(e) => setKeepToggleCopy(e.target.checked)}
              />
              <span>保留补丁文件副本，支持日后一键「停用 / 重新启用」（会额外占用约 {formatPatchBytes(inspect.totalBytes)} 空间）</span>
            </label>
          ) : null}

          <Field label="备注（可选）">
            <Input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="记录汉化组、适用版本或注意事项"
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
