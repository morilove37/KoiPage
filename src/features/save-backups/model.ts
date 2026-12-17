import { formatDateTime } from "../../lib/date-format.ts";
import { currentTranslate } from "../../lib/i18n-runtime.ts";
export interface SaveBackupConfig {
  beforeLaunch: boolean;
  afterExit: boolean;
  keepAutomatic: number;
}

export interface SaveSnapshot {
  id: string;
  createdAt: string;
  reason: string;
  files: number;
  bytes: number;
  sourcePath: string;
}

export interface AutomaticBackupResult {
  createdAt: string;
  success: boolean;
  message: string;
}

/** 自动探测存档位置的结果（`save_path_detect` 的返回结构）。 */
export interface SaveDetectCandidate {
  path: string;
  reason: string;
  fileCount: number;
  latestModifiedAt: string | null;
  confidence: number;
}
export interface SaveDetectResult {
  engine: string | null;
  candidates: SaveDetectCandidate[];
}

export function parseAutomaticBackupResult(value: string | null): AutomaticBackupResult | null {
  try {
    const parsed: unknown = JSON.parse(value ?? 'null');
    if (!parsed || typeof parsed !== 'object') return null;
    const result = parsed as Partial<AutomaticBackupResult>;
    return typeof result.createdAt === 'string' && typeof result.success === 'boolean' && typeof result.message === 'string'
      ? { createdAt: result.createdAt, success: result.success, message: result.message } : null;
  } catch { return null; }
}

export const DEFAULT_SAVE_BACKUP_CONFIG: SaveBackupConfig = {
  beforeLaunch: false,
  afterExit: false,
  keepAutomatic: 10,
};

export function normalizeSaveBackupConfig(value: unknown): SaveBackupConfig {
  const config = value && typeof value === 'object' ? value as Partial<SaveBackupConfig> : {};
  return {
    beforeLaunch: config.beforeLaunch === true,
    afterExit: config.afterExit === true,
    keepAutomatic: typeof config.keepAutomatic === 'number' && Number.isInteger(config.keepAutomatic)
      ? Math.min(50, Math.max(1, config.keepAutomatic)) : 10,
  };
}

export function snapshotReason(reason: string): string {
  return ({ manual: currentTranslate("snapshot.manualBackup"), beforeLaunch: currentTranslate("snapshot.beforeLaunch"), afterExit: currentTranslate("snapshot.afterNormalExit"), beforeRestore: currentTranslate("snapshot.safetyBackupBeforeRestore") } as Record<string, string>)[reason] ?? reason;
}

export function formatSnapshotSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return currentTranslate("snapshot.unknownSize");
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(1)} ${units[unit]}`;
}

export function snapshotDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatDateTime(date, { hour12: false });
}

/**
 * 存档路径可能是目录，也可能指向某个存档文件；「打开存档源目录」统一解析到目录。
 *
 * 仅凭字符串判断：带尾部斜杠、或不带扩展名的最后一段视为目录；最后一段带扩展名
 * 视为文件，取其父目录（盘符根保留反斜杠，避免 `C:` 变成盘符相对路径）。
 * 路径里混用两种分隔符时，父目录按原样截取，交给系统打开端处理。
 */
export function saveSourceDirectory(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '';
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '');
  if (!withoutTrailing) return trimmed.slice(0, 1);
  if (/[\\/]$/.test(trimmed)) return /^[A-Za-z]:$/.test(withoutTrailing) ? `${withoutTrailing}\\` : withoutTrailing;
  const separator = Math.max(withoutTrailing.lastIndexOf('\\'), withoutTrailing.lastIndexOf('/'));
  const base = withoutTrailing.slice(separator + 1);
  if (separator >= 0 && /\.[^./\\]+$/.test(base)) {
    const parent = withoutTrailing.slice(0, separator);
    if (/^[A-Za-z]:$/.test(parent)) return `${parent}${withoutTrailing[separator]}`;
    return parent || withoutTrailing.slice(0, separator + 1);
  }
  return withoutTrailing;
}

/** One file's presence on each side of a comparison. */
export interface SnapshotDiffEntry {
  path: string;
  beforeBytes: number | null;
  afterBytes: number | null;
}

export interface SnapshotDiff {
  before: SaveSnapshot;
  after: SaveSnapshot;
  added: SnapshotDiffEntry[];
  removed: SnapshotDiffEntry[];
  changed: SnapshotDiffEntry[];
  unchanged: number;
}

/**
 * "无变化" / "新增 3 个，删除 1 个，修改 2 个".
 *
 * Reported as a sentence because the useful answer is almost always "did
 * anything happen at all", and three separate counters make that a puzzle.
 */
export function diffSummary(diff: SnapshotDiff): string {
  const parts = [
    diff.added.length ? currentTranslate("snapshot.added", { count: diff.added.length }) : '',
    diff.removed.length ? currentTranslate("snapshot.deleted", { count: diff.removed.length }) : '',
    diff.changed.length ? currentTranslate("snapshot.modified", { count: diff.changed.length }) : '',
  ].filter(Boolean);
  if (parts.length === 0) return diff.unchanged > 0 ? currentTranslate("snapshot.theBackupsAreIdentical") : currentTranslate("snapshot.bothBackupsAreEmpty");
  return currentTranslate("snapshot.unchangedFiles", { count: parts.join('，'), v1: diff.unchanged });
}
