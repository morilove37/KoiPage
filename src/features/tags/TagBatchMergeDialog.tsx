import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { useTranslate } from "@/lib/i18n";
import { tagMerge } from "./tag-alias-api";
import { planBatchMerge, runBatchMerge, type MergeOutcome } from "./tag-merge-plan";
import { normalizeTagQuery } from "./tag-search";
import type { Tag } from "@/types/game";

interface Props {
  open: boolean;
  /** Tags ticked in multi-select mode. */
  tags: readonly Tag[];
  usageCount: ReadonlyMap<number, number>;
  /** Localized display name of a tag. */
  tagLabel: (name: string) => string;
  onClose: () => void;
  /**
   * Mirrors one completed merge into the local cache. Returning `false` tells
   * the dialog the cache could not apply it and the caller should refresh.
   */
  onMerged: (removedId: number, targetId: number) => boolean;
  onStale: () => void;
  /** Called once the batch run finishes (even when some tags failed). */
  onFinished: (outcome: MergeOutcome, targetId: number) => void;
}

/**
 * Batch merge for the tags ticked in multi-select mode: pick the tag to keep,
 * then fold every other selected tag into it. The default target is the most
 * used one (ties → lowest id), which is what {@link planBatchMerge} computes.
 */
export function TagBatchMergeDialog({
  open,
  tags,
  usageCount,
  tagLabel,
  onClose,
  onMerged,
  onStale,
  onFinished,
}: Props) {
  const t = useTranslate();
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const suggested = useMemo(() => planBatchMerge(tags, usageCount)?.target.id ?? null, [tags, usageCount]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setError("");
    setTargetId(suggested);
  }, [open, suggested]);

  const visible = useMemo(() => {
    const needle = normalizeTagQuery(query);
    if (!needle) return tags;
    return tags.filter((tag) =>
      normalizeTagQuery(tag.name).includes(needle) ||
      normalizeTagQuery(tagLabel(tag.name)).includes(needle),
    );
  }, [tags, query, tagLabel]);

  const target = tags.find((tag) => tag.id === targetId) ?? null;
  const sources = target ? tags.filter((tag) => tag.id !== target.id) : [];

  async function confirm() {
    if (!target || busy || sources.length === 0) return;
    setBusy(true);
    setError("");
    const outcome = await runBatchMerge(
      { target, sources },
      (sourceId, targetIdValue) => tagMerge(sourceId, targetIdValue),
      onMerged,
      onStale,
    );
    setBusy(false);
    onFinished(outcome, target.id);
    if (outcome.failed.length === 0) onClose();
  }

  return (
    <Dialog
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title={t("tags.batchMergeTitle", { count: tags.length })}
      description={t("tags.batchMergeDesc")}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="destructive"
            loading={busy}
            disabled={busy || !target || sources.length === 0}
            onClick={() => void confirm()}
          >
            {busy ? t("tags.batchMergeBusy") : t("tags.batchMergeConfirm", { count: sources.length })}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t("tags.mergeTargetLabel")}>
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("tags.batchMergeSearch")}
            aria-label={t("tags.batchMergeSearch")}
            disabled={busy}
          />
        </Field>
        <div role="radiogroup" aria-label={t("tags.batchMergeTargetLabel")} className="h-[min(16rem,38vh)] space-y-1 overflow-y-auto [scrollbar-gutter:stable]">
          {visible.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground">{t("tags.batchMergeNoMatches")}</p>
          ) : visible.map((tag) => {
            const checked = tag.id === targetId;
            const label = tagLabel(tag.name);
            return (
              <button
                key={tag.id}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={busy}
                onClick={() => setTargetId(tag.id)}
                className={
                  "flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors " +
                  (checked ? "border-primary bg-primary/10 text-foreground" : "border-transparent hover:bg-accent")
                }
              >
                <span aria-hidden="true" className="w-3.5 shrink-0 text-primary">{checked ? "●" : ""}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{label}</span>
                  {label !== tag.name ? (
                    <span className="block truncate text-xs text-muted-foreground">{tag.name}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t("tags.usedCount", { count: usageCount.get(tag.id) ?? 0 })}
                </span>
              </button>
            );
          })}
        </div>
        {target && sources.length > 0 ? (
          <p role="alert" className="text-xs text-destructive">
            {t("tags.batchMergeWarning", {
              count: sources.length,
              name: tagLabel(target.name),
              names: sources.map((tag) => tagLabel(tag.name)).join(t("tags.listSeparator")),
            })}
          </p>
        ) : null}
        {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}
      </div>
    </Dialog>
  );
}

export default TagBatchMergeDialog;
