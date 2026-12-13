import { currentTranslate } from "../../lib/i18n-runtime.ts";
import { ready } from "@/lib/db";
import { invoke } from "@/lib/logging";

export interface RouteProgress {
  id: number;
  gameId: number;
  route: string;
  ending: string;
  achievedAt: string | null;
  notes: string | null;
  position: number;
}

export interface RouteInput {
  id?: number;
  route: string;
  ending?: string;
  achievedAt?: string | null;
  notes?: string | null;
}

export interface RouteSummary {
  gameId: number;
  routes: number;
  achieved: number;
}

export const routeProgressList = (gameId: number) =>
  ready.then(() => invoke<RouteProgress[]>("route_progress_list", { gameId }));

export const routeProgressSave = (gameId: number, input: RouteInput) =>
  ready.then(() => invoke<RouteProgress>("route_progress_save", { gameId, input }));

export const routeProgressDelete = (id: number) =>
  ready.then(() => invoke<void>("route_progress_delete", { id }));

export const routeProgressOrder = (gameId: number, order: number[]) =>
  ready.then(() => invoke<void>("route_progress_order", { gameId, order }));

export const routeProgressSummary = () =>
  ready.then(() => invoke<RouteSummary[]>("route_progress_summary"));

/**
 * `routes` / `achieved` for one game, or `null` when nothing is recorded.
 *
 * The summary command returns one row per game, so a game with no routes is
 * simply absent — callers should treat that as "not tracked", not as zero.
 */
export function summaryFor(rows: RouteSummary[], gameId: number): RouteSummary | null {
  return rows.find((row) => row.gameId === gameId) ?? null;
}

/** `3 / 5 结局` — the label used by the progress card and the detail panel. */
export function routeLabel(summary: RouteSummary | null): string {
  if (!summary || summary.routes === 0) return currentTranslate("routeApi.noRoutesRecorded");
  return currentTranslate("routeApi.endings", { count: summary.achieved, v1: summary.routes });
}
