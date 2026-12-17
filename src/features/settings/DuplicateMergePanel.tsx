import { useTranslate } from "@/lib/i18n";
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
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
import {
  addMergeTotals,
  applyLocalMerge,
  buildMergePlan,
  createMergeSelections,
  duplicateGroupKey,
  emptyMergeTotals,
  normalizeSelection,
  type MergeReportShape,
  type MergeTotals,
} from './duplicate-merge-model';
import { gameDetailPath } from './game-row-link';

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

interface MergeReport extends MergeReportShape {
  primaryId: number;
  mergedCount: number;
  sessionsMoved: number;
  tagsAdded: number;
  routesAdded: number;
  presetsAdded: number;
}

type GroupSelection = { primaryId: number; duplicateIds: number[] };
type ConfirmState = { kind: 'single'; groupIndex: number } | { kind: 'batch' } | null;

export function DuplicateMergePanel() {
  const t = useTranslate();
  const toast = useToast();
  const statusLabel = useStatusLabel();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [selections, setSelections] = useState<Record<number, GroupSelection>>({});
  // Groups the user chose to leave out of the batch (keyed by their current snapshot).
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);

  async function scanDuplicates() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await initDatabase();
      const found = await invoke<DuplicateGroup[]>('library_duplicates_find');
      setGroups(found);
      setSelections(createMergeSelections(found));
      setExcludedKeys(new Set());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function setPrimary(groupIndex: number, primaryId: number, entries: DuplicateEntry[]) {
    setSelections((prev) => ({
      ...prev,
      [groupIndex]: normalizeSelection(entries, {
        primaryId,
        duplicateIds: entries.filter((e) => e.id !== primaryId).map((e) => e.id),
      }),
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

  function toggleBatchGroup(key: string) {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  /**
   * Merge every group in the plan, one command per primary record. After each
   * successful merge the already-fetched snapshot is updated locally
   * (`applyLocalMerge`) instead of re-running `library_duplicates_find`, so a
   * batch of N groups costs N merge calls and no extra full-library scan.
   */
  async function confirmMerge() {
    if (!confirm || !groups) return;
    const currentConfirm = confirm;
    setConfirm(null);

    const snapshotGroups = groups;
    const snapshotSelections = selections;
    const plan =
      currentConfirm.kind === 'single'
        ? buildMergePlan(snapshotGroups, snapshotSelections).filter((item) => item.groupIndex === currentConfirm.groupIndex)
        : buildMergePlan(snapshotGroups, snapshotSelections).filter((item) => !excludedKeys.has(duplicateGroupKey(snapshotGroups[item.groupIndex])));

    if (plan.length === 0) return;

    setBusy(true);
    setError(null);
    let workingGroups = snapshotGroups;
    let workingSelections = snapshotSelections;
    let totals: MergeTotals = emptyMergeTotals();
    const failures: string[] = [];
    try {
      await initDatabase();
      for (const item of plan) {
        try {
          const report = await invoke<MergeReport>('library_games_merge', {
            primaryId: item.primaryId,
            duplicateIds: item.duplicateIds,
          });
          totals = addMergeTotals(totals, report);
          const next = applyLocalMerge(workingGroups, workingSelections, item.primaryId, item.duplicateIds);
          workingGroups = next.groups;
          workingSelections = next.selections;
          setGroups(workingGroups);
          setSelections(workingSelections);
        } catch (cause) {
          failures.push(`${item.primaryTitle || item.primaryId}: ${errorMessage(cause)}`);
        }
      }
      if (totals.groups > 0) {
        await Promise.all([refreshLibraryData(), refreshInstallationState()]);
        useAppStore.getState().bumpPlayTimeRevision();
        if (currentConfirm.kind === 'single') {
          toast(
            t("duplicateMerge.mergedDuplicatesSessionsMovedTagsAdded", { count: totals.mergedCount, v1: totals.sessionsMoved, v2: totals.tagsAdded, v3: totals.presetsAdded }),
          );
        } else {
          toast(
            t('settingsUi.duplicateMerge.batchMergedToast', {
              groups: totals.groups,
              count: totals.mergedCount,
              sessions: totals.sessionsMoved,
              tags: totals.tagsAdded,
              presets: totals.presetsAdded,
            }),
          );
        }
      }
      // Drop exclusion marks of groups that no longer exist after the local update.
      const surviving = new Set(workingGroups.map(duplicateGroupKey));
      setExcludedKeys((prev) => new Set([...prev].filter((key) => surviving.has(key))));
      if (failures.length > 0) {
        setError(t('settingsUi.duplicateMerge.batchPartialFailure', { failed: failures.length, total: plan.length, detail: failures.join('; ') }));
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const plan = useMemo(() => (groups ? buildMergePlan(groups, selections) : []), [groups, selections]);
  const batchPlan = useMemo(
    () => (groups ? plan.filter((item) => !excludedKeys.has(duplicateGroupKey(groups[item.groupIndex]))) : []),
    [groups, plan, excludedKeys],
  );
  const batchDuplicates = batchPlan.reduce((sum, item) => sum + item.duplicateIds.length, 0);
  const pendingGroup = confirm?.kind === 'single' && groups ? groups[confirm.groupIndex] : null;
  const pendingSelection = confirm?.kind === 'single' ? selections[confirm.groupIndex] : null;

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">{t("duplicateMerge.findAndMergeDuplicates")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("duplicateMerge.detectDifferentVersionsOfTheSame")} </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {groups !== null && groups.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={busy || batchPlan.length === 0}
              loading={busy}
              onClick={() => setConfirm({ kind: 'batch' })}
            >{t('settingsUi.duplicateMerge.batchMergeButton', { groups: batchPlan.length, count: batchDuplicates })}</Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={busy} loading={busy} onClick={() => void scanDuplicates()}>{t("duplicateMerge.findDuplicates")} </Button>
        </div>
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
              const groupKey = duplicateGroupKey(group);
              const included = !excludedKeys.has(groupKey);
              return (
                <div key={`${group.reason}-${group.entries[0]?.id}`} className="space-y-2 rounded-lg border border-border p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{t("duplicateMerge.matchedBy")}{group.reason}
                      </span>
                      <label className="flex items-center gap-1 text-[11px] text-muted-foreground" title={t('settingsUi.duplicateMerge.includeInBatchHint')}>
                        <input
                          type="checkbox"
                          checked={included}
                          disabled={busy}
                          onChange={() => toggleBatchGroup(groupKey)}
                          className="accent-primary"
                        />{t('settingsUi.duplicateMerge.includeInBatch')}
                      </label>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !canMerge}
                      onClick={() => setConfirm({ kind: 'single', groupIndex })}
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
                          <Link
                            to={gameDetailPath(entry.id)}
                            data-game-row-link=""
                            title={t('settingsUi.gameRow.openDetail', { title: entry.title })}
                            className="min-w-0 flex-1 space-y-0.5 rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium underline-offset-2 hover:underline">{entry.title}</span>
                              <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">{statusLabel(entry.status)}</span>
                              {entry.archived ? <span className="rounded border border-border px-1 text-[10px] text-muted-foreground">{t("duplicateMerge.archived")}</span> : null}
                              <span className="text-[11px] text-muted-foreground">{formatPlayTime(entry.playTimeSeconds)}</span>
                            </div>
                            <p className="break-all text-[11px] text-muted-foreground">
                              {entry.installPath || t("duplicateMerge.noInstallationPathArchived")}
                              {entry.exePath ? ` · ${entry.exePath}` : ''}
                            </p>
                          </Link>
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
        open={confirm !== null}
        busy={busy}
        title={confirm?.kind === 'batch' ? t('settingsUi.duplicateMerge.batchConfirmTitle', { groups: batchPlan.length }) : t("duplicateMerge.mergeDuplicateEntries")}
        description={
          confirm?.kind === 'batch'
            ? t('settingsUi.duplicateMerge.batchConfirmDescription', { groups: batchPlan.length, count: batchDuplicates })
            : pendingGroup && pendingSelection
              ? t("duplicateMerge.mergePlaytimeTagsRoutesScreenshotsAnd", { count: pendingSelection.duplicateIds.length, v1: pendingGroup.entries.find((e) => e.id === pendingSelection.primaryId)?.title ?? '' })
              : ''
        }
        confirmText={confirm?.kind === 'batch' ? t('settingsUi.duplicateMerge.batchConfirmAction', { groups: batchPlan.length }) : t("duplicateMerge.confirmMerge")}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void confirmMerge()}
      />
    </div>
  );
}
