import { useToast } from '@/components/Toast';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { PathInput } from '@/components/ui/path-input';
import { Field } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/ui/dialog';
import { useTranslate } from '@/lib/i18n';
import { DuplicateMergePanel } from './DuplicateMergePanel';
import { DiskCleanupPanel } from './DiskCleanupPanel';
import { gameDetailPath, shouldOpenGameRow } from './game-row-link';
import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { errorMessage } from '@/features/io/io';
import { refreshInstallationState } from '@/features/installation/store';
import { useAppStore } from '@/store/app';

interface PathCheck { id: number; title: string; installPath: string; exePath: string | null; state: 'archived' | 'ok' | 'offline' | 'missingFolder' | 'missingExe' }
interface Relocation { id: number; title: string; oldInstallPath: string; newInstallPath: string; newExePath: string | null; newWorkdir: string | null; newSavePath: string | null; ready: boolean; message: string; fingerprint: string }
interface HealthIssue { id: number; title: string; installPath: string; exePath: string | null; coverPath: string | null; problems: HealthProblem[]; installProblem: InstallProblem | null }
interface AutoArchivedGame { id: number; title: string; installPath: string }
interface HealthReport { checked: number; healthy: number; missingInstall: number; missingExe: number; missingCover: number; duplicateInstall: number; archived: number; autoArchived: number; autoArchivedGames: AutoArchivedGame[]; undoBatchId: number | null; issues: HealthIssue[] }
interface HealthUndoResult { restored: number; skipped: number }
type HealthProblem = 'missingInstall' | 'missingExe' | 'missingCover' | 'duplicateInstall';
type InstallProblem = 'missing' | 'offline' | 'notDirectory' | 'inaccessible' | 'invalidPath' | 'running' | 'restored' | 'changed';

/** Row wrapper: a plain click on the row jumps to the game detail page; its own controls keep working. */
function GameRowLink({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      data-game-row=""
      onClick={event => {
        if (shouldOpenGameRow(event, event.target instanceof Element ? event.target : null)) {
          // Reuse the anchor below so routing/history behave exactly like the title link.
          const link = (event.currentTarget as HTMLElement).querySelector<HTMLAnchorElement>('a[data-game-row-link]');
          link?.click();
        }
      }}
      className={className}
    >
      {children}
    </div>
  );
}

/** Game title as a real link (keyboard focusable, supports open-in-new-tab). */
function GameTitleLink({ gameId, title }: { gameId: number; title: string }) {
  const t = useTranslate();
  return (
    <Link
      to={gameDetailPath(gameId)}
      data-game-row-link=""
      title={t('settingsUi.gameRow.openDetail', { title })}
      className="font-medium text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
    >
      {title}
    </Link>
  );
}

