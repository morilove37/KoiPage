import { useTranslate } from "@/lib/i18n";
/**
 * 「启动窗口」 — the launch panel for one game.
 *
 * Two ways in: the one-click launcher (`useGameLauncher.launch`) opens it when
 * the game cannot be started directly (Magpie needs a restart, or the preflight
 * found a blocking problem), and the explicit "带选项启动" entries call
 * `openOptions(game)` to always show it.
 *
 * Configuration ownership: the authoritative editors for the exe path, working
 * directory, arguments, the per-game launch profile and the launch presets
 * live in the detail page's 路径与启动 tab. This dialog does NOT edit those
 * fields. It only offers the launch-time choices the backend persists:
 *  - which preset is active (`launch_preset_activate`), and
 *  - the per-game locale / Magpie / Luna switches.
 * The backend `launch_game` command takes no per-call overrides, so flipping a
 * switch here calls `launch_profile_save` for this game and the UI says so
 * ("saved to this game's launch settings"). Both are the same rows the tab
 * edits, so there is still one source of truth.
 *
 * The paths shown below are the *effective* ones: the active preset replaces
 * the entry point exactly like `launch_game_impl` / `launch_preflight` do
 * (`resolveLaunchTarget` mirrors that rule).
 *
 * Launching is handled by `launchGame`, which starts the process, opens a play
 * session and stamps `last_played_at`. The process-exit watcher on the Rust side
 * closes the session, adds to `play_time_seconds` and emits `game-exited`, which
 * is what the caller uses to refresh the displayed totals.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/Toast";
import { errorMessage } from "@/features/io/io";
import { formatPlayTime } from "@/types/game";
import type { Game } from "@/types/game";
import { gameProcesses } from "./game-process";
import { useGameProcess } from "./useGameProcess";
import { launchProfileGet, launchProfileSave } from './profile-api';
import type { EffectiveLaunchProfile } from './profile-api';
import { launchPresetsGet, launchPresetActivate, emptyPresetSet } from './preset-api';
import type { PresetSet } from './preset-api';
import { presetDisplayName } from './preset-draft';
import { resolveLaunchTarget } from './launch-decision';
import { withLaunchSwitch } from './profile-model';
import type { LaunchSwitchKey } from './profile-model';
import { PreflightPanel } from './PreflightPanel';
import type { PreflightReport } from './preflight-api';
import { requestOpenPaths } from './open-paths';
import { magpieQuit, magpieStatus } from '@/features/tools/io';

export interface LaunchDialogProps {
  open: boolean;
  game: Game;
  onClose: () => void;
  /** Fired after a successful launch or a stop, so the caller can refresh. */
  onLaunched?: () => void;
  /**
   * "前往路径与启动" when the launch is blocked. Callers that own navigation
   * (the detail page) pass a callback that closes the dialog and opens the
   * files tab; when omitted the dialog asks the app shell to navigate via
   * `requestOpenPaths(gameId)` and then closes itself.
   */
  onOpenPaths?: () => void;
}

