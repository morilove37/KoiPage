import { PersistentToast, ToastNotice } from "@/components/Toast";
/**
 * i18n 状态：页面标题、统计摘要、搜索区（含 placeholder / aria-label / 模式切换）、
 * 多选工具条、新建与空态、表头与行内按钮、展开面板说明、删除确认框、以及所有
 * 由页面自己生成的 toast 都已接入 `t()`。
 * 仍保留中文的部分：标签名本身（由 `useLocalizedTags` 的离线词典翻译，与界面
 * 语言是两套机制），以及后端抛出的错误消息（`cause.message` 原样透出）。
 */

import { useEffect, useState } from "react";
import { summariseNames } from "./tag-summary";
import { GeometryIcon } from "@/components/ui/geometry-icon";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

import { refreshLibraryData, useLibraryDataStore } from "@/features/library/data-store";
import { writeTagSearchMode } from "@/features/tags/tag-search";
import type { TagSearchMode } from "@/features/tags/tag-search";
import { BackToTop } from "@/components/ui/back-to-top";
import TagAliasDialog from "./TagAliasDialog";
import TagBatchMergeDialog from "./TagBatchMergeDialog";
import "./tag-games-disclosure.css";
import { TagEntry } from "./TagEntry";
import { TagSelectionBar } from "./TagSelectionBar";
import { TagCreateForm } from "./TagCreateForm";
import { TagGameResults } from "./TagGameResults";
import { TagEditForm } from "./TagEditForm";
import { useTagsPageState } from "./useTagsPageState";

const TAG_RENDER_BATCH = 120;