export function PathRepairPanel() {
  const t = useTranslate();
  const [checks, setChecks] = useState<PathCheck[] | null>(null);
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [oldRoot, setOldRoot] = useState('');
  const [newRoot, setNewRoot] = useState('');
  const [preview, setPreview] = useState<Relocation[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const bump = useAppStore(state => state.bumpPlayTimeRevision);
  const stateLabels: Record<PathCheck['state'], string> = {
    archived: t('settingsUi.pathRepair.state.archived'),
    ok: t('settingsUi.pathRepair.state.ok'),
    offline: t('settingsUi.pathRepair.state.offline'),
    missingFolder: t('settingsUi.pathRepair.state.missingFolder'),
    missingExe: t('settingsUi.pathRepair.state.missingExe'),
  };
  const problemLabels: Record<HealthProblem, string> = {
    missingInstall: t('settingsUi.pathRepair.problem.missingInstall'),
    missingExe: t('settingsUi.pathRepair.problem.missingExe'),
    missingCover: t('settingsUi.pathRepair.problem.missingCover'),
    duplicateInstall: t('settingsUi.pathRepair.problem.duplicateInstall'),
  };
  const installProblemLabels: Record<InstallProblem, string> = {
    missing: t('settingsUi.pathRepair.installProblem.missing'),
    offline: t('settingsUi.pathRepair.installProblem.offline'),
    notDirectory: t('settingsUi.pathRepair.installProblem.notDirectory'),
    inaccessible: t('settingsUi.pathRepair.installProblem.inaccessible'),
    invalidPath: t('settingsUi.pathRepair.installProblem.invalidPath'),
    running: t('settingsUi.pathRepair.installProblem.running'),
    restored: t('settingsUi.pathRepair.installProblem.restored'),
    changed: t('settingsUi.pathRepair.installProblem.changed'),
  };
  async function operation(action: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await ready; await action(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function check() { await operation(async () => { setChecks(await invoke<PathCheck[]>('game_paths_check')); }); }
  async function healthCheck() { await operation(async () => {
    const report = await invoke<HealthReport>('library_health_check');
    setHealth(report);
    if (report.autoArchivedGames.length > 0) {
      setChecks(null);
      await refreshInstallationState();
      toast(t('settingsUi.pathRepair.autoArchivedToast', { count: report.autoArchivedGames.length }));
    }
  }); }
  async function undoHealthCheck(batchId: number) { await operation(async () => {
    const result = await invoke<HealthUndoResult>('library_health_undo', { batchId });
    setHealth(null);
    setChecks(null);
    await refreshInstallationState();
    const skipped = result.skipped > 0 ? ` ${t('settingsUi.pathRepair.undoSkipped', { count: result.skipped })}` : '';
    toast(`${t('settingsUi.pathRepair.undoToast', { count: result.restored })}${skipped}`);
  }); }
  async function inspect() { await operation(async () => {
    const rows = await invoke<Relocation[]>('game_paths_preview', { oldRoot, newRoot });
    setPreview(rows); setSelected(new Set(rows.filter(row => row.ready).map(row => row.id)));
  }); }
  async function apply() { setConfirm(false); await operation(async () => {
    const expected = (preview ?? []).filter(row => selected.has(row.id)).map(row => ({ id: row.id, fingerprint: row.fingerprint }));
    const count = await invoke<number>('game_paths_apply', { oldRoot, newRoot, ids: [...selected], expected });
    setPreview(null); setSelected(new Set()); setChecks(await invoke<PathCheck[]>('game_paths_check')); bump();
    toast(t('settingsUi.pathRepair.applyToast', { count }));
  }); }
  const updateRoot = (kind: 'old' | 'new', value: string) => { if (kind === 'old') setOldRoot(value); else setNewRoot(value); setPreview(null); setSelected(new Set()); };
  const notSet = t('settingsUi.pathRepair.notSet');
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" loading={busy} onClick={() => void check()}>{t('settingsUi.pathRepair.checkPaths')}</Button>
      <Button variant="outline" loading={busy} onClick={() => void healthCheck()}>{t('settingsUi.pathRepair.healthCheck')}</Button>
    </div>
    <p className="text-xs leading-relaxed text-muted-foreground">{t('settingsUi.pathRepair.intro')}</p>
    {health ? <div className="space-y-2 text-xs">
      <p>{t('settingsUi.pathRepair.healthSummary', { checked: health.checked, healthy: health.healthy, archived: health.archived + health.autoArchived, issues: health.issues.length })}{health.autoArchived > 0 ? t('settingsUi.pathRepair.healthSummaryAutoArchived', { count: health.autoArchived }) : ''}</p>
      {health.autoArchivedGames.length > 0 && health.undoBatchId !== null ? <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium text-primary">{t('settingsUi.pathRepair.autoArchivedBlockTitle', { count: health.autoArchived })}</p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => {
            if (health.undoBatchId !== null) void undoHealthCheck(health.undoBatchId);
          }}>{t('settingsUi.pathRepair.undoAutoArchive')}</Button>
        </div>
        <ul className="divide-y divide-border">{health.autoArchivedGames.map(game => <li key={game.id} className="py-1"><p className="font-medium"><GameTitleLink gameId={game.id} title={game.title} /></p><p className="break-all text-muted-foreground">{game.installPath}</p></li>)}</ul>
      </div> : null}
      <p className="text-muted-foreground">{t('settingsUi.pathRepair.healthBreakdown', { install: health.missingInstall, exe: health.missingExe, cover: health.missingCover, duplicate: health.duplicateInstall })}</p>
      {health.issues.length > 0 ? <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">{health.issues.map(issue => <li key={issue.id} className="space-y-1 p-0"><GameRowLink className="cursor-pointer space-y-1 p-2 transition-colors hover:bg-muted/40"><p className="font-medium"><GameTitleLink gameId={issue.id} title={issue.title} /> · {issue.problems.map(problem => problem === 'missingInstall' && issue.installProblem ? installProblemLabels[issue.installProblem] : problemLabels[problem]).join('、')}</p><p className="break-all text-muted-foreground">{issue.installPath}</p>{issue.problems.includes('missingCover') && issue.coverPath ? <p className="break-all text-muted-foreground">{t('settingsUi.pathRepair.coverPath', { path: issue.coverPath })}</p> : null}</GameRowLink></li>)}</ul> : <p className="text-primary">{t('settingsUi.pathRepair.noIssues')}</p>}
    </div> : null}
    {checks ? <div className="space-y-2 text-xs"><p>{t('settingsUi.pathRepair.checksSummary', { checked: checks.length, ok: checks.filter(row => row.state === 'ok').length, archived: checks.filter(row => row.state === 'archived').length, need: checks.filter(row => row.state !== 'ok' && row.state !== 'archived').length })}</p><ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">{checks.filter(row => row.state !== 'ok').map(row => <li key={row.id} className="space-y-1 p-0"><GameRowLink className="cursor-pointer space-y-1 p-2 transition-colors hover:bg-muted/40"><p className="font-medium"><GameTitleLink gameId={row.id} title={row.title} /> · {stateLabels[row.state]}</p><p className="break-all text-muted-foreground">{row.exePath || row.installPath || t('settingsUi.pathRepair.noInstallPath')}</p></GameRowLink></li>)}</ul></div> : null}
    <div className="space-y-3 border-t border-border pt-4"><h3 className="text-sm font-medium">{t('settingsUi.pathRepair.batchTitle')}</h3><p className="text-xs text-muted-foreground">{t('settingsUi.pathRepair.batchHint')}</p>
      <Field label={t('settingsUi.pathRepair.oldRoot')}><PathInput label={t('settingsUi.pathRepair.oldRoot')} kind="directory" value={oldRoot} disabled={busy} onChange={value => updateRoot('old', value)} /></Field>
      <Field label={t('settingsUi.pathRepair.newRoot')}><PathInput label={t('settingsUi.pathRepair.newRoot')} kind="directory" value={newRoot} disabled={busy} onChange={value => updateRoot('new', value)} /></Field>
      <Button size="sm" variant="outline" disabled={busy || !oldRoot.trim() || !newRoot.trim()} onClick={() => void inspect()}>{t('settingsUi.pathRepair.previewChanges')}</Button>
    </div>
    {preview ? <div className="space-y-3"><ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border">{preview.map(row => <li key={row.id} className="space-y-1 p-3 text-xs"><label className="flex gap-2"><input type="checkbox" aria-label={t('settingsUi.pathRepair.repairRowAria', { title: row.title })} disabled={!row.ready || busy} checked={selected.has(row.id)} onChange={event => { setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(row.id); else next.delete(row.id); return next; }); }} /><span className="font-medium"><GameTitleLink gameId={row.id} title={row.title} /></span></label><p className="break-all text-muted-foreground">{t('settingsUi.pathRepair.oldDir', { path: row.oldInstallPath })}</p><p className="break-all">{t('settingsUi.pathRepair.newDir', { path: row.newInstallPath })}</p><p className="break-all text-muted-foreground">{t('settingsUi.pathRepair.launch', { path: row.newExePath || notSet })}{row.newWorkdir ? ` · ${t('settingsUi.pathRepair.workdir', { path: row.newWorkdir })}` : ''}</p>{row.newSavePath ? <p className="break-all text-muted-foreground">{t('settingsUi.pathRepair.saveDir', { path: row.newSavePath })}</p> : null}<p className={row.ready ? 'text-primary' : 'text-destructive'}>{row.message}</p></li>)}</ul><Button size="sm" disabled={busy || selected.size === 0} onClick={() => setConfirm(true)}>{t('settingsUi.pathRepair.updateSelected', { count: selected.size })}</Button></div> : null}
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    <ConfirmDialog open={confirm} title={t('settingsUi.pathRepair.confirmTitle')} description={t('settingsUi.pathRepair.confirmDescription', { count: selected.size })} confirmText={t('settingsUi.pathRepair.confirmAction')} onCancel={() => setConfirm(false)} onConfirm={() => void apply()} />
    <DuplicateMergePanel />
    <DiskCleanupPanel />
  </div>;
}
