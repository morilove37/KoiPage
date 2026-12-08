import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';

export interface HotkeySettings {
  enabled: boolean;
  spec: string;
  /** Set when the combination could not be registered (usually already taken). */
  error: string | null;
}

export const hotkeyGet = () => ready.then(() => invoke<HotkeySettings>('hotkey_get'));

export const hotkeySet = (enabled: boolean, spec: string) =>
  ready.then(() => invoke<HotkeySettings>('hotkey_set', { enabled, spec }));