export default function TagsPage() {
  const {
    headerRef, t, loading, gameMode, tags, matchedGames, searching, visibleTags, selecting,
    createButton, showCreate, setShowCreate, searchRef, search, setSearch, keywords, searchMode,
    setSearchMode, sort, setSort, expandedTagIds, setExpandedTagIds, deleting, creating,
    savingEdit, setSelecting, setSelectedIds, setEditingId, selectedTags, setDeleteError,
    setPendingDelete, error, targetTagId, newName, setNewName, create, popular, editingId,
    revealTag, tagLabel, usageCount, keywordGroups, canFilterGames, filterGamesByKeywords,
    viewMode, gameTags, highlightTagIds, toggleFavorite, sortedTags, maxUsage, selectedIds,
    toggleSelected, toggleExpanded, startEdit, setAliasTag, requestDelete, gamesByTag, editName,
    setEditName, saveEdit, aliasTag, setError, toast, pendingDelete, listSeparator, moreNames,
    deleteError, remove, unusedCandidates, batchMergeOpen, setBatchMergeOpen,
  } = useTagsPageState();
  const [visibleCount, setVisibleCount] = useState(TAG_RENDER_BATCH);
  useEffect(() => {
    setVisibleCount(TAG_RENDER_BATCH);
  }, [search, sort, searchMode]);
  useEffect(() => {
    if (targetTagId === null) return;
    const index = sortedTags.findIndex(tag => tag.id === targetTagId);
    if (index >= visibleCount) setVisibleCount(index + TAG_RENDER_BATCH);
  }, [targetTagId, sortedTags, visibleCount]);
  const handleRevealTag = (id: number) => {
    const index = sortedTags.findIndex(tag => tag.id === id);
    if (index >= visibleCount) setVisibleCount(index + TAG_RENDER_BATCH);
    revealTag(id);
  };
  const renderedTags = sortedTags.slice(0, visibleCount);
  const popularIndex = new Map(popular.map((item, idx) => [item.id, idx]));

  return (
    <div className="tags-page flex flex-col gap-4 p-5">
      <header ref={headerRef} className="page-header -mx-5 -mt-5 -mb-2 space-y-4 px-5 pt-5 pb-2">
        <div className="tags-heading">
          <span className="tags-symbol"><GeometryIcon name="tags" className="size-6" /></span>
          <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">{t("page.tags.title")}</h1>
          <p role="status" className="text-xs text-muted-foreground">
            {loading
              ? t("common.loading")
              : gameMode
                ? t(searchMode === "any" ? "tags.summaryMatchedAny" : "tags.summaryMatched", { tags: tags.length, games: matchedGames.length })
                // `tagSearchSummary()` 里是写死的中文，而那个文件不在本次改动范围，
                // 所以这里用同样的判定条件就地取字典。
                : searching
                  ? t("tags.summaryFiltered", { total: tags.length, matched: visibleTags.length })
                  : t("tags.summary", { count: tags.length })}
          </p>
          </div>
          {!gameMode && !selecting && <Button ref={createButton} aria-expanded={showCreate} aria-controls="tag-create"
            onClick={() => setShowCreate(!showCreate)}>
            <span aria-hidden="true">{showCreate ? "−" : "＋"}</span>{t("tags.create")}
          </Button>}
        </div>

        <div className="tags-tools flex flex-wrap items-center gap-2 border border-border bg-card p-3" data-tag-selection>
          {/* Search -------------------------------------------------------- */}
          <div role="search" className="relative flex min-w-0 flex-1 items-center gap-2">
            <GeometryIcon name="search" className="pointer-events-none absolute left-3 text-muted-foreground" />
            <Input ref={searchRef}
              type="search"
              aria-label={t("tags.search")}
              placeholder={t("tags.searchPlaceholder")}
              maxLength={40}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === "Escape" && search !== "") {
                  event.preventDefault();
                  setSearch("");
                }
              }}
              className="h-9 min-w-0 rounded-xl pl-9"
            />
            {search !== "" ? (
              <Button size="sm" variant="ghost" onClick={() => { setSearch(""); searchRef.current?.focus(); }}>{t("common.clear")}</Button>
            ) : null}
            {keywords.length >= 2 ? (
              <Button
                size="sm"
                variant={searchMode === "all" ? "default" : "outline"}
                aria-pressed={searchMode === "all"}
                title={
                  searchMode === "all"
                    ? t("tags.searchModeAllHint")
                    : t("tags.searchModeAnyHint")
                }
                onClick={() => {
                  const next: TagSearchMode = searchMode === "all" ? "any" : "all";
                  setSearchMode(next);
                  writeTagSearchMode(next);
                }}
              >
                {searchMode === "all" ? t("tags.searchModeAll") : t("tags.searchModeAny")}
              </Button>
            ) : null}
          </div>

          {!gameMode ? (
            <TagSelectionBar t={t} sort={sort} setSort={setSort} selecting={selecting} expandedTagIds={expandedTagIds}
              setExpandedTagIds={setExpandedTagIds} loading={loading} deleting={deleting} tags={tags}
              creating={creating} savingEdit={savingEdit} setSelecting={setSelecting}
              setSelectedIds={setSelectedIds} setEditingId={setEditingId} selectedTags={selectedTags}
              visibleTags={visibleTags} searching={searching} setDeleteError={setDeleteError}
              setPendingDelete={setPendingDelete} setBatchMergeOpen={setBatchMergeOpen} />
          ) : null}
        </div>
      </header>

      {error ? (
        <ToastNotice message={error} />
      ) : null}
      {!loading && unusedCandidates.length > 0 ? (
        <PersistentToast
          key={unusedCandidates.length}
          message={t("tags.unusedNotice", { count: unusedCandidates.length })}
        >
          <Button
            size="sm"
            variant="outline"
            disabled={deleting}
            onClick={() => { setDeleteError(null); setPendingDelete(unusedCandidates); }}
          >
            {t("tags.unusedCleanAction")}
          </Button>
        </PersistentToast>
      ) : null}
      {!loading && !error && targetTagId !== null && !tags.some(tag => tag.id === targetTagId) ? (
        <ToastNotice key={targetTagId} message={t("tags.missing")} />
      ) : null}

      {/* Create ---------------------------------------------------------- */}
      {!gameMode && !selecting && showCreate && (
        <TagCreateForm t={t} newName={newName} creating={creating} setNewName={setNewName} create={create}
          setShowCreate={setShowCreate} createButton={createButton} />
      )}

      {!loading && !searching && !selecting && popular.length > 0 && (
        <section className="tag-favorites" aria-label={t("tags.mostUsed")}>
          <h2><GeometryIcon name="chart" className="size-4"/>{t("tags.mostUsed")}</h2>
          <div>
            {popular.map((tag, index) => (
              <button type="button" key={tag.id} data-hue={index} disabled={editingId !== null}
                onClick={() => handleRevealTag(tag.id)} title={t("tags.expandTag", { name: tagLabel(tag.name) })}>
                <span className="tag-rank" aria-hidden="true">0{index + 1}</span>
                <strong className="truncate">{tagLabel(tag.name)}</strong>
                <span>{t("tags.usedCount", { count: usageCount.get(tag.id) ?? 0 })}</span>
                <GeometryIcon name="tags" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* List ------------------------------------------------------------ */}
      {!loading && tags.length === 0 ? (
        <EmptyState
          icon={<GeometryIcon name="tags" />}
          title={t("tags.emptyTitle")}
          description={t("tags.empty")}
        />
      ) : gameMode ? (
        <TagGameResults matchedGames={matchedGames} t={t} search={search} keywordGroups={keywordGroups}
          setSearchMode={setSearchMode} canFilterGames={canFilterGames} filterGamesByKeywords={filterGamesByKeywords}
          setSearch={setSearch} keywords={keywords} searchMode={searchMode} viewMode={viewMode}
          gameTags={gameTags} highlightTagIds={highlightTagIds} toggleFavorite={toggleFavorite} />
      ) : !loading && visibleTags.length === 0 ? (
        <EmptyState
          title={t("tags.unmatchedTitle", { query: search.trim() })}
          description={
            searchMode === "all" && keywords.length >= 2
              ? canFilterGames
                ? t("tags.unmatchedAllHint")
                : t("tags.unmatchedHint")
              : t("tags.unmatchedHint")
          }
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {searchMode === "all" && canFilterGames ? (
                <Button size="sm" onClick={filterGamesByKeywords}>
                  {t("tags.filterInLibraryAction")}
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => setSearch("")}>{t("tags.clearSearch")}</Button>
            </div>
          }
        />
      ) : (
        <div className="tags-table overflow-hidden border border-border bg-card">
          <div className="tags-columns">
            <span className="flex-1">{t("tags.headerTag")}</span>
            <span className="tags-usage">{t("tags.headerUsage")}</span>
            <span className="tags-actions">{t("tags.headerActions")}</span>
          </div>

          {renderedTags.map(tag => (
            <TagEntry key={tag.id} tag={tag} label={tagLabel(tag.name)}
              hue={popularIndex.get(tag.id) ?? tag.id % 6}
              used={usageCount.get(tag.id) ?? 0} maxUsage={maxUsage} located={targetTagId === tag.id}
              selecting={selecting} selected={selectedIds.has(tag.id)} deleting={deleting}
              expanded={expandedTagIds.has(tag.id) && editingId !== tag.id && !selecting}
              toggleSelected={toggleSelected} toggleExpanded={toggleExpanded} startEdit={startEdit}
              setAliasTag={setAliasTag} requestDelete={requestDelete}
              games={gamesByTag.get(tag.id)} grid={viewMode === "grid"} gameTags={gameTags} toggleFavorite={toggleFavorite}
              editor={editingId === tag.id ? (
                <TagEditForm editName={editName} setEditName={setEditName} saveEdit={saveEdit}
                  setEditingId={setEditingId} savingEdit={savingEdit} t={t} />
              ) : null}
            />
          ))}
          {sortedTags.length > visibleCount ? (
            <div className="flex justify-center border-t border-border p-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setVisibleCount(count => count + TAG_RENDER_BATCH)}
              >
                {t("libraryResults.loadMoreShowingOf", { count: visibleCount, v1: sortedTags.length })}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <BackToTop />

      <TagAliasDialog
        tag={aliasTag}
        tags={tags}
        tagLabel={tagLabel}
        onClose={() => setAliasTag(null)}
        onAliasesChanged={() => setError(null)}
        onMerged={(removedId, targetId) => {
          // G1：把被合并标签的游戏关联原地迁移给目标标签；缓存不认识这对 id 时
          // 才回退到全量刷新，避免目标标签计数与展开列表立刻偏少。
          if (!useLibraryDataStore.getState().mergeCachedTag(removedId, targetId)) {
            void refreshLibraryData();
          }
          setSelectedIds((current) => new Set([...current].filter((id) => id !== removedId)));
          setExpandedTagIds((current) => new Set([...current].filter((id) => id !== removedId)));
          const name = tags.find((tag) => tag.id === targetId)?.name;
          toast(name ? t("tags.merged", { name: tagLabel(name) }) : t("tags.mergedGeneric"));
        }}
      />

      <TagBatchMergeDialog
        open={batchMergeOpen}
        tags={selectedTags}
        usageCount={usageCount}
        tagLabel={tagLabel}
        onClose={() => setBatchMergeOpen(false)}
        onMerged={(removedId, targetId) =>
          useLibraryDataStore.getState().mergeCachedTag(removedId, targetId)
        }
        onStale={() => { void refreshLibraryData(); }}
        onFinished={(outcome, targetId) => {
          const merged = new Set(outcome.merged);
          if (merged.size > 0) {
            setSelectedIds((current) => new Set([...current].filter((id) => !merged.has(id))));
            setExpandedTagIds((current) => new Set([...current].filter((id) => !merged.has(id))));
            const name = tags.find((tag) => tag.id === targetId)?.name;
            toast(name
              ? t("tags.batchMerged", { count: merged.size, name: tagLabel(name) })
              : t("tags.batchMergedGeneric", { count: merged.size }));
          }
          if (outcome.failed.length > 0) {
            setError(t("tags.batchMergeFailed", {
              count: outcome.failed.length,
              names: outcome.failed.map((item) => {
                const tag = tags.find((candidate) => candidate.id === item.id);
                return tag ? tagLabel(tag.name) : String(item.id);
              }).join(listSeparator),
            }));
          }
          if (merged.size > 0 && outcome.failed.length === 0) setSelecting(false);
        }}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        destructive
        busy={deleting}
        title={pendingDelete && pendingDelete.length > 1
          ? t("tags.deleteManyTitle", { count: pendingDelete.length })
          : t("tags.deleteTitle")}
        description={pendingDelete ? <div className="space-y-2">
          <p>{t("tags.deleteBody", {
            count: pendingDelete.length,
            names: summariseNames(pendingDelete.map(tag => tagLabel(tag.name)), listSeparator, moreNames, 12),
          })}</p>
          <p>{t("tags.deleteConfirm")}</p>
          {deleteError && <p role="alert" className="text-destructive">{deleteError}</p>}
        </div> : undefined}
        confirmText={deleting ? t("tags.deleting") : t("tags.confirmDelete")}
        onConfirm={() => void remove()}
        onCancel={() => { if (!deleting) setPendingDelete(null); }}
      />
    </div>
  );
}
