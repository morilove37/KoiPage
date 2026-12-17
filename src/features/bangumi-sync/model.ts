import type { ProfileInput, ResolveChoice, SyncConflict, SyncItem, SyncValue } from './api';

export interface ProfileDraft { subjectId: string; enabled: boolean; rate: string; comment: string; subjectEdited: boolean; enabledEdited: boolean; rateEdited: boolean; commentEdited: boolean }
export function profileDraft(item: SyncItem): ProfileDraft {
  return { subjectId: item.subjectId === null ? '' : String(item.subjectId), enabled: item.enabled,
    rate: item.personalRate === null ? '' : String(item.personalRate), comment: item.personalComment ?? '', subjectEdited: false, enabledEdited: false, rateEdited: false, commentEdited: false };
}
export function rebaseProfileDraft(item: SyncItem, draft: ProfileDraft): ProfileDraft {
  const latest = profileDraft(item);
  return { ...draft, subjectId: draft.subjectEdited ? draft.subjectId : latest.subjectId,
    enabled: draft.enabledEdited ? draft.enabled : latest.enabled,
    rate: draft.rateEdited ? draft.rate : latest.rate, comment: draft.commentEdited ? draft.comment : latest.comment };
}
export function profileInput(item: SyncItem, draft: ProfileDraft): ProfileInput {
  draft = rebaseProfileDraft(item, draft);
  const id = draft.subjectId.trim();
  if (id && (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) throw new Error('Bangumi ID 必须是正整数。');
  const rate = draft.rate.trim();
  if (draft.rateEdited && rate !== '' && (!/^\d+$/.test(rate) || Number(rate) > 10)) throw new Error('我的评分必须为 0–10 的整数；0 表示未评分。');
  return { gameId: item.gameId, expectedRevision: item.revision, subjectId: id ? Number(id) : null, enabled: draft.enabled,
    personalRate: draft.rateEdited ? (rate === '' ? null : Number(rate)) : item.personalRate,
    personalComment: draft.commentEdited ? draft.comment : item.personalComment };
}

/** The three user-editable fields compared side by side in a sync conflict. */
export const CONFLICT_FIELDS = ['status', 'rate', 'comment'] as const;
export type ConflictField = (typeof CONFLICT_FIELDS)[number];
export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

export interface ConflictFieldDiff {
  field: ConflictField;
  /** Raw local value: status is the numeric collection type (or null), rate a 0–10 integer, comment text. */
  local: number | string | null;
  remote: number | string | null;
  /** True when the two sides disagree; this is what the panel highlights. */
  differs: boolean;
  /** True when the backend listed this exact field among the conflicting ones. */
  flagged: boolean;
}

function fieldValue(value: SyncValue, field: ConflictField): number | string | null {
  switch (field) {
    case 'status': return value.collectionType;
    case 'rate': return value.rate;
    case 'comment': return value.comment;
  }
}

/**
 * Build the rows of the side-by-side conflict view. Every editable field gets a
 * row so unchanged values stay visible for context, but only fields whose local
 * and remote values actually differ are highlighted. Backend sentinel fields
 * (`collection`, `remote_changed`) are not rows of their own: they surface as
 * whichever concrete field values differ.
 */
export function conflictFieldDiffs(conflict: Pick<SyncConflict, 'local' | 'remote' | 'fields'>): ConflictFieldDiff[] {
  const flagged = new Set(conflict.fields);
  return CONFLICT_FIELDS.map(field => {
    const local = fieldValue(conflict.local, field);
    const remote = fieldValue(conflict.remote, field);
    return { field, local, remote, differs: local !== remote, flagged: flagged.has(field) };
  });
}

/** Human-readable name of a backend conflict field token, falling back to the raw token. */
export function conflictFieldLabel(field: string, t: TranslateFn): string {
  switch (field) {
    case 'status':
    case 'rate':
    case 'comment':
      return t(`bangumiSync.conflict.field.${field}`);
    case 'collection':
      return t('bangumiSync.conflict.field.collection');
    case 'remote_changed':
      return t('bangumiSync.conflict.field.remoteChanged');
    default:
      return field;
  }
}

/** Display text of one side of a conflict row; the raw stored value is never modified. */
export function conflictFieldText(field: ConflictField, value: number | string | null, t: TranslateFn): string {
  if (field === 'status') {
    switch (value) {
      case null: return t('bangumiSync.status.uncollected');
      case 1: return t('bangumiSync.status.wishlist');
      case 2: return t('bangumiSync.status.completed');
      case 3: return t('bangumiSync.status.playing');
      case 4: return t('bangumiSync.status.onHold');
      case 5: return t('bangumiSync.status.dropped');
      default: return t('bangumiSync.status.unknown', { value: String(value) });
    }
  }
  if (field === 'rate') {
    return typeof value === 'number' && value !== 0 ? String(value) : t('bangumiSync.value.unrated');
  }
  return typeof value === 'string' && value !== '' ? value : t('bangumiSync.value.emptyComment');
}

/** Parse a backend ISO timestamp for formatDateTime(); absent or malformed values return null. */
export function parseSyncTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export interface PendingResolution { choice: ResolveChoice; key: string }
export type PendingResolutions = Record<number, PendingResolution>;
/**
 * Identity of one stored conflict. A saved choice is only shown as pending for
 * the exact conflict snapshot it was made for; once a sync applies it (or the
 * conflict otherwise changes) the pending marker no longer matches.
 */
export function conflictKey(conflict: Pick<SyncConflict, 'local' | 'remote' | 'base' | 'fields'>): string {
  return JSON.stringify([conflict.fields, conflict.local, conflict.remote, conflict.base ?? null]);
}
/** Drop pending choices for games whose conflict is gone or no longer matches the saved snapshot. */
export function prunePendingResolutions(pending: PendingResolutions, items: readonly Pick<SyncItem, 'gameId' | 'conflict'>[]): PendingResolutions {
  const entries = Object.entries(pending);
  if (entries.length === 0) return pending;
  const current = new Map<number, string>();
  for (const item of items) if (item.conflict) current.set(item.gameId, conflictKey(item.conflict));
  const next: PendingResolutions = {};
  let changed = false;
  for (const [rawId, entry] of entries) {
    const id = Number(rawId);
    if (current.get(id) === entry.key) next[id] = entry; else changed = true;
  }
  return changed ? next : pending;
}

export interface ResolveFailure { gameId: number; error: unknown }
export interface ResolveAllResult { resolved: number[]; failed: ResolveFailure[] }

/**
 * Save a resolution for several conflicts one after another without triggering
 * a sync. A single rejected game does not stop the rest of the batch: failures
 * are collected with their original error so the caller can show them.
 */
export async function resolveAllConflicts(
  gameIds: readonly number[],
  choice: ResolveChoice,
  resolve: (gameId: number, choice: ResolveChoice) => Promise<unknown>,
): Promise<ResolveAllResult> {
  const resolved: number[] = [];
  const failed: ResolveFailure[] = [];
  for (const gameId of gameIds) {
    try {
      await resolve(gameId, choice);
      resolved.push(gameId);
    } catch (error) {
      failed.push({ gameId, error });
    }
  }
  return { resolved, failed };
}
