import { ToastNotice } from "@/components/Toast";
import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { openPath } from '@tauri-apps/plugin-opener';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { gameUpdate, initDatabase, settingsGet } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { errorMessage } from '@/features/io/io';
import { DEFAULT_SAVE_BACKUP_CONFIG, diffSummary, formatSnapshotSize, normalizeSaveBackupConfig, parseAutomaticBackupResult, saveSourceDirectory, snapshotDate, snapshotReason, type AutomaticBackupResult, type SaveBackupConfig, type SaveDetectResult, type SaveSnapshot, type SnapshotDiff } from './model';

interface Props {
  gameId: number;
  savePath: string | null | undefined;
  onPathSaved?: (path: string) => void;
}
type Selection = { action: 'restore' | 'delete'; snapshot: SaveSnapshot };
type DiffSelection = { before: SaveSnapshot; after: SaveSnapshot };
interface BackupEvent { gameId: number; error?: string; message?: string }

/** One group of changed paths; `side` decides which size column to show. */
function DiffList({ title, entries, side }: { title: string; entries: SnapshotDiff['added']; side: 'before' | 'after' | 'both' }) {
  return <div>
    <p className="font-medium">{title} · {entries.length}</p>
    <ul className="mt-1 max-h-56 space-y-1 overflow-y-auto">
      {entries.map((entry) => <li key={entry.path} className="flex items-baseline justify-between gap-2 rounded border border-border/60 px-2 py-1">
        <span className="min-w-0 break-all">{entry.path}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {side === 'both'
            ? `${formatSnapshotSize(entry.beforeBytes ?? 0)} → ${formatSnapshotSize(entry.afterBytes ?? 0)}`
            : formatSnapshotSize((side === 'after' ? entry.afterBytes : entry.beforeBytes) ?? 0)}
        </span>
      </li>)}
    </ul>
  </div>;
}

export function SaveBackupPanel(props: Props) {
  // 只在切换游戏时重建：存档路径变化走 props 同步，不能整块卸载重挂，
  // 否则「路径已保存」等提示会随重挂载一起消失，界面也会闪一下。
  return <SaveBackupContent key={props.gameId} {...props} />;
}

