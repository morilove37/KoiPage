import type {
  PatchCandidate,
  PatchCategory,
  PatchConflictDetail,
  PatchInstallMode,
} from './types';
import { currentTranslate } from '../../lib/i18n-runtime.ts';

export const PATCH_CATEGORIES: readonly PatchCategory[] = [
  'translation',
  'r18',
  'official',
  'fix',
  'other',
];

export const PATCH_CATEGORY_LABELS: Record<PatchCategory, string> = {
  translation: '汉化补丁',
  r18: 'R18 / 反和谐',
  official: '官方更新',
  fix: '兼容 / 修复',
  other: '其他补丁',
};

export const PATCH_MODE_LABELS: Record<PatchInstallMode, string> = {
  overlay: '文件覆盖',
  installer: '独立安装程序',
  delta: '二进制差分',
};

export const PATCH_SOURCE_LABELS: Record<string, string> = {
  local: '本地导入',
  vndb: 'VNDB',
  twodfan: '2DFan',
  custom: '自定义源',
  url: '直链下载',
};

export function formatPatchBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let unit = 0;
  while (val >= 1024 && unit < units.length - 1) {
    val /= 1024;
    unit += 1;
  }
  return `${val.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** 界面当前语言下的分类名；`PATCH_CATEGORY_LABELS` 仅作为中文兜底数据保留。 */
export function patchCategoryLabel(category: PatchCategory): string {
  return currentTranslate(`patches.category.${category}`) === `patches.category.${category}`
    ? PATCH_CATEGORY_LABELS[category]
    : currentTranslate(`patches.category.${category}`);
}

export function patchModeLabel(mode: PatchInstallMode): string {
  return currentTranslate(`patches.mode.${mode}`) === `patches.mode.${mode}`
    ? PATCH_MODE_LABELS[mode]
    : currentTranslate(`patches.mode.${mode}`);
}

export function patchSourceLabel(source: string): string {
  const key = `patches.source.${source}`;
  const translated = currentTranslate(key);
  return translated === key ? (PATCH_SOURCE_LABELS[source] ?? source) : translated;
}

export function formatLanguageList(languages: string[]): string {
  const keys: Record<string, string> = {
    'zh-Hans': 'patches.language.zhHans',
    'zh-Hant': 'patches.language.zhHant',
    zh: 'patches.language.zh',
    en: 'patches.language.en',
    ja: 'patches.language.ja',
    ko: 'patches.language.ko',
  };
  return languages.map((code) => (keys[code] ? currentTranslate(keys[code]) : code)).join(' / ');
}

export function summarizeConflicts(conflicts: PatchConflictDetail[]): string {
  if (conflicts.length === 0) return '';
  const first = conflicts[0];
  if (conflicts.length === 1) {
    return currentTranslate('patches.conflictSingle', { path: first.relPath, reason: first.reason });
  }
  return currentTranslate('patches.conflictMany', { path: first.relPath, count: conflicts.length, reason: first.reason });
}

/** 安装预览里单次最多渲染的行数；超出部分由搜索框找出来，而不是丢弃。 */
export const PATCH_PREVIEW_LIMIT = 300;

/**
 * 按相对路径（不区分大小写）筛选预览文件。
 * 返回完整命中列表；调用方再截断到 {@link PATCH_PREVIEW_LIMIT} 渲染。
 */
export function filterPatchFiles<T extends { relPath: string }>(files: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...files];
  return files.filter((file) => file.relPath.toLowerCase().includes(needle));
}

export interface PatchSelectionSummary {
  total: number;
  selected: number;
  added: number;
  overwritten: number;
  allSelected: boolean;
}

/** 以完整清单（而非当前可见/筛选后的行）为准统计勾选情况。 */
export function summarizePatchSelection(
  files: readonly { relPath: string; action: 'added' | 'overwritten' }[],
  selected: ReadonlySet<string>,
): PatchSelectionSummary {
  let added = 0;
  let overwritten = 0;
  for (const file of files) {
    if (!selected.has(file.relPath)) continue;
    if (file.action === 'overwritten') overwritten += 1;
    else added += 1;
  }
  const total = files.length;
  return { total, selected: added + overwritten, added, overwritten, allSelected: total > 0 && added + overwritten === total };
}

/**
 * 覆盖模式在「一个文件都没勾」时不能安装；差分与独立安装程序不受预览勾选影响。
 * 返回阻止安装的原因键（由调用方翻译），可安装时返回 null。
 */
export function patchInstallBlocker(input: {
  mode: PatchInstallMode;
  totalFiles: number;
  selectedFiles: number;
  name: string;
}): 'name' | 'emptySelection' | null {
  if (!input.name.trim()) return 'name';
  if (input.mode === 'overlay' && (input.totalFiles === 0 || input.selectedFiles === 0)) return 'emptySelection';
  return null;
}

export function filterPatchCandidates(
  candidates: PatchCandidate[],
  category: PatchCategory | 'all',
  hideMachineTranslation: boolean,
): PatchCandidate[] {
  return candidates.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (hideMachineTranslation && item.machineTranslation) return false;
    return true;
  });
}

export function validateCustomSourceInput(name: string, url: string): string | null {
  if (!name.trim()) return currentTranslate('patches.enterSourceName');
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return currentTranslate('patches.enterManifestUrl');
  if (trimmedUrl.startsWith('http://') || trimmedUrl.startsWith('https://')) {
    try {
      new URL(trimmedUrl);
      return null;
    } catch {
      return currentTranslate('patches.invalidManifestUrl');
    }
  }
  return null;
}
