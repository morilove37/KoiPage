/**
 * Pure state model for `DuplicateMergePanel`.
 *
 * The merge command is per primary record. Previously every single merge was
 * followed by a full `library_duplicates_find` rescan, which is both slow and
 * loses the user's choices for all remaining groups. These helpers update the
 * already-fetched groups locally after each successful merge so a batch can
 * run across every group without a rescan.
 *
 * Invariant relied on by the local update: groups are disjoint (a game id
 * appears in at most one group) and merging only deletes the selected
 * duplicate rows — the primary record and every other group survive as-is.
 */

export interface MergeEntryShape {
  id: number;
  title: string;
}

export interface DuplicateGroupShape<E extends MergeEntryShape = MergeEntryShape> {
  reason: string;
  entries: E[];
}

export interface GroupSelectionShape {
  primaryId: number;
  /** Duplicate records that will be merged into {@link primaryId}. May be empty. */
  duplicateIds: number[];
}

export type MergeSelections = Record<number, GroupSelectionShape>;

export interface MergePlanItem {
  groupIndex: number;
  primaryId: number;
  primaryTitle: string;
  duplicateIds: number[];
}

export interface MergeTotals {
  groups: number;
  mergedCount: number;
  sessionsMoved: number;
  tagsAdded: number;
  routesAdded: number;
  presetsAdded: number;
}

export interface MergeReportShape {
  primaryId?: number;
  mergedCount: number;
  sessionsMoved: number;
  tagsAdded: number;
  routesAdded: number;
  presetsAdded: number;
}

export function emptyMergeTotals(): MergeTotals {
  return { groups: 0, mergedCount: 0, sessionsMoved: 0, tagsAdded: 0, routesAdded: 0, presetsAdded: 0 };
}

/** Default selection: the first record is the primary, all others are merged. */
export function createMergeSelections(groups: ReadonlyArray<DuplicateGroupShape>): MergeSelections {
  const selections: MergeSelections = {};
  groups.forEach((group, index) => {
    const primary = group.entries[0];
    if (!primary) return;
    selections[index] = {
      primaryId: primary.id,
      duplicateIds: group.entries.slice(1).map(entry => entry.id),
    };
  });
  return selections;
}

/**
 * Clamp a stored selection to the entries that still exist. Missing or stale
 * selections fall back to the first remaining entry as primary and an empty
 * duplicate list (never silently selecting records the user did not tick).
 */
export function normalizeSelection<E extends MergeEntryShape>(
  entries: ReadonlyArray<E>,
  selection: GroupSelectionShape | undefined,
): GroupSelectionShape {
  if (entries.length === 0) return { primaryId: -1, duplicateIds: [] };
  const ids = new Set(entries.map(entry => entry.id));
  const primaryId = selection && ids.has(selection.primaryId) ? selection.primaryId : entries[0].id;
  const duplicateIds: number[] = [];
  if (selection) {
    for (const id of selection.duplicateIds) {
      if (id !== primaryId && ids.has(id) && !duplicateIds.includes(id)) duplicateIds.push(id);
    }
  }
  return { primaryId, duplicateIds };
}

/** Every group whose current selection would merge at least one duplicate. */
export function buildMergePlan(
  groups: ReadonlyArray<DuplicateGroupShape>,
  selections: MergeSelections,
): MergePlanItem[] {
  const plan: MergePlanItem[] = [];
  groups.forEach((group, groupIndex) => {
    const raw = selections[groupIndex];
    if (!raw) return;
    const selection = normalizeSelection(group.entries, raw);
    if (selection.duplicateIds.length === 0) return;
    const primaryTitle = group.entries.find(entry => entry.id === selection.primaryId)?.title ?? '';
    plan.push({
      groupIndex,
      primaryId: selection.primaryId,
      primaryTitle,
      duplicateIds: selection.duplicateIds,
    });
  });
  return plan;
}

/** Stable identity of a group snapshot, used to carry batch exclude choices across local updates. */
export function duplicateGroupKey(group: DuplicateGroupShape): string {
  const ids = group.entries.map(entry => entry.id).sort((a, b) => a - b).join(',');
  return `${group.reason}::${ids}`;
}

/**
 * Apply one successful merge to the local snapshot.
 *
 * - Merged duplicate entries disappear from their group.
 * - A group left with fewer than two entries is no longer a duplicate group
 *   and is dropped; indexes of later groups are remapped.
 * - Other groups keep their custom primary/duplicate choices without changes.
 * - In a partially merged group the surviving primary stays primary, and only
 *   duplicates the user had ticked and that still exist remain ticked. Records
 *   the user deliberately left unticked are never auto-selected.
 */
export function applyLocalMerge<G extends DuplicateGroupShape>(
  groups: ReadonlyArray<G>,
  selections: MergeSelections,
  primaryId: number,
  duplicateIds: ReadonlyArray<number>,
): { groups: G[]; selections: MergeSelections } {
  // The primary can never be one of its own duplicates; ignore a malformed list entry.
  const removed = new Set(duplicateIds.filter(id => id !== primaryId));
  const nextGroups: G[] = [];
  const nextSelections: MergeSelections = {};

  groups.forEach((group, oldIndex) => {
    const previous = selections[oldIndex];
    const entries = group.entries.filter(entry => !removed.has(entry.id));
    const touched = entries.length !== group.entries.length;
    if (entries.length < 2) return;

    const newIndex = nextGroups.length;
    nextGroups.push({ ...group, entries });

    let selection: GroupSelectionShape;
    if (touched) {
      const survivingPrimary = previous && entries.some(entry => entry.id === previous.primaryId)
        ? previous.primaryId
        : entries.some(entry => entry.id === primaryId)
          ? primaryId
          : entries[0].id;
      const stillTicked = previous ? previous.duplicateIds : [];
      selection = {
        primaryId: survivingPrimary,
        duplicateIds: entries
          .filter(entry => entry.id !== survivingPrimary && stillTicked.includes(entry.id))
          .map(entry => entry.id),
      };
    } else {
      selection = previous
        ? normalizeSelection(entries, previous)
        : createMergeSelections([{ reason: group.reason, entries }])[0] ?? { primaryId: entries[0].id, duplicateIds: [] };
    }
    nextSelections[newIndex] = selection;
  });

  return { groups: nextGroups, selections: nextSelections };
}

/** Fold a backend report into running totals for a batch of merge calls. */
export function addMergeTotals(totals: MergeTotals, report: MergeReportShape): MergeTotals {
  return {
    groups: totals.groups + 1,
    mergedCount: totals.mergedCount + report.mergedCount,
    sessionsMoved: totals.sessionsMoved + report.sessionsMoved,
    tagsAdded: totals.tagsAdded + report.tagsAdded,
    routesAdded: totals.routesAdded + report.routesAdded,
    presetsAdded: totals.presetsAdded + report.presetsAdded,
  };
}
