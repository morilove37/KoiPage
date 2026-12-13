import { useTranslate } from "@/lib/i18n";
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import type { PlaySession } from '@/types/game';
import { deleteSession, saveSession, settleOrphanSession } from './session-api';

function localDate(value: string) {
  const parsed = new Date(value);
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

export default function SessionEditor({ gameId, session, onClose }: { gameId: number; session?: PlaySession; onClose?: () => void }) {
  const t = useTranslate();
  const [open, setOpen] = useState(Boolean(session));
  const [start, setStart] = useState(() => localDate(session?.startedAt ?? new Date().toISOString()));
  const [seconds, setSeconds] = useState(String(session?.durationSeconds ?? 0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  function close() {
    setOpen(false);
    onClose?.();
  }
  function show() {
    setStart(localDate(new Date().toISOString()));
    setSeconds('0');
    setError(''); setConfirmDelete(false); setOpen(true);
  }
  async function act(action: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await action(); close(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  return <>
    {!session && <Button size="sm" variant="outline" onClick={show}>{t("sessionEditor.addSession")}</Button>}
    <Dialog open={open} onClose={() => { if (!busy) close(); }} title={session ? t("sessionEditor.editSession") : t("sessionEditor.addPlaySession")}
      description={session ? t("sessionEditor.enterTheActualDurationTheEnd") : t("sessionEditor.enterTheActualDurationTheEnd2")}
      footer={<><Button variant="ghost" disabled={busy} onClick={close}>{t("common.cancel")}</Button><Button disabled={busy || !start || !Number.isSafeInteger(Number(seconds)) || Number(seconds) < 0} onClick={() => void act(() => saveSession({ id: session?.id, gameId, startedAt: new Date(start).toISOString(), durationSeconds: Number(seconds) }))}>{busy ? t("friends.processing") : t("sessionEditor.saveSession")}</Button></>}>
      <div className="space-y-3">
        <label className="block text-sm">{t("sessionEditor.startTime")}<input aria-label={t("sessionEditor.startTime")} type="datetime-local" step="1" className="mt-1 w-full rounded-md border bg-background p-2" value={start} onChange={event => setStart(event.target.value)} disabled={busy} /></label>
        <label className="block text-sm">{t("sessionEditor.durationSeconds")}<input aria-label={t("sessionEditor.durationSeconds")} type="number" min="0" max="315576000" step="1" autoFocus className="mt-1 w-full rounded-md border bg-background p-2" value={seconds} onChange={event => setSeconds(event.target.value)} disabled={busy} /></label>
        {session && !session.endedAt && <div className="space-y-2 text-xs text-muted-foreground"><p>{t("sessionEditor.useTheLastSavedDurationTo")}</p><Button variant="outline" disabled={busy} onClick={() => void act(() => settleOrphanSession(session.id))}>{t("sessionEditor.useLastSavedDuration")}</Button></div>}
        {session && <div className="rounded border border-destructive/30 p-2 text-xs">{confirmDelete ? <><p className="mb-2">{t("sessionEditor.deleteThisSessionAndSubtractIts")}</p><Button variant="destructive" disabled={busy} onClick={() => void act(() => deleteSession(session.id))}>{t("sessionEditor.confirmDeletion")}</Button></> : <Button variant="ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>{t("sessionEditor.deleteSession")}</Button>}</div>}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    </Dialog>
  </>;
}
