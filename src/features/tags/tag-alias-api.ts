import { ready } from "@/lib/db";
import { invoke } from "@/lib/logging";

export interface TagAlias {
  id: number;
  tagId: number;
  alias: string;
  tagName: string;
}

export const tagAliasesList = () =>
  ready.then(() => invoke<TagAlias[]>("tag_aliases_list"));

export const tagAliasAdd = (tagId: number, alias: string) =>
  ready.then(() => invoke<TagAlias>("tag_alias_add", { tagId, alias }));

export const tagAliasDelete = (id: number) =>
  ready.then(() => invoke<void>("tag_alias_delete", { id }));

/**
 * Merges `sourceId` into `targetId` and returns the alias row the backend
 * records for the old name, so the page can show where the tag went.
 */
export const tagMerge = (sourceId: number, targetId: number) =>
  ready.then(() => invoke<TagAlias>("tag_merge", { sourceId, targetId }));

/** Aliases grouped by the tag they resolve to. */
export function aliasesByTag(rows: readonly TagAlias[]): Map<number, TagAlias[]> {
  const grouped = new Map<number, TagAlias[]>();
  for (const row of rows) {
    const list = grouped.get(row.tagId);
    if (list) list.push(row);
    else grouped.set(row.tagId, [row]);
  }
  return grouped;
}
