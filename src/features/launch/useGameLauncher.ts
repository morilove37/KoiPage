import { useTranslate } from "../../lib/i18n-runtime.ts";
import { useEffect, useRef, useState } from "react";
import { loadInstallationState, useInstallationStore } from "@/features/installation/store";
import { launchProfileGet } from './profile-api';
import { launchPresetsGet } from './preset-api';
import { launchPreflight } from './preflight-api';
import type { PreflightReport } from './preflight-api';
import { decideLaunchRoute, magpieNeedsRestart, resolveLaunchTarget } from './launch-decision';
import { magpieStatus } from '@/features/tools/io';
import { errorMessage } from "@/features/io/io";
import { useAppStore } from "@/store/app";
import type { Game } from "@/types/game";
import { gameProcesses } from "./game-process";
import { useToast } from "@/components/Toast";

/** Both home and detail use the same click-to-launch behavior. */
export function useGameLauncher(onLaunched?: () => void) {
  const t = useTranslate();
  const [dialogs, setDialogs] = useState<Game[]>([]);
  const toast = useToast();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  /**
   * One-click launch. Starts the game directly when nothing needs the user's
   * decision (Magpie does not need a restart and preflight reports zero
   * errors); otherwise opens the launch dialog on that game
   * (`outcome.kind === "panel"` from the gate below).
   */
  async function launch(game: Game) {
    if (useAppStore.getState().launching[game.id]) return;
    if (useAppStore.getState().gameProcesses[game.id]?.status === "running") {
      openOptions(game);
      return;
    }
    try {
      const outcome = await gameProcesses.start(game.id, async () => {
        await loadInstallationState();
        if (useInstallationStore.getState().archived[game.id]) throw new Error(t("useGameLauncher.thisGameIsUninstalledOrArchived"));
        // The active preset may supply the executable while the game row has
        // none (same rule as `launch_game` / the preflight), so resolve the
        // target first instead of rejecting on `game.exePath` alone.
        const presets = await launchPresetsGet(game.id);
        if (!resolveLaunchTarget(game, presets).exePath) throw new Error(t("useGameLauncher.selectAndSaveAnExecutableUnder"));
        const effective = await launchProfileGet(game.id);
        const magpieRunning = magpieNeedsRestart(effective, true) && (await magpieStatus()).running;
        // The preflight is read-only and resolves the active preset, the
        // archived flag and the locale tool exactly like `launch_game` does.
        // It is only needed when everything else already allows a direct start.
        let preflight: PreflightReport | null = null;
        if (!magpieNeedsRestart(effective, magpieRunning)) {
          preflight = await launchPreflight(game.id);
        }
        // Avoid launching from a page that was left during the preflight.
        if (!mounted.current) return false;
        // `false` makes the process controller return `{ kind: "panel" }`,
        // which opens the launch dialog below — never a silent no-op.
        return decideLaunchRoute({ effective, preflight, magpieRunning }).kind === 'direct';
      });
      if (!mounted.current) return;
      if (outcome.kind === "running" || outcome.kind === "panel") {
        openOptions(game);
        return;
      }
      if (outcome.kind === "started") { toast(t("useGameLauncher.launched", { count: game.title })); onLaunched?.(); }
    } catch (cause) {
      if (mounted.current) toast(errorMessage(cause));
    }
  }

  /**
   * Explicit "launch with options": always opens the launch dialog for this
   * game, whatever the direct-launch rules would decide. Used by the
   * "带选项启动" entries next to the play buttons.
   */
  function openOptions(game: Game) {
    setDialogs(queue => queue.some(item => item.id === game.id) ? queue : [...queue, game]);
  }

  const dialogGame = dialogs[0] ?? null;
  const closeDialog = () => setDialogs(queue => queue[0] === dialogGame ? queue.slice(1) : queue);
  return { launch, openOptions, dialogGame, closeDialog };
}
