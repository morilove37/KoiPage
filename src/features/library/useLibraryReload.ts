import { useCallback, useEffect, useRef } from 'react';

import { loadInstallationState, refreshInstallationState } from '@/features/installation/store';
import { useAppStore } from '@/store/app';

import { applyLibraryFolders, ensureLibraryData, readLibraryFolders, refreshLibraryData, useLibraryDataStore } from './data-store';

export interface LibraryReloadOptions {
  folderPage: boolean;
  setError: (message: string | null) => void;
  /** Current folder-save generation, so a slow read cannot clobber a save. */
  revision: () => number;
  saving: () => boolean;
}

/**
 * Keeps the shared rows fresh without blanking the grid.
 *
 * `refreshLibraryData` keeps whatever is already cached on screen while the new
 * rows arrive, so every caller that used to blank the page — the refresh button,
 * a delete, a batch edit, a launch, a metadata apply — now swaps the data in
 * place instead of flashing "载入中…".
 */
export function useLibraryReload({ folderPage, setError, revision, saving }: LibraryReloadOptions): () => Promise<void> {
  const reload = useCallback(async () => {
    const current = revision();
    setError(null);
    const foldersTask = folderPage ? readLibraryFolders() : Promise.resolve(null);
    await Promise.all([
      refreshLibraryData(),
      refreshInstallationState().catch((cause) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      }),
    ]);
    const nextFolders = await foldersTask.catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
      return null;
    });
    if (nextFolders && !saving() && current === revision()) applyLibraryFolders(nextFolders);
    // `revision`/`saving` read refs, so only the page kind can change the shape
    // of this read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderPage]);

  // Join the startup prefetch. Mounting this page never refetches rows that are
  // already cached, which is what made every navigation show "载入中…".
  useEffect(() => {
    void ensureLibraryData();
    void loadInstallationState().catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
    if (folderPage && !useLibraryDataStore.getState().foldersLoaded) {
      void readLibraryFolders().then(applyLibraryFolders).catch((cause) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderPage]);

  /** Play sessions changed (game exited, metadata refreshed): swap rows quietly. */
  const playTimeRevision = useAppStore((state) => state.playTimeRevision);
  const seenPlayTimeRevision = useRef(playTimeRevision);
  useEffect(() => {
    if (seenPlayTimeRevision.current === playTimeRevision) return;
    seenPlayTimeRevision.current = playTimeRevision;
    void refreshLibraryData();
  }, [playTimeRevision]);

  return reload;
}
