/**
 * Global SFW Safe Mode preferences (localStorage-backed, synchronous on startup).
 */

import type { StorageLike } from './sidebar-preference';

export const SAFE_MODE_KEY = 'koipage.safeMode';

export type SafeModeScope = 'all' | 'nsfw';

export interface SafeModePrefs {
  enabled: boolean;
  scope: SafeModeScope;
  blurScreenshots: boolean;
  disguiseTitle: boolean;
}

export const DEFAULT_SAFE_MODE_PREFS: SafeModePrefs = {
  enabled: false,
  scope: 'all',
  blurScreenshots: true,
  disguiseTitle: false,
};

const NSFW_MARKERS = [
  'r18',
  'r-18',
  '18+',
  'nsfw',
  'eroge',
  'adult',
  'hentai',
  '成人',
  '拔作',
  '色情',
  '限制级',
  '工口',
];

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Access to localStorage can throw when storage is disabled.
  }
  return null;
}

export function normalizeSafeModePrefs(raw: unknown): SafeModePrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SAFE_MODE_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: obj.enabled === true,
    scope: obj.scope === 'nsfw' ? 'nsfw' : 'all',
    blurScreenshots: obj.blurScreenshots !== false,
    disguiseTitle: obj.disguiseTitle === true,
  };
}

export function readSafeModePrefs(storage: StorageLike | null = defaultStorage()): SafeModePrefs {
  if (!storage) return { ...DEFAULT_SAFE_MODE_PREFS };
  try {
    const raw = storage.getItem(SAFE_MODE_KEY);
    if (!raw) return { ...DEFAULT_SAFE_MODE_PREFS };
    return normalizeSafeModePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SAFE_MODE_PREFS };
  }
}

export function writeSafeModePrefs(prefs: SafeModePrefs, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SAFE_MODE_KEY, JSON.stringify(normalizeSafeModePrefs(prefs)));
  } catch {
    // Quota / disabled storage.
  }
}

export function isNsfwTagName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return false;
  return NSFW_MARKERS.some((marker) => normalized.includes(marker));
}
