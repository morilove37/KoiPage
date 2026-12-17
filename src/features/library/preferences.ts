export type ViewMode = 'grid' | 'list';
export type SortKey = 'title' | 'developer' | 'releaseDate' | 'rating' | 'lastPlayedAt' | 'playTime' | 'createdAt' | 'manual' | 'diskSize';
export type SortDirection = 'asc' | 'desc';
export type InstallationFilter = 'all' | 'installed' | 'archived';
import type { TagMatchMode } from './tag-filter';
/**
 * `status` / `developer` / `activeTagIds` are multi-select: an empty array
 * means "all". `tagMode` decides how several tags combine — `any` is the
 * default because widening a selection should never empty the grid.
 */
export interface LibraryFilters { person?: string; installation: InstallationFilter; search: string; status: string[]; favoriteOnly: boolean; activeTagIds: number[]; developer: string[]; tagMode: TagMatchMode }
export interface FilterPreset { name: string; filters: LibraryFilters }
export interface LibraryPreferences { viewMode: ViewMode; sortKey: SortKey; sortDirection: SortDirection; filters: LibraryFilters; presets: FilterPreset[] }
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const text = (v: unknown) => typeof v === 'string' ? v.slice(0, 500) : '';
const STATUS_VALUES = ['unplayed','wishlist','playing','completed','on_hold','dropped'];
/**
 * Read a multi-select filter, migrating the v1 single-string shape to `[value]`.
 *
 * Stored data predates multi-select, so a bare string is a valid legacy value
 * and must keep filtering instead of silently resetting to "all". Arrays are
 * cleaned item by item (invalid statuses dropped, blanks dropped) and deduped
 * because a repeated value would make the count in the trigger lie.
 */
function list(value: unknown, valid: (item: string) => boolean): string[] {
 const items = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
 return [...new Set(items.filter((item): item is string => typeof item === 'string').map(text).filter(item => item !== '' && valid(item)))].slice(0, 500);
}
export function normalizeFilters(value: unknown): LibraryFilters {
 const v = object(value);
 const person = text(v.person);
 return { ...(/^(scenario|art|music|director|chardesign|cv):.+$/.test(person) ? { person } : {}), installation: v.installation === 'installed' || v.installation === 'archived' ? v.installation : 'all', search: text(v.search), status: list(v.status, item => STATUS_VALUES.includes(item)), favoriteOnly: v.favoriteOnly === true, developer: list(v.developer, () => true), activeTagIds: Array.isArray(v.activeTagIds) ? [...new Set(v.activeTagIds.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))].slice(0,500) : [], tagMode: v.tagMode === 'all' ? 'all' : 'any' };
}
export function parseLibraryPreferences(raw: string | null): LibraryPreferences {
 let value: unknown; try { value = raw ? JSON.parse(raw) : {}; } catch { value = {}; }
 const v = object(value);
 const presets: FilterPreset[] = [];
 if (Array.isArray(v.presets)) for (const item of v.presets.slice(0,30)) {
  const p = object(item); const name = text(p.name).trim().slice(0,40);
  if (name && !presets.some(p => p.name === name)) presets.push({ name, filters: normalizeFilters(p.filters) });
 }
 return { viewMode: v.viewMode === 'list' ? 'list' : 'grid', sortKey: ['title','developer','releaseDate','rating','lastPlayedAt','playTime','createdAt','manual','diskSize'].includes(String(v.sortKey)) ? v.sortKey as SortKey : 'title', sortDirection: v.sortDirection === 'desc' ? 'desc' : 'asc', filters: normalizeFilters(v.filters), presets };
}
export function savePreset(p: LibraryPreferences, value: string): LibraryPreferences {
 const name = value.trim().slice(0,40); if (!name) return p;
 const preset = { name, filters: normalizeFilters(p.filters) };
 return { ...p, presets: [...p.presets.filter(item => item.name !== name), preset].slice(-30) };
}
export function visibleSelection(selected: ReadonlySet<number>, visible: ReadonlyArray<{id: number}>): number[] { return visible.filter(game => selected.has(game.id)).map(game => game.id); }
export const LIBRARY_PREFERENCES_KEY = 'galgame.library.preferences.v1';
/**
 * 偏好写入是「最后写入生效」：搜索框每敲一个字都会更新 store，如果每次都
 * JSON.stringify + localStorage.setItem，整份偏好（含预设里的筛选条件）会跟着
 * 每个按键序列化一遍。这里把实际落盘推迟到停顿后，只序列化最新值；同步读取
 * 仍能看到尚未落盘的待写值，页面隐藏/卸载前会立即冲刷，避免丢最后一次修改。
 */
export const LIBRARY_PREFERENCES_WRITE_DELAY_MS = 250;
let pendingPreferences: LibraryPreferences | null = null;
let pendingWriteTimer: ReturnType<typeof setTimeout> | null = null;
let flushListenersInstalled = false;

function flushPendingPreferences(): void {
  if (pendingWriteTimer !== null) {
    clearTimeout(pendingWriteTimer);
    pendingWriteTimer = null;
  }
  const value = pendingPreferences;
  pendingPreferences = null;
  if (!value) return;
  try {
    localStorage.setItem(LIBRARY_PREFERENCES_KEY, JSON.stringify(value));
  } catch { /* Storage may be disabled or full; keep in-memory preferences. */ }
}

function installFlushListeners(): void {
  if (flushListenersInstalled) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  flushListenersInstalled = true;
  // 关闭/刷新/切到后台时把防抖中的最后一次修改落盘。
  window.addEventListener('pagehide', flushPendingPreferences);
  window.addEventListener('beforeunload', flushPendingPreferences);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPendingPreferences();
    });
  }
}

/** 立即把防抖中的偏好写入 localStorage（测试或显式保存时用）。 */
export function flushLibraryPreferences(): void {
  flushPendingPreferences();
}

export function readLibraryPreferences(): LibraryPreferences {
  try {
    // 先确认存储可读：存储被禁时与旧行为一致，回退到默认值而不是返回残余 pending。
    const raw = localStorage.getItem(LIBRARY_PREFERENCES_KEY);
    if (pendingPreferences) return pendingPreferences;
    return parseLibraryPreferences(raw);
  } catch { return parseLibraryPreferences(null); }
}
export function writeLibraryPreferences(value: LibraryPreferences): void {
  pendingPreferences = value;
  installFlushListeners();
  if (pendingWriteTimer !== null) clearTimeout(pendingWriteTimer);
  pendingWriteTimer = setTimeout(() => {
    pendingWriteTimer = null;
    flushPendingPreferences();
  }, LIBRARY_PREFERENCES_WRITE_DELAY_MS);
}
