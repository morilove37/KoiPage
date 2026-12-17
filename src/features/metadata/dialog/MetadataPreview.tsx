/**
 * 详情预览 + 字段勾选。
 *
 * 这是整个对话框里最长的一段：封面、评分、标签、署名、简介来源切换、
 * 逐字段勾选、封面勾选、标签写入方式。拆出来的价值在于——改「哪些字段
 * 可以写」时只需要打开这一个文件，不必在搜索逻辑里穿行。
 */

import { openUrl } from "@tauri-apps/plugin-opener";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CoverImage } from "@/components/ui/cover-image";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  MetadataCandidate,
  MetadataDetail,
  MetadataField,
  MetadataProvider,
  MetadataTagMode,
} from "@/lib/db";
import { cn } from "@/lib/utils";

import {
  FIELD_LABELS,
  FIELD_NOTES,
  FIELD_ORDER,
  errorMessage,
  fieldPreview,
  formatScore,
  formatSourceRating,
  hasFieldData,
  providerLabel,
  titleFor,
  type MetadataTitlePreference,
} from "../fields";
import { TwoDfanVerification } from "../TwoDfanVerification";
import type { MetadataIdLookup } from "../id-lookup";

const TAG_MODE_OPTIONS: ReadonlyArray<{ value: MetadataTagMode; label: string }> = [
  { value: "merge", label: "合并到现有标签（推荐）" },
  { value: "replace", label: "替换现有标签" },
];

export interface MetadataPreviewProps {
  detailLoading: boolean;
  detailError: string | null;
  selected: MetadataCandidate | null;
  idLookup?: MetadataIdLookup | null;
  detail: MetadataDetail | null;
  /** Detail after the description choice + title preference have been applied. */
  detailForWrite: MetadataDetail | null;
  /** Same as `detailForWrite`, but with tags passed through the offline dictionary. */
  displayDetail: MetadataDetail | null;
  titlePreference: MetadataTitlePreference;
  descriptionOptions: ReadonlyArray<{ source: MetadataProvider | null; language: string | null; text: string }>;
  descriptionChoiceValue: string;
  onDescriptionChoice: (value: string) => void;
  defaultSource: MetadataProvider;
  applying: boolean;
  busy: boolean;
  checked: Record<MetadataField, boolean> | null;
  existingValues: Record<string, unknown> | null;
  existingCover: boolean;
  coverChecked: boolean;
  onCoverChecked: (value: boolean) => void;
  onToggleField: (field: MetadataField, value: boolean) => void;
  onSelectAllFields: (value: boolean) => void;
  /** 「仅补全空字段」: tick only empty fields that upstream can fill. */
  onSelectMissingOnly: () => void;
  /** 「全选覆盖（含封面）」: tick every available field and the cover. */
  onSelectOverwriteAll: () => void;
  tagMode: MetadataTagMode;
  onTagMode: (mode: MetadataTagMode) => void;
  /** Offline tag dictionary lookup. */
  translateTag: (tag: string) => string;
  onRetryDetail: () => void;
  onDetailError: (message: string) => void;
}

