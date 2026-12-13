import { useTranslate } from "@/lib/i18n";
/**
 * 「补丁」分区：已安装补丁管理、本地安装向导（覆盖/差分/独立安装程序）与在线补丁查找。
 */

import { useCallback, useEffect, useState } from 'react';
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

  const loadPatches = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await patchList(game.id);
      setPatches(list);
    } catch (cause) {
      const msg = errorMessage(cause);
      if (msg.includes('not found') || msg.includes('no such table')) {
        setError(t("patches.yourKoiPageDesktopBuildIsOutdated", { count: msg }));
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [game.id, t]);

  useEffect(() => {
    void loadPatches();
  }, [loadPatches]);

  return (
    <>
      <InstalledPatchesPanel
        patches={patches}
        loading={loading}
        error={error}
        onStartInstall={(seed) => setInstallSeed(seed)}
        onRefresh={() => void loadPatches()}
      />

      <PatchFinderPanel
        key={`patch-finder:${game.id}:${finderRevision}`}
        gameId={game.id}
        onOpenSourcesDialog={() => setSourcesOpen(true)}
        onDownloadedForInstall={(seed) => setInstallSeed(seed)}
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
        onClose={() => setSourcesOpen(false)}
        onSaved={() => setFinderRevision((n) => n + 1)}
      />
    </>
  );
}
