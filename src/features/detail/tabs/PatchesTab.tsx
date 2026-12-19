import { useTranslate } from "@/lib/i18n";
/**
 * 「补丁」分区：已安装补丁管理、本地安装向导（覆盖/差分/独立安装程序）与在线补丁查找。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '@/features/io/io';
import { patchList } from '@/features/patches/api';
import { CustomPatchSourcesDialog } from '@/features/patches/CustomPatchSourcesDialog';
import { InstalledPatchesPanel } from '@/features/patches/InstalledPatchesPanel';
import { PatchFinderPanel } from '@/features/patches/PatchFinderPanel';
import { PatchInstallDialog } from '@/features/patches/PatchInstallDialog';
import type { PatchInstallSeed } from '@/features/patches/PatchInstallDialog';
import type { InstalledPatch } from '@/features/patches/types';
import type { GameDetail } from '@/types/game';

export interface PatchesTabProps {
  game: GameDetail;
  onGameUpdated: () => void;
}

export function PatchesTab({ game, onGameUpdated }: PatchesTabProps) {
  const t = useTranslate();
  const [patches, setPatches] = useState<InstalledPatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [installSeed, setInstallSeed] = useState<PatchInstallSeed | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [finderRevision, setFinderRevision] = useState(0);

  const tRef = useRef(t);
  tRef.current = t;
  const loadSeq = useRef(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const loadPatches = useCallback(async () => {
    const requestId = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const list = await patchList(game.id);
      if (!aliveRef.current || requestId !== loadSeq.current) return;
      setPatches(list);
    } catch (cause) {
      if (!aliveRef.current || requestId !== loadSeq.current) return;
      const msg = errorMessage(cause);
      if (msg.includes('not found') || msg.includes('no such table')) {
        setError(tRef.current("patches.yourKoiPageDesktopBuildIsOutdated", { count: msg }));
      } else {
        setError(msg);
      }
    } finally {
      if (aliveRef.current && requestId === loadSeq.current) setLoading(false);
    }
  }, [game.id]);

  useEffect(() => {
    void loadPatches();
  }, [loadPatches]);

  /**
   * 安装向导同一时间只处理一个种子：弹窗打开期间拖入新文件或下载完成都不能覆盖它，
   * 否则旧种子的 staging 目录会失去引用、变成孤儿解包目录。
   */
  const requestInstall = useCallback((seed: PatchInstallSeed) => {
    setInstallSeed((current) => current ?? seed);
  }, []);

  const openSources = useCallback(() => setSourcesOpen(true), []);
  const closeSources = useCallback(() => setSourcesOpen(false), []);
  const refreshFinder = useCallback(() => setFinderRevision((n) => n + 1), []);

  return (
    <>
      <InstalledPatchesPanel
        patches={patches}
        loading={loading}
        error={error}
        dropDisabled={installSeed !== null}
        onStartInstall={requestInstall}
        onRefresh={() => void loadPatches()}
      />

      <PatchFinderPanel
        key={`patch-finder:${game.id}:${finderRevision}`}
        gameId={game.id}
        installBusy={installSeed !== null}
        onOpenSourcesDialog={openSources}
        onDownloadedForInstall={requestInstall}
      />

      <PatchInstallDialog
        open={installSeed !== null}
        gameId={game.id}
        installPath={game.installPath}
        seed={installSeed}
        onClose={() => setInstallSeed(null)}
        onInstalled={(launcherUpdated) => {
          void loadPatches();
          if (launcherUpdated) {
            onGameUpdated();
          }
        }}
      />

      <CustomPatchSourcesDialog
        open={sourcesOpen}
        onClose={closeSources}
        onSaved={refreshFinder}
      />
    </>
  );
}
