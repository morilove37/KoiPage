import type {
  PatchCandidate,
  PatchCategory,
  PatchConflictDetail,
  PatchInstallMode,
} from './types';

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

export function summarizeConflicts(conflicts: PatchConflictDetail[]): string {
  if (conflicts.length === 0) return '';
  const first = conflicts[0];
  if (conflicts.length === 1) {
    return `${first.relPath}：${first.reason}`;
  }
  return `${first.relPath} 等 ${conflicts.length} 个文件存在冲突（${first.reason}）`;
}

export function formatLanguageList(languages: string[]): string {
  if (languages.length === 0) return '';
  const labels: Record<string, string> = {
    'zh-Hans': '简中',
    'zh-Hant': '繁中',
    zh: '中文',
    en: '英文',
    ja: '日文',
    ko: '韩文',
  };
  return languages.map((code) => labels[code] ?? code).join(' / ');
}

export function validateCustomSourceInput(name: string, url: string): string | null {
  if (!name.trim()) return '请输入补丁源名称';
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return '请输入清单地址或本地 JSON 路径';
  if (trimmedUrl.startsWith('http://') || trimmedUrl.startsWith('https://')) {
    try {
      new URL(trimmedUrl);
      return null;
    } catch {
      return '请输入有效的 HTTP/HTTPS 清单地址';
    }
  }
  return null;
}
