import { useTranslate } from "@/lib/i18n";
import { useState } from 'react';
import { useToast } from '@/components/Toast';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { useStatusLabel } from '@/features/i18n/status-label';
import { refreshInstallationState } from '@/features/installation/store';
import { errorMessage } from '@/features/io/io';
import { refreshLibraryData } from '@/features/library/data-store';
import { initDatabase } from '@/lib/db';
import { invoke } from '@/lib/logging';
import { useAppStore } from '@/store/app';
import { formatPlayTime } from '@/types/game';
import type { GameStatus } from '@/types/game';

interface DuplicateEntry {
  id: number;
  title: string;
  originalTitle: string | null;
  developer: string | null;
  installPath: string;
  exePath: string | null;
  status: GameStatus;
  playTimeSeconds: number;
  rating: number | null;
  vndbId: string | null;
  bangumiId: string | null;
  archived: boolean;
  sessionCount: number;
  tagCount: number;
}

interface DuplicateGroup {
  reason: string;
  entries: DuplicateEntry[];
}

interface MergeReport {
  primaryId: number;
  mergedCount: number;
  sessionsMoved: number;
  tagsAdded: number;
  routesAdded: number;
  presetsAdded: number;
}

interface GroupSelection {
  primaryId: number;
  duplicateIds: number[];
}

