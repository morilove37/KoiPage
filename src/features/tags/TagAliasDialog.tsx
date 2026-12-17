import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/features/io/io";
import { useTranslate } from "@/lib/i18n";
import type { Tag } from "@/types/game";
import {
  aliasesByTag,
  tagAliasAdd,
  tagAliasDelete,
  tagAliasesList,
  tagMerge,
  type TagAlias,
} from "./tag-alias-api";

interface Props {
  /** The tag being edited, or `null` when the dialog is closed. */
  tag: Tag | null;
  tags: readonly Tag[];
  /** Localized display name for a tag name (offline tag dictionary). */
  tagLabel?: (name: string) => string;
  onClose: () => void;
  /** Called after a merge, since that removes a tag from the catalogue. */
  onMerged: (removedId: number, targetId: number) => void;
  onAliasesChanged: () => void;
}

/** Case/width-insensitive substring match against both spellings of a tag. */
function matchesQuery(label: string, name: string, query: string): boolean {
  const needle = query.normalize("NFKC").toLowerCase().trim();
  if (!needle) return true;
  return label.normalize("NFKC").toLowerCase().includes(needle) ||
    name.normalize("NFKC").toLowerCase().includes(needle);
}

/**
 * Alias and merge tools for one tag.
 *
 * Both exist for the same reason: a library accumulates 「纯爱」「纯愛」
 * 「junai」 as separate tags because they came in from different metadata
 * sources, and the fix should not be "delete one and retag 40 games by hand".
 * An alias keeps future imports collapsing onto the right tag; a merge fixes
 * the rows that already exist.
 */
export default function TagAliasDialog({ tag, tags, tagLabel = (name) => name, onClose, onMerged, onAliasesChanged }: Props) {
  const t = useTranslate();
  const [rows, setRows] = useState<TagAlias[]>([]);
  const [draft, setDraft] = useState("");
  const [target, setTarget] = useState("");
  const [targetQuery, setTargetQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmMerge, setConfirmMerge] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows(await tagAliasesList());
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  useEffect(() => {
    if (!tag) return;
    setDraft("");
    setTarget("");
    setTargetQuery("");
    setError("");
    setConfirmMerge(false);
    void load();
  }, [tag, load]);

  const aliases = useMemo(
    () => (tag ? aliasesByTag(rows).get(tag.id) ?? [] : []),
    [rows, tag],
  );

  const mergeTargets = useMemo(
    () => tags
      .filter((candidate) => candidate.id !== tag?.id && matchesQuery(tagLabel(candidate.name), candidate.name, targetQuery))
      .map((candidate) => {
        const label = tagLabel(candidate.name);
        return {
          value: String(candidate.id),
          label: (
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate">{label}</span>
              {label !== candidate.name ? (
                <span className="truncate text-xs text-muted-foreground">{candidate.name}</span>
              ) : null}
            </span>
          ),
        };
      }),
    [tags, tag, targetQuery, tagLabel],
  );

  useEffect(() => {
    if (!target) return;
    if (!mergeTargets.some((option) => option.value === target)) {
      setTarget("");
      setConfirmMerge(false);
    }
  }, [mergeTargets, target]);

  const targetName = useMemo(() => {
    const found = tags.find((candidate) => String(candidate.id) === target);
    return found ? tagLabel(found.name) : "";
  }, [tags, target, tagLabel]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const displayName = tag ? tagLabel(tag.name) : "";

  return (
    <Dialog
      open={tag !== null}
      onClose={() => { if (!busy) onClose(); }}
      title={tag ? t("tags.aliasDialogTitle", { name: displayName }) : ""}
      description={t("tags.aliasDialogDesc")}
      footer={<Button variant="outline" disabled={busy} onClick={onClose}>{t("common.close")}</Button>}
    >
      {tag ? (
        <div className="space-y-5">
          <section className="space-y-2">
            <p className="text-xs font-medium">{t("tags.aliasSection")}</p>
            {aliases.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("tags.aliasEmpty")}</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {aliases.map((alias) => (
                  <li key={alias.id}>
                    <Badge variant="outline" className="gap-1">
                      <span className="truncate">{alias.alias}</span>
                      <button
                        type="button"
                        aria-label={t("tags.aliasRemoveAria", { alias: alias.alias })}
                        className="text-muted-foreground hover:text-destructive"
                        disabled={busy}
                        onClick={() => void act(async () => {
                          await tagAliasDelete(alias.id);
                          await load();
                          onAliasesChanged();
                        })}
                      >
                        ×
                      </button>
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <Field label={t("tags.aliasAddLabel")} className="min-w-40 flex-1">
                <Input
                  value={draft}
                  maxLength={80}
                  placeholder={t("tags.aliasAddPlaceholder")}
                  disabled={busy}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || !draft.trim()) return;
                    void act(async () => {
                      await tagAliasAdd(tag.id, draft.trim());
                      setDraft("");
                      await load();
                      onAliasesChanged();
                    });
                  }}
                />
              </Field>
              <Button
                size="sm"
                disabled={busy || !draft.trim()}
                onClick={() => void act(async () => {
                  await tagAliasAdd(tag.id, draft.trim());
                  setDraft("");
                  await load();
                  onAliasesChanged();
                })}
              >
                {t("tags.aliasAddAction")}
              </Button>
            </div>
          </section>

          <section className="space-y-2 border-t border-border pt-4">
            <p className="text-xs font-medium">{t("tags.mergeSection")}</p>
            <p className="text-xs text-muted-foreground">{t("tags.mergeSectionHint")}</p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label={t("tags.mergeSearchLabel")} className="min-w-40 flex-1">
                <Input
                  type="search"
                  value={targetQuery}
                  onChange={(event) => setTargetQuery(event.target.value)}
                  placeholder={t("tags.mergeSearchPlaceholder")}
                  aria-label={t("tags.mergeSearchLabel")}
                  disabled={busy || tags.length <= 1}
                />
              </Field>
              <Field label={t("tags.mergeTargetLabel")} className="min-w-40 flex-1">
                <Select
                  value={target}
                  onValueChange={(next) => { setTarget(next); setConfirmMerge(false); }}
                  options={mergeTargets}
                  placeholder={mergeTargets.length === 0 ? t("tags.mergeNoMatches") : t("tags.mergeTargetPlaceholder")}
                  disabled={busy || mergeTargets.length === 0}
                  aria-label={t("tags.mergeTargetLabel")}
                />
              </Field>
              {confirmMerge ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy || !target}
                  onClick={() => void act(async () => {
                    const alias = await tagMerge(tag.id, Number(target));
                    onMerged(tag.id, alias.tagId);
                    onClose();
                  })}
                >
                  {t("tags.mergeConfirmAction")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !target}
                  onClick={() => setConfirmMerge(true)}
                >
                  {t("tags.mergeAction")}
                </Button>
              )}
            </div>
            {confirmMerge ? (
              <p role="alert" className="text-xs text-destructive">
                {t("tags.mergeConfirmWarning", { source: displayName, target: targetName })}
              </p>
            ) : null}
          </section>

          {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </Dialog>
  );
}
