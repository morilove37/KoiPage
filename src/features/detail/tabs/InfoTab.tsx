/**
 * 「基本信息」分区。
 *
 * 从 `GameDetailPage.tsx` 原样搬出，行为不变。搬到独立文件的原因是这块
 * 同时含只读展示（简介/标签预览）与就地编辑表单两套渲染分支，与页面级的
 * 数据加载、启动器、删除确认没有任何耦合。
 */

import type { ReactNode, RefObject } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { BangumiSyncProfilePanel } from '@/features/bangumi-sync/BangumiSyncProfilePanel';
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
  const {
    game, form, onFormChange, error, saving, editingInfo, onStartEditing, editButton, sectionActions,
    description, longDescription, expandedDescription, onToggleDescription,
    previewTags, visibleTags, hiddenTagCount, expandedTags, onToggleTags,
    needsTags, tagCatalogReady, tagCatalog, translateTag: t,
  } = props;

  return (
    <>
      <div className="detail-info-layout" data-editing={editingInfo}>
      <Card className="detail-info min-w-0 rounded-xl">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 sm:px-5">
          <CardTitle className="text-base">{editingInfo ? '编辑资料' : '作品简介'}</CardTitle>
          {!editingInfo ? (
            <Button ref={editButton} size="sm" variant="outline" onClick={onStartEditing}>编辑资料</Button>
          ) : null}
        </CardHeader>
        <CardContent className="sm:px-5 sm:pb-5">
          {editingInfo ? (
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div data-detail-editor className="grid gap-3 sm:grid-cols-2">
                <Field label="标题" className="sm:col-span-2">
                  <Input autoFocus value={form.title} onChange={event => onFormChange({ ...form, title: event.target.value })} />
                </Field>
                <Field label="原名">
                  <Input value={form.originalTitle} onChange={event => onFormChange({ ...form, originalTitle: event.target.value })} />
                </Field>
                <Field label="开发商">
                  <Input value={form.developer} onChange={event => onFormChange({ ...form, developer: event.target.value })} />
                </Field>
                <Field label="评分" hint="0–10，支持小数，留空表示未评分">
                  <Input type="number" min={0} max={10} step="0.01" value={form.rating} onChange={event => onFormChange({ ...form, rating: event.target.value })} />
                </Field>
                <Field label="发售日" hint="YYYY-MM-DD">
                  <Input value={form.releaseDate} onChange={event => onFormChange({ ...form, releaseDate: event.target.value })} />
                </Field>
                <Field label="简介" className="sm:col-span-2">
                  <Textarea className="min-h-40" value={form.description} onChange={event => onFormChange({ ...form, description: event.target.value })} />
                </Field>
                <Field label="原封面路径">
                  <Input value={form.coverPath} onChange={event => onFormChange({ ...form, coverPath: event.target.value })} placeholder="本地绝对路径" />
                </Field>
                <Field label="VNDB ID">
                  <Input value={form.vndbId} onChange={event => onFormChange({ ...form, vndbId: event.target.value })} />
                </Field>
                <Field label="2DFan 作品 ID" hint="在「攻略与关联」分区搜索绑定，也可直接填数字 ID">
                  <Input value={form.twodfanId} onChange={event => onFormChange({ ...form, twodfanId: event.target.value })} placeholder="例如 21" />
                </Field>
                <Field label="备注" className="sm:col-span-2">
                  <Textarea value={form.notes} onChange={event => onFormChange({ ...form, notes: event.target.value })} />
                </Field>
              </div>
              {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
              {sectionActions('info', '保存资料')}
            </fieldset>
          ) : (
            <div className="space-y-3">
              {description ? (
                <>
                  <p id="game-description" className={cn('max-w-[72ch] whitespace-pre-wrap break-words text-sm leading-7', longDescription && !expandedDescription && 'line-clamp-6')}>{description}</p>
                  {longDescription ? (
                    <Button size="sm" variant="ghost" className="px-0 text-primary" aria-expanded={expandedDescription} aria-controls="game-description" onClick={onToggleDescription}>
                      {expandedDescription ? '收起简介' : '展开简介'}
                    </Button>
                  ) : null}
                </>
              ) : <p className="text-sm text-muted-foreground">暂无简介。可编辑资料，或在更多操作中联网获取。</p>}
            </div>
          )}
        </CardContent>
      </Card>
      {!editingInfo && <aside className="detail-extras">
        <Card className="detail-catalog">
          <CardHeader><CardTitle>作品档案</CardTitle></CardHeader>
          <CardContent>
            <dl data-detail-metadata className="detail-metadata">
              <dt>开发商</dt><dd>{game.developer || '未填写'}</dd>
              <dt>发售日</dt><dd>{game.releaseDate || '未填写'}</dd>
              <dt>创建于</dt><dd>{formatDateTime(game.createdAt)}</dd>
              <dt>更新于</dt><dd>{formatDateTime(game.updatedAt)}</dd>
            </dl>
              {previewTags.length > 0 ? (
                <div className="space-y-2 border-t border-border pt-3">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium">
                    <span className="text-muted-foreground">作品标签 · {previewTags.length}</span>
                    <button type="button" className="rounded-md px-2 py-1 text-primary hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring" onClick={props.onManageTags}>管理标签 →</button>
                  </div>
                  <div id="game-tag-preview" className="flex flex-wrap gap-1.5" aria-label="作品标签">
                    {visibleTags.map(tag => (
                      <Badge key={tag.id} color={tag.color} variant="outline" className="max-w-full whitespace-normal [overflow-wrap:anywhere]">{t(tag.name)}</Badge>
                    ))}
                  </div>
                  {hiddenTagCount > 0 ? (
                    <Button size="sm" variant="ghost" className="px-0 text-primary" aria-expanded={expandedTags} aria-controls="game-tag-preview" onClick={onToggleTags}>
                      {expandedTags ? '收起标签' : `另有 ${hiddenTagCount} 个标签`}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {needsTags && !tagCatalogReady ? (
                <DetailLoadStatus label="正在载入标签…" error={tagCatalog.error} onRetry={tagCatalog.retry} />
              ) : null}

            {tagCatalogReady && !previewTags.length && <button type="button" className="mt-3 text-xs text-primary" onClick={props.onManageTags}>添加标签 →</button>}
          </CardContent>
        </Card>
      </aside>}
      {game.notes && !editingInfo ? (
        <Card className="detail-notes">
          <CardHeader><CardTitle>备注</CardTitle></CardHeader>
          <CardContent><p className="whitespace-pre-wrap break-words text-sm leading-6">{game.notes}</p></CardContent>
        </Card>
      ) : null}
      </div>
      <BangumiSyncProfilePanel key={game.id} gameId={game.id} />
    </>
  );
}
