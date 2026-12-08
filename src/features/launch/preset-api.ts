import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';

/** One named entry point for a game: an exe, its arguments and workdir. */
export interface LaunchPreset {
  name: string;
  exePath: string;
  launchArgs: string;
  workdir: string;
}

export interface PresetSet {
  /** Index into `presets`; `null` means "use the game's own paths". */
  active: number | null;
  presets: LaunchPreset[];
}

export const emptyPresetSet = (): PresetSet => ({ active: null, presets: [] });

export const launchPresetsGet = (gameId: number) =>
  ready.then(() => invoke<PresetSet>('launch_presets_get', { gameId }));

export const launchPresetsSave = (gameId: number, set: PresetSet) =>
  ready.then(() => invoke<PresetSet>('launch_presets_save', { gameId, set }));

export const launchPresetActivate = (gameId: number, index: number | null) =>
  ready.then(() => invoke<PresetSet>('launch_preset_activate', { gameId, index }));
