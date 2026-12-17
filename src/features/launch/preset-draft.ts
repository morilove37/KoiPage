import type { LaunchPreset, PresetSet } from './preset-api';

/**
 * Pure draft helpers for the launch-preset editor.
 *
 * The editor keeps a working copy that differs from the last saved baseline
 * until "Save profiles" is pressed. Switching the active preset or removing
 * the active preset used to overwrite that working copy silently; these
 * helpers let the component compare the draft with the baseline and compute
 * the next state without touching the backend. Plain TypeScript with a
 * type-only import so `node --test` loads it directly.
 */

/** Structural equality of the four saved fields of one preset. */
export function samePreset(a: LaunchPreset, b: LaunchPreset): boolean {
  return a.name === b.name && a.exePath === b.exePath && a.launchArgs === b.launchArgs && a.workdir === b.workdir;
}

/** Whether the working copy differs from the saved baseline (dirty draft). */
export function samePresetSet(a: PresetSet, b: PresetSet): boolean {
  return a.active === b.active && a.presets.length === b.presets.length && a.presets.every((preset, index) => samePreset(preset, b.presets[index]));
}

/**
 * Remove one preset from a working copy. Mirrors what the editor always did
 * locally: removing the active preset clears the selection, removing an
 * earlier preset shifts the active index down, later presets keep it.
 */
export function removePresetAt(set: PresetSet, index: number): PresetSet {
  const presets = set.presets.filter((_, position) => position !== index);
  const active = set.active === null ? null
    : set.active === index ? null
    : set.active > index ? set.active - 1 : set.active;
  return { active, presets };
}

/**
 * Label for a preset row: its trimmed name, or the positional default
 * ("Profile N") when the name is blank. `translate` is passed in so this
 * module never holds a language table.
 */
export function presetDisplayName(preset: LaunchPreset, index: number, translate: (key: string, params?: Record<string, string | number>) => string): string {
  const name = preset.name.trim();
  return name !== '' ? name : translate('launchPreset.profile', { count: index + 1 });
}
