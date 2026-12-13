import { useTranslate } from "@/lib/i18n";
/**
 * 「基本信息」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。搬到独立文件的原因是这块
 * 同时含只读展示（简介/标签预览）与就地编辑表单两套渲染分支，与页面级的
 * 数据加载、启动器、删除确认没有任何耦合。
 */

import { useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { BangumiSyncProfilePanel } from '@/features/bangumi-sync/BangumiSyncProfilePanel';
import { CreditsPanel } from '../CreditsPanel';
import { NotesViewer } from '@/features/detail/NotesViewer';
import { cn } from '@/lib/utils';
import type { GameDetail, Tag } from '@/types/game';
import { DetailLoadStatus } from './shared';
import { formatDateTime } from './form-state';
import type { FormState } from './form-state';

export interface InfoTabProps {
  game: GameDetail;
  form: FormState;
  onFormChange: (next: FormState) => void;
  error: string | null;
  saving: boolean;
  editingInfo: boolean;
  onStartEditing: () => void;
  /** 编辑按钮的 ref：退出编辑后把焦点还回去，键盘用户不会丢失位置。 */
  editButton: RefObject<HTMLButtonElement>;
  sectionActions: (section: 'info', label: string) => ReactNode;
  description: string;
  longDescription: boolean;
  expandedDescription: boolean;
  onToggleDescription: () => void;
  previewTags: Tag[];
  visibleTags: Tag[];
  hiddenTagCount: number;
  expandedTags: boolean;
  onToggleTags: () => void;
  onManageTags: () => void;
  needsTags: boolean;
  tagCatalogReady: boolean;
  tagCatalog: { loading: boolean; error: string | null; retry: () => void };
  translateTag: (name: string) => string;
}

export function InfoTab(props: InfoTabProps) {
  const t = useTranslate();
  const {
    game, form, onFormChange, error, saving, editingInfo, onStartEditing, editButton, sectionActions,
    description, longDescription, expandedDescription, onToggleDescription,
    previewTags, visibleTags, hiddenTagCount, expandedTags, onToggleTags,
    needsTags, tagCatalogReady, tagCatalog, translateTag,
  } = props;
  const [notesPreview, setNotesPreview] = useState(false);
  const notesRef = useRef<HTMLTextAreaElement>(null);

  const insertSpoiler = () => {
    const el = notesRef.current;
    const current = form.notes;
    if (!el) {
      onFormChange({ ...form, notes: current ? t("info.spoiler", { count: current }) : t("info.spoiler2") });
      return;
    }
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    const selected = current.slice(start, end) || t("info.spoiler3");
    const next = `${current.slice(0, start)}||${selected}||${current.slice(end)}`;
    onFormChange({ ...form, notes: next });
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + 2, start + 2 + selected.length);
    });
  };

  return (
    <>
      <div className="detail-info-layout" data-editing={editingInfo}>
      <Card className="detail-info min-w-0 rounded-xl">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 sm:px-5">
          <CardTitle className="text-base">{editingInfo ? t("info.editDetails") : t("info.synopsis")}</CardTitle>
          {!editingInfo ? (
            <Button ref={editButton} size="sm" variant="outline" onClick={onStartEditing}>{t("info.editDetails")}</Button>
          ) : null}
        </CardHeader>
        <CardContent className="sm:px-5 sm:pb-5">
          {editingInfo ? (
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div data-detail-editor className="grid gap-3 sm:grid-cols-2">
                <Field label={t("info.title")} className="sm:col-span-2">
                  <Input autoFocus value={form.title} onChange={event => onFormChange({ ...form, title: event.target.value })} />
                </Field>
                <Field label={t("info.originalTitle")}>
                  <Input value={form.originalTitle} onChange={event => onFormChange({ ...form, originalTitle: event.target.value })} />
                </Field>
                <Field label={t("info.developer")}>
                  <Input value={form.developer} onChange={event => onFormChange({ ...form, developer: event.target.value })} />
                </Field>
                <Field label={t("relations.rating")} hint={t("info.item010DecimalsAllowedLeaveBlank")}>
                  <Input type="number" min={0} max={10} step="0.01" value={form.rating} onChange={event => onFormChange({ ...form, rating: event.target.value })} />
                </Field>
                <Field label={t("info.releaseDate")} hint="YYYY-MM-DD">
                  <Input value={form.releaseDate} onChange={event => onFormChange({ ...form, releaseDate: event.target.value })} />
                </Field>
                <Field label={t("info.description")} className="sm:col-span-2">
                  <Textarea className="min-h-40" value={form.description} onChange={event => onFormChange({ ...form, description: event.target.value })} />
                </Field>
                <Field label={t("info.originalCoverPath")}>
                  <Input value={form.coverPath} onChange={event => onFormChange({ ...form, coverPath: event.target.value })} placeholder={t("info.absoluteLocalPath")} />
                </Field>
                <Field label="VNDB ID">
                  <Input value={form.vndbId} onChange={event => onFormChange({ ...form, vndbId: event.target.value })} />
                </Field>
                <Field label={t("info.item2dfanGameID")} hint={t("info.searchUnderGuidesAndRelatedGames")}>
                  <Input value={form.twodfanId} onChange={event => onFormChange({ ...form, twodfanId: event.target.value })} placeholder={t("info.eG21")} />
                </Field>
                <Field label={t("route.notes")} hint={t("info.supportsMarkdownHeadingsListsCodeBlocks")} className="sm:col-span-2">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex rounded-md border border-border bg-muted/30 p-0.5 text-xs">
                        <button
                          type="button"
                          aria-pressed={!notesPreview}
                          onClick={() => setNotesPreview(false)}
                          className={cn(
                            'rounded px-2.5 py-1 transition-colors',
                            !notesPreview ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                          )}
                        >{t("common.edit")} </button>
                        <button
                          type="button"
                          aria-pressed={notesPreview}
                          onClick={() => setNotesPreview(true)}
                          className={cn(
                            'rounded px-2.5 py-1 transition-colors',
                            notesPreview ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                          )}
                        >{t("info.preview")} </button>
                      </div>
                      {!notesPreview ? (
                        <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={insertSpoiler}>{t("info.spoiler4")} </Button>
                      ) : null}
                    </div>
                    {notesPreview ? (
                      <div className="min-h-24 rounded-lg border border-border bg-background/50 p-3">
                        <NotesViewer content={form.notes} />
                      </div>
                    ) : (
                      <Textarea
                        ref={notesRef}
                        value={form.notes}
                        onChange={event => onFormChange({ ...form, notes: event.target.value })}
                        placeholder={t("info.routeImpressionsChoicesOrSpoilers")}
                      />
                    )}
                  </div>
                </Field>
              </div>
              {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
              {sectionActions('info', t("friends.saveProfile"))}
            </fieldset>
          ) : (
            <div className="space-y-3">
              {description ? (
                <>
                  <p id="game-description" className={cn('max-w-[72ch] whitespace-pre-wrap break-words text-sm leading-7', longDescription && !expandedDescription && 'line-clamp-6')}>{description}</p>
                  {longDescription ? (
                    <Button size="sm" variant="ghost" className="px-0 text-primary" aria-expanded={expandedDescription} aria-controls="game-description" onClick={onToggleDescription}>
                      {expandedDescription ? t("info.collapseSynopsis") : t("info.expandSynopsis")}
                    </Button>
                  ) : null}
                </>
              ) : <p className="text-sm text-muted-foreground">{t("info.noSynopsisYetEditDetailsOr")}</p>}
            </div>
          )}
        </CardContent>
      </Card>
      {!editingInfo && <aside className="detail-extras">
        <Card className="detail-catalog">
          <CardHeader><CardTitle>{t("info.gameDetails")}</CardTitle></CardHeader>
          <CardContent>
            <dl data-detail-metadata className="detail-metadata">
              <dt>{t("info.developer")}</dt><dd>{game.developer || t("info.notSet")}</dd>
              <dt>{t("info.releaseDate")}</dt><dd>{game.releaseDate || t("info.notSet")}</dd>
              <dt>{t("info.created")}</dt><dd>{formatDateTime(game.createdAt)}</dd>
              <dt>{t("info.updated")}</dt><dd>{formatDateTime(game.updatedAt)}</dd>
            </dl>
              {previewTags.length > 0 ? (
                <div className="space-y-2 border-t border-border pt-3">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium">
                    <span className="text-muted-foreground">{t("info.gameTags")} {previewTags.length}</span>
                    <button type="button" className="rounded-md px-2 py-1 text-primary hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring" onClick={props.onManageTags}>{t("info.manageTags")}</button>
                  </div>
                  <div id="game-tag-preview" className="flex flex-wrap gap-1.5" aria-label={t("info.gameTags2")}>
                    {visibleTags.map(tag => (
                      <Badge key={tag.id} color={tag.color} variant="outline" className="max-w-full whitespace-normal [overflow-wrap:anywhere]">{translateTag(tag.name)}</Badge>
                    ))}
                  </div>
                  {hiddenTagCount > 0 ? (
                    <Button size="sm" variant="ghost" className="px-0 text-primary" aria-expanded={expandedTags} aria-controls="game-tag-preview" onClick={onToggleTags}>
                      {expandedTags ? t("info.collapseTags") : t("info.moreTags", { count: hiddenTagCount })}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {needsTags && !tagCatalogReady ? (
                <DetailLoadStatus label={t("info.loadingTags")} error={tagCatalog.error} onRetry={tagCatalog.retry} />
              ) : null}

            {tagCatalogReady && !previewTags.length && <button type="button" className="mt-3 text-xs text-primary" onClick={props.onManageTags}>{t("info.addTags")}</button>}
          </CardContent>
        </Card>
      </aside>}
      {game.notes && !editingInfo ? (
        <Card className="detail-notes">
          <CardHeader><CardTitle>{t("route.notes")}</CardTitle></CardHeader>
          <CardContent><NotesViewer content={game.notes} /></CardContent>
        </Card>
      ) : null}
      </div>
      <CreditsPanel key={JSON.stringify([game.id, game.vndbId, game.bangumiId])} gameId={game.id} bound={Boolean(game.vndbId || game.bangumiId)} />
      <BangumiSyncProfilePanel key={game.id} gameId={game.id} />
    </>
  );
}
