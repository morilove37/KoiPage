import { Button } from "@/components/ui/button";

import type { useTagsPageState } from "./useTagsPageState";

type Props = Pick<ReturnType<typeof useTagsPageState>,
  "t" | "sort" | "setSort" | "selecting" | "expandedTagIds" | "setExpandedTagIds"
  | "loading" | "deleting" | "tags" | "creating" | "savingEdit" | "setSelecting"
  | "setSelectedIds" | "setEditingId" | "selectedTags" | "visibleTags" | "searching"
  | "setDeleteError" | "setPendingDelete"
>;

export function TagSelectionBar({
  t, sort, setSort, selecting, expandedTagIds, setExpandedTagIds, loading, deleting, tags,
  creating, savingEdit, setSelecting, setSelectedIds, setEditingId, selectedTags, visibleTags,
  searching, setDeleteError, setPendingDelete,
}: Props) {
  return (
    <>
      <select className="tags-sort" aria-label={t("tags.sort")} value={sort} onChange={event => setSort(event.target.value)}>
        <option value="default">{t("tags.sortDefault")}</option>
        <option value="most">{t("tags.sortMost")}</option>
        <option value="least">{t("tags.sortLeast")}</option>
        <option value="name">{t("tags.sortName")}</option>
      </select>
      {!selecting && expandedTagIds.size > 0 && <Button size="sm" variant="ghost" onClick={() => setExpandedTagIds(new Set())}>{t("tags.collapseAll")}</Button>}
      <Button size="sm" variant="outline" disabled={loading || deleting || !tags.length || creating || savingEdit} aria-pressed={selecting} onClick={() => {
        setSelecting(!selecting); setSelectedIds(new Set()); setEditingId(null);
      }}>{selecting ? t("tags.cancelSelect") : t("tags.multiSelect")}</Button>
      {selecting && <>
        <span className="text-xs text-muted-foreground">{t("tags.selectedCount", { selected: selectedTags.length, total: visibleTags.length })}</span>
        <Button size="sm" variant="ghost" disabled={deleting || !visibleTags.length} onClick={() => setSelectedIds(new Set(visibleTags.map(tag => tag.id)))}>{searching ? t("tags.selectAllMatching") : t("common.selectAll")}</Button>
        <Button size="sm" variant="ghost" disabled={deleting || !selectedTags.length} onClick={() => setSelectedIds(new Set())}>{t("tags.clearSelection")}</Button>
        <Button size="sm" variant="destructive" disabled={deleting || !selectedTags.length} onClick={() => { setDeleteError(null); setPendingDelete(selectedTags); }}>{t("tags.deleteSelected", { count: selectedTags.length })}</Button>
      </>}
    </>
  );
}
