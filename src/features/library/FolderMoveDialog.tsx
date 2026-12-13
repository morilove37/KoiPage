import { useTranslate } from "@/lib/i18n";
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { LabeledSelect } from '@/components/ui/select';
import { folderPath, getFolderMode } from './folders';
import type { LibraryFolder } from './folders';

export function FolderMoveDialog({ folders, folderId, busy, onClose, onMove }: {
  folders: LibraryFolder[];
  folderId: string;
  busy: boolean;
  onClose: () => void;
  onMove: (parentId: string | undefined, beforeId: string | undefined) => Promise<boolean>;
}) {
  const t = useTranslate();
  const source = folders.find(folder => folder.id === folderId);
  const [destination, setDestination] = useState(source?.parentId ?? '__root__');
  const [beforeId, setBeforeId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const locked = busy || saving;
  const parentId = destination === '__root__' ? undefined : destination;
  const pathLabel = (id: string) => folderPath(folders, id).map(folder => folder.name).join(' / ');
  const destinations = folders.filter(folder => {
    const mode = getFolderMode(folders, folder.id);
    return (mode === null || mode === 'folders' || folder.id === source?.parentId) && !folderPath(folders, folder.id).some(item => item.id === folderId);
  });
  const siblings = folders.filter(folder => folder.parentId === parentId && folder.id !== folderId);
  const move = async () => {
    if (locked || !source) return;
    setError('');
    setSaving(true);
    try {
      if (await onMove(parentId, beforeId || undefined)) onClose();
      else setError(t("folderMove.couldNotMoveFolderTryAgain"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("folderMove.couldNotMoveFolderTryAgain"));
    } finally {
      setSaving(false);
    }
  };

  return <Dialog open title={t("folderMove.moveFolder")} description={source ? t("folderMove.moveWithAllItsSubfoldersAnd", { count: pathLabel(source.id) }) : t("folderMove.folderNoLongerExistsCloseThis")}
    onClose={() => { if (!locked) onClose(); }}
    footer={<><Button variant="outline" disabled={locked} onClick={onClose}>{t("common.cancel")}</Button><Button disabled={locked || !source} onClick={() => void move()}>{saving ? t("folderMove.moving") : t("folderMove.move")}</Button></>}>
    <div className="flex flex-col gap-3">
      <LabeledSelect label={t("folderMove.destination")} value={destination} disabled={locked} onValueChange={value => {
        setDestination(value);
        setBeforeId('');
        setError('');
      }} options={[{ value: '__root__', label: t("folderMove.topLevel") }, ...destinations.map(folder => ({ value: folder.id, label: pathLabel(folder.id) }))]} />
      <LabeledSelect label={t("folderMove.position")} value={beforeId} disabled={locked} onValueChange={setBeforeId}
        options={[{ value: '', label: t("folderMove.moveToEnd") }, ...siblings.map(folder => ({ value: folder.id, label: t("folderMove.before", { count: pathLabel(folder.id) }) }))]} />
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  </Dialog>;
}
