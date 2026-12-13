import { useTranslate } from "@/lib/i18n";
import { useRef, useState } from 'react';
import { GeometryIcon } from '@/components/ui/geometry-icon';
import { Button } from '@/components/ui/button';
import { BackButton } from '@/components/ui/back-button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { createFolder, folderPath, getFolderMode, removeFolderTree, renameFolder } from './folders';
import type { LibraryFolder } from './folders';
import type { FolderDropProps } from './useFolderDrag';

interface Props {
  folders: LibraryFolder[];
  active: string;
  busy: boolean;
  society: boolean;
  statusMode: boolean;
  onSelect: (id: string) => void;
  onSociety: () => void;
  onStatus: () => void;
  onClassify: () => void;
  onSave: (folders: LibraryFolder[]) => Promise<boolean>;
  canReset:boolean;
  onReset:()=>Promise<boolean>;
  onMove:()=>void;
  dropProps:(id:string)=>FolderDropProps;
}

/** Keep top-level navigation visible while creating children in the current folder. */
export function FolderPanel({ folders, active, busy, society, statusMode, onSelect, onSociety, onStatus, onClassify, onSave, canReset, onReset, onMove, dropProps }: Props) {
  const t = useTranslate();
  const [editing, setEditing] = useState<{ id?: string; parentId?: string } | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<LibraryFolder | null>(null);
  const [resetting,setResetting]=useState(false);
  const [resetError,setResetError]=useState('');
  const folderRow = useRef<HTMLDivElement>(null);
  const current = society ? undefined : folders.find(folder => folder.id === active);
  const path = current ? folderPath(folders, current.id) : [];
  const contentMode = current ? getFolderMode(folders,current.id) : null;
  const roots = folders.filter(folder => !folder.parentId);
  const openEditor = (id?: string, atRoot = false) => {
    setEditing(id ? {id} : {parentId:atRoot ? undefined : current?.id});
    setName(id ? folders.find(folder => folder.id === id)?.name ?? '' : '');
    setError('');
  };
  const save = async () => {
    if (!editing || busy) return;
    setError('');
    try {
      const next = editing.id ? renameFolder(folders, editing.id, name) : createFolder(folders, name, crypto.randomUUID(), editing.parentId);
      if (await onSave(next)) {
        setEditing(null);
        if (!editing.id) requestAnimationFrame(() => {
          if (folderRow.current) folderRow.current.scrollLeft = folderRow.current.scrollWidth;
        });
      }
      else setError(t("folder.couldNotSaveTryAgain"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <div className="flex flex-col gap-3" aria-label={t("folder.folderNavigation")}>
    <div ref={folderRow} className="flex items-center gap-1 overflow-x-auto rounded-2xl border border-border bg-muted/40 p-1.5 [&>button]:shrink-0 [&>button]:rounded-xl" aria-label={t("folder.foldersAtThisLevel")}>
      <Button variant={society ? 'default' : 'ghost'} aria-pressed={society} onClick={onSociety}><GeometryIcon name="friends" />{t("folder.byStudio")}</Button>
      <Button variant={statusMode ? 'default' : 'ghost'} aria-pressed={statusMode} onClick={onStatus}><GeometryIcon name="chart" />{t("folder.playStatus")}</Button>
      {roots.map(folder => <Button {...dropProps(folder.id)} key={folder.id} variant={path[0]?.id === folder.id ? 'default' : 'ghost'} aria-pressed={path[0]?.id === folder.id} className="folder-drop-target max-w-48" title={folder.name} onClick={() => onSelect(folder.id)}>
        <GeometryIcon name="folder" /><span className="truncate">{folder.name}</span>
      </Button>)}
      <Button variant="outline" className="ml-auto border-dashed text-primary" disabled={busy} aria-label={t("folder.customFolders")} onClick={() => openEditor(undefined, true)}>{t("folder.customFolder")}</Button>
    </div>
    {current?.parentId ? <nav className="flex flex-wrap items-center gap-2 text-sm">
      {current?.parentId ? <BackButton onClick={() => onSelect(current.parentId!)}>{t("folder.upOneLevel")}</BackButton> : null}
      {path.map(folder => <span key={folder.id} className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className="text-muted-foreground/60">/</span>
        {folder.id === current.id
          ? <span aria-current="page" title={folder.name} className="max-w-48 truncate font-medium">{folder.name}</span>
          : <button type="button" title={folder.name} className="max-w-48 truncate text-muted-foreground hover:text-primary" onClick={() => onSelect(folder.id)}>{folder.name}</button>}
      </span>)}
    </nav> : null}
    {current ? <div className="flex flex-wrap items-center gap-2" aria-label={t("folder.folderActions")}>
      {contentMode !== 'games' && contentMode !== 'mixed' ? <Button disabled={busy} title={t("folder.createASubfolderIn", { count: current.name })} onClick={() => openEditor()}>{t("folder.createSubfolder")}</Button> : null}
      {contentMode !== 'folders' ? <Button variant="outline" disabled={busy} onClick={onClassify}>{contentMode === 'games' || contentMode === 'mixed' ? t("folder.manageGames") : t("folder.addGamesDirectly")}</Button> : null}
      <div className="ml-auto flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => openEditor(current.id)}>{t("common.rename")}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onMove}>{t("folderMove.moveFolder")}</Button>
        {contentMode && canReset ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => {setResetError('');setResetting(true);}}>{t("folder.changeType")}</Button> : null}
        <Button variant="ghost" size="sm" disabled={busy} className="text-destructive hover:text-destructive" onClick={() => {setDeleting(current);setError('');}}>{t("folder.deleteFolder")}</Button>
      </div>
    </div> : null}
    <Dialog open={editing !== null} onClose={() => { if (!busy) setEditing(null); }} title={editing?.id ? t("folder.renameFolder") : editing?.parentId ? t("folder.createSubfolder") : t("folder.createFolder")}
      description={!editing?.id ? editing?.parentId ? t("folder.location", { count: folderPath(folders, editing.parentId).map(folder => folder.name).join(' / ') }) : t("folder.locationTopLevel") : undefined}
      footer={<><Button variant="outline" disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</Button><Button disabled={busy || !name.trim()} onClick={() => void save()}>{t("common.save")}</Button></>}>
      <form onSubmit={event => { event.preventDefault(); if (!busy && name.trim()) void save(); }}>
        <Input autoFocus aria-label={t("folder.folderName")} placeholder={t("folder.enterFolderName")} maxLength={40} value={name} onChange={event => setName(event.target.value)} disabled={busy} />
        {error ? <p role="alert" className="mt-2 text-xs text-destructive">{error}</p> : null}
      </form>
    </Dialog>
    <ConfirmDialog open={deleting !== null} title={t("folder.deleteFolder2", { count: deleting?.name ?? '' })}
      description={<span>{t("folder.thisRemovesTheFolderItsSubfolders")}{error ? <span role="alert" className="mt-2 block text-destructive">{error}</span> : null}</span>}
      busy={busy} destructive onCancel={() => {if (!busy) setDeleting(null);}} onConfirm={() => {
        if (!deleting || busy) return;
        void (async () => {
          if (await onSave(removeFolderTree(folders, deleting.id))) {
            if (deleting.parentId) onSelect(deleting.parentId); else onSociety();
            setDeleting(null);
          } else setError(t("folder.couldNotDeleteTryAgain"));
        })();
      }} />
    <ConfirmDialog open={resetting} title={t("folder.chooseADifferentFolderType")} busy={busy} description={<span>{t("folder.thisFolderIsEmptyYouCan")}{resetError?<span role="alert" className="mt-2 block text-destructive">{resetError}</span>:null}</span>}
      confirmText={t("folder.chooseAgain")} onCancel={()=>{if(!busy)setResetting(false);}} onConfirm={()=>{void(async()=>{try{if(await onReset())setResetting(false);else setResetError(t("folder.couldNotSaveTryAgain"));}catch(cause){setResetError(cause instanceof Error?cause.message:String(cause));}})();}} />
  </div>;
}
