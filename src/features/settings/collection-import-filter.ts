/**
 * Pure model for the account-collection import preview list.
 *
 * Kept framework-free so `node --test` can exercise the title search, status
 * filter and "already in library" bookkeeping without a DOM. The backend has no
 * cancel command for a preview request, so cancellation is a front-end token:
 * `createImportRequestGate()` hands out a ticket per request and lets the panel
 * ignore results/errors from tickets the user already cancelled.
 */

export interface ImportTitleFields {
  title: string;
  originalTitle?: string | null;
  developer?: string | null;
  externalId?: string;
  status?: string;
}

export interface ImportFilter {
  status?: string;
  query?: string;
}

export function importItemKey(item: { source: string; externalId: string }): string {
  return `${item.source}:${item.externalId}`;
}

/** Whitespace-separated, lower-cased search terms; blank query → []. */
export function importQueryTerms(query: string): string[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];
  return trimmed.split(/\s+/);
}

/**
 * Every term must appear in at least one of title / original title / developer /
 * external id. This lets "ever17" find both the localized and the original
 * title, and "key vndb" narrow down by developer as well.
 */
export function matchesImportTitle(item: ImportTitleFields, query: string): boolean {
  const terms = importQueryTerms(query);
  if (terms.length === 0) return true;
  const haystack = [item.title, item.originalTitle ?? '', item.developer ?? '', item.externalId ?? '']
    .join('\n')
    .toLowerCase();
  return terms.every(term => haystack.includes(term));
}

export function filterImportItems<T extends ImportTitleFields>(items: ReadonlyArray<T>, filter: ImportFilter = {}): T[] {
  const status = filter.status;
  const query = filter.query ?? '';
  return items.filter(item => {
    if (status && status !== 'all' && item.status !== undefined && item.status !== status) return false;
    return matchesImportTitle(item, query);
  });
}

export function markImportItemsInLibrary<T extends { source: string; externalId: string; alreadyInLibrary: boolean }>(
  items: ReadonlyArray<T>,
  importedKeys: ReadonlySet<string>,
): T[] {
  if (importedKeys.size === 0) return [...items];
  return items.map(item => (importedKeys.has(importItemKey(item)) ? { ...item, alreadyInLibrary: true } : item));
}

export interface ImportRequestGate {
  /** Start a new request; any earlier in-flight ticket becomes stale. */
  begin(): number;
  /** Cancel whatever is in flight; late results for it must be ignored. */
  cancel(): void;
  /** True while `ticket` is still the latest, uncancelled request. */
  isCurrent(ticket: number): boolean;
  /** Number of requests cancelled while they were still in flight. */
  cancelledCount(): number;
}

export function createImportRequestGate(): ImportRequestGate {
  let current = 0;
  let cancelled = 0;
  return {
    begin() {
      current += 1;
      return current;
    },
    cancel() {
      if (current > 0) cancelled += 1;
      current = 0;
    },
    isCurrent(ticket: number) {
      return current > 0 && ticket === current;
    },
    cancelledCount() {
      return cancelled;
    },
  };
}
