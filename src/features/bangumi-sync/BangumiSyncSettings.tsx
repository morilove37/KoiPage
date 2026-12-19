import { useToast } from '@/components/Toast';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/features/io/io';
import { useTranslate } from '@/lib/i18n';
import { syncConfigure, syncConnect, syncDisconnect, syncItems, syncResolve, syncRun, syncPause, syncStatus } from './api';
import type { ResolveChoice, SyncItem, SyncStatus } from './api';
import { conflictKey, prunePendingResolutions, resolveAllConflicts } from './model';
import type { PendingResolutions } from './model';
import { SyncConflictPanel } from './SyncConflictPanel';
import { formatSyncTime } from './format';
import { useSyncEvents } from './useSyncEvents';

type BusyKind = 'other' | 'sync' | 'batch-local' | 'batch-remote';

export function BangumiSyncSettings() {
  const t = useTranslate();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [items, setItems] = useState<SyncItem[]>([]);
  // Choices saved since the last sync. The backend keeps the conflict visible
  // until the next sync applies the stored resolution, so the pending marker is
  // tracked here and matched against the exact conflict snapshot.
  const [pending, setPending] = useState<PendingResolutions>({});
  const [token, setToken] = useState('');
  const [active, setActive] = useState<BusyKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const alive = useRef(true);
  const busy = active !== null;
  const refresh = useCallback(() => {
    void Promise.all([syncStatus(), syncItems()]).then(([next, list]) => {
      if (alive.current) { setStatus(next); setItems(list); setPending(current => prunePendingResolutions(current, list)); }
    }).catch(cause => { if (alive.current) setError(errorMessage(cause)); });
  }, []);
  useEffect(() => { alive.current = true; refresh(); return () => { alive.current = false; }; }, [refresh]);
  useSyncEvents(refresh);
  async function act(action: () => Promise<unknown>, message: string) {
    if (busy) return;
    setActive('other'); setError(null);
    try { await action(); if (alive.current) { toast(message); refresh(); } }
    catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { if (alive.current) setActive(null); }
  }
  async function syncNow() {
    if (busy) return;
    setActive('sync'); setError(null);
    try {
      await syncRun(true);
      if (alive.current) { toast(t('bangumiSync.toast.synced')); refresh(); }
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { if (alive.current) setActive(null); }
  }
  function resolveOne(item: SyncItem, choice: ResolveChoice) {
    const conflict = item.conflict;
    if (!conflict) return;
    void act(async () => {
      await syncResolve(item.gameId, choice);
      if (alive.current) setPending(current => ({ ...current, [item.gameId]: { choice, key: conflictKey(conflict) } }));
    }, t('bangumiSync.toast.resolveSaved'));
  }
  async function resolveAll(choice: ResolveChoice) {
    if (busy) return;
    const targets = items.filter(item => item.conflict !== null);
    if (targets.length === 0) return;
    const keys = new Map<number, string>();
    for (const item of targets) if (item.conflict) keys.set(item.gameId, conflictKey(item.conflict));
    setActive(choice === 'local' ? 'batch-local' : 'batch-remote'); setError(null);
    try {
      // Each game saves only its resolution; no full-library sync is started.
      const result = await resolveAllConflicts(targets.map(item => item.gameId), choice, async (gameId, picked) => { await syncResolve(gameId, picked); });
      if (!alive.current) return;
      if (result.resolved.length > 0) {
        setPending(current => {
          const next = { ...current };
          for (const gameId of result.resolved) { const key = keys.get(gameId); if (key !== undefined) next[gameId] = { choice, key }; }
          return next;
        });
        toast(t(choice === 'local' ? 'bangumiSync.toast.batchLocal' : 'bangumiSync.toast.batchRemote', { count: result.resolved.length }));
      }
      if (result.failed.length > 0) setError(t('bangumiSync.batch.failed', { count: result.failed.length, message: errorMessage(result.failed[0].error) }));
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { if (alive.current) { setActive(null); refresh(); } }
  }
  const conflicts = items.filter(item => item.conflict !== null);
  const problems = items.filter(item => item.conflict || item.error);
  const unbound = items.filter(item => item.subjectId === null);
  const pendingChoice = (item: SyncItem): ResolveChoice | null => {
    if (!item.conflict) return null;
    const entry = pending[item.gameId];
    return entry && entry.key === conflictKey(item.conflict) ? entry.choice : null;
  };
  const allChosen = conflicts.length > 0 && conflicts.every(item => pendingChoice(item) !== null);
  const lastRun = formatSyncTime(status?.lastRunAt);
  const displayName = status?.account?.nickname || status?.account?.username || t('bangumiSync.defaultUser');
  const connectedLabel = status?.connected
    ? t('bangumiSync.connectedAs', { name: displayName, username: status.account ? t('bangumiSync.usernameSuffix', { username: status.account.username }) : '' })
    : t('bangumiSync.notConnected');
  const pauseAction = (gameId: number) => void act(() => syncPause(gameId), t('bangumiSync.toast.paused'));
  return <div className="space-y-4">
    <div className="space-y-2 rounded-md border border-border p-3">
      <p className="text-sm font-medium">{connectedLabel}</p>
      <p className="text-xs text-muted-foreground">{t('bangumiSync.connectHint')}</p>
      <label className="block space-y-1 text-sm"><span>{status?.connected ? t('bangumiSync.token.replace') : t('bangumiSync.token.label')}</span>
        <Input type="password" autoComplete="off" spellCheck={false} value={token} disabled={busy} onChange={event => setToken(event.target.value)} placeholder={t('bangumiSync.token.placeholder')} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy || !token.trim()} onClick={() => void act(async () => { await syncConnect(token.trim()); setToken(''); }, t('bangumiSync.toast.connected'))}>{t('bangumiSync.connectButton')}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setError(null); void openUrl('https://next.bgm.tv/demo/access-token').catch(cause => { if (alive.current) setError(errorMessage(cause)); }); }}>{t('bangumiSync.openTokenPage')}</Button>
        {status?.connected && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void act(async () => { await syncDisconnect(); setToken(''); }, t('bangumiSync.toast.disconnected'))}>{t('bangumiSync.disconnect')}</Button>}
      </div>
    </div>
    <label className="flex items-start gap-3 rounded-md border border-border p-3 text-sm">
      <input type="checkbox" role="switch" className="mt-1 accent-primary" checked={status?.enabled ?? false} disabled={busy || !status?.connected} onChange={event => void act(() => syncConfigure(event.target.checked, status?.privateNew ?? true), event.target.checked ? t('bangumiSync.toast.autoOn') : t('bangumiSync.toast.autoOff'))} />
      <span><span className="block font-medium">{t('bangumiSync.auto.title')}</span><span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t('bangumiSync.auto.desc')}</span></span>
    </label>
    <label className="flex items-center gap-3 text-sm"><input type="checkbox" role="switch" className="accent-primary" checked={status?.privateNew ?? true} disabled={busy || !status} onChange={event => void act(() => syncConfigure(status?.enabled ?? false, event.target.checked), t('bangumiSync.toast.privateSaved'))} />{t('bangumiSync.private.label')}</label>
    <p className="text-xs text-muted-foreground">{t('bangumiSync.private.hint')}</p>
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" loading={active === 'sync'} aria-busy={active === 'sync'} disabled={busy || !status?.connected} onClick={() => void syncNow()}>{active === 'sync' ? t('bangumiSync.syncing') : t('bangumiSync.syncNow')}</Button>
      <a href="#settings-collection-import" className="text-xs text-primary underline-offset-4 hover:underline">{t('bangumiSync.importLink')}</a>
      <span className="text-xs text-muted-foreground">{t('bangumiSync.manualNote')}</span>
    </div>
    <div className="text-xs text-muted-foreground" aria-live="polite">
      {active === 'sync' && <p role="status" className="font-medium text-foreground">{t('bangumiSync.syncingHint')}</p>}
      <p>{t('bangumiSync.lastRun', { time: lastRun ?? t('bangumiSync.neverRun') })}</p>
      {status?.lastReport && <p className="mt-1">{t('bangumiSync.report.summary', { synced: status.lastReport.synced, uploaded: status.lastReport.uploaded, downloaded: status.lastReport.downloaded, conflicts: status.lastReport.conflicts, skipped: status.lastReport.skipped, errors: status.lastReport.errors })}</p>}
    </div>
    {(error || status?.lastError) && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{error || status?.lastError}</p><Button type="button" size="sm" variant="outline" disabled={busy} onClick={refresh}>{t('bangumiSync.reloadStatus')}</Button></div>}
    {problems.length > 0 && <div className="space-y-3">
      <h3 className="text-sm font-medium">{t('bangumiSync.pending.title', { count: problems.length })}</h3>
      {conflicts.length > 0 && <div className="space-y-2 rounded-md border border-border p-3">
        <p className="text-xs text-muted-foreground">{t('bangumiSync.batch.hint')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} loading={active === 'batch-local'} aria-busy={active === 'batch-local'} onClick={() => void resolveAll('local')}>{t('bangumiSync.batch.keepLocal', { count: conflicts.length })}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} loading={active === 'batch-remote'} aria-busy={active === 'batch-remote'} onClick={() => void resolveAll('remote')}>{t('bangumiSync.batch.useRemote', { count: conflicts.length })}</Button>
        </div>
        {allChosen && <p role="status" className="text-xs font-medium">{t('bangumiSync.batch.allChosen', { count: conflicts.length })}</p>}
      </div>}
      {problems.map(item => <div key={item.gameId} className="space-y-2 rounded-md border border-border p-3">
        <Link to={`/library/${item.gameId}`} className="text-sm font-medium text-primary underline">{item.title}</Link>
        {item.error && <p className="break-words text-xs text-destructive">{item.error}</p>}
        <SyncConflictPanel item={item} busy={busy} pendingChoice={pendingChoice(item)} resolve={choice => resolveOne(item, choice)} pause={() => pauseAction(item.gameId)} />
        {!item.conflict && item.enabled && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => pauseAction(item.gameId)}>{t('bangumiSync.conflict.pause')}</Button>}
      </div>)}
    </div>}
    {unbound.length > 0 && <details data-disclosure className="text-sm"><summary className="cursor-pointer">{t('bangumiSync.unbound.summary', { count: unbound.length })}</summary><p className="my-2 text-xs text-muted-foreground">{t('bangumiSync.unbound.hint')}</p><div className="flex max-h-48 flex-col gap-2 overflow-y-auto">{unbound.map(item => <Link className="text-primary underline" key={item.gameId} to={`/library/${item.gameId}`}>{item.title}</Link>)}</div></details>}
  </div>;
}
