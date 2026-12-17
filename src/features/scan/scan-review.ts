/**
 * Pure helpers behind the scan review step: merging results from several
 * roots, choosing the roots a batch scan should touch, and the "confirm all
 * clean rows" shortcut. Kept free of React/Tauri so they can be unit tested.
 */

import type { ScanRoot } from "@/types/game";

import type { ScanCandidate } from "./types";

/** Minimal row shape needed by {@link confirmSafeRows}. */
export interface ReviewRowLike {
  selected: boolean;
  checked: boolean;
  title: string;
  exePath: string | null;
}

/** Enabled roots that actually have a path, in configured order. */
export function enabledScanTargets(
  roots: ReadonlyArray<Omit<ScanRoot, "enabled"> & { enabled: number | boolean }>,
): Array<{ path: string; maxDepth: number }> {
  return roots
    .filter((root) => root.enabled !== 0 && root.enabled !== false && root.path.trim().length > 0)
    .map((root) => ({
      path: root.path,
      maxDepth: Number.isFinite(root.maxDepth) ? Math.min(64, Math.max(1, Math.trunc(root.maxDepth))) : 3,
    }));
}

function folderKey(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLocaleLowerCase();
}

/** Merge candidate lists from several scans, one entry per game folder. */
export function mergeScanCandidates(...lists: ReadonlyArray<readonly ScanCandidate[]>): ScanCandidate[] {
  const grouped = new Map<string, ScanCandidate>();
  for (const candidate of lists.flat()) {
    const key = folderKey(candidate.folderPath);
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, candidate);
      continue;
    }
    const exePaths = [...current.exePaths];
    for (const exe of candidate.exePaths) {
      if (!exePaths.some((path) => path.toLocaleLowerCase() === exe.toLocaleLowerCase())) {
        exePaths.push(exe);
      }
    }
    grouped.set(key, {
      ...current,
      exePaths,
      alreadyImported: current.alreadyImported || candidate.alreadyImported,
    });
  }
  return [...grouped.values()];
}

/**
 * Tick every pending row that is safe to import without individual review:
 * selected, not yet checked, not already imported, has a title and a launch
 * file, and its title does not collide with another selected row.
 *
 * `duplicates` holds the lower-cased titles that appear more than once among
 * the selected rows (the same set the footer warning is built from).
 */
export function confirmSafeRows<T extends ReviewRowLike>(
  rows: Readonly<Record<string, T>>,
  candidates: ReadonlyArray<Pick<ScanCandidate, "folderPath" | "alreadyImported">>,
  duplicates: ReadonlySet<string>,
): Record<string, T> {
  let next: Record<string, T> | null = null;
  for (const candidate of candidates) {
    if (candidate.alreadyImported) continue;
    const key = candidate.folderPath;
    const row = rows[key];
    if (!row || !row.selected || row.checked) continue;
    const title = row.title.trim();
    if (!title || !row.exePath) continue;
    if (duplicates.has(title.toLowerCase())) continue;
    next ??= { ...rows };
    next[key] = { ...row, checked: true };
  }
  return next ?? (rows as Record<string, T>);
}

/** Count of pending rows that {@link confirmSafeRows} would tick right now. */
export function safeRowCount(
  rows: Readonly<Record<string, ReviewRowLike>>,
  candidates: ReadonlyArray<Pick<ScanCandidate, "folderPath" | "alreadyImported">>,
  duplicates: ReadonlySet<string>,
): number {
  let count = 0;
  for (const candidate of candidates) {
    if (candidate.alreadyImported) continue;
    const row = rows[candidate.folderPath];
    if (!row || !row.selected || row.checked) continue;
    const title = row.title.trim();
    if (!title || !row.exePath) continue;
    if (duplicates.has(title.toLowerCase())) continue;
    count += 1;
  }
  return count;
}
