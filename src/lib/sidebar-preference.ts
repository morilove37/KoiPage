/**
 * 界面级的轻量持久化偏好（localStorage，同步读取，首帧即可用）。
 *
 * 这里的偏好都只影响外壳的「记忆」：侧边栏折叠状态、纯本地模式、侧边栏显隐项。
 * 读取全部包在 try/catch 里——隐私模式、损坏的 JSON、旧版本写入的垃圾值都回退到
 * 默认值，绝不让首帧渲染因为 localStorage 抛错。
 */

export const SIDEBAR_COLLAPSED_KEY = 'koipage.sidebar.collapsed';
export const SOLO_MODE_KEY = 'koipage.solo.mode';
export const SIDEBAR_HIDDEN_KEY = 'koipage.sidebar.hidden';

/** Core routes that can never be hidden so users never lock themselves out. */
export const LOCKED_NAV_PATHS = new Set<string>(['/home', '/library', '/settings']);

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Access to localStorage can throw when storage is disabled.
  }
  return null;
}

export function parseCollapsed(raw: string | null | undefined): boolean {
  return raw === '1' || raw === 'true';
}

export function serializeCollapsed(collapsed: boolean): string {
  return collapsed ? '1' : '0';
}

export function readSidebarCollapsed(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return parseCollapsed(storage.getItem(SIDEBAR_COLLAPSED_KEY));
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_COLLAPSED_KEY, serializeCollapsed(collapsed));
  } catch {
    // Quota / disabled storage: collapsing still works for this session.
  }
}

export function readSoloMode(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return parseCollapsed(storage.getItem(SOLO_MODE_KEY));
  } catch {
    return false;
  }
}

export function writeSoloMode(enabled: boolean, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SOLO_MODE_KEY, serializeCollapsed(enabled));
  } catch {
    // Quota / disabled storage.
  }
}

export function parseHiddenNavPaths(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || LOCKED_NAV_PATHS.has(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      result.push(trimmed);
    }
    return result;
  } catch {
    return [];
  }
}

export function readHiddenNavPaths(storage: StorageLike | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    return parseHiddenNavPaths(storage.getItem(SIDEBAR_HIDDEN_KEY));
  } catch {
    return [];
  }
}

export function writeHiddenNavPaths(paths: readonly string[], storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    const sanitized = paths.filter(path => typeof path === 'string' && !LOCKED_NAV_PATHS.has(path));
    storage.setItem(SIDEBAR_HIDDEN_KEY, JSON.stringify([...new Set(sanitized)]));
  } catch {
    // Quota / disabled storage.
  }
}

export function filterVisibleNavPaths(
  allPaths: readonly string[],
  soloMode: boolean,
  hiddenPaths: readonly string[],
): string[] {
  const hidden = new Set(hiddenPaths);
  return allPaths.filter((path) => {
    if (soloMode && path === '/friends') return false;
    if (LOCKED_NAV_PATHS.has(path)) return true;
    return !hidden.has(path);
  });
}

/** 侧边栏折叠时用于 CSS 与无障碍的稳定数据：图标模式宽度、导航行距。 */
export const SIDEBAR_LAYOUT = {
  expandedWidthRem: 13,
  collapsedWidthRem: 4,
  rowHeightRem: 2.25,
  rowGapRem: 0.25,
  /** 侧栏内边距 p-2 = 0.5rem；滑块绝对定位的 top 偏移。 */
  navPaddingRem: 0.5,
} as const;
