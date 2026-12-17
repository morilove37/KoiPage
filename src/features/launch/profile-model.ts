export type LaunchSwitch = 'inherit' | 'on' | 'off';
export interface LaunchProfile {
  locale: LaunchSwitch;
  magpie: LaunchSwitch;
  luna: LaunchSwitch;
  localeSource: 'inherit' | 'bundled' | 'custom';
  localePath: string;
  scalingMode: string;
}
export function normalizeLaunchProfile(value: unknown): LaunchProfile {
  const p = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const flag = (v: unknown): LaunchSwitch => v === 'on' || v === 'off' ? v : 'inherit';
  return {
    locale: flag(p.locale), magpie: flag(p.magpie), luna: flag(p.luna),
    localeSource: p.localeSource === 'bundled' || p.localeSource === 'custom' ? p.localeSource : 'inherit',
    localePath: typeof p.localePath === 'string' ? p.localePath : '',
    scalingMode: typeof p.scalingMode === 'string' ? p.scalingMode : '',
  };
}
export function effectiveFlag(override: LaunchSwitch, inherited: boolean): boolean {
  return override === 'inherit' ? inherited : override === 'on';
}

/** The three per-game on/off/inherit switches. */
export type LaunchSwitchKey = 'locale' | 'magpie' | 'luna';

/**
 * The profile after flipping one switch in the launch dialog.
 *
 * The backend `launch_game` command takes no per-call overrides: it always
 * reads the game's saved profile. Flipping a switch in the dialog therefore
 * writes an explicit `on`/`off` to this game's profile (which replaces
 * "inherit from global" for that switch) — the dialog labels it that way.
 */
export function withLaunchSwitch(profile: LaunchProfile, key: LaunchSwitchKey, enabled: boolean): LaunchProfile {
  return { ...profile, [key]: enabled ? 'on' : 'off' };
}

/** Whether two profiles hold the same saved values (used to detect dirty edits). */
export function sameLaunchProfile(a: LaunchProfile, b: LaunchProfile): boolean {
  return a.locale === b.locale && a.magpie === b.magpie && a.luna === b.luna
    && a.localeSource === b.localeSource && a.localePath === b.localePath && a.scalingMode === b.scalingMode;
}
