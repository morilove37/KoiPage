import { useToast } from '@/components/Toast';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { errorMessage } from '@/features/io/io';
import { useTranslate } from '@/lib/i18n';
import { syncPause, syncProfile, syncResolve, syncSaveProfile } from './api';
import type { SyncItem } from './api';
import { conflictKey, profileDraft, profileInput, rebaseProfileDraft } from './model';
import type { PendingResolution, ProfileDraft } from './model';
import { SyncConflictPanel } from './SyncConflictPanel';
import { formatSyncTime } from './format';
import { useSyncEvents } from './useSyncEvents';

export function BangumiSyncProfilePanel({ gameId }: { gameId: number }) {
  const t = useTranslate();
  const [item, setItem] = useState<SyncItem | null>(null);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [pending, setPending] = useState<PendingResolution | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const dirty = useRef(false);
  const alive = useRef(true);
  const request = useRef(0);
  const refresh = useCallback(() => {
    const currentRequest = ++request.current;
    void syncProfile(gameId).then(next => {
      if (!alive.current || currentRequest !== request.current) return;
      setItem(next);
      setDraft(current => dirty.current && current ? rebaseProfileDraft(next, current) : profileDraft(next));
      setPending(current => current && next.conflict && conflictKey(next.conflict) === current.key ? current : null);
    }).catch(cause => { if (alive.current && currentRequest === request.current) setError(errorMessage(cause)); });
  }, [gameId]);
  useEffect(() => {
    // Both refs are captured once: the cleanup must bump the *same* counter the
    // effect started with, and `exhaustive-deps` cannot know that `.current` is
    // a sequence token rather than a DOM node.
    const aliveRef = alive; const requestRef = request;
    aliveRef.current = true; dirty.current = false; setItem(null); setDraft(null); setPending(null); refresh();
    return () => { aliveRef.current = false; requestRef.current++; };
  }, [refresh]);
  useSyncEvents(refresh);
  function edit(patch: Partial<ProfileDraft>) { dirty.current = true; setDraft(current => current ? { ...current, ...patch } : current); }
  async function act(action: () => Promise<SyncItem>, message: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const next = await action();
      if (alive.current) {
        request.current++; setItem(next); dirty.current = false; setDraft(profileDraft(next)); toast(message);
        setPending(current => current && next.conflict && conflictKey(next.conflict) === current.key ? current : null);
      }
    } catch (cause) { if (alive.current) { setError(errorMessage(cause)); refresh(); } }
    finally { if (alive.current) setBusy(false); }
  }
  const lastSynced = item ? formatSyncTime(item.lastSyncedAt) : null;
  return <Card><CardHeader><CardTitle>{t('bangumiSync.profile.title')}</CardTitle></CardHeader><CardContent className="space-y-3">
    <p className="text-xs leading-relaxed text-muted-foreground">{t('bangumiSync.profile.intro')}</p>
    {!draft || !item ? <p className="text-sm text-muted-foreground">{t('bangumiSync.profile.loading')}</p> : <>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm"><span>{t('bangumiSync.profile.subjectId')}</span><Input inputMode="numeric" value={draft.subjectId} onChange={event => edit({ subjectId: event.target.value, subjectEdited: true })} placeholder={t('bangumiSync.profile.subjectIdPlaceholder')} /></label>
        <label className="space-y-1 text-sm"><span>{t('bangumiSync.profile.rate')}</span><Input type="number" min={0} max={10} step={1} value={draft.rate} onChange={event => edit({ rate: event.target.value, rateEdited: true })} placeholder={t('bangumiSync.profile.ratePlaceholder')} /></label>
        <label className="space-y-1 text-sm sm:col-span-2"><span>{t('bangumiSync.profile.comment')}</span><Textarea value={draft.comment} onChange={event => edit({ comment: event.target.value, commentEdited: true })} placeholder={t('bangumiSync.profile.commentPlaceholder')} /></label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" role="switch" className="accent-primary" checked={draft.enabled} onChange={event => edit({ enabled: event.target.checked, enabledEdited: true })} />{t('bangumiSync.profile.enabled')}</label>
      </fieldset>
      {!draft.subjectId.trim() && <p className="text-xs text-muted-foreground">{t('bangumiSync.profile.unboundHint')}</p>}
      <div className="flex flex-wrap items-center gap-3"><Button type="button" disabled={busy} onClick={() => void act(() => syncSaveProfile(profileInput(item, draft)), t('bangumiSync.toast.profileSaved'))}>{busy ? t('bangumiSync.processing') : t('bangumiSync.profile.save')}</Button><span className="text-xs text-muted-foreground">{t('bangumiSync.profile.saveNote')}</span></div>
      <p className="text-xs text-muted-foreground">{t('bangumiSync.profile.lastSynced', { time: lastSynced ?? t('bangumiSync.profile.neverSynced') })}{!item.enabled ? t('bangumiSync.profile.pausedSuffix') : ''}</p>
      {item.error && <p role="alert" className="break-words text-sm text-destructive">{item.error}</p>}
      {dirty.current && item.conflict && <p className="text-xs text-muted-foreground">{t('bangumiSync.profile.dirtyHint')}</p>}
      <SyncConflictPanel item={item} busy={busy || dirty.current} pendingChoice={pending?.choice ?? null} resolve={choice => void act(async () => {
        // Only the choice is stored here; the next sync (manual or automatic) applies it with the rest of the batch.
        const next = await syncResolve(gameId, choice);
        if (alive.current && next.conflict) setPending({ choice, key: conflictKey(next.conflict) });
        return next;
      }, t('bangumiSync.toast.resolveSaved'))} pause={() => void act(() => syncPause(gameId), t('bangumiSync.toast.pausedProfile'))} />
    </>}
    {error && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{error}</p><Button type="button" size="sm" variant="outline" disabled={busy} onClick={refresh}>{t('bangumiSync.reload')}</Button></div>}
  </CardContent></Card>;
}