export function DuplicateMergePanel() {
  const t = useTranslate();
  const toast = useToast();
  const statusLabel = useStatusLabel();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [selections, setSelections] = useState<Record<number, GroupSelection>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmGroupIndex, setConfirmGroupIndex] = useState<number | null>(null);

  async function scanDuplicates() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await initDatabase();
      const found = await invoke<DuplicateGroup[]>('library_duplicates_find');
      setGroups(found);
      const nextSel: Record<number, GroupSelection> = {};
      found.forEach((group, index) => {
        const primary = group.entries[0]?.id;
        if (primary !== undefined) {
          nextSel[index] = {
            primaryId: primary,
            duplicateIds: group.entries.slice(1).map((e) => e.id),
          };
        }
      });
      setSelections(nextSel);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function setPrimary(groupIndex: number, primaryId: number, entries: DuplicateEntry[]) {
    setSelections((prev) => ({
      ...prev,
      [groupIndex]: {
        primaryId,
        duplicateIds: entries.filter((e) => e.id !== primaryId).map((e) => e.id),
      },
    }));
  }

  function toggleDuplicate(groupIndex: number, id: number) {
    setSelections((prev) => {
      const cur = prev[groupIndex];
      if (!cur || cur.primaryId === id) return prev;
      const exists = cur.duplicateIds.includes(id);
      return {
        ...prev,
        [groupIndex]: {
          ...cur,
          duplicateIds: exists
            ? cur.duplicateIds.filter((item) => item !== id)
            : [...cur.duplicateIds, id],
        },
      };
    });
  }

  async function confirmMerge() {
    if (confirmGroupIndex === null) return;
    const sel = selections[confirmGroupIndex];
    setConfirmGroupIndex(null);
    if (!sel || sel.duplicateIds.length === 0) return;

    setBusy(true);
    setError(null);
    try {
      await initDatabase();
      const report = await invoke<MergeReport>('library_games_merge', {
        primaryId: sel.primaryId,
        duplicateIds: sel.duplicateIds,
      });
      await Promise.all([refreshLibraryData(), refreshInstallationState()]);
      useAppStore.getState().bumpPlayTimeRevision();
      toast(
        t("duplicateMerge.mergedDuplicatesSessionsMovedTagsAdded", { count: report.mergedCount, v1: report.sessionsMoved, v2: report.tagsAdded, v3: report.presetsAdded }),
      );
      const refreshed = await invoke<DuplicateGroup[]>('library_duplicates_find');
      setGroups(refreshed);
      const nextSel: Record<number, GroupSelection> = {};
      refreshed.forEach((group, index) => {
        const primary = group.entries[0]?.id;
        if (primary !== undefined) {
          nextSel[index] = {
            primaryId: primary,
            duplicateIds: group.entries.slice(1).map((e) => e.id),
          };
        }
      });
      setSelections(nextSel);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const pendingGroup = confirmGroupIndex !== null && groups ? groups[confirmGroupIndex] : null;
  const pendingSelection = confirmGroupIndex !== null ? selections[confirmGroupIndex] : null;

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t("duplicateMerge.findAndMergeDuplicates")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("duplicateMerge.detectDifferentVersionsOfTheSame")} </p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={busy} loading={busy} onClick={() => void scanDuplicates()}>{t("duplicateMerge.findDuplicates")} </Button>
      </div>

      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}

      {groups !== null ? (
        groups.length === 0 ? (
          <p className="text-xs text-primary">{t("duplicateMerge.noDuplicateGamesFound")}</p>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{t("duplicateMerge.groupCount", { count: groups.length })}</p>
            {groups.map((group, groupIndex) => {
              const sel = selections[groupIndex];
              const canMerge = Boolean(sel && sel.duplicateIds.length > 0);
              return (
                <div key={`${group.reason}-${group.entries[0]?.id}`} className="space-y-2 rounded-lg border border-border p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{t("duplicateMerge.matchedBy")}{group.reason}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !canMerge}
                      onClick={() => setConfirmGroupIndex(groupIndex)}
                    >{t("duplicateMerge.mergeSelected")}{sel?.duplicateIds.length ?? 0} {t("duplicateMerge.primary")} </Button>
                  </div>
                  <ul className="space-y-1.5">
                    {group.entries.map((entry) => {
                      const isPrimary = sel?.primaryId === entry.id;
                      const isDuplicate = !isPrimary && Boolean(sel?.duplicateIds.includes(entry.id));
                      return (
                        <li key={entry.id} className="flex flex-wrap items-center gap-2.5 rounded border border-border/70 px-2.5 py-2">
                          <label className="flex items-center gap-1.5 font-medium">
                            <input
                              type="radio"
                              name={`dedupe-primary-${groupIndex}`}
                              checked={isPrimary}
                              disabled={busy}
                              onChange={() => setPrimary(groupIndex, entry.id, group.entries)}
                              className="accent-primary"
                            />{t("duplicateMerge.primary2")} </label>
                          {!isPrimary ? (
                            <label className="flex items-center gap-1 text-muted-foreground">
                              <input
                                type="checkbox"
                                checked={isDuplicate}
                                disabled={busy}
                                onChange={() => toggleDuplicate(groupIndex, entry.id)}
                                className="accent-primary"
                              />{t("duplicateMerge.merge")} </label>
                          ) : null}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium">{entry.title}</span>
                              <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">{statusLabel(entry.status)}</span>
                              {entry.archived ? <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">{t("duplicateMerge.archived")}</span> : null}
                              <span className="text-[11px] text-muted-foreground">{formatPlayTime(entry.playTimeSeconds)}</span>
                            </div>
                            <p className="break-all text-[11px] text-muted-foreground">
                              {entry.installPath || t("duplicateMerge.noInstallationPathArchived")}
                              {entry.exePath ? ` · ${entry.exePath}` : ''}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )
      ) : null}

      <ConfirmDialog
        open={pendingGroup !== null && pendingSelection !== null}
        title={t("duplicateMerge.mergeDuplicateEntries")}
        description={
          pendingGroup && pendingSelection
            ? t("duplicateMerge.mergePlaytimeTagsRoutesScreenshotsAnd", { count: pendingSelection.duplicateIds.length, v1: pendingGroup.entries.find((e) => e.id === pendingSelection.primaryId)?.title ?? '' })
            : ''
        }
        confirmText={t("duplicateMerge.confirmMerge")}
        onCancel={() => setConfirmGroupIndex(null)}
        onConfirm={() => void confirmMerge()}
      />
    </div>
  );
}
