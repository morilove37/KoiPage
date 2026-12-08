import { useEffect, useRef, useState } from 'react';

import { settingsSet } from '@/lib/db';

import { FOLDERS_KEY } from './folders';
import type { LibraryFolder } from './folders';
import { applyLibraryFolders } from './data-store';

export interface FolderUndo {
  before: LibraryFolder[];
  /** Serialized result of the undone operation, used to detect a later edit. */
  after: string;
  revision: number;
  message: string;
}

export interface FolderCommands {
  folderBusy: boolean;
  folderUndo: FolderUndo | null;
  /** Bumped on every successful save; readers use it to drop stale reads. */
  revision: () => number;
  /** True while a save is in flight, so a concurrent read cannot clobber it. */
  saving: () => boolean;
  saveFolders: (next: LibraryFolder[]) => Promise<boolean>;
  commitFolderOperation: (next: LibraryFolder[], message: string) => Promise<boolean>;
  undoFolderOperation: () => Promise<void>;
}

export interface FolderCommandsOptions {
  folders: LibraryFolder[];
  foldersLoaded: boolean;
  setError: (message: string | null) => void;
  setImportNotice: (message: string | null) => void;
}

/**
 * Persisting the folder tree, with a one-step undo.
 *
 * Every mutation goes through `saveFolders`, which serializes on a ref instead
 * of state: two drops in the same tick must not both read the pre-save tree and
 * write back conflicting versions.
 */
export function useFolderCommands({
  folders,
  foldersLoaded,
  setError,
  setImportNotice,
}: FolderCommandsOptions): FolderCommands {
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderUndo, setFolderUndo] = useState<FolderUndo | null>(null);
  const folderSaving = useRef(false);
  const folderRevision = useRef(0);

  useEffect(() => {
    if (!folderUndo) return;
    const timer = window.setTimeout(() => setFolderUndo(null), 8000);
    return () => window.clearTimeout(timer);
  }, [folderUndo]);

  const saveFolders = async (next: LibraryFolder[]): Promise<boolean> => {
    if (folderSaving.current || !foldersLoaded) return false;
    folderSaving.current = true;
    setFolderUndo(null);
    folderRevision.current += 1;
    setFolderBusy(true);
    setError(null);
    try {
      await settingsSet(FOLDERS_KEY, JSON.stringify(next));
      folderRevision.current += 1;
      applyLibraryFolders(next);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      folderSaving.current = false;
      setFolderBusy(false);
    }
  };

  const commitFolderOperation = async (next: LibraryFolder[], message: string): Promise<boolean> => {
    if (JSON.stringify(next) === JSON.stringify(folders)) return true;
    const before = folders;
    if (!(await saveFolders(next))) return false;
    setImportNotice(null);
    setFolderUndo({ before, after: JSON.stringify(next), revision: folderRevision.current, message });
    return true;
  };

  const undoFolderOperation = async () => {
    if (!folderUndo || folderSaving.current) return;
    if (folderUndo.revision !== folderRevision.current || folderUndo.after !== JSON.stringify(folders)) {
      setFolderUndo(null);
      setError('分类已发生其他更改，不能撤销旧操作。');
      return;
    }
    if (await saveFolders(folderUndo.before)) setImportNotice('已撤销文件夹操作。');
  };

  return {
    folderBusy,
    folderUndo,
    revision: () => folderRevision.current,
    saving: () => folderSaving.current,
    saveFolders,
    commitFolderOperation,
    undoFolderOperation,
  };
}
