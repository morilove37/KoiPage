import type { MetadataField } from '@/lib/db';
import { FIELD_ORDER, hasFieldData } from './fields';
import { protectExistingFields } from './protection';

/** Every text field the upstream detail actually has data for. */
export function availableFieldSelection(
  detail: Parameters<typeof hasFieldData>[0] | null,
): Record<MetadataField, boolean> {
  const available = {} as Record<MetadataField, boolean>;
  for (const field of FIELD_ORDER) {
    available[field] = detail !== null && hasFieldData(detail, field);
  }
  return available;
}

/** 「仅补全空字段」: tick only fields that have upstream data and no current value. */
export function missingOnlySelection(
  detail: Parameters<typeof hasFieldData>[0] | null,
  existingValues: Record<string, unknown> | null,
): Record<MetadataField, boolean> {
  return protectExistingFields(availableFieldSelection(detail), existingValues);
}

/** 「全选覆盖（含封面）」: tick every field the upstream detail has data for. */
export function overwriteAllSelection(
  detail: Parameters<typeof hasFieldData>[0] | null,
): Record<MetadataField, boolean> {
  return availableFieldSelection(detail);
}

/**
 * How many things the primary apply button will write: every ticked text
 * field plus the cover (which is cached separately and was previously left
 * out of the count, producing a misleading 「应用所选字段（0）」).
 */
export function applySelectionCount(selectedFields: number, wantsCover: boolean): number {
  return selectedFields + (wantsCover ? 1 : 0);
}

/** Label for the primary apply button, kept pure so it can be unit-tested. */
export function applyButtonLabel(options: {
  draft: boolean;
  outcomeShown: boolean;
  selectedFields: number;
  wantsCover: boolean;
}): string {
  if (options.draft) return '确认是同一作品并导入';
  if (options.outcomeShown) return '再次应用';
  if (options.selectedFields === 0 && options.wantsCover) return '应用封面';
  return `应用所选字段（${applySelectionCount(options.selectedFields, options.wantsCover)}）`;
}