export function MetadataPreview({
  detailLoading,
  detailError,
  selected,
  idLookup,
  detail,
  detailForWrite,
  displayDetail,
  titlePreference,
  descriptionOptions,
  descriptionChoiceValue,
  onDescriptionChoice,
  defaultSource,
  applying,
  busy,
  checked,
  existingValues,
  existingCover,
  coverChecked,
  onCoverChecked,
  onToggleField,
  onSelectAllFields,
  onSelectMissingOnly,
  onSelectOverwriteAll,
  tagMode,
  onTagMode,
  translateTag,
  onRetryDetail,
  onDetailError,
}: MetadataPreviewProps) {
  return (
    <>
      {detailLoading ? (
        <div className="flex gap-4 rounded-md border border-border p-3" aria-busy>
          <Skeleton variant="shimmer" className="h-40 w-28 shrink-0 rounded" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-20 w-full" />
          </div>
        </div>
      ) : null}

      {detailError ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <p>读取详情失败：{detailError}</p>
          {selected?.provider === '2dfan' || Boolean(idLookup?.twodfanId) ? <TwoDfanVerification disabled={busy}
            onRetry={async () => { onRetryDetail(); }} /> : null}
          <div className="flex flex-wrap items-center gap-2">
            {(selected?.provider === '2dfan' && /^\d+$/.test(selected.externalId)) || (idLookup?.twodfanId && /^\d+$/.test(idLookup.twodfanId)) ? (
              <Button size="sm" variant="outline" onClick={() => {
                const id = selected?.provider === '2dfan' ? selected.externalId : idLookup!.twodfanId!;
                void openUrl(`https://2dfan.com/subjects/${id}`)
                  .catch(cause => onDetailError(`打开浏览器失败：${errorMessage(cause)}`));
              }}>在浏览器查看 2DFan 条目 ↗</Button>
            ) : null}
            {idLookup?.vndbId && /^v\d+$/i.test(idLookup.vndbId) ? (
              <Button size="sm" variant="outline" onClick={() => void openUrl(`https://vndb.org/${idLookup.vndbId}`)
                .catch(cause => onDetailError(`打开浏览器失败：${errorMessage(cause)}`))}>在浏览器查看 VNDB 条目 ↗</Button>
            ) : null}
            {selected?.provider === 'dlsite' && /^[A-Z]{2}\d+$/.test(selected.externalId) ? (
              <Button size="sm" variant="outline" onClick={() => void openUrl(`https://www.dlsite.com/maniax/work/=/product_id/${selected.externalId}.html`)
                .catch(cause => onDetailError(`打开浏览器失败：${errorMessage(cause)}`))}>在浏览器查看原条目 ↗</Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!detailLoading && detail ? (
        <div className="flex flex-col gap-4">
          <div className="flex gap-4 rounded-md border border-border p-3">
            <div className="h-40 w-28 shrink-0 overflow-hidden rounded bg-muted">
              <CoverImage
                path={detail.coverUrl}
                alt={titleFor(detail, titlePreference) || detail.title}
                className="h-full w-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">{providerLabel(detail.provider)}</Badge>
                {detail.externalId ? (
                  <span className="text-muted-foreground">{detail.externalId}</span>
                ) : null}
                {detailForWrite?.descriptionLang ? (
                  <span className="text-muted-foreground">
                    简介语言：{detailForWrite.descriptionLang}
                  </span>
                ) : null}
                {detailForWrite?.descriptionSource ? <span className="text-muted-foreground">简介来源：{providerLabel(detailForWrite.descriptionSource)}</span> : null}
              </div>

              <p className="text-sm font-semibold">匹配作品：{titleFor(detail, titlePreference) || "（无标题）"}</p>
              {detail.titleOriginal ? (
                <p className="text-muted-foreground">原名：{detail.titleOriginal}</p>
              ) : null}
              <p className="text-muted-foreground">
                开发商：{detail.developer ?? "—"} · 发售日：{detail.releaseDate ?? "—"}
              </p>

              {/* Multi-source ratings, as returned ---------------------- */}
              {detail.ratings.length > 0 ? (
                <p className="text-muted-foreground">
                  多源评分：
                  {detail.ratings.map(formatSourceRating).join(" · ")}
                  {detail.rating !== null ? `\u3000→ 写入 ${formatScore(detail.rating)}` : ""}
                </p>
              ) : (
                <p className="text-muted-foreground">
                  评分：{detail.rating === null ? "—" : formatScore(detail.rating)}
                </p>
              )}

              {detail.tags.length > 0 ? (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {detail.tags.map((tag) => (
                    <Badge key={tag} variant="outline">
                      <span title={tag}>{translateTag(tag)}</span>
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground">标签：—</p>
              )}
            </div>
          </div>

          {/* Attribution is a licence requirement, not decoration. */}
          <p className="rounded-md border border-border px-3 py-1.5 text-[11px] text-muted-foreground">
            数据来源署名：
            <span className="font-medium text-foreground">
              {detailForWrite?.attribution ?? providerLabel(detail.provider)}
            </span>
            （依据数据源条款要求标注）
          </p>

          {/* Field selection ----------------------------------------- */}
          {descriptionOptions.length > 1 ? <section className="space-y-2 rounded-md border border-border bg-muted/30 p-3" aria-label="简介来源选择">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium">简介来源</span>
              <Select value={descriptionChoiceValue} onValueChange={onDescriptionChoice} disabled={applying}
                className="min-w-52 max-w-full" size="sm" aria-label="选择简介来源"
                options={descriptionOptions.map((option, index) => ({ value: String(index), label: `${providerLabel(option.source)}${option.language ? ` · ${option.language}` : ''}` }))} />
            </div>
            <p className="text-xs text-muted-foreground">已取得 {descriptionOptions.length} 份简介，优先选中文；中文版本中优先使用默认源（{providerLabel(defaultSource)}）。没有中文时再使用默认源或其他可用版本。可自由切换，只有勾选「简介」才会写入所选内容。</p>
          </section> : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium">选择要写入的字段</span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                className="rounded border border-border px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={applying}
                onClick={onSelectMissingOnly}
                title="只勾选当前为空、且数据源有值的字段与封面"
              >
                仅补全空字段
              </button>
              <button
                type="button"
                className="rounded border border-border px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-50"
                disabled={applying}
                onClick={onSelectOverwriteAll}
                title="勾选数据源有值的全部字段，并用新封面替换已有封面"
              >
                全选覆盖（含封面）
              </button>
              <button
                type="button"
                className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                onClick={() => onSelectAllFields(true)}
              >
                全选有数据的字段
              </button>
              <button
                type="button"
                className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                onClick={() => onSelectAllFields(false)}
              >
                全不选
              </button>
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            {existingValues ? <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">默认只补充空字段，保留已有资料和封面。勾选已有值的字段即表示允许覆盖；「全选」也会允许覆盖全部可用字段。</p> : null}
            {FIELD_ORDER.map((field) => {
              const data = hasFieldData(detailForWrite ?? detail, field);
              const isChecked = checked?.[field] ?? false;
              const note = FIELD_NOTES[field];
              return (
                <label
                  key={field}
                  className={cn(
                    "flex items-start gap-2 rounded-md border border-border px-2.5 py-2 text-xs",
                    data ? "cursor-pointer hover:bg-accent/50" : "opacity-60",
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-3.5 shrink-0 accent-primary"
                    checked={isChecked}
                    disabled={!data || applying}
                    onChange={(event) => onToggleField(field, event.target.checked)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{FIELD_LABELS[field]}</span>
                      {field === 'description' && data && detailForWrite?.descriptionSource ? <Badge variant="outline">{providerLabel(detailForWrite.descriptionSource)}</Badge> : null}
                      {existingValues?.[field] !== null && existingValues?.[field] !== undefined && String(existingValues[field]).trim() !== '' ? <Badge variant="outline">{isChecked ? '将覆盖已有值' : '保留已有值'}</Badge> : null}
                      {data ? null : <Badge variant="status">上游无数据</Badge>}
                    </span>
                    {existingValues?.[field] !== null && existingValues?.[field] !== undefined && String(existingValues[field]).trim() !== '' ? <span className="mt-1 block max-h-16 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground">当前：{String(existingValues[field])}</span> : null}
                    <span className="mt-0.5 block max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground">
                      {data ? fieldPreview(displayDetail ?? detail, field) : "该数据源没有返回这个字段"}
                    </span>
                    {note && data ? (
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {note}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}

            {/* Cover is not a `metadata_apply` field: it is cached first. */}
            <label
              className={cn(
                "flex items-start gap-2 rounded-md border border-border px-2.5 py-2 text-xs",
                detail.coverUrl ? "cursor-pointer hover:bg-accent/50" : "opacity-60",
              )}
            >
              <input
                type="checkbox"
                className="mt-0.5 size-3.5 shrink-0 accent-primary"
                checked={coverChecked}
                disabled={!detail.coverUrl || applying}
                onChange={(event) => onCoverChecked(event.target.checked)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">封面（保存到管理器）</span>
                  {existingCover ? <Badge variant="outline">{coverChecked ? '将替换已有封面' : '保留已有封面'}</Badge> : null}
                  {detail.coverUrl ? null : <Badge variant="status">上游无数据</Badge>}
                </span>
                <span className="mt-0.5 block break-all text-muted-foreground">
                  {detail.coverUrl ?? "该数据源没有返回封面"}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  删除游戏本体后仍会保留，支持离线查看。
                </span>
              </span>
            </label>
          </div>

          {checked?.tags && detail.tags.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium">标签写入方式</span>
              <Select<MetadataTagMode>
                value={tagMode}
                onValueChange={onTagMode}
                options={TAG_MODE_OPTIONS}
                disabled={applying}
                className="w-64"
                aria-label="标签写入方式"
              />
            </div>
          ) : null}

          <p className="text-[11px] text-muted-foreground">
            只写入勾选的字段：不会清空未勾选的列，也不会碰状态、路径、备注等其它字段。
          </p>
        </div>
      ) : null}
    </>
  );
}