function SaveBackupContent({ gameId, savePath, onPathSaved }: Props) {
  const t = useTranslate();
  const [persistedPath, setPersistedPath] = useState(savePath ?? '');
  const [config, setConfig] = useState<SaveBackupConfig>(DEFAULT_SAVE_BACKUP_CONFIG);
  const [snapshots, setSnapshots] = useState<SaveSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [diffSelection, setDiffSelection] = useState<DiffSelection | null>(null);
  const [diff, setDiff] = useState<SnapshotDiff | null>(null);
  const [diffError, setDiffError] = useState('');
  const [automaticResult, setAutomaticResult] = useState<AutomaticBackupResult | null>(null);
  const [automaticStatusError, setAutomaticStatusError] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [detectResult, setDetectResult] = useState<SaveDetectResult | null>(null);
  const alive = useRef(false);
  const locked = useRef(false);
  const listVersion = useRef(0);
  const automaticVersion = useRef(0);
  const diffVersion = useRef(0);

  // 外部（「路径与启动」分区保存或页面刷新）改动了已保存路径时同步过来。
  // 本面板自己保存路径时也会经由 onPathSaved 回写 props，这里写入同值无副作用。
  useEffect(() => {
    setPersistedPath(savePath ?? '');
  }, [savePath]);

  async function refreshAutomaticResult() {
    const version = ++automaticVersion.current;
    try {
      const result = parseAutomaticBackupResult(await settingsGet(`game_save_backup_last:${gameId}`));
      if (alive.current && version === automaticVersion.current) { setAutomaticResult(result); setAutomaticStatusError(''); }
    } catch (cause) {
      if (alive.current && version === automaticVersion.current) setAutomaticStatusError(t("saveBackup.couldNotReadTheLatestAutomatic", { count: errorMessage(cause) }));
    }
  }

  async function refreshList() {
    const version = ++listVersion.current;
    await initDatabase();
    const list = await invoke<SaveSnapshot[]>('save_backup_list', { gameId });
    if (alive.current && listVersion.current === version) setSnapshots(list);
  }

  async function load() {
    setLoading(true); setError('');
    try {
      await initDatabase();
      const [settings] = await Promise.all([
        invoke<SaveBackupConfig>('save_backup_settings_get', { gameId }), refreshList(), refreshAutomaticResult(),
      ]);
      if (alive.current) { setConfig(normalizeSaveBackupConfig(settings)); setLoaded(true); }
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { if (alive.current) setLoading(false); }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    function register(name: string, failed: boolean) {
      void listen<BackupEvent>(name, ({ payload }) => {
        if (!alive.current || payload.gameId !== gameId) return;
        void refreshAutomaticResult();
        if (!failed) {
          setMessage(t("saveBackup.saveBackupComplete"));
          void refreshList().catch(cause => { if (alive.current) setError(errorMessage(cause)); });
        }
      }).then(unlisten => { if (disposed) unlisten(); else unlisteners.push(unlisten); })
        .catch(cause => { if (alive.current) setAutomaticStatusError(t("saveBackup.couldNotListenForAutomaticBackup", { count: errorMessage(cause) })); });
    }
    register('save-backup-completed', false);
    register('save-backup-failed', true);
    // Captured once: the cleanup must invalidate the same version tokens this
    // effect started with, and `exhaustive-deps` reads `.current` as a DOM node.
    const listVersionRef = listVersion; const automaticVersionRef = automaticVersion; const diffVersionRef = diffVersion;
    return () => { disposed = true; alive.current = false; listVersionRef.current++; automaticVersionRef.current++; diffVersionRef.current++; unlisteners.forEach(unlisten => unlisten()); };
    // This component remounts when the persisted game identity/path changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function perform(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(''); setMessage('');
    try { await initDatabase(); if (alive.current) await action(); }
    catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  }

  function chooseSource(directory: boolean) {
    void perform(async () => {
      const path = await open({ directory, multiple: false, title: directory ? t("saveBackup.chooseSaveFolder") : t("saveBackup.chooseSaveFile") });
      if (!path || typeof path !== 'string' || !alive.current) return;
      await gameUpdate(gameId, { savePath: path });
      if (!alive.current) return;
      setPersistedPath(path); setDetectResult(null); setMessage(t("saveBackup.savePathUpdatedForFutureBackups"));
      onPathSaved?.(path);
    });
  }

  function detectSavePaths() {
    if (detecting || busy) return;
    setDetecting(true);
    setError('');
    setMessage('');
    void initDatabase()
      .then(() => invoke<SaveDetectResult>('save_path_detect', { gameId }))
      .then((result) => {
        if (!alive.current) return;
        setDetectResult(result);
        if (result.candidates.length === 0) {
          setMessage(result.engine ? t("saveBackup.detectedButFoundNoLikelySave", { count: result.engine }) : t("saveBackup.noMatchingSavePathInCommon"));
        }
      })
      .catch((cause) => {
        if (alive.current) setError(errorMessage(cause));
      })
      .finally(() => {
        if (alive.current) setDetecting(false);
      });
  }

  function applyDetectedPath(path: string) {
    void perform(async () => {
      await gameUpdate(gameId, { savePath: path });
      if (!alive.current) return;
      setPersistedPath(path);
      setDetectResult(null);
      setMessage(t("saveBackup.detectedSaveFolderLinkedForFuture"));
      onPathSaved?.(path);
    });
  }

  function updateConfig(patch: Partial<SaveBackupConfig>) {
    const next = normalizeSaveBackupConfig({ ...config, ...patch });
    void perform(async () => {
      await invoke('save_backup_settings_set', { gameId, config: next });
      if (alive.current) { setConfig(next); setMessage(t("saveBackup.automaticBackupSettingsSaved")); }
    });
  }

  function confirmSelection() {
    if (!selection) return;
    const { action, snapshot } = selection;
    void perform(async () => {
      if (action === 'restore') {
        const result = await invoke<{ safetyBackupId: string | null }>('save_backup_restore', { gameId, snapshotId: snapshot.id });
        if (alive.current) setMessage(result.safetyBackupId
          ? t("saveBackup.savesRestoredThePreviousSavesAre")
          : t("saveBackup.savesRestoredTheDestinationHadNo"));
      } else {
        await invoke('save_backup_delete', { gameId, snapshotId: snapshot.id });
        if (alive.current) setMessage(t("saveBackup.selectedBackupDeleted"));
      }
      if (alive.current) setSelection(null);
      await refreshList();
    });
  }

  const disabled = busy || loading;
  const hasSource = Boolean(persistedPath.trim());

  /**
   * Opens the comparison dialog and loads it.
   *
   * `before` is the older snapshot by `createdAt`, not by list position: the
   * list is newest-first today, but sorting by the timestamp keeps the arrow
   * pointing the right way even after a clock change.
   */
  function compare(a: SaveSnapshot, b: SaveSnapshot) {
    const [before, after] = Date.parse(a.createdAt) <= Date.parse(b.createdAt) ? [a, b] : [b, a];
    // 每次对比递增版本号：先发出的慢请求回来后不能覆盖后一次对比的结果或错误。
    const version = ++diffVersion.current;
    setDiffSelection({ before, after });
    setDiff(null);
    setDiffError('');
    void initDatabase()
      .then(() => invoke<SnapshotDiff>('save_backup_diff', { gameId, beforeId: before.id, afterId: after.id }))
      .then((result) => { if (alive.current && diffVersion.current === version) setDiff(result); })
      .catch((cause) => { if (alive.current && diffVersion.current === version) setDiffError(errorMessage(cause)); });
  }

  function closeDiff() {
    diffVersion.current++;
    setDiffSelection(null);
  }

  return <section className="detail-backups" aria-label={t("saves.gameSaveBackups")}>
    <p className="text-xs leading-relaxed text-muted-foreground">{t("saveBackup.backUpTheContentsOfA")}</p>
    <div className="mt-3 rounded-lg border border-border p-3">
      <p className="text-xs font-medium">{t("saveBackup.saveFolderFile")}</p>
      <p className="mt-1 break-all text-xs text-muted-foreground">{persistedPath || t("saveBackup.chooseASaveFolderOrFile")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={disabled || detecting} loading={detecting} onClick={detectSavePaths}>{t("saveBackup.detectSaveLocation")}</Button>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => chooseSource(true)}>{t("saveBackup.chooseSaveFolder2")}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => chooseSource(false)}>{t("saveBackup.chooseOneFile")}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled || !hasSource} onClick={() => void perform(async () => { await openPath(saveSourceDirectory(persistedPath)); })}>{t("saveBackup.openSaveFolder")}</Button>
      </div>
      {detectResult && detectResult.candidates.length > 0 ? (
        <div className="mt-3 space-y-2 rounded-md border border-border bg-muted/25 p-2.5 text-xs">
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
                <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => applyDetectedPath(candidate.path)}>{t("saveBackup.useThisPath")}</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="mt-2 text-xs text-muted-foreground">{t("saveBackup.selectingAPathSavesItImmediately")}</p>
    </div>
    <div className="mt-3 flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={disabled || !loaded || !hasSource} loading={busy} onClick={() => void perform(async () => {
        await invoke<SaveSnapshot>('save_backup_create', { gameId });
        if (alive.current) setMessage(t("saveBackup.manualSaveBackupCreated"));
        await refreshList();
      })}>{t("saveBackup.backUpSavesNow")}</Button>
      <Button type="button" size="sm" variant="outline" disabled={disabled || !hasSource} onClick={() => void perform(async () => {
        const result = await invoke<string>('webdav_sync_game_saves', { gameId });
        await refreshList();
        if (alive.current) setMessage(result);
      })}>{t("saveBackup.syncSavesViaWebDAV")}</Button>
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void perform(async () => { await openPath(await invoke<string>('save_backup_directory', { gameId })); })}>{t("saveBackup.openBackupFolder")}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => void load()}>{t("common.refresh")}</Button>
    </div>
    <fieldset disabled={disabled || !loaded} className="mt-4 space-y-3 text-xs disabled:opacity-60">
      <legend className="mb-2 font-medium">{t("saveBackup.automaticBackupsForThisGame")}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-3">
        <label className="flex items-center gap-2"><input type="checkbox" disabled={!hasSource && !config.beforeLaunch} checked={config.beforeLaunch} onChange={event => updateConfig({ beforeLaunch: event.target.checked })} />{t("saveBackup.backUpBeforeLaunch")}</label>
        <label className="flex items-center gap-2"><input type="checkbox" disabled={!hasSource && !config.afterExit} checked={config.afterExit} onChange={event => updateConfig({ afterExit: event.target.checked })} />{t("saveBackup.backUpAfterNormalExit")}</label>
      </div>
      <label className="flex flex-wrap items-center gap-2">{t("saveBackup.keepUpTo")} <select className="rounded-md border border-border bg-background px-2 py-1" value={config.keepAutomatic} onChange={event => updateConfig({ keepAutomatic: Number(event.target.value) })}>
          {Array.from({ length: 50 }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count}</option>)}
        </select>{t("saveBackup.automaticBackups")} </label>
    </fieldset>
    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("saveBackup.offByDefaultOnlyAppliesTo")}</p>
    {automaticResult ? <div role="status" className={`mt-3 rounded-lg border border-border p-3 text-xs leading-relaxed ${automaticResult.success ? 'text-muted-foreground' : 'text-destructive'}`}>
      <p className="font-medium">{t("saveBackup.latestAutomaticBackup")}{automaticResult.success ? t("saveBackup.success") : t("saveBackup.failed")} · {snapshotDate(automaticResult.createdAt)}</p>
      <p className="mt-1 break-all">{automaticResult.message}</p>
    </div> : null}
    {automaticStatusError ? <p role="status" className="mt-2 break-all text-xs text-destructive">{automaticStatusError}</p> : null}
    <div className="mt-4 border-t border-border pt-3">
      <h4 className="text-xs font-medium">{t("saveBackup.saveSnapshots")} {snapshots.length}</h4>
      {loading ? <p role="status" className="mt-2 text-xs text-muted-foreground">{t("saveBackup.loadingBackups")}</p>
        : snapshots.length === 0 ? <p className="mt-2 text-xs text-muted-foreground">{loaded ? t("saveBackup.noBackupsYetSetASave") : t("saveBackup.couldNotLoadBackupsRefreshTo")}</p> : null}
      <ul className="mt-2 max-h-80 space-y-2 overflow-y-auto">
        {snapshots.map((snapshot, index) => {
          // 列表最新在前；每一行与「下一份更早的备份」比较，最旧的一份没有可比对象。
          const neighbour = snapshots[index + 1];
          const compareTitle = snapshots.length < 2
            ? t("saveBackup.atLeastTwoBackupsAreNeeded")
            : !neighbour ? t("saveBackup.oldestBackupHasNothingToCompare") : t("saveBackup.compareWithTheNextOlderBackup");
          return <li key={snapshot.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
          <div className="min-w-0 text-xs"><p className="font-medium">{snapshotDate(snapshot.createdAt)}</p><p className="mt-1 text-muted-foreground">{snapshotReason(snapshot.reason)} · {t("saveBackup.fileCount", { count: snapshot.files })} · {formatSnapshotSize(snapshot.bytes)}</p><p className="mt-1 break-all text-muted-foreground" title={snapshot.sourcePath}>{t("saveBackup.source")}{snapshot.sourcePath}</p></div>
          <div className="flex gap-1">
            <Button type="button" size="sm" variant="ghost" disabled={disabled || !neighbour}
              title={compareTitle}
              onClick={() => {
                if (neighbour) compare(neighbour, snapshot);
              }}>{t("saveBackup.compare")}</Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled || !hasSource} onClick={() => setSelection({ action: 'restore', snapshot })}>{t("saveBackup.restore")}</Button>
            <Button type="button" size="sm" variant="ghost" className="text-destructive" disabled={disabled} onClick={() => setSelection({ action: 'delete', snapshot })}>{t("common.delete")}</Button>
          </div>
        </li>;
        })}
      </ul>
    </div>
    {!selection && message ? <ToastNotice message={message} /> : null}
    {!selection && error ? <ToastNotice message={error} /> : null}
    <Dialog
      open={diffSelection !== null}
      title={t("saveBackup.compareSaves")}
      description={diffSelection ? `${snapshotDate(diffSelection.before.createdAt)} → ${snapshotDate(diffSelection.after.createdAt)}` : undefined}
      onClose={() => { if (!locked.current) closeDiff(); }}
      footer={<Button type="button" variant="outline" onClick={closeDiff}>{t("common.close")}</Button>}
    >
      {diffError ? <p role="alert" className="break-all text-xs text-destructive">{diffError}</p>
        : !diff ? <p role="status" className="text-xs text-muted-foreground">{t("saveBackup.comparingBackups")}</p>
        : <div className="space-y-3 text-xs">
          <p className="font-medium">{diffSummary(diff)}</p>
          {diff.added.length ? <DiffList title={t("saveBackup.added")} entries={diff.added} side="after" /> : null}
          {diff.removed.length ? <DiffList title={t("common.delete")} entries={diff.removed} side="before" /> : null}
          {diff.changed.length ? <DiffList title={t("saveBackup.modified")} entries={diff.changed} side="both" /> : null}
        </div>}
    </Dialog>
    <Dialog open={selection !== null} title={selection?.action === 'restore' ? t("saveBackup.restoreSaves") : t("saveBackup.deleteSaveBackup")} onClose={() => { if (!locked.current) setSelection(null); }} footer={<>
      <Button type="button" variant="outline" disabled={busy} onClick={() => setSelection(null)}>{t("common.cancel")}</Button>
      <Button type="button" variant="destructive" loading={busy} onClick={confirmSelection}>{selection?.action === 'restore' ? t("saveBackup.confirmRestore") : t("route.confirmDeletion")}</Button>
    </>}>
      {selection ? <div className="space-y-3 text-sm leading-relaxed">
        <p>{snapshotDate(selection.snapshot.createdAt)} · {snapshotReason(selection.snapshot.reason)} · {t("saveBackup.fileCount", { count: selection.snapshot.files })} · {formatSnapshotSize(selection.snapshot.bytes)}</p>
        <p className="break-all text-xs text-muted-foreground">{t("saveBackup.snapshotSource")}{selection.snapshot.sourcePath}</p>
        {selection.action === 'restore' ? <><p className="break-all">{t("saveBackup.restoreDestination")}{persistedPath}</p><p>{t("saveBackup.thisReplacesTheDestinationSavesWith")}</p></> : <p>{t("saveBackup.thisPermanentlyDeletesTheBackupYou")}</p>}
        {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}
      </div> : null}
    </Dialog>
  </section>;
}
