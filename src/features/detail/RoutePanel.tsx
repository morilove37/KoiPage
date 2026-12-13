import { useTranslate } from "@/lib/i18n";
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
  const t = useTranslate();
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
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{t("route.routesAndEndings")}</CardTitle>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {rows.length > 0 ? (
            <span>{t("route.completed")} <span className="font-medium text-foreground">{stats.achieved}</span> / {stats.total}
              {stats.open > 0 ? t("route.unread", { count: stats.open }) : t("route.allRead")}
            </span>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ ...EMPTY_DRAFT })}>{t("route.addRoute")} </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {stats.total > 0 && <progress className="detail-route-progress" aria-label={t("route.routeProgress")} value={stats.achieved} max={stats.total} />}
        {error ? (
          <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        {loading && rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("route.loadingRoutes")}</p>
        ) : rows.length === 0 ? (
          <p className="detail-empty text-sm text-muted-foreground">{t("route.noRoutesYetTrackEachRoute")} </p>
        ) : (
          <ul className="detail-route-list">
            {rows.map((row) => {
              const done = Boolean(row.achievedAt);
              return (
                <li key={row.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
                  <button
                    type="button"
                    aria-pressed={done}
                    title={done ? t("route.markAsUnread") : t("route.markAsCompleted")}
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
                    <span className="sr-only">{done ? t("route.completed") : t("route.incomplete")}</span>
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
                      {dateValue(row.achievedAt) || t("route.completed")}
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
                    >{t("common.edit")} </Button>
                    {confirming === row.id ? (
                      <>
                        <Button size="sm" variant="destructive" disabled={busy} onClick={() => void commit(() => routeProgressDelete(row.id))}>{t("route.confirmDeletion")} </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>{t("common.cancel")} </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(row.id)}>{t("common.delete")} </Button>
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
        title={draft?.id ? t("route.editRoute") : t("route.addRoute")}
        description={t("route.recordEachEndingSeparatelyEvenWhen")}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>{t("common.cancel")}</Button>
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
              {busy ? t("route.saving") : t("common.save")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label={t("route.route")}>
            <Input
              autoFocus
              maxLength={120}
              placeholder={t("route.eGShionSRouteOr")}
              value={draft?.route ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, route: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
          <Field label={t("route.ending")} hint={t("route.leaveBlankIfYouHavenT")}>
            <Input
              maxLength={120}
              placeholder={t("route.eGGoodEnd")}
              value={draft?.ending ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, ending: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
          <Field label={t("route.completionDate")} hint={t("route.leaveBlankForUnreadRoutesEnter")}>
            <Input
              type="date"
              value={draft?.achievedAt ?? ""}
              onChange={(event) => setDraft((current) => current ? { ...current, achievedAt: event.target.value } : current)}
              disabled={busy}
            />
          </Field>
          <Field label={t("route.notes")}>
            <Textarea
              maxLength={2000}
              placeholder={t("route.walkthroughTipsChoicesSaveLocations")}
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
