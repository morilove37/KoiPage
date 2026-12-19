import { useTranslate } from "@/lib/i18n";
/**
 * 「标签」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。这里刻意保留「点标签跳到
 * 标签管理」的 Link：详情页只负责展示与编辑归属，标签本身的重命名/合并
 * 归标签管理页，跳过去才有一致的上下文。
 */

import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { TagSelector } from '../TagSelector';
import { DetailLoadStatus } from './shared';
import type { Tag } from '@/types/game';

export interface TagsTabProps {
  tags: Tag[];
  allTags: Tag[];
  selectedTagIds: number[];
  onSelectedTagIdsChange: (next: number[]) => void;
  newTagName: string;
  onNewTagNameChange: (value: string) => void;
  pendingTagNames: string[];
  onPendingTagNamesChange: (update: (current: string[]) => string[]) => void;
  tagError: string | null;
  onTagErrorChange: (value: string | null) => void;
  onAddTag: () => void;
  tagCatalogReady: boolean;
  tagCatalog: { loading: boolean; error: string | null; retry: () => void };
  saving: boolean;
  sectionActions: (section: 'tags', label: string) => ReactNode;
  translateTag: (name: string) => string;
}

export function TagsTab({
  tags, allTags, selectedTagIds, onSelectedTagIdsChange,
  newTagName, onNewTagNameChange, pendingTagNames, onPendingTagNamesChange,
  tagError, onTagErrorChange, onAddTag, tagCatalogReady, tagCatalog, saving, sectionActions, translateTag,
}: TagsTabProps) {
  const t = useTranslate();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const choices = useMemo(() => {
    if (!pickerOpen) return [];
    const needle = query.trim().toLocaleLowerCase();
    return allTags.flatMap(tag => {
      const name = translateTag(tag.name);
      if (needle && !name.toLocaleLowerCase().includes(needle) && !tag.name.toLocaleLowerCase().includes(needle)) return [];
      return [{ ...tag, name }];
    });
  }, [allTags, translateTag, query, pickerOpen]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("nav.tags")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">{t("tags.selectATagToViewOther")} </p>
        <div className="flex flex-wrap gap-2">
          {tags.map(tag => (
            <Link
              key={tag.id}
              to={`/tags?tagId=${tag.id}`}
              title={t("tags.viewOnTheTagsPage", { count: translateTag(tag.name) })}
              className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Badge color={tag.color} variant="outline" className="px-3 py-1.5 hover:bg-accent">
                <span title={tag.name}>{translateTag(tag.name)}</span>
              </Badge>
            </Link>
          ))}
          {tagCatalogReady && tags.length === 0 ? <p className="text-xs text-muted-foreground">{t("tags.thisGameHasNoTagsYet")}</p> : null}
        </div>
        {!tagCatalogReady ? <DetailLoadStatus label={t("info.loadingTags")} error={tagCatalog.error} onRetry={tagCatalog.retry} /> : null}
        <fieldset disabled={saving || !tagCatalogReady} className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium">{t("tags.addTag")}</legend>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={event => { event.preventDefault(); onAddTag(); }}
          >
            <Field label={t("tags.tagName")} className="min-w-40 flex-1">
              <Input
                value={newTagName}
                onChange={event => { onNewTagNameChange(event.target.value); onTagErrorChange(null); }}
                onKeyDown={event => {
                  // 中文输入法用 Enter 上屏，此时不能当成「提交」。
                  if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
                }}
                placeholder={t("tags.enterANewOrExistingTag")}
                aria-invalid={tagError ? true : undefined}
                aria-describedby={tagError ? 'game-tag-error' : undefined}
              />
            </Field>
            <Button type="submit" disabled={!newTagName.trim()}>{t("tags.addTag")}</Button>
          </form>
          {tagError ? <p id="game-tag-error" role="alert" className="text-xs text-destructive">{tagError}</p> : null}
          {pendingTagNames.length > 0 ? (
            <div className="flex flex-wrap gap-2" aria-label={t("tags.newTagsToSave")}>
              {pendingTagNames.map(name => (
                <Badge key={name} variant="outline" className="gap-2 px-2.5 py-1">
                  {name}<span className="text-muted-foreground">{t("tags.unsaved")}</span>
                  <button
                    type="button"
                    aria-label={t("tags.removePendingTag", { count: name })}
                    className="rounded px-1 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onPendingTagNamesChange(current => current.filter(item => item !== name))}
                  >×</button>
                </Badge>
              ))}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <details data-disclosure className="group rounded-md border border-border" data-tag-picker
              onToggle={event => setPickerOpen(event.currentTarget.open)}>
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <span className="font-medium">{t("tags.availableTags")}</span>
                <span className="text-muted-foreground">{t("tags.selectionCount", { total: allTags.length, selected: allTags.filter(tag => selectedTagIds.includes(tag.id)).length })} </span>
                <span className="ml-auto inline-flex items-center gap-1 text-muted-foreground">
                  <span className="group-open:hidden">{t("common.expand")}</span>
                  <span className="hidden group-open:inline">{t("common.less")}</span>
                  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none">
                    <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </summary>
              {pickerOpen && <div className="flex flex-col gap-2 border-t border-border px-3 py-3">
                <Input type="search" aria-label={t("tags.searchAvailableTags")} placeholder={t("tags.searchByNameOrOriginalName")} value={query} onChange={event => setQuery(event.target.value)} />
                <p className="text-xs text-muted-foreground">{t("tags.clickToAddOrRemoveTags")} {choices.length}</p>
                <TagSelector
                  allTags={choices}
                  className="max-h-64 overflow-y-auto overscroll-contain p-1"
                  selectedIds={selectedTagIds}
                  onChange={onSelectedTagIdsChange}
                  emptyHint={query ? t("tags.noMatchingTags") : t("tags.noTagsYetEnterAName")}
                />
              </div>}
            </details>
          </div>
        </fieldset>
        {sectionActions('tags', t("tags.saveTags"))}
      </CardContent>
    </Card>
  );
}
