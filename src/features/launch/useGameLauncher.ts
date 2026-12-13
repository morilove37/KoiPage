import { useTranslate } from "../../lib/i18n-runtime.ts";
import { useEffect, useRef, useState } from "react";
import { loadInstallationState, useInstallationStore } from "@/features/installation/store";
import { launchProfileGet } from './profile-api';
import { magpieStatus } from '@/features/tools/io';
import { errorMessage } from "@/features/io/io";
import { useAppStore } from "@/store/app";
import type { Game } from "@/types/game";
import { gameProcesses } from "./game-process";
import { useToast } from "@/components/Toast";

/** Both home and detail use the same click-to-launch behavior. */
export function useGameLauncher(onLaunched?: () => void) {
  const t = useTranslate();
  const [dialogGame, setDialogGame] = useState<Game | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function launch(game: Game) {
    if (pending.current || useAppStore.getState().launching[game.id]) return;
    if (useAppStore.getState().gameProcesses[game.id]?.status === "running") {
      setError(null);
      setDialogGame(game);
      return;
    }
    pending.current = true;
    setError(null);
    try {
      const outcome = await gameProcesses.start(game.id, async () => {
        await loadInstallationState();
        if (useInstallationStore.getState().archived[game.id]) throw new Error(t("useGameLauncher.thisGameIsUninstalledOrArchived"));
        if (!game.exePath?.trim()) throw new Error(t("useGameLauncher.selectAndSaveAnExecutableUnder"));
        const effective = await launchProfileGet(game.id);
        const restartMagpie = effective.magpie && Boolean(effective.profile.scalingMode) && (await magpieStatus()).running;
        // Avoid launching from a page that was left during the preflight.
        if (!mounted.current) return false;
        return !effective.locale && !restartMagpie;
      });
      if (!mounted.current) return;
      if (outcome.kind === "running" || outcome.kind === "panel") {
        setDialogGame(game);
        return;
      }
      if (outcome.kind === "started") { toast(t("useGameLauncher.launched", { count: game.title })); onLaunched?.(); }
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      pending.current = false;
    }
  }

  return { launch, dialogGame, closeDialog: () => setDialogGame(null), error };
}
