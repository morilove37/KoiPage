/**
 * Pure planning helpers for merging tags. Kept free of React and IPC so the
 * rules can be unit-tested.
 */

export interface MergeCandidate {
  id: number;
  name: string;
}

export interface BatchMergePlan<T extends MergeCandidate> {
  /** Tag that survives the merge. */
  target: T;
  /** Tags that are folded into `target`, in selection order. */
  sources: T[];
}

/**
 * Picks the merge target for a batch of selected tags: the one most games use
 * (so the fewest game-tag rows move), with ties broken by the lowest id, which
 * is the oldest tag and therefore the most likely canonical spelling.
 */
export function planBatchMerge<T extends MergeCandidate>(
  selected: readonly T[],
  usageCount: ReadonlyMap<number, number>,
): BatchMergePlan<T> | null {
  const unique: T[] = [];
  const seen = new Set<number>();
  for (const tag of selected) {
    if (seen.has(tag.id)) continue;
    seen.add(tag.id);
    unique.push(tag);
  }
  if (unique.length < 2) return null;
  let target = unique[0];
  let best = usageCount.get(target.id) ?? 0;
  for (const tag of unique.slice(1)) {
    const used = usageCount.get(tag.id) ?? 0;
    if (used > best || (used === best && tag.id < target.id)) {
      target = tag;
      best = used;
    }
  }
  return { target, sources: unique.filter((tag) => tag.id !== target.id) };
}

export interface MergeOutcome {
  merged: number[];
  failed: Array<{ id: number; message: string }>;
}

/**
 * Merges `sources` into `target` one by one (sequential writes keep SQLite
 * happy and let a failure stop only its own tag). `merge` is the backend call,
 * `onMerged` mirrors the change into the local cache; when it reports `false`
 * the caller should refresh from the database.
 */
export async function runBatchMerge<T extends MergeCandidate>(
  plan: BatchMergePlan<T>,
  merge: (sourceId: number, targetId: number) => Promise<unknown>,
  onMerged: (sourceId: number, targetId: number) => boolean | void,
  onStale?: () => void,
): Promise<MergeOutcome> {
  const merged: number[] = [];
  const failed: MergeOutcome["failed"] = [];
  for (const source of plan.sources) {
    try {
      await merge(source.id, plan.target.id);
      merged.push(source.id);
      if (onMerged(source.id, plan.target.id) === false) onStale?.();
    } catch (cause) {
      failed.push({ id: source.id, message: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  return { merged, failed };
}
