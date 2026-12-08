import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/features/io/io";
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
  onClose: () => void;
  /** Called after a merge, since that removes a tag from the catalogue. */
  onMerged: (removedId: number, targetId: number) => void;
  onAliasesChanged: () => void;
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
export default function TagAliasDialog({ tag, tags, onClose, onMerged, onAliasesChanged }: Props) {
  const [rows, setRows] = useState<TagAlias[]>([]);
  const [draft, setDraft] = useState("");
  const [target, setTarget] = useState("");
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
      .filter((candidate) => candidate.id !== tag?.id)
      .map((candidate) => ({ value: String(candidate.id), label: candidate.name })),
    [tags, tag],
  );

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

  return (
    <Dialog
      open={tag !== null}
      onClose={() => { if (!busy) onClose(); }}
      title={tag ? `「${tag.name}」的别名与合并` : ""}
      description="别名让以后导入的同义标签自动归到这里；合并会把已有作品一次性转过来，并把这个标签变成别名。"
      footer={<Button variant="outline" disabled={busy} onClick={onClose}>关闭</Button>}
    >
      {tag ? (
        <div className="space-y-5">
          <section className="space-y-2">
            <p className="text-xs font-medium">别名</p>
            {aliases.length === 0 ? (
              <p className="text-xs text-muted-foreground">还没有别名。</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {aliases.map((alias) => (
                  <li key={alias.id}>
                    <Badge variant="outline" className="gap-1">
                      <span className="truncate">{alias.alias}</span>
                      <button
                        type="button"
                        aria-label={`移除别名 ${alias.alias}`}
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
              <Field label="新增别名" className="min-w-40 flex-1">
                <Input
                  value={draft}
                  maxLength={80}
                  placeholder="例如：纯愛 / junai"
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
                添加
              </Button>
            </div>
          </section>

          <section className="space-y-2 border-t border-border pt-4">
            <p className="text-xs font-medium">合并到另一个标签</p>
            <p className="text-xs text-muted-foreground">
              这个标签下的作品会转到目标标签，本标签随后删除，名字保留为目标标签的别名。
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="目标标签" className="min-w-40 flex-1">
                <Select
                  value={target}
                  onValueChange={(next) => { setTarget(next); setConfirmMerge(false); }}
                  options={mergeTargets}
                  placeholder="选择要合并到的标签"
                  disabled={busy || mergeTargets.length === 0}
                  aria-label="目标标签"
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
                  确认合并
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !target}
                  onClick={() => setConfirmMerge(true)}
                >
                  合并…
                </Button>
              )}
            </div>
            {confirmMerge ? (
              <p role="alert" className="text-xs text-destructive">
                确认后无法撤销：「{tag.name}」会被删除，其作品全部转到所选标签。
              </p>
            ) : null}
          </section>

          {error ? <p role="alert" className="break-all text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </Dialog>
  );
}