/** One `label: value` row; `empty` renders in the muted style. */
function Row({ label, value }: { label: string; value: string | null }) {
  const t = useTranslate();
  const missing = !value || value.trim() === "";
  return (
    <div className="grid grid-cols-[30%_1fr] gap-2">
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

export default function LaunchDialog(props: LaunchDialogProps) {
  const [attempt, setAttempt] = useState(0);
  return props.open ? (
    <LaunchSession key={props.game.id + ":" + attempt} {...props} retry={() => setAttempt(n => n + 1)} />
  ) : null;
}

function LaunchSession({
  retry,
  open,
  game,
  onClose,
  onLaunched,
  onOpenPaths,
}: LaunchDialogProps & { retry: () => void }) {
  const t = useTranslate();
  const toast = useToast();
  const process = useGameProcess(game.id, open);
  const launching = process.status === "starting";
  const running = process.status === "running";
  const pid = process.pid;

  const [busy, setBusy] = useState(false);
  /** A launch-time option (preset / switch) is being saved. */
  const [optionBusy, setOptionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [effective, setEffective] = useState<EffectiveLaunchProfile | null>(null);
  const [presets, setPresets] = useState<PresetSet | null>(null);
  const [restartMagpie, setRestartMagpie] = useState(false);
  const [passedRevision, setPassedRevision] = useState<number | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  /** Bumped after a preset/switch change so the preflight is re-read. */
  const [optionsRevision, setOptionsRevision] = useState(0);
  const blocked = passedRevision !== optionsRevision;
  const onPreflight = useCallback((report: PreflightReport | null) => {
    setCheckFailed(report === null);
    setPassedRevision(report?.errors === 0 ? optionsRevision : null);
  }, [optionsRevision]);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    let alive = true;
    setRestartMagpie(false);
    void Promise.all([launchProfileGet(game.id), launchPresetsGet(game.id)]).then(async ([value, set]) => {
      const restart = value.magpie && Boolean(value.profile.scalingMode.trim()) && (await magpieStatus()).running;
      if (alive) { setEffective(value); setPresets(set); setRestartMagpie(restart); }
    }).catch(cause => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, [open, game.id]);

  const target = resolveLaunchTarget(game, presets ?? emptyPresetSet());
  const exePath = target.exePath?.trim() ?? "";
  const ready = Boolean(effective && presets);
  const canLaunch = ready && exePath !== "";
  const disabled = !canLaunch || running || launching || blocked || optionBusy || busy;

  async function start() {
    if (disabled || pending.current) return;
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

  /** Switch the active preset for future launches (persisted by the backend). */
  async function changePreset(index: number | null) {
    if (optionBusy || busy || !presets) return;
    setOptionBusy(true);
    setError(null);
    try {
      const saved = await launchPresetActivate(game.id, index);
      if (!mounted.current) return;
      setPresets(saved);
      window.dispatchEvent(new CustomEvent('launch-presets-changed', { detail: game.id }));
      setOptionsRevision(value => value + 1);
      toast(t("launch.savedToGameSettings"));
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setOptionBusy(false);
    }
  }

  /** Flip one per-game switch; `launch_game` has no override args, so persist it. */
  async function toggleSwitch(key: LaunchSwitchKey) {
    if (optionBusy || busy || !effective) return;
    setOptionBusy(true);
    setError(null);
    try {
      const value = await launchProfileSave(game.id, withLaunchSwitch(effective.profile, key, !effective[key]));
      if (!mounted.current) return;
      setEffective(value);
      setRestartMagpie(false);
      window.dispatchEvent(new CustomEvent('launch-profile-changed', { detail: game.id }));
      // The profile is already saved. Keep launch blocked if status lookup fails.
      setPassedRevision(null);
      const restart = value.magpie && Boolean(value.profile.scalingMode.trim()) && (await magpieStatus()).running;
      if (!mounted.current) return;
      setRestartMagpie(restart);
      setOptionsRevision(count => count + 1);
      toast(t("launch.savedToGameSettings"));
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setOptionBusy(false);
    }
  }

  function goToPaths() {
    if (onOpenPaths) { onOpenPaths(); return; }
    requestOpenPaths(game.id);
    onClose();
  }

  const switches: ReadonlyArray<{ key: LaunchSwitchKey; label: string }> = [
    { key: "locale", label: t("launchProfile.localeEmulator") },
    { key: "magpie", label: "Magpie" },
    { key: "luna", label: "Luna" },
  ];
  const optionsDisabled = busy || optionBusy || launching || running;


  return (
    <Dialog workspaceSize="large"
      open={open}
      onClose={onClose}
      title={t("launch.optionsTitle")}
      description={game.title}
      footer={
        <>
          {running ? (
            <Button variant="outline" loading={busy} onClick={() => void stop()}>{t("launch.stopGame")} </Button>
          ) : null}
          <Button className="mr-auto" variant="ghost" disabled={busy || launching || optionBusy} onClick={goToPaths}>{t("launch.goToPaths")}</Button>
          <Button
            loading={busy || launching}
            disabled={disabled}
            onClick={() => void start()}
            title={!ready ? undefined : canLaunch ? (blocked ? t("launch.resolveThePreflightIssuesFirst") : undefined) : t("launch.noExecutableSet")}
          >
            {launching ? t("home.launching") : running ? t("tools.running") : restartMagpie ? t("launch.quitMagpieAndLaunchGame") : t("home.play")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {restartMagpie ? <p className="rounded-md border border-primary/40 bg-primary/10 p-3 text-xs leading-relaxed">{t("launch.magpieMustRestartToApplyThis")}</p> : null}
        {ready && !canLaunch ? (
          <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs">{t("launch.chooseAndSaveAnExecutableUnder")} </div>
        ) : null}

        {error ? (
          <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        ) : null}

        {checkFailed || (error && (!ready || blocked)) ? (
          <Button variant="outline" disabled={optionsDisabled} onClick={retry}>{t("common.retry")}</Button>
        ) : null}
        <PreflightPanel gameId={game.id} open={open} onReport={onPreflight} revision={optionsRevision} />

        {running ? (
          <div className="flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-xs">
            <span className="inline-block h-2 w-2 rounded-full bg-primary" />
            <span className="font-medium">{t("tools.running")}</span>
            {pid !== null ? (
              <span className="text-muted-foreground">PID {pid}</span>
            ) : null}
          </div>
        ) : null}

        <section aria-label={t("launch.switchesLabel")} className="flex flex-col gap-2">
          {effective ? (
            <div className="divide-y divide-border/60 rounded-xl bg-muted/45 px-3">
              {switches.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={effective[key]}
                  disabled={optionsDisabled}
                  className="flex w-full items-center justify-between gap-3 py-2.5 text-sm font-medium hover:text-primary disabled:opacity-60"
                  onClick={() => void toggleSwitch(key)}
                >
                  {label}
                  <span aria-hidden="true" className={`flex h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors ${effective[key] ? 'bg-primary' : 'bg-muted-foreground/45'}`}>
                    <span className={`size-4 rounded-full bg-white shadow-sm transition-transform ${effective[key] ? 'translate-x-4' : ''}`} />
                  </span>
                </button>
              ))}
            </div>
          ) : error ? null : <p className="text-xs text-muted-foreground">{t("launch.loadingEffectiveSettings")}</p>}
          {presets && presets.presets.length > 0 ? (
            <Field label={t("launch.presetLabel")}>
              <Select
                aria-label={t("launch.presetLabel")}
                size="sm"
                value={presets.active === null ? '' : String(presets.active)}
                disabled={optionsDisabled}
                options={[
                  { value: '', label: t("launchPreset.useTheGameSOwnPaths") },
                  ...presets.presets.map((preset, index) => ({ value: String(index), label: presetDisplayName(preset, index, t) })),
                ]}
                onValueChange={value => void changePreset(value === '' ? null : Number(value))}
              />
            </Field>
          ) : null}
          <p className="text-xs leading-relaxed text-muted-foreground">{t("launch.temporaryOptionsHint")}</p>
        </section>

        <details data-disclosure>
          <summary className="cursor-pointer text-sm font-medium hover:text-primary">{t("launch.launchSettings")}</summary>
          <dl className="mt-3 flex flex-col gap-2">
          <Row label={t("files.executable")} value={target.exePath} />
          <Row label={t("files.workingDirectory")} value={target.workdir} />
          <Row label={t("files.launchArguments")} value={target.launchArgs} />
          <Row label={t("files.savePath")} value={game.savePath} />
          <div className="grid grid-cols-[30%_1fr] gap-2">
            <dt className="text-xs text-muted-foreground">{t("launch.playtimeRecorded")}</dt>
            <dd className="text-xs">{formatPlayTime(game.playTimeSeconds)}</dd>
          </div>
          </dl>
        </details>
      </div>
    </Dialog>
  );
}
