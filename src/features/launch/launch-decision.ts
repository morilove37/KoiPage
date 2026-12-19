import type { PresetSet } from './preset-api';

/**
 * Pure launch-routing rules, shared by the one-click launcher and its tests.
 *
 * Clicking "play" should start the game directly whenever nothing needs the
 * user's decision — whether locale emulation is enabled or disabled. The rules
 * below keep the launch dialog only for the cases where the user really has to
 * act — Magpie needs a restart, or the read-only preflight found a blocking
 * problem — and allow a one-click start otherwise. Explicit "带选项启动"
 * entries bypass this gate and always open the dialog.
 *
 * The module is plain TypeScript with type-only imports so `node --test` can
 * load it directly (same pattern as `player-state.ts`).
 */

/** The part of `EffectiveLaunchProfile` the decision needs. */
export interface LaunchProfileSnapshot {
  locale: boolean;
  magpie: boolean;
  profile: { scalingMode: string };
}

/** The part of `PreflightReport` the decision needs. */
export interface PreflightSnapshot {
  errors: number;
}

export type DialogReason =
  /** Magpie is running and this game's scaling mode requires a restart. */
  | 'magpie-restart'
  /** The read-only preflight reported at least one blocking error. */
  | 'preflight-errors'
  /** The preflight could not be read, so "ready" cannot be assumed. */
  | 'preflight-unavailable';

export type LaunchRoute =
  | { kind: 'direct' }
  | { kind: 'dialog'; reason: DialogReason };

/**
 * Mirrors the backend: Magpie needs a restart only when this game launches it
 * with its own scaling mode and Magpie is already running. Rust trims the mode
 * before deciding (`!scaling_mode.trim().is_empty()`), so an all-space mode is
 * "no mode", not a restart.
 */
export function magpieNeedsRestart(effective: Pick<LaunchProfileSnapshot, 'magpie' | 'profile'>, magpieRunning: boolean): boolean {
  return effective.magpie && effective.profile.scalingMode.trim() !== '' && magpieRunning;
}

/**
 * Decide whether the next click can start the game directly.
 *
 * Direct launch requires:
 *  - Magpie does not need a restart;
 *  - the read-only preflight reports zero errors (`launch_preflight` checks the
 *    archived flag, the effective executable — including an active preset —,
 *    locale tool availability and script incompatibility).
 *
 * Locale emulation being off or on does not force the dialog: the backend
 * launches directly in both cases, and users who want to flip launch-time
 * switches or presets use "带选项启动". A missing preflight is not treated as
 * "ready": we open the dialog, which re-runs the check and shows why.
 */
export function decideLaunchRoute(input: {
  effective: LaunchProfileSnapshot;
  preflight: PreflightSnapshot | null;
  magpieRunning: boolean;
}): LaunchRoute {
  const { effective, preflight, magpieRunning } = input;
  if (magpieNeedsRestart(effective, magpieRunning)) return { kind: 'dialog', reason: 'magpie-restart' };
  if (preflight === null) return { kind: 'dialog', reason: 'preflight-unavailable' };
  if (preflight.errors > 0) return { kind: 'dialog', reason: 'preflight-errors' };
  return { kind: 'direct' };
}

/** The game's own launch fields, as stored on the game row. */
export interface GameLaunchFields {
  exePath: string | null;
  launchArgs: string | null;
  workdir: string | null;
}

/** What the next launch will actually run, after the active preset is applied. */
export interface ResolvedLaunchTarget {
  /** Active preset index, or `null` when the game's own paths are used. */
  presetIndex: number | null;
  presetName: string | null;
  exePath: string | null;
  launchArgs: string | null;
  workdir: string | null;
}

/**
 * Mirror of the backend's preset resolution (`launch_presets::active_target`
 * followed by `launch_game_impl` / `launch_preflight`).
 *
 * A preset only wins when it is active *and* has a non-empty executable; an
 * active preset with an empty exe path falls back to the game's own paths.
 * When a preset wins it replaces the entry point completely: empty arguments
 * or an empty working directory mean "none" (the working directory then
 * defaults to the executable's folder), NOT "inherit the game's value".
 * The dialog must show exactly what the launcher will use, so this mirrors
 * that behaviour rather than guessing a friendlier fallback.
 */
export function resolveLaunchTarget(game: GameLaunchFields, set: PresetSet): ResolvedLaunchTarget {
  const index = set.active;
  const preset = index === null ? undefined : set.presets[index];
  if (index === null || !preset || preset.exePath === '') {
    return { presetIndex: null, presetName: null, exePath: game.exePath, launchArgs: game.launchArgs, workdir: game.workdir };
  }
  return {
    presetIndex: index,
    presetName: preset.name,
    exePath: preset.exePath,
    launchArgs: preset.launchArgs !== '' ? preset.launchArgs : null,
    workdir: preset.workdir !== '' ? preset.workdir : null,
  };
}
