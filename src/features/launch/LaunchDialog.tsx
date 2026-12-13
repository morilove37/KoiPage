import { useTranslate } from "@/lib/i18n";
/**
 * 「启动窗口」 — the launch panel for one game.
 *
 * The backend launcher (`launch_game` / `stop_game`) has existed since early on,
 * but until now nothing in the UI called it: the detail page only had a 启动参数
 * text field. This dialog is that missing entry point.
 *
 * It is deliberately **read-only about configuration**. The exe path, working
 * directory and arguments are edited in the detail page's 路径与启动 tab; letting
 * both places write them would mean two sources of truth for the same fields and
 * a save in one silently discarding the other.
 *
 * Launching is handled by `launchGame`, which starts the process, opens a play
 * session and stamps `last_played_at`. The process-exit watcher on the Rust side
 * closes the session, adds to `play_time_seconds` and emits `game-exited`, which
 * is what the caller uses to refresh the displayed totals.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { errorMessage } from "@/features/io/io";
import { formatPlayTime } from "@/types/game";
import type { Game } from "@/types/game";
import { gameProcesses } from "./game-process";
import { useGameProcess } from "./useGameProcess";
import { launchProfileGet } from './profile-api';
import type { EffectiveLaunchProfile } from './profile-api';
import { PreflightPanel } from './PreflightPanel';
import type { PreflightReport } from './preflight-api';
import { magpieQuit, magpieStatus } from '@/features/tools/io';

export interface LaunchDialogProps {
  open: boolean;
  game: Game;
  onClose: () => void;
  /** Fired after a successful launch or a stop, so the caller can refresh. */
  onLaunched?: () => void;
}

/** One read-only `label: value` row; `empty` renders in the muted style. */
function Row({ label, value }: { label: string; value: string | null }) {
  const t = useTranslate();
  const missing = !value || value.trim() === "";
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={
          missing
            ? "break-all text-xs italic text-muted-foreground"
            : "break-all font-mono text-xs"
        }
      >
        {missing ? t("launch.notSet") : value}
      </dd>
    </div>
  );
}

export default function LaunchDialog({
  open,
  game,
  onClose,
  onLaunched,
}: LaunchDialogProps) {
  const t = useTranslate();
  const process = useGameProcess(game.id, open);
  const launching = process.status === "starting";
  const running = process.status === "running";
  const pid = process.pid;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [effective, setEffective] = useState<EffectiveLaunchProfile | null>(null);
  const [restartMagpie, setRestartMagpie] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const onPreflight = useCallback((report: PreflightReport | null) => {
    setBlocked(Boolean(report && report.errors > 0));
  }, []);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const exePath = game.exePath?.trim() ?? "";
  const canLaunch = exePath !== "";

  useEffect(() => {
    if (!open) return;
    setError(null);
    let alive = true;
    setRestartMagpie(false);
    void launchProfileGet(game.id).then(async value => {
      const restart = value.magpie && Boolean(value.profile.scalingMode) && (await magpieStatus()).running;
      if (alive) { setEffective(value); setRestartMagpie(restart); }
    }).catch(cause => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, [open, game.id]);

  async function start() {
    if (!canLaunch || running || launching || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (restartMagpie) {
        await magpieQuit();
        if ((await magpieStatus()).running) throw new Error(t("launch.magpieIsStillRunningQuitIt"));
        if (mounted.current) setRestartMagpie(false);
      }
      const outcome = await gameProcesses.start(game.id);
      if (mounted.current && outcome.kind === "started") onLaunched?.();
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function stop() {
    if (pending.current || launching) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const stopped = await gameProcesses.stop(game.id);
      if (!mounted.current) return;
      if (!stopped) {
        // Not an error: the process may already have exited on its own.
        setError(t("launch.noRunningProcessFoundItMay"));
      }
      onLaunched?.();
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("home.play")}
      description={game.title}
      footer={
        <>
          {running ? (
            <Button variant="outline" loading={busy} onClick={() => void stop()}>{t("launch.stopGame")} </Button>
          ) : null}
          <Button variant="outline" onClick={onClose} disabled={busy}>{t("common.close")} </Button>
          <Button
            loading={busy || launching}
            disabled={!canLaunch || running || blocked}
            onClick={() => void start()}
            title={canLaunch ? (blocked ? t("launch.resolveThePreflightIssuesFirst") : undefined) : t("launch.noExecutableSet")}
          >
            {launching ? t("home.launching") : running ? t("tools.running") : restartMagpie ? t("launch.quitMagpieAndLaunchGame") : t("home.play")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {restartMagpie ? <p className="rounded-md border border-primary/40 bg-primary/10 p-3 text-xs leading-relaxed">{t("launch.magpieMustRestartToApplyThis")}</p> : null}
        {!canLaunch ? (
          <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs">{t("launch.chooseAndSaveAnExecutableUnder")} </div>
        ) : null}

        {error ? (
          <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        ) : null}

        <PreflightPanel gameId={game.id} open={open} onReport={onPreflight} />

        {running ? (
          <div className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-xs">
            <span className="inline-block h-2 w-2 rounded-full bg-primary" />
            <span className="font-medium">{t("tools.running")}</span>
            {pid !== null ? (
              <span className="text-muted-foreground">PID {pid}</span>
            ) : null}
          </div>
        ) : null}

        <dl className="flex flex-col gap-3">
          {effective ? <Row label={t("launch.launchSettings")} value={t("launch.localeEmulationMagpieLuna", { count: effective.locale ? t("launch.on") : t("common.close"), v1: effective.magpie ? t("launch.on") : t("common.close"), v2: effective.luna ? t("launch.on") : t("common.close") })} /> : null}
          <Row label={t("files.executable")} value={game.exePath} />
          <Row label={t("files.workingDirectory")} value={game.workdir} />
          <Row label={t("files.launchArguments")} value={game.launchArgs} />
          <Row label={t("files.savePath")} value={game.savePath} />
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">{t("launch.playtimeRecorded")}</dt>
            <dd className="text-xs">{formatPlayTime(game.playTimeSeconds)}</dd>
          </div>
        </dl>

        <p className="text-xs text-muted-foreground">{t("launch.theWorkingDirectoryDefaultsToThe")} </p>
      </div>
    </Dialog>
  );
}
