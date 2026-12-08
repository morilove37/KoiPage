import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { errorMessage } from "@/features/io/io";
import { cn } from "@/lib/utils";
import {
  routeProgressDelete,
  routeProgressList,
  routeProgressSave,
  type RouteProgress,
} from "./route-api";

/** Local `YYYY-MM-DD` for `<input type="date">`, or "" when unset. */
function dateValue(value: string | null): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** Midnight local time on `date`, as the ISO string the backend stores. */
function isoFromDate(date: string): string | null {
  if (!date) return null;
  const parsed = new Date(date + "T00:00:00");
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

interface Draft {
  id?: number;
  route: string;
  ending: string;
  achievedAt: string;
  notes: string;
}

const EMPTY_DRAFT: Draft = { route: "", ending: "", achievedAt: "", notes: "" };

/**
 * Route / ending checklist for one game.
 *
 * This exists because "已通关" is a single bit but most visual novels have
 * several endings, and the interesting question — which routes are still
 * unread — cannot be answered by the status field. Each row is one route plus
 * one ending, so a route with three endings is three rows; the duplicate guard
 * in the backend keys on that pair, not on the route alone.
 */
export default function RoutePanel({ gameId }: { gameId: number }) {
  const [rows, setRows] = useState<RouteProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await routeProgressList(gameId));
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [gameId]);

  useEffect(() => { void load(); }, [load]);

  const stats = useMemo(() => {
    const achieved = rows.filter((row) => row.achievedAt).length;
    return { total: rows.length, achieved, open: rows.length - achieved };
  }, [rows]);

  async function commit(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      setDraft(null);
      setConfirming(null);
      await load();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>路线与结局</CardTitle>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {rows.length > 0 ? (
            <span>
              已达成 <span className="font-medium text-foreground">{stats.achieved}</span> / {stats.total}
              {stats.open > 0 ? ` · 还有 ${stats.open} 个未读` : " · 全部读完"}
            </span>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ ...EMPTY_DRAFT })}>
            添加路线
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {error ? (
          <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        {loading && rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">正在读取路线记录…</p>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            还没有记录路线。把每条线、每个结局都记下来，通关进度就不再只是一个开关。
          </p>
        ) : (
          <ul className="divide-y divide-border/60">
            {rows.map((row) => {
              const done = Boolean(row.achievedAt);
              return (
                <li key={row.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
                  <button
                    type="button"
                    aria-pressed={done}
                    title={done ? "标记为未读" : "标记为已达成"}
                    disabled={busy}
                    onClick={() => void commit(() => routeProgressSave(gameId, {
                      id: row.id,
                      route: row.route,
                      ending: row.ending,
                      // Toggling keeps the rest of the row: only the date moves.
                      achievedAt: done ? null : new Date().toISOString(),
                      notes: row.notes,
                    }))}
                    className={cn(
                      "mt-0.5 size-4 shrink-0 rounded border transition-colors",
                      done ? "border-primary bg-primary" : "border-border bg-transparent hover:border-primary/60",
                    )}
                  >
                    <span className="sr-only">{done ? "已达成" : "未达成"}</span>
                  </button>

                  <div className="min-w-0 flex-1">
                    <p className={cn("truncate text-sm", done ? "text-foreground" : "text-muted-foreground")}>
                      {row.route}
                      {row.ending ? <span className="text-muted-foreground"> · {row.ending}</span> : null}
                    </p>
                    {row.notes ? (
                      <p className="truncate text-xs text-muted-foreground" title={row.notes}>{row.notes}</p>
                    ) : null}
                  </div>

                  {done ? (
                    <Badge variant="status" className="shrink-0">
                      {dateValue(row.achievedAt) || "已达成"}
                    </Badge>
                  ) : null}

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setDraft({
                        id: row.id,
                        route: row.route,
                        ending: row.ending,
                        achievedAt: dateValue(row.achievedAt),
                        notes: row.notes ?? "",
                      })}
                    >
                      编辑
                    </Button>
                    {confirming === row.id ? (
                      <>
                        <Button size="sm" variant="destructive" disabled={busy} onClick={() => void commit(() => routeProgressDelete(row.id))}>
                          确认删除
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>
                          取消
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(row.id)}>
                        删除
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <Dialog
        open={draft !== null}
        onClose={() => { if (!busy) setDraft(null); }}
        title={draft?.id ? "编辑路线" : "添加路线"}
        description="路线是这条线怎么走，结局是它停在哪儿；同一条线的多个结局分开记。"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
            <Button
              disabled={busy || !draft?.route.trim()}
              onClick={() => {
                if (!draft) return;
                void commit(() => routeProgressSave(gameId, {
                  id: draft.id,
                  route: draft.route,
                  ending: draft.ending,
                  achievedAt: isoFromDate(draft.achievedAt),
                  notes: draft.notes.trim() || null,
                }));
              }}
            >
              {busy ? "保存中…" : "保存"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="路线">
            <Input
              autoFocus
              maxLength={120}
              placeholder="例如：诗音线、True End 前置线"
              value={draft?.route ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, route: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
          <Field label="结局" hint="留空表示这条线还没走到结局。">
            <Input
              maxLength={120}
              placeholder="例如：Good End"
              value={draft?.ending ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, ending: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
          <Field label="达成日期" hint="留空表示还没读到；填了就计入已达成。">
            <Input
              type="date"
              value={draft?.achievedAt ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, achievedAt: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
          <Field label="备注">
            <Textarea
              maxLength={2000}
              placeholder="攻略要点、选项分支、存档位置…"
              value={draft?.notes ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, notes: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}
